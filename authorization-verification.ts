/**
 * Task 2: Complete functional verification on local Midnight devnet.
 *
 * Deploys a fresh authorization-proof contract and executes all 5 scenarios:
 *   1. Valid authorization
 *   2. Credential revocation rejection
 *   3. Inactive issuer rejection
 *   4. Outdated policy rejection
 *   5. Duplicate authorization rejection
 *
 * Uses submitTxAsync for submission, then polls ledger state to confirm
 * finalization before the next transaction (avoids nonce conflicts).
 * Records before/after ledger state for every call. Distinguishes circuit
 * rejection, transaction submission failure, and infrastructure failure.
 *
 * Does NOT delete containers, volumes, or wallet data.
 */
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';

import {
  initializeMidnightProviders, MidnightWalletProvider, FluentWalletBuilder,
  DEFAULT_DUST_OPTIONS, createDefaultTestLogger,
} from './packages/deploy-tools/node_modules/@midnight-ntwrk/testkit-js/dist/index.mjs';
import { deployContract, createUnprovenCallTx, getPublicStates, submitTx } from '@midnight-ntwrk/midnight-js-contracts';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import { ZswapSecretKeys, DustSecretKey } from '@midnight-ntwrk/ledger-v8';
import { signingKeyFromBip340 } from '@midnight-ntwrk/compact-runtime';
import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import {
  Contract as AuthContract, pureCircuits as authPure, ledger as authLedger,
} from './packages/contracts/managed/authorization-proof/contract/index.js';

const PROGRESS = resolve('auth-verify-progress.log');
const plog = (m: string) => { const line = `[${new Date().toISOString()}] ${m}`; console.log(line); appendFileSync(PROGRESS, line + '\n'); };
const ZK_CONFIG_PATH = resolve('packages/contracts/managed/authorization-proof');
const GENESIS_SEED = '0000000000000000000000000000000000000000000000000000000000000002';
const NETWORK_ID = 'undeployed';
const TARGET: any = {
  walletNetworkId: NETWORK_ID, networkId: NETWORK_ID,
  indexer: 'http://localhost:8090/api/v4/graphql', indexerWS: 'ws://localhost:8090/api/v4/graphql/ws',
  node: 'http://localhost:9944', nodeWS: 'ws://localhost:9944',
  proofServer: 'http://localhost:6300', faucet: 'http://localhost:9944',
};
const b32 = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());
const hex32 = (b: Uint8Array) => Buffer.from(b).toString('hex');

const POLICY_V = b32('policy-v1');
const OLD_V = b32('policy-v0');
const POLICY_ID = b32('policy-id-age');
const NETWORK_ID_B = b32('network-undeployed');
const ACTION_ID = b32('action-age-over-18');
const BENEFICIARY = b32('beneficiary-alice');

const evidence: any = { target: TARGET, scenarios: {} };
let currentAddress = '';

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: any;
  const race = Promise.race([
    p,
    new Promise<T>((_, rej) => { timer = setTimeout(() => rej(new Error(`TIMEOUT:${label}`)), ms); }),
  ]);
  return race.finally(() => clearTimeout(timer));
}

function classifyError(e: any): 'circuit' | 'submission' | 'infrastructure' | 'unknown' {
  const msg = String(e?.message ?? e).toLowerCase();
  if (/failed assert/.test(msg)) return 'circuit';
  if (/transaction submission error/.test(msg)) return 'submission';
  if (/timeout|network|connect|econnrefused|ECONNREFUSED/.test(msg)) return 'infrastructure';
  return 'unknown';
}

function flattenError(e: any, depth = 0): string {
  if (depth > 8) return '...';
  const parts: string[] = [];
  if (e?.message) parts.push(`msg: ${e.message}`);
  if (e?.cause) parts.push(`cause: ${flattenError(e.cause, depth + 1)}`);
  return parts.join(' | ');
}

function makeCc(secret: Uint8Array) {
  let cc = CompiledContract.make('authorization-proof', AuthContract);
  cc = CompiledContract.withWitnesses(cc, { holderSecret: () => [{}, secret] });
  cc = CompiledContract.withCompiledFileAssets(cc, ZK_CONFIG_PATH);
  return cc;
}

async function readLedger(providers: any, address: string) {
  const pub = await getPublicStates(providers.publicDataProvider, address as any);
  const cs: any = pub.contractState;
  return authLedger(cs?.data ?? cs);
}

async function snapshot(providers: any, address: string) {
  const L = await readLedger(providers, address);
  return {
    authCounter: L.authCounter.toString(),
    usedNullifiersSize: L.usedNullifiers.size().toString(),
    issuerActive: L.issuerActive,
    currentPolicyVersion: hex32(L.currentPolicyVersion),
    revokedCommitmentsSize: L.revokedCommitments.size().toString(),
  };
}

async function attemptCallBlocking(providers: any, cc: any, circuitId: string, args: any[]): Promise<any> {
  const t0 = performance.now();
  try {
    plog(`  [${circuitId}] createUnprovenCallTx starting`);
    const unproven = await withTimeout(createUnprovenCallTx(providers as any, {
      compiledContract: cc, circuitId, contractAddress: currentAddress, args,
    } as any), 60_000, `createUnprovenCallTx:${circuitId}`);
    plog(`  [${circuitId}] createUnprovenCallTx done`);
    const proveMs = performance.now() - t0;
    plog(`  [${circuitId}] submitTx starting`);
    const result = await withTimeout(submitTx(providers as any, {
      unprovenTx: unproven.private.unprovenTx,
    } as any), 180_000, `submitTx:${circuitId}`);
    plog(`  [${circuitId}] submitTx done`);
    return { ok: true, txId: String(result?.txId ?? result?.transactionId ?? 'unknown'), proveMs: Number(proveMs.toFixed(1)) };
  } catch (e: any) {
    const classification = classifyError(e);
    plog(`  [${circuitId}] FAILED: ${String(e?.message ?? e).slice(0, 200)}`);
    return { ok: false, error: String(e?.message ?? e).slice(0, 300), classification, proveMs: Number((performance.now() - t0).toFixed(1)) };
  }
}

async function waitForLedger(providers: any, address: string, predicate: (L: any) => boolean, label: string, timeoutMs = 120_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let L: any;
  while (Date.now() < deadline) {
    L = await readLedger(providers, address);
    if (predicate(L)) return L;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`timeout waiting for: ${label}`);
}

async function main() {
  setNetworkId(NETWORK_ID);
  const logger = createDefaultTestLogger();
  plog('Stage 0: wallet + providers');
  const builder = FluentWalletBuilder.forEnvironment(TARGET);
  const built = await builder.withSeed(GENESIS_SEED).withDustOptions({ ...DEFAULT_DUST_OPTIONS }).buildWithoutStarting();
  const walletProvider = await MidnightWalletProvider.withWallet(logger, TARGET, built.wallet,
    ZswapSecretKeys.fromSeed(built.seeds.shielded), DustSecretKey.fromSeed(built.seeds.dust), built.keystore);
  // Supported full sync: start(true) waits for wallet sync/funds via testkit syncWallet
  // (shielded+dust+unshielded progress strictly complete) and registers dust UTXOs if needed.
  await walletProvider.start(true);
  plog('wallet start(true) completed (full sync)');
  const providers = initializeMidnightProviders(walletProvider, TARGET, { privateStateStoreName: 'auth-verify-clean', zkConfigPath: ZK_CONFIG_PATH });
  // Use a distinct deployer seed so the signing-key address has nonce 0 on chain
  // (the fixed GENESIS_SEED address has already been used on this running devnet).
  const deployerSeedBytes = new Uint8Array('0000000000000000000000000000000000000000000000000000000000000003'.match(/../g)!.map((b) => parseInt(b, 16)));
  const deployerSigningKey = signingKeyFromBip340(deployerSeedBytes);

  plog('Stage 1: deploy authorization contract');
  const deployed: any = await deployContract(providers as any, { compiledContract: makeCc(new Uint8Array(32)) as any, args: [], signingKey: deployerSigningKey } as any);
  const addr = deployed?.contractAddress ?? deployed?.deployTxData?.contractAddress ?? deployed?.deployTxData?.public?.contractAddress ?? '';
  if (!addr) throw new Error('no contractAddress from deploy');
  currentAddress = addr;
  plog(`contractAddress: ${currentAddress}`);
  evidence.contractAddress = currentAddress;

  const zero32 = new Uint8Array(32);
  const contractIdBytes = new Uint8Array(Buffer.from(currentAddress, 'hex'));

  // Set initial state
  plog('Stage 1b: set initial policy version and issuer active');
  const setPv = await attemptCallBlocking(providers, makeCc(zero32), 'setPolicyVersion', [POLICY_V]);
  plog(`setPolicyVersion ok=${setPv.ok} ${setPv.error ?? ''}`);
  if (!setPv.ok) throw new Error('setPolicyVersion failed');
  await waitForLedger(providers, currentAddress, (x) => hex32(x.currentPolicyVersion) === hex32(POLICY_V), 'policy version settled');

  const setIa = await attemptCallBlocking(providers, makeCc(zero32), 'setIssuerActive', [true]);
  plog(`setIssuerActive ok=${setIa.ok} ${setIa.error ?? ''}`);
  if (!setIa.ok) throw new Error('setIssuerActive failed');
  await waitForLedger(providers, currentAddress, (x) => x.issuerActive === true, 'issuer active settled');

  let L = await readLedger(providers, currentAddress);
  evidence.initialLedger = await snapshot(providers, currentAddress);
  plog(`initial: counter=${L.authCounter} issuerActive=${L.issuerActive} policy=${hex32(L.currentPolicyVersion)}`);

  const S = b32('holder-secret-001');
  const commitment = authPure.holderCommitment(S);
  plog(`commitment: ${hex32(commitment)}`);

  // ================================================================
  // SCENARIO 1: VALID AUTHORIZATION
  // ================================================================
  plog('\n=== SCENARIO 1: Valid authorization ===');
  const beforeValid = await snapshot(providers, currentAddress);
  const CH1 = b32('challenge-valid');
  const valid = await attemptCallBlocking(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH1]);
  plog(`valid: ok=${valid.ok} txId=${valid.txId} proveMs=${valid.proveMs} ${valid.error ?? ''}`);
  evidence.scenarios.valid = { ...valid, beforeLedger: beforeValid };
  if (valid.ok) {
    L = await waitForLedger(providers, currentAddress, (x) => BigInt(x.authCounter) > BigInt(beforeValid.authCounter), 'valid auth counter incremented', 120_000);
    evidence.scenarios.valid.afterLedger = await snapshot(providers, currentAddress);
    plog(`valid after: counter=${L.authCounter} nullifiers=${L.usedNullifiers.size()}`);
  } else {
    evidence.scenarios.valid.afterLedger = await snapshot(providers, currentAddress);
  }

  // ================================================================
  // SCENARIO 2: DUPLICATE AUTHORIZATION REJECTION (replay)
  // ================================================================
  plog('\n=== SCENARIO 2: Duplicate authorization (replay) ===');
  const beforeReplay = await snapshot(providers, currentAddress);
  const replay = await attemptCallBlocking(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH1]);
  plog(`replay: ok=${replay.ok} ${replay.error ?? ''} classification=${replay.classification ?? 'n/a'}`);
  evidence.scenarios.replay = { ...replay, beforeLedger: beforeReplay };
  evidence.scenarios.replay.afterLedger = await snapshot(providers, currentAddress);
  const replayUnchanged = evidence.scenarios.replay.beforeLedger.authCounter === evidence.scenarios.replay.afterLedger.authCounter &&
    evidence.scenarios.replay.beforeLedger.usedNullifiersSize === evidence.scenarios.replay.afterLedger.usedNullifiersSize;
  evidence.scenarios.replay.stateUnchanged = replayUnchanged;
  plog(`replay state unchanged: ${replayUnchanged}`);

  // ================================================================
  // SCENARIO 3: OUTDATED POLICY REJECTION
  // ================================================================
  plog('\n=== SCENARIO 3: Outdated policy ===');
  const beforeStale = await snapshot(providers, currentAddress);
  const CH2 = b32('challenge-stale');
  const stale = await attemptCallBlocking(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, OLD_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH2]);
  plog(`stale: ok=${stale.ok} ${stale.error ?? ''} classification=${stale.classification ?? 'n/a'}`);
  evidence.scenarios.stalePolicy = { ...stale, beforeLedger: beforeStale };
  evidence.scenarios.stalePolicy.afterLedger = await snapshot(providers, currentAddress);
  const staleUnchanged = evidence.scenarios.stalePolicy.beforeLedger.authCounter === evidence.scenarios.stalePolicy.afterLedger.authCounter &&
    evidence.scenarios.stalePolicy.beforeLedger.usedNullifiersSize === evidence.scenarios.stalePolicy.afterLedger.usedNullifiersSize;
  evidence.scenarios.stalePolicy.stateUnchanged = staleUnchanged;
  plog(`stale state unchanged: ${staleUnchanged}`);

  // ================================================================
  // SCENARIO 4: CREDENTIAL REVOCATION REJECTION
  // ================================================================
  plog('\n=== SCENARIO 4: Credential revocation ===');
  const beforeRevoke = await snapshot(providers, currentAddress);
  const revokeResult = await attemptCallBlocking(providers, makeCc(zero32), 'revokeCommitment', [commitment]);
  plog(`revokeCommitment: ok=${revokeResult.ok} ${revokeResult.error ?? ''}`);
  evidence.scenarios.revokeCommitment = { ...revokeResult, beforeLedger: beforeRevoke };
  if (!revokeResult.ok) throw new Error('revokeCommitment submission failed');
  await waitForLedger(providers, currentAddress, (x) => x.revokedCommitments.member(commitment), 'commitment revoked in ledger', 120_000);
  plog(`revocation confirmed in ledger state`);
  evidence.scenarios.revocationConfirmedInLedger = true;

  const beforeRevokedAuth = await snapshot(providers, currentAddress);
  const CH3 = b32('challenge-revoked');
  const revokedAuth = await attemptCallBlocking(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH3]);
  plog(`revoked-auth: ok=${revokedAuth.ok} ${revokedAuth.error ?? ''} classification=${revokedAuth.classification ?? 'n/a'}`);
  evidence.scenarios.revoked = { ...revokedAuth, beforeLedger: beforeRevokedAuth };
  evidence.scenarios.revoked.afterLedger = await snapshot(providers, currentAddress);
  const revokedUnchanged = evidence.scenarios.revoked.beforeLedger.authCounter === evidence.scenarios.revoked.afterLedger.authCounter &&
    evidence.scenarios.revoked.beforeLedger.usedNullifiersSize === evidence.scenarios.revoked.afterLedger.usedNullifiersSize;
  evidence.scenarios.revoked.stateUnchanged = revokedUnchanged;
  evidence.scenarios.revoked.rejectedDueToRevocation = revokedAuth.ok === false && /revoked/i.test(revokedAuth.error ?? '');
  evidence.scenarios.revoked.classification = revokedAuth.classification;
  plog(`revoked state unchanged: ${revokedUnchanged}`);
  plog(`revoked rejected due to revocation (not funds): ${evidence.scenarios.revoked.rejectedDueToRevocation}`);

  // ================================================================
  // SCENARIO 5: INACTIVE ISSUER REJECTION
  // Uses a SEPARATE valid, non-revoked credential (S2) so the only
  // failing precondition is issuer inactivity.
  // ================================================================
  plog('\n=== SCENARIO 5: Inactive issuer (separate valid, non-revoked credential) ===');
  const S2 = b32('holder-secret-002');
  const commitment2 = authPure.holderCommitment(S2);
  evidence.scenarios.inactiveIssuerCredential = {
    secretLabel: 'holder-secret-002',
    commitment: hex32(commitment2),
    revoked: false,
    note: 'Separate credential; never revoked. S1 was revoked in Scenario 4.',
  };
  const beforeSetInactive = await snapshot(providers, currentAddress);
  const setInactive = await attemptCallBlocking(providers, makeCc(zero32), 'setIssuerActive', [false]);
  plog(`setIssuerActive(false): ok=${setInactive.ok} ${setInactive.error ?? ''}`);
  evidence.scenarios.setIssuerInactive = { ...setInactive, beforeLedger: beforeSetInactive };
  if (!setInactive.ok) throw new Error('setIssuerActive(false) submission failed');
  await waitForLedger(providers, currentAddress, (x) => x.issuerActive === false, 'issuerActive=false in ledger', 120_000);
  plog(`issuerActive=false confirmed in ledger`);
  evidence.scenarios.issuerInactiveConfirmedInLedger = true;

  const beforeInactiveAuth = await snapshot(providers, currentAddress);
  const CH4 = b32('challenge-inactive');
  const inactiveAuth = await attemptCallBlocking(providers, makeCc(S2), 'authorize',
    [commitment2, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH4]);
  plog(`inactive-issuer-auth: ok=${inactiveAuth.ok} ${inactiveAuth.error ?? ''} classification=${inactiveAuth.classification ?? 'n/a'}`);
  evidence.scenarios.inactiveIssuer = { ...inactiveAuth, beforeLedger: beforeInactiveAuth, credential: 'S2 (holder-secret-002, non-revoked)' };
  evidence.scenarios.inactiveIssuer.afterLedger = await snapshot(providers, currentAddress);
  const inactiveUnchanged = evidence.scenarios.inactiveIssuer.beforeLedger.authCounter === evidence.scenarios.inactiveIssuer.afterLedger.authCounter &&
    evidence.scenarios.inactiveIssuer.beforeLedger.usedNullifiersSize === evidence.scenarios.inactiveIssuer.afterLedger.usedNullifiersSize;
  evidence.scenarios.inactiveIssuer.stateUnchanged = inactiveUnchanged;
  evidence.scenarios.inactiveIssuer.rejectedDueToInactiveIssuer = inactiveAuth.ok === false && /issuer inactive/i.test(inactiveAuth.error ?? '');
  evidence.scenarios.inactiveIssuer.classification = inactiveAuth.classification;
  plog(`inactive-issuer state unchanged: ${inactiveUnchanged}`);
  plog(`inactive-issuer rejected due to inactive issuer: ${evidence.scenarios.inactiveIssuer.rejectedDueToInactiveIssuer}`);

  // Restore issuer active
  const restoreActive = await attemptCallBlocking(providers, makeCc(zero32), 'setIssuerActive', [true]);
  plog(`setIssuerActive(true) restore: ok=${restoreActive.ok} ${restoreActive.error ?? ''}`);

  // ================================================================
  // SUMMARY
  // ================================================================
  evidence.finalLedger = await snapshot(providers, currentAddress);
  evidence.summary = {
    validAccepted: evidence.scenarios.valid.ok === true,
    validCounterIncremented: evidence.scenarios.valid.ok === true && BigInt(evidence.scenarios.valid.afterLedger.authCounter) > BigInt(evidence.scenarios.valid.beforeLedger.authCounter),
    replayRejected: evidence.scenarios.replay.ok === false && evidence.scenarios.replay.classification === 'circuit',
    replayStateUnchanged: evidence.scenarios.replay.stateUnchanged,
    stalePolicyRejected: evidence.scenarios.stalePolicy.ok === false && evidence.scenarios.stalePolicy.classification === 'circuit',
    stalePolicyStateUnchanged: evidence.scenarios.stalePolicy.stateUnchanged,
    revokeCommitmentSucceeded: evidence.scenarios.revokeCommitment.ok === true,
    revocationConfirmedInLedger: evidence.scenarios.revocationConfirmedInLedger === true,
    revokedRejected: evidence.scenarios.revoked.ok === false && evidence.scenarios.revoked.classification === 'circuit',
    revokedRejectedDueToRevocation: evidence.scenarios.revoked.rejectedDueToRevocation === true,
    revokedStateUnchanged: evidence.scenarios.revoked.stateUnchanged,
    issuerInactiveConfirmedInLedger: evidence.scenarios.issuerInactiveConfirmedInLedger === true,
    inactiveIssuerRejected: evidence.scenarios.inactiveIssuer.ok === false && evidence.scenarios.inactiveIssuer.classification === 'circuit',
    inactiveIssuerRejectedDueToInactiveIssuer: evidence.scenarios.inactiveIssuer.rejectedDueToInactiveIssuer === true,
    inactiveIssuerStateUnchanged: evidence.scenarios.inactiveIssuer.stateUnchanged,
    noInfrastructureFailures: Object.values(evidence.scenarios).every((s: any) => s.classification !== 'infrastructure'),
  };
  writeFileSync(resolve('authorization-verification-evidence.json'), JSON.stringify(evidence, null, 2));
  plog('\n=== SUMMARY ===');
  plog(JSON.stringify(evidence.summary, null, 2));
  plog('evidence written to authorization-verification-evidence.json');
  walletProvider.disconnect?.();
  process.exit(0);
}

main().catch((e) => { plog('FATAL: ' + flattenError(e)); process.exit(1); });



/**
 * VeriShield V2 — Task 3: Corrected authorization design, demonstrated with
 * REAL proofs (proof server :6300) on the isolated `authorization-proof` contract.
 *
 * VALID / REPLAY / STALE POLICY / REVOKED / FORGED with real ZK proofs.
 * Durable per-stage logging to auth-progress.log (flushed immediately).
 */
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import {
  initializeMidnightProviders, MidnightWalletProvider, FluentWalletBuilder,
  DEFAULT_DUST_OPTIONS, createDefaultTestLogger,
} from './packages/deploy-tools/node_modules/@midnight-ntwrk/testkit-js/dist/index.mjs';
import { deployContract, createUnprovenCallTx, getPublicStates, submitTxAsync } from '@midnight-ntwrk/midnight-js-contracts';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import { ZswapSecretKeys, DustSecretKey } from '@midnight-ntwrk/ledger-v8';
import { signingKeyFromBip340 } from '@midnight-ntwrk/compact-runtime';
import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import {
  Contract as AuthContract, pureCircuits as authPure, ledger as authLedger,
} from './packages/contracts/managed/authorization-proof/contract/index.js';

const PROGRESS = resolve('auth-progress.log');
const plog = (m: string) => { const line = `[${new Date().toISOString()}] ${m}`; console.log(line); appendFileSync(PROGRESS, line + '\n'); };
const ZK_CONFIG_PATH = resolve('packages/contracts/managed/authorization-proof');
const GENESIS_SEED = '0000000000000000000000000000000000000000000000000000000000000002';
const NETWORK_ID = 'undeployed';
const TARGET: any = {
  walletNetworkId: NETWORK_ID, networkId: NETWORK_ID,
  indexer: 'http://localhost:8089/api/v4/graphql', indexerWS: 'ws://localhost:8089/api/v4/graphql/ws',
  node: 'http://localhost:9944', nodeWS: 'ws://localhost:9944',
  proofServer: 'http://localhost:6300', faucet: 'http://localhost:9944',
};
const b32 = (s: string) => new Uint8Array(createHash('sha256').update(s).digest());
const hex32 = (b: Uint8Array) => Buffer.from(b).toString('hex');

const evidence: any = { target: TARGET, steps: {} };
let currentAddress = '';
const POLICY_V = b32('policy-v1');
const OLD_V = b32('policy-v0');
const POLICY_ID = b32('policy-id-age');
const NETWORK_ID_B = b32('network-undeployed');
const ACTION_ID = b32('action-age-over-18');
const BENEFICIARY = b32('beneficiary-alice');

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: any;
  const race = Promise.race([
    p,
    new Promise<T>((_, rej) => { timer = setTimeout(() => rej(new Error(`TIMEOUT:${label} after ${ms}ms`)), ms); }),
  ]);
  return race.finally(() => clearTimeout(timer));
}

function makeCc(secret: Uint8Array) {
  let cc = CompiledContract.make('authorization-proof', AuthContract);
  cc = CompiledContract.withWitnesses(cc, { holderSecret: () => [{}, secret] });
  cc = CompiledContract.withCompiledFileAssets(cc, ZK_CONFIG_PATH);
  return cc;
}

async function waitForDust(wallet: any, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  let dust = 0n;
  const sub = wallet.state().subscribe((s: any) => { try { dust = s.dust.balance(new Date()); } catch {} });
  try { while (dust <= 0n) { if (Date.now() >= deadline) throw new Error('dust not available'); await new Promise((r) => setTimeout(r, 1500)); } }
  finally { sub.unsubscribe(); }
}

async function readLedger(providers: any, address: string) {
  const pub = await getPublicStates(providers.publicDataProvider, address as any);
  const cs: any = pub.contractState;
  return authLedger(cs?.data ?? cs);
}

async function attemptCall(providers: any, cc: any, circuitId: string, args: any[]) {
  const t0 = performance.now();
  try {
    const unproven = await withTimeout(createUnprovenCallTx(providers as any, {
      compiledContract: cc, circuitId, contractAddress: currentAddress, args,
    } as any), 60_000, 'createUnprovenCallTx');
    const proveMs = performance.now() - t0;
    const txId = await withTimeout(submitTxAsync(providers as any, {
      unprovenTx: unproven.private.unprovenTx,
    } as any), 120_000, 'submitTxAsync');
    return { ok: true, txId, proveMs: Number(proveMs.toFixed(1)) };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 300) };
  }
}

async function main() {
  setNetworkId(NETWORK_ID);
  const logger = createDefaultTestLogger();
  plog('Stage 0: wallet + providers (authorization zkConfigPath)');
  const builder = FluentWalletBuilder.forEnvironment(TARGET);
  const built = await builder.withSeed(GENESIS_SEED).withDustOptions({ ...DEFAULT_DUST_OPTIONS }).buildWithoutStarting();
  const walletProvider = await MidnightWalletProvider.withWallet(logger, TARGET, built.wallet,
    ZswapSecretKeys.fromSeed(built.seeds.shielded), DustSecretKey.fromSeed(built.seeds.dust), built.keystore);
  await walletProvider.start(false);
  await waitForDust(walletProvider.wallet);
  const providers = initializeMidnightProviders(walletProvider, TARGET, { privateStateStoreName: 'auth-proof', zkConfigPath: ZK_CONFIG_PATH });
  const seedBytes = new Uint8Array(GENESIS_SEED.match(/../g)!.map((b) => parseInt(b, 16)));
  const signingKey = signingKeyFromBip340(seedBytes);

  plog('Stage 1: deploy authorization contract');
  const deployed: any = await deployContract(providers as any, { compiledContract: makeCc(new Uint8Array(32)) as any, args: [], signingKey } as any);
  currentAddress = deployed?.contractAddress ?? deployed?.deployTxData?.contractAddress ?? deployed?.deployTxData?.public?.contractAddress ?? '';
  if (!currentAddress) throw new Error('no contractAddress');
  plog(`contractAddress: ${currentAddress}`);
  evidence.contractAddress = currentAddress;

  const zero32 = new Uint8Array(32);
  const setPv = await attemptCall(providers, makeCc(zero32), 'setPolicyVersion', [POLICY_V]);
  const setIa = await attemptCall(providers, makeCc(zero32), 'setIssuerActive', [true]);
  plog(`setters: setPolicyVersion ok=${setPv.ok} setIssuerActive ok=${setIa.ok} ${setIa.error ?? ''}`);
  const contractIdBytes = new Uint8Array(Buffer.from(currentAddress, 'hex'));
  const settleDeadline = Date.now() + 90_000;
  let L = await readLedger(providers, currentAddress);
  while ((!L.issuerActive || hex32(L.currentPolicyVersion) !== hex32(POLICY_V)) && Date.now() < settleDeadline) {
    await new Promise((r) => setTimeout(r, 2000));
    L = await readLedger(providers, currentAddress);
  }
  plog(`state: policyVersion=${hex32(L.currentPolicyVersion)} issuerActive=${L.issuerActive} authCounter=${L.authCounter}`);
  evidence.initial = { policyVersion: hex32(L.currentPolicyVersion), issuerActive: L.issuerActive, authCounter: L.authCounter.toString() };

  const S = b32('holder-secret-001');
  const commitment = authPure.holderCommitment(S);
  plog(`credential: commitment=${hex32(commitment)}`);

  // VALID
  plog('Stage 2 VALID: authorize (current policy, fresh challenge)');
  const CH1 = b32('challenge-1');
  const valid = await attemptCall(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH1]);
  plog(`valid ok=${valid.ok} txId=${valid.txId} proveMs=${valid.proveMs} ${valid.error ?? ''}`);
  evidence.valid = valid;
  let mutateSeen = false;
  const mutateDeadline = Date.now() + 120_000;
  while (Date.now() < mutateDeadline) {
    L = await readLedger(providers, currentAddress);
    if (L.authCounter >= 1n && L.usedNullifiers.size() >= 1n) { mutateSeen = true; break; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  evidence.valid.ledgerAfter = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString(), lastAuthChallenge: hex32(L.lastAuthChallenge), lastAuthPolicyVersion: hex32(L.lastAuthPolicyVersion) };
  plog(`ledger: authCounter=${L.authCounter} usedNullifiers=${L.usedNullifiers.size()} lastChallenge=${hex32(L.lastAuthChallenge).slice(0,16)}... lastPolicy=${hex32(L.lastAuthPolicyVersion).slice(0,16)}...`);
  if (!valid.ok || !mutateSeen) throw new Error('VALID did not succeed / mutate / state not visible');

  // REPLAY
  plog('Stage 3 REPLAY: identical scope');
  const replay = await attemptCall(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH1]);
  plog(`replay ok=${replay.ok} ${replay.error ?? ''}`);
  evidence.replay = replay;

  // STALE POLICY
  plog('Stage 4 STALE POLICY: old policyVersion');
  const CH2 = b32('challenge-2');
  const stale = await attemptCall(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, OLD_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH2]);
  plog(`stale ok=${stale.ok} ${stale.error ?? ''}`);
  evidence.stalePolicy = stale;

  // REVOKED
  plog('Stage 5 REVOKED: revoke commitment, confirm in ledger, then fresh-challenge authorize');
  const beforeRevoke = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString(), revokedCommitmentsSize: L.revokedCommitments.size().toString() };
  const revokeResult = await attemptCall(providers, makeCc(zero32), 'revokeCommitment', [commitment]);
  plog(`revokeCommitment ok=${revokeResult.ok} txId=${revokeResult.txId ?? ''} ${revokeResult.error ?? ''}`);
  evidence.revokeCommitment = { ...revokeResult, ledgerBefore: beforeRevoke };
  if (!revokeResult.ok) throw new Error('STOP: revokeCommitment prerequisite failed: ' + (revokeResult.error ?? 'unknown'));
  const revokeDeadline = Date.now() + 120_000;
  let revokeConfirmed = false;
  while (Date.now() < revokeDeadline) {
    L = await readLedger(providers, currentAddress);
    if (L.revokedCommitments.member(commitment)) { revokeConfirmed = true; break; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  evidence.revokeCommitment.ledgerAfter = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString(), revokedCommitmentsSize: L.revokedCommitments.size().toString() };
  evidence.revokeCommitment.confirmedInLedger = revokeConfirmed;
  plog(`revoke confirmedInLedger=${revokeConfirmed}`);
  if (!revokeConfirmed) throw new Error('STOP: revokeCommitment not confirmed in ledger state');

  const CH3 = b32('challenge-3');
  const beforeRevokedAuth = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString() };
  const revoked = await attemptCall(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH3]);
  plog(`revoked-auth ok=${revoked.ok} ${revoked.error ?? ''}`);
  evidence.revoked = { ...revoked, ledgerBefore: beforeRevokedAuth };
  L = await readLedger(providers, currentAddress);
  evidence.revoked.ledgerAfter = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString() };
  evidence.revoked.stateUnchanged = evidence.revoked.ledgerBefore.authCounter === evidence.revoked.ledgerAfter.authCounter && evidence.revoked.ledgerBefore.usedNullifiersSize === evidence.revoked.ledgerAfter.usedNullifiersSize;

  // INACTIVE ISSUER: set issuerActive=false, confirm, then authorize
  plog('Stage 7 INACTIVE ISSUER: set issuerActive=false, confirm in ledger, then authorize');
  const beforeSetInactive = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString(), issuerActive: L.issuerActive };
  const setInactiveResult = await attemptCall(providers, makeCc(zero32), 'setIssuerActive', [false]);
  plog(`setIssuerActive(false) ok=${setInactiveResult.ok} txId=${setInactiveResult.txId ?? ''} ${setInactiveResult.error ?? ''}`);
  evidence.setIssuerInactive = { ...setInactiveResult, ledgerBefore: beforeSetInactive };
  if (!setInactiveResult.ok) throw new Error('STOP: setIssuerActive(false) prerequisite failed: ' + (setInactiveResult.error ?? 'unknown'));
  const inactiveDeadline = Date.now() + 120_000;
  let inactiveConfirmed = false;
  while (Date.now() < inactiveDeadline) {
    L = await readLedger(providers, currentAddress);
    if (L.issuerActive === false) { inactiveConfirmed = true; break; }
    await new Promise((r) => setTimeout(r, 2000));
  }
  plog(`issuerActive=false confirmed in ledger: ${inactiveConfirmed}`);
  evidence.setIssuerInactive.ledgerAfter = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString(), issuerActive: L.issuerActive };
  evidence.inactiveConfirmed = inactiveConfirmed;
  if (!inactiveConfirmed) throw new Error('STOP: issuerActive=false not confirmed in ledger state');
  const beforeInactiveAuth = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString() };
  const inactive = await attemptCall(providers, makeCc(S), 'authorize',
    [commitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, b32('challenge-7')]);
  plog(`inactive-issuer-auth ok=${inactive.ok} ${inactive.error ?? ''}`);
  evidence.inactiveIssuer = { ...inactive, ledgerBefore: beforeInactiveAuth };
  L = await readLedger(providers, currentAddress);
  evidence.inactiveIssuer.ledgerAfter = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString() };
  evidence.inactiveIssuer.stateUnchanged = evidence.inactiveIssuer.ledgerBefore.authCounter === evidence.inactiveIssuer.ledgerAfter.authCounter && evidence.inactiveIssuer.ledgerBefore.usedNullifiersSize === evidence.inactiveIssuer.ledgerAfter.usedNullifiersSize;
  // Restore issuer active (best-effort, but confirm)
  const restore = await attemptCall(providers, makeCc(zero32), 'setIssuerActive', [true]);
  plog(`setIssuerActive(true) restore ok=${restore.ok} ${restore.error ?? ''}`);
  evidence.restoreIssuerActive = restore;
  if (!restore.ok) throw new Error('STOP: restore setIssuerActive(true) failed: ' + (restore.error ?? 'unknown'));

  // FORGED
  plog('Stage 6 FORGED: witness/commitment mismatch');
  const S2 = b32('holder-secret-002');
  const forgedCommitment = authPure.holderCommitment(S2);
  const CH4 = b32('challenge-4');
  const forged = await attemptCall(providers, makeCc(S), 'authorize',
    [forgedCommitment, POLICY_ID, POLICY_V, NETWORK_ID_B, contractIdBytes, ACTION_ID, BENEFICIARY, CH4]);
  plog(`forged ok=${forged.ok} ${forged.error ?? ''}`);
  evidence.forged = forged;

  L = await readLedger(providers, currentAddress);
  evidence.finalLedger = { authCounter: L.authCounter.toString(), usedNullifiersSize: L.usedNullifiers.size().toString() };
  plog(`final ledger: authCounter=${L.authCounter} usedNullifiers=${L.usedNullifiers.size()}`);

  evidence.summary = {
    validAccepted: evidence.valid.ok === true && L.authCounter === 1n,
    replayRejected: evidence.replay.ok === false && /replay/i.test(evidence.replay.error ?? ''),
    stalePolicyRejected: evidence.stalePolicy.ok === false && /policy version/i.test(evidence.stalePolicy.error ?? ''),
    revokedRejected: evidence.revoked.ok === false && /revoked/i.test(evidence.revoked.error ?? ''),
    inactiveConfirmed: evidence.inactiveConfirmed,
    inactiveIssuerRejected: evidence.inactiveIssuer.ok === false && /issuer inactive/i.test(evidence.inactiveIssuer.error ?? ''),
    forgedRejected: evidence.forged.ok === false && /holder secret/i.test(evidence.forged.error ?? ''),
  };
  appendFileSync(resolve('authorization-evidence.json'), JSON.stringify(evidence, null, 2));
  plog('=== SUMMARY ===');
  plog(JSON.stringify(evidence.summary, null, 2));
  plog('evidence written to authorization-evidence.json');
  walletProvider.disconnect?.();
  process.exit(0);
}

main().catch((e) => { plog('FATAL: ' + (e?.message ?? e)); process.exit(1); });

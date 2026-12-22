/**
 * VeriShield V2 — Phase 0.2 Task 2: Real cryptographic proof gate experiment.
 *
 * Isolated experimental circuit (packages/contracts/src/experimental-proof.compact)
 * deployed fresh to the local v8 devnet, then exercised with the REAL Midnight
 * proof server (not the simulator):
 *
 *   POSITIVE  : real ZK proof + node acceptance + protected ledger mutation
 *   NEG1      : valid membership but threshold too high  -> rejected
 *   NEG2      : forged commitment (witness mismatch)     -> rejected
 *   SIM       : simulator executes logic true but is NOT a submittable proof
 *
 * Local devnet + genesis-mint wallet + synthetic credentials only. No public nets.
 */
import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';

// testkit-js is nested under deploy-tools (not hoisted to root).
import {
  initializeMidnightProviders,
  MidnightWalletProvider,
  FluentWalletBuilder,
  DEFAULT_DUST_OPTIONS,
  createDefaultTestLogger,
} from './packages/deploy-tools/node_modules/@midnight-ntwrk/testkit-js/dist/index.mjs';
import {
  deployContract,
  createUnprovenCallTx,
  getPublicStates,
} from '@midnight-ntwrk/midnight-js-contracts';
import { CompiledContract } from '@midnight-ntwrk/compact-js';
import { ZswapSecretKeys, DustSecretKey } from '@midnight-ntwrk/ledger-v8';
import { signingKeyFromBip340 } from '@midnight-ntwrk/compact-runtime';
import { setNetworkId } from '@midnight-ntwrk/midnight-js-network-id';
import {
  Contract as ExpContract,
  pureCircuits as expPure,
  ledger as expLedger,
} from './packages/contracts/managed/experimental-proof/contract/index.js';

const ZK_CONFIG_PATH = resolve('packages/contracts/managed/experimental-proof');
const GENESIS_SEED = '0000000000000000000000000000000000000000000000000000000000000002';
const NETWORK_ID = 'undeployed';
const TARGET = {
  label: 'local-v8',
  networkId: NETWORK_ID,
  nodeUrl: 'http://localhost:9944',
  nodeWsUrl: 'ws://localhost:9944',
  indexerUrl: 'http://localhost:8089/api/v4/graphql',
  indexerWsUrl: 'ws://localhost:8089/api/v4/graphql/ws',
  proofServerUrl: 'http://localhost:6300',
};

const evidence: any = { target: TARGET, steps: {} };
const log = (msg: string) => console.log(msg);
const stamp = () => new Date().toISOString();

function makeCc(secret: bigint) {
  let cc = CompiledContract.make('experimental-proof', ExpContract);
  cc = CompiledContract.withWitnesses(cc, {
    experimentSecret: () => [{}, secret],
  });
  cc = CompiledContract.withCompiledFileAssets(cc, ZK_CONFIG_PATH);
  return cc;
}

const hex32 = (b: Uint8Array) => Buffer.from(b).toString('hex');

async function waitForDust(wallet: any, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  let dust = 0n;
  const sub = wallet.state().subscribe((s: any) => {
    try { dust = s.dust.balance(new Date()); } catch { /* not ready */ }
  });
  try {
    while (dust <= 0n) {
      if (Date.now() >= deadline) throw new Error('wallet dust not available');
      await new Promise((r) => setTimeout(r, 1500));
    }
  } finally { sub.unsubscribe(); }
}

async function readLedger(providers: any, address: string) {
  const pub = await getPublicStates(providers.publicDataProvider, address as any);
  // contractState.data is the ChargedState the generated ledger() helper reads.
  const cs: any = pub.contractState;
  const data = cs?.data ?? cs;
  try { return expLedger(data); } catch { return cs; }
}

async function main() {
  setNetworkId(NETWORK_ID);
  const logger = createDefaultTestLogger();

  log(`[${stamp()}] Stage 0: connect deploy wallet (genesis mint seed, local devnet)`);
  const builder = FluentWalletBuilder.forEnvironment({
    walletNetworkId: NETWORK_ID,
    networkId: NETWORK_ID,
    indexer: TARGET.indexerUrl,
    indexerWS: TARGET.indexerWsUrl,
    node: TARGET.nodeUrl,
    nodeWS: TARGET.nodeWsUrl,
    proofServer: TARGET.proofServerUrl,
    faucet: TARGET.nodeUrl,
  });
  const built = await builder.withSeed(GENESIS_SEED).withDustOptions({ ...DEFAULT_DUST_OPTIONS }).buildWithoutStarting();
  const walletProvider = await MidnightWalletProvider.withWallet(
    logger,
    { walletNetworkId: NETWORK_ID, networkId: NETWORK_ID, indexer: TARGET.indexerUrl, indexerWS: TARGET.indexerWsUrl, node: TARGET.nodeUrl, nodeWS: TARGET.nodeWsUrl, proofServer: TARGET.proofServerUrl, faucet: TARGET.nodeUrl },
    built.wallet,
    ZswapSecretKeys.fromSeed(built.seeds.shielded),
    DustSecretKey.fromSeed(built.seeds.dust),
    built.keystore,
  );
  await walletProvider.start(false);
  const walletAddress = await walletProvider.unshieldedKeystore.getBech32Address().asString();
  await waitForDust(walletProvider.wallet);
  log(`[${stamp()}]   wallet: ${walletAddress} (dust funded)`);
  evidence.walletAddress = walletAddress;

  const seedBytes = new Uint8Array(GENESIS_SEED.match(/../g)!.map((b) => parseInt(b, 16)));
  const signingKey = signingKeyFromBip340(seedBytes);

  log(`[${stamp()}] Stage 1: initialize providers (zkConfigPath=${ZK_CONFIG_PATH})`);
  const providers = initializeMidnightProviders(walletProvider, {
    walletNetworkId: NETWORK_ID, networkId: NETWORK_ID, indexer: TARGET.indexerUrl, indexerWS: TARGET.indexerWsUrl, node: TARGET.nodeUrl, nodeWS: TARGET.nodeWsUrl, proofServer: TARGET.proofServerUrl, faucet: TARGET.nodeUrl,
  } as any, { privateStateStoreName: 'exp-proof', zkConfigPath: ZK_CONFIG_PATH });

  log(`[${stamp()}] Stage 2: deploy experimental contract (real proof via proof server)`);
  const deployCc = makeCc(0n);
  const deployed: any = await deployContract(providers as any, { compiledContract: deployCc as any, args: [], signingKey } as any);
  // Address lives in the finalized deploy tx data (nested); resolve robustly.
  const contractAddress: string =
    deployed?.contractAddress ??
    deployed?.deployTxData?.contractAddress ??
    deployed?.deployTxData?.public?.contractAddress ??
    deployed?.deployTxData?.private?.contractAddress ??
    '';
  if (!contractAddress) {
    console.log('DEPLOYED KEYS:', Object.keys(deployed));
    console.log('DEPLOY TX DATA KEYS:', deployed?.deployTxData && Object.keys(deployed.deployTxData));
    throw new Error('deployContract did not expose a contractAddress');
  }
  log(`[${stamp()}]   contractAddress: ${contractAddress}`);
  evidence.contractAddress = contractAddress;

  // Initial ledger state
  const before = await readLedger(providers, contractAddress);
  log(`[${stamp()}]   ledger BEFORE: counter=${before?.experimentCounter} nonce=${hex32(before?.lastExperimentNonce ?? new Uint8Array(32))} commitment=${hex32(before?.lastExperimentCommitment ?? new Uint8Array(32))}`);
  evidence.ledgerBefore = { counter: before?.experimentCounter, nonce: hex32(before?.lastExperimentNonce ?? new Uint8Array(32)), commitment: hex32(before?.lastExperimentCommitment ?? new Uint8Array(32)) };

  // ---------------- POSITIVE: real proof + acceptance + mutation ----------------
  log(`[${stamp()}] Stage 3 POSITIVE: real proof, submit, verify mutation`);
  const SECRET = 123456789n;
  const THRESHOLD = 1000n;
  const nonce = new Uint8Array(32);
  nonce[0] = 0xdead & 0xff; nonce[1] = 0xbeef & 0xff; nonce[31] = 0x01;
  const commitment = expPure.expCommitment(SECRET); // Uint8Array (Bytes32)

  const unproven = await createUnprovenCallTx(providers as any, {
    compiledContract: makeCc(SECRET) as any,
    circuitId: 'proveAndRecord',
    contractAddress: contractAddress as any,
    args: [commitment, THRESHOLD, nonce] as any,
  } as any);

  const t0 = performance.now();
  const proven = await providers.proofProvider.proveTx(unproven.private.unprovenTx);
  const proveMs = performance.now() - t0;
  log(`[${stamp()}]   proving time: ${proveMs.toFixed(1)} ms (real ZK via proof server ${TARGET.proofServerUrl})`);
  const balanced = await providers.walletProvider.balanceTx(proven);
  const txId = await providers.midnightProvider.submitTx(balanced);
  log(`[${stamp()}]   submitted txId: ${txId}`);
  evidence.positive = { secret: SECRET.toString(), threshold: THRESHOLD.toString(), nonce: hex32(nonce), commitment: hex32(commitment), proveMs: Number(proveMs.toFixed(1)), txId };

  // Wait for inclusion + state change
  let after: any;
  const deadline = Date.now() + 120_000;
  do {
    await new Promise((r) => setTimeout(r, 2000));
    after = await readLedger(providers, contractAddress);
    if (BigInt(after?.experimentCounter ?? 0) > BigInt(before?.experimentCounter ?? 0)) break;
  } while (Date.now() < deadline);
  log(`[${stamp()}]   ledger AFTER: counter=${after?.experimentCounter} nonce=${hex32(after?.lastExperimentNonce ?? new Uint8Array(32))} commitment=${hex32(after?.lastExperimentCommitment ?? new Uint8Array(32))}`);
  evidence.ledgerAfter = { counter: after?.experimentCounter, nonce: hex32(after?.lastExperimentNonce ?? new Uint8Array(32)), commitment: hex32(after?.lastExperimentCommitment ?? new Uint8Array(32)) };
  evidence.positive.stateMutated = BigInt(after?.experimentCounter ?? 0) > BigInt(before?.experimentCounter ?? 0);
  evidence.positive.noncePersisted = hex32(after?.lastExperimentNonce ?? new Uint8Array(32)) === hex32(nonce);
  evidence.positive.commitmentPersisted = hex32(after?.lastExperimentCommitment ?? new Uint8Array(32)) === hex32(commitment);
  if (!evidence.positive.stateMutated) throw new Error('POSITIVE: ledger state did not mutate after tx submission');

  // ---------------- NEG1: valid membership, threshold too high -> rejected ----------------
  log(`[${stamp()}] Stage 4 NEG1: threshold too high (ineligible) -> expect rejection`);
  const tooHigh = SECRET + 100000n;
  try {
    const u1 = await createUnprovenCallTx(providers as any, {
      compiledContract: makeCc(SECRET) as any,
      circuitId: 'proveAndRecord',
      contractAddress: contractAddress as any,
      args: [commitment, tooHigh, nonce] as any,
    } as any);
    await providers.proofProvider.proveTx(u1.private.unprovenTx);
    evidence.neg1 = { result: 'UNEXPECTEDLY_ACCEPTED_PROOF' };
    log(`[${stamp()}]   WARNING: proof generated for ineligible threshold (unexpected)`);
  } catch (e: any) {
    evidence.neg1 = { result: 'REJECTED', stage: 'prove', error: String(e?.message ?? e).slice(0, 400) };
    log(`[${stamp()}]   REJECTED at proving: ${String(e?.message ?? e).slice(0, 200)}`);
  }

  // ---------------- NEG2: forged commitment (witness mismatch) -> rejected ----------------
  log(`[${stamp()}] Stage 5 NEG2: forged commitment (witness mismatch) -> expect rejection`);
  const SECRET2 = 987654321n;
  const forgedCommitment = expPure.expCommitment(SECRET2); // for a different secret
  try {
    const u2 = await createUnprovenCallTx(providers as any, {
      compiledContract: makeCc(SECRET) as any, // witness = SECRET, but public commitment = for SECRET2
      circuitId: 'proveAndRecord',
      contractAddress: contractAddress as any,
      args: [forgedCommitment, 0n, nonce] as any,
    } as any);
    await providers.proofProvider.proveTx(u2.private.unprovenTx);
    evidence.neg2 = { result: 'UNEXPECTEDLY_ACCEPTED_PROOF' };
    log(`[${stamp()}]   WARNING: proof generated for forged commitment (unexpected)`);
  } catch (e: any) {
    evidence.neg2 = { result: 'REJECTED', stage: 'prove', error: String(e?.message ?? e).slice(0, 400) };
    log(`[${stamp()}]   REJECTED at proving: ${String(e?.message ?? e).slice(0, 200)}`);
  }

  // ---------------- SIM: simulator executes logic true but is NOT a real proof ----------------
  log(`[${stamp()}] Stage 6 SIM: simulator executes logic but produces no zk proof`);
  const { createConstructorContext, createCircuitContext } = await import('@midnight-ntwrk/compact-runtime');
  const simContract = new ExpContract({ experimentSecret: () => [{}, SECRET] } as any);
  const priv: any = {};
  const coinPub = '00'.repeat(32);
  const init: any = simContract.initialState(createConstructorContext(priv, coinPub));
  const simState = init.currentContractState.data;
  const simCtx = createCircuitContext(contractAddress as any, coinPub, simState, priv, undefined, undefined, Date.now());
  const simRes = simContract.circuits.proveAndRecord(simCtx, commitment, THRESHOLD, nonce);
  const simOk = (simRes as any).result;
  log(`[${stamp()}]   simulator result: ${simOk} (logic OK) — but NO zk proof produced; simulator is in-process, not a transaction proof`);
  evidence.simulator = { result: simOk, hasProof: !!(simRes as any).proof, note: 'simulator evaluates circuit in-process; produces no submittable zk proof' };

  // ---------------- summary ----------------
  evidence.summary = {
    positiveRealProofAccepted: evidence.positive.stateMutated,
    neg1Rejected: evidence.neg1.result === 'REJECTED',
    neg2Rejected: evidence.neg2.result === 'REJECTED',
    simulatorNotProof: evidence.simulator.hasProof === false,
  };
  writeFileSync(resolve('real-proof-evidence.json'), JSON.stringify(evidence, null, 2));
  log(`[${stamp()}] === SUMMARY ===`);
  log(JSON.stringify(evidence.summary, null, 2));
  log(`[${stamp()}] evidence written to real-proof-evidence.json`);

  walletProvider.disconnect?.();
  process.exit(0);
}

main().catch((e) => { console.error('FATAL:', e?.message ?? e); process.exit(1); });

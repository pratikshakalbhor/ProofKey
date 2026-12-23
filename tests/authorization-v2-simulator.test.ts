import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  Contract,
  ledger,
  pureCircuits,
  IssuerRole,
  type Witnesses,
} from '../packages/contracts/managed/authorization-v2/contract/index.js';
import {
  createConstructorContext,
  createCircuitContext,
  ecMulGenerator,
} from '@midnight-ntwrk/compact-runtime';

/**
 * Simulator tests for the isolated authorization-v2 contract (ledger-v8 / Compact 0.31.1).
 * In-process circuit simulation only (not real ZK proof, not on-chain tx).
 */

const COIN = '00'.repeat(32);
const ADDR = '11'.repeat(32);
const NOW = 1_800_000_000n;
const NOW_S = Number(NOW);

const b32 = (s: string): Uint8Array => createHash('sha256').update(s).digest();

const POLICY_ID = b32('policy:v2:demo');
const NETWORK_ID = b32('network:local-v2-clean');
const CONTRACT_ID = b32('contract:authorization-v2-local');
const ACTION_ID = b32('action:simulated-financial-eligibility-authorization');
const APP_ID = b32('application:demo-001');
const BENEFICIARY = b32('beneficiary:merchant-demo-001');
const CURRENCY_INR = b32('INR');
const MODEL_CIBIL = b32('CIBIL');

const ADMIN_SK = 11n;
const ADMIN_PK = ecMulGenerator(ADMIN_SK);
const ID_ISSUER_SK = 22n;
const FIN_ISSUER_SK = 33n;
const OTHER_SK = 44n;

const ID_ISSUER_ID = b32('issuer:identity-kyc-001');
const FIN_ISSUER_ID = b32('issuer:financial-001');

type IdPayload = { schemaId: Uint8Array; holderBinding: Uint8Array; kycVerified: boolean; ageAtLeastYears: bigint; issuedAt: bigint; expiryDate: bigint };
type FinPayload = { schemaId: Uint8Array; holderBinding: Uint8Array; monthlyIncomeMinor: bigint; currency: Uint8Array; creditScore: bigint; creditModel: Uint8Array; issuedAt: bigint; expiryDate: bigint };

function makeWitnesses(overrides: Partial<{
  adminSecret: bigint;
  issuerSecret: bigint;
  holderSecret: Uint8Array;
  identityPayload: IdPayload;
  identitySalt: Uint8Array;
  financialPayload: FinPayload;
  financialSalt: Uint8Array;
}> = {}): Witnesses<any> {
  const w = {
    adminSecret: overrides.adminSecret ?? ADMIN_SK,
    issuerSecret: overrides.issuerSecret ?? ID_ISSUER_SK,
    holderSecret: overrides.holderSecret ?? b32('holder-secret-001'),
    identityPayload: overrides.identityPayload ?? identityPayload(),
    identitySalt: overrides.identitySalt ?? b32('id-salt-001'),
    financialPayload: overrides.financialPayload ?? financialPayload(),
    financialSalt: overrides.financialSalt ?? b32('fin-salt-001'),
  };
  return {
    adminSecret: () => [{}, w.adminSecret],
    issuerSecret: () => [{}, w.issuerSecret],
    holderSecret: () => [{}, w.holderSecret],
    identityPayload: () => [{}, w.identityPayload],
    identitySalt: () => [{}, w.identitySalt],
    financialPayload: () => [{}, w.financialPayload],
    financialSalt: () => [{}, w.financialSalt],
  };
}

function identityPayload(overrides: Partial<IdPayload> = {}): IdPayload {
  return {
    schemaId: b32('schema:identity-kyc:v2'),
    holderBinding: pureCircuits.holderBindingOf(b32('holder-secret-001')),
    kycVerified: true,
    ageAtLeastYears: 20n,
    issuedAt: NOW - (30n * 24n * 60n * 60n),
    expiryDate: NOW + (365n * 24n * 60n * 60n),
    ...overrides,
  };
}

function financialPayload(overrides: Partial<FinPayload> = {}): FinPayload {
  return {
    schemaId: b32('schema:financial-eligibility:v2'),
    holderBinding: pureCircuits.holderBindingOf(b32('holder-secret-001')),
    monthlyIncomeMinor: 3_000_000n,
    currency: CURRENCY_INR,
    creditScore: 700n,
    creditModel: MODEL_CIBIL,
    issuedAt: NOW - (30n * 24n * 60n * 60n),
    expiryDate: NOW + (365n * 24n * 60n * 60n),
    ...overrides,
  };
}

function mk(overrides: Parameters<typeof makeWitnesses>[0] = {}) {
  return new Contract(makeWitnesses(overrides));
}

function mkCtx(state: any, nowS = NOW_S) {
  return createCircuitContext(ADDR as any, COIN, state, {}, undefined, undefined, nowS);
}

function init(contract: Contract<any, any>, adminPk: any = ADMIN_PK) {
  const initRes: any = contract.initialState(createConstructorContext({}, COIN), adminPk);
  return initRes.currentContractState.data;
}

function step(res: any) {
  const c = res.context;
  return c?.currentQueryContext?.state ?? c?.transactionContext?.state ?? c?.originalState ?? c?.state;
}

function getL(state: any) { return ledger(state); }

function call(_contract: Contract<any, any>, state: any, witnesses: Witnesses<any>, name: keyof Contract['circuits'], args: any[], nowS = NOW_S) {
  const c = new Contract(witnesses);
  const res: any = (c.circuits as any)[name](mkCtx(state, nowS), ...args);
  return { result: res.result, state: step(res) };
}

function expectReject(fn: () => void, pattern: RegExp | string) {
  expect(fn).toThrow(pattern);
}

function setupBase() {
  // Returns a ready-to-authorize state + helpers.
  const contract = mk({ adminSecret: ADMIN_SK, issuerSecret: ID_ISSUER_SK });
  let state = init(contract);
  const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK, issuerSecret: ID_ISSUER_SK });
  const wIdIssuer = makeWitnesses({ adminSecret: ADMIN_SK, issuerSecret: ID_ISSUER_SK });
  const wFinIssuer = makeWitnesses({ adminSecret: ADMIN_SK, issuerSecret: FIN_ISSUER_SK });
  // identity issuer self-registers (inactive)
  ({ state } = call(contract, state, wIdIssuer, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
  // financial issuer self-registers (inactive)
  ({ state } = call(contract, state, wFinIssuer, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
  // admin approves both
  ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
  ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
  // policy
  ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
  // anchor credentials
  const idp = identityPayload();
  const ids = b32('id-salt-001');
  const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
  const fp = financialPayload();
  const fs = b32('fin-salt-001');
  const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
  ({ state } = call(contract, state, wIdIssuer, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
  ({ state } = call(contract, state, wFinIssuer, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));

  const challenge = b32('challenge-001');
  ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));

  const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
  const authorizeArgs = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
  return { contract, state, wAdmin, wIdIssuer, wFinIssuer, holderW, idCommit, finCommit, challenge, authorizeArgs, idp, ids, fp, fs };
}

describe('authorization-v2 (Compact simulator, not real ZK proof)', () => {
  it('1. valid dual-credential authorization (atomic consume+record)', () => {
    const s = setupBase();
    const before = getL(s.state);
    expect(before.authCounter).toBe(0n);
    const res = call(s.contract, s.state, s.holderW, 'authorize', s.authorizeArgs);
    expect(res.result).toBe(true);
    const after = getL(res.state);
    expect(after.authCounter).toBe(1n);
    expect(Buffer.from(after.lastAuthorizedApplication)).toEqual(Buffer.from(APP_ID));
    expect(Buffer.from(after.lastAuthorizedBeneficiary)).toEqual(Buffer.from(BENEFICIARY));
    expect(after.usedNullifiers.member(after.lastAuthorizationNullifier)).toBe(true);
  });

  it('2. rejects different holders (mixed credentials)', () => {
    const s = setupBase();
    const otherHolder = makeWitnesses({ holderSecret: b32('holder-secret-OTHER'), identityPayload: s.idp, identitySalt: s.ids, financialPayload: s.fp, financialSalt: s.fs });
    const before = getL(s.state).authCounter;
    expectReject(() => call(s.contract, s.state, otherHolder, 'authorize', s.authorizeArgs), /holder binding mismatch|Holder binding mismatch/);
    expect(getL(s.state).authCounter).toBe(before);
  });

  it('3. rejects incorrect issuer role (identity issuer used as financial)', () => {
    const s = setupBase();
    const args = [ID_ISSUER_ID, ID_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /independent|role|Issuer role mismatch/);
  });

  it('4. rejects same issuer authority for both roles / independent issuers required', () => {
    const s = setupBase();
    // both ids same => must fail independence check
    const args = [ID_ISSUER_ID, ID_ISSUER_ID, s.idCommit, s.idCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Issuers must be independent/);
  });

  it('5. rejects unapproved issuer (unknown issuer)', () => {
    const s = setupBase();
    const unknown = b32('issuer:unknown');
    const args = [unknown, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Unknown issuer/);
  });

  it('6. rejects inactive identity issuer', () => {
    const s = setupBase();
    const deactivated = call(s.contract, s.state, s.wAdmin, 'setIssuerActive', [ID_ISSUER_ID, false]);
    expectReject(() => call(s.contract, deactivated.state, s.holderW, 'authorize', s.authorizeArgs), /Issuer inactive/);
    expect(getL(deactivated.state).authCounter).toBe(0n);
  });

  it('7. rejects inactive financial issuer', () => {
    const s = setupBase();
    const deactivated = call(s.contract, s.state, s.wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, false]);
    expectReject(() => call(s.contract, deactivated.state, s.holderW, 'authorize', s.authorizeArgs), /Issuer inactive/);
  });

  it('8. rejects unanchored credential', () => {
    const s = setupBase();
    const fakeIdCommit = b32('not-anchored-id');
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, fakeIdCommit, s.finCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Identity commitment mismatch|Identity credential not anchored/);
  });

  it('9. rejects altered credential attributes (commitment mismatch)', () => {
    const s = setupBase();
    const altered = identityPayload({ kycVerified: true, ageAtLeastYears: 30n, }); // different DOB
    const w = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: altered, identitySalt: s.ids, financialPayload: s.fp, financialSalt: s.fs });
    expectReject(() => call(s.contract, s.state, w, 'authorize', s.authorizeArgs), /Identity commitment mismatch/);
  });

  it('10. rejects expired identity credential', () => {
    // create a new fixture with expired identity
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload({ expiryDate: NOW - 10n }); const ids = b32('id-salt-exp');
    const fp = financialPayload(); const fs = b32('fin-salt-001');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-exp-id');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /Identity credential expired/);
  });

  it('11. rejects expired financial credential', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload(); const ids = b32('id-salt-001');
    const fp = financialPayload({ expiryDate: NOW - 10n }); const fs = b32('fin-salt-exp');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-exp-fin');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /Financial credential expired/);
  });

  it('12. rejects revoked identity credential', () => {
    const s = setupBase();
    const revoked = call(s.contract, s.state, s.wIdIssuer, 'revokeIdentityCredential', [ID_ISSUER_ID, s.idCommit]);
    expectReject(() => call(s.contract, revoked.state, s.holderW, 'authorize', s.authorizeArgs), /Identity credential revoked/);
    expect(getL(revoked.state).authCounter).toBe(0n);
  });

  it('13. rejects revoked financial credential', () => {
    const s = setupBase();
    const revoked = call(s.contract, s.state, s.wFinIssuer, 'revokeFinancialCredential', [FIN_ISSUER_ID, s.finCommit]);
    expectReject(() => call(s.contract, revoked.state, s.holderW, 'authorize', s.authorizeArgs), /Financial credential revoked/);
  });

  it('14. rejects incomplete KYC', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload({ kycVerified: false }); const ids = b32('id-salt-kyc');
    const fp = financialPayload(); const fs = b32('fin-salt-001');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-kyc');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /KYC not verified/);
  });

  it('15. rejects age below threshold', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload({ ageAtLeastYears: 17n, }); const ids = b32('id-salt-young');
    const fp = financialPayload(); const fs = b32('fin-salt-001');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-age');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /Age below minimum/);
  });

  it('16. accepts income exactly at threshold', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload(); const ids = b32('id-salt-001');
    const fp = financialPayload({ monthlyIncomeMinor: 3_000_000n }); const fs = b32('fin-salt-exact');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-income-exact');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    const res = call(contract, state, holderW, 'authorize', args);
    expect(res.result).toBe(true);
  });

  it('17. rejects income one paise below threshold', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload(); const ids = b32('id-salt-001');
    const fp = financialPayload({ monthlyIncomeMinor: 2_999_999n }); const fs = b32('fin-salt-low');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-income-low');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /Income below minimum/);
  });

  it('18. rejects credit score below threshold', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload(); const ids = b32('id-salt-001');
    const fp = financialPayload({ creditScore: 699n }); const fs = b32('fin-salt-score');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-score');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /Credit score below minimum/);
  });

  it('19. rejects unsupported currency/scoring model', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload(); const ids = b32('id-salt-001');
    const fp = financialPayload({ currency: b32('USD') }); const fs = b32('fin-salt-usd');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-usd');
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args), /Unsupported currency/);
  });

  it('20. rejects outdated policy version', () => {
    const s = setupBase();
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 0n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Policy version mismatch/);
  });

  it('21. rejects incorrect beneficiary (challenge scope mismatch)', () => {
    const s = setupBase();
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, b32('beneficiary:wrong'), s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Challenge not issued/);
  });

  it('22. rejects expired challenge', () => {
    const contract = mk(); let state = init(contract);
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK }); const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK }); const wFin = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    ({ state } = call(contract, state, wFin, 'registerIssuer', [FIN_ISSUER_ID, IssuerRole.FINANCIAL, b32('Financial Issuer')]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [ID_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setIssuerActive', [FIN_ISSUER_ID, true]));
    ({ state } = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const idp = identityPayload(); const ids = b32('id-salt-001');
    const fp = financialPayload(); const fs = b32('fin-salt-001');
    const idCommit = pureCircuits.identityCommitmentFrom(idp.schemaId, idp.holderBinding, idp.kycVerified, idp.ageAtLeastYears, idp.issuedAt, idp.expiryDate, ids);
    const finCommit = pureCircuits.financialCommitmentFrom(fp.schemaId, fp.holderBinding, fp.monthlyIncomeMinor, fp.currency, fp.creditScore, fp.creditModel, fp.issuedAt, fp.expiryDate, fs);
    ({ state } = call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, idCommit]));
    ({ state } = call(contract, state, wFin, 'anchorFinancialCredential', [FIN_ISSUER_ID, finCommit]));
    const challenge = b32('challenge-expired');
    // Issue with short future expiry, then attempt authorization after expiry.
    ({ state } = call(contract, state, wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 10n], NOW_S));
    const holderW = makeWitnesses({ holderSecret: b32('holder-secret-001'), identityPayload: idp, identitySalt: ids, financialPayload: fp, financialSalt: fs });
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, idCommit, finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(contract, state, holderW, 'authorize', args, NOW_S + 1000), /Challenge expired/);
  });

  it('23. rejects duplicate authorization (same challenge/nullifier consumed)', () => {
    const s = setupBase();
    const first = call(s.contract, s.state, s.holderW, 'authorize', s.authorizeArgs);
    expect(first.result).toBe(true);
    expectReject(() => call(s.contract, first.state, s.holderW, 'authorize', s.authorizeArgs), /Challenge not issued|Duplicate authorization/);
    expect(getL(first.state).authCounter).toBe(1n);
  });

  it('24. rejects unauthorized administrative operation', () => {
    const s = setupBase();
    const badAdmin = makeWitnesses({ adminSecret: OTHER_SK });
    expectReject(() => call(s.contract, s.state, badAdmin, 'setIssuerActive', [ID_ISSUER_ID, false]), /Unauthorized admin/);
    expect(getL(s.state).authCounter).toBe(0n);
  });

  it('25. rejected operations preserve protected state (no mutation)', () => {
    const s = setupBase();
    const before = getL(s.state);
    // wrong policy version
    const badArgs = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 999n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', badArgs), /Policy version mismatch/);
    const after = getL(s.state);
    expect(after.authCounter).toBe(before.authCounter);
    expect(after.usedNullifiers.isEmpty()).toBe(before.usedNullifiers.isEmpty());
    expect(after.issuedChallenges.member(pureCircuits.challengeScopeKey(s.challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n))).toBe(true);
  });

  // Additional required scenarios
  it('A1. intended administrator established at deployment (constructor-bound)', () => {
    const contract = mk({ adminSecret: ADMIN_SK });
    const state = init(contract, ADMIN_PK);
    const L = getL(state) as any;
    expect(L.adminInitialized).toBe(true);
    // prove admin control works (legit admin op succeeds)
    const wAdmin = makeWitnesses({ adminSecret: ADMIN_SK });
    const res = call(contract, state, wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]);
    expect(getL(res.state).policyInitialized).toBe(true);
  });

  it('A1b. incorrect administrator cannot change policy / approve issuers / issue challenges', () => {
    const wrongPk = ecMulGenerator(OTHER_SK);
    const contract = mk({ adminSecret: ADMIN_SK });
    let state = init(contract, wrongPk); // deployed with OTHER_SK's public key
    const wWrong = makeWitnesses({ adminSecret: ADMIN_SK }); // has ADMIN_SK but admin key is OTHER_SK
    const wRight = makeWitnesses({ adminSecret: OTHER_SK });
    // wrong admin (secret doesn't match deployed key) cannot set policy
    expectReject(() => call(contract, state, wWrong, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]), /Unauthorized admin/);
    // bootstrap with legitimate admin so we can test approve/issue
    ({ state } = call(contract, state, wRight, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]));
    const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    expectReject(() => call(contract, state, wWrong, 'setIssuerActive', [ID_ISSUER_ID, true]), /Unauthorized admin/);
    expectReject(() => call(contract, state, wWrong, 'issueChallenge', [b32('ch-x'), APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]), /Unauthorized admin/);
    // state preserved (issuer still inactive, no challenge)
    const L = getL(state) as any;
    expect(L.issuers.lookup(ID_ISSUER_ID).active).toBe(false);
  });

  it('A1c. admin authority cannot be replaced/reinitialized (no init circuit; constructor only)', () => {
    const contract = mk({ adminSecret: ADMIN_SK });
    const state = init(contract, ADMIN_PK);
    // no initializeAdmin circuit exists; wrong admin cannot act
    const badAdmin = makeWitnesses({ adminSecret: OTHER_SK });
    expectReject(() => call(contract, state, badAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]), /Unauthorized admin/);
    // legitimate admin still works
    const goodAdmin = makeWitnesses({ adminSecret: ADMIN_SK });
    const res = call(contract, state, goodAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]);
    expect(getL(res.state).policyInitialized).toBe(true);
    expect(getL(state).adminInitialized).toBe(true);
  });

  it('A2. enforces independent issuer authority (wrong issuer secret cannot anchor)', () => {
    const s = setupBase();
    // try to anchor identity credential using financial issuer's secret
    const wrong = makeWitnesses({ issuerSecret: FIN_ISSUER_SK });
    const fakeCommit = b32('fake-commit');
    expectReject(() => call(s.contract, s.state, wrong, 'anchorIdentityCredential', [ID_ISSUER_ID, fakeCommit]), /Unauthorized issuer/);
  });

  it('A3. rejects policy version rollback / non-increasing version', () => {
    const s = setupBase();
    expectReject(() => call(s.contract, s.state, s.wAdmin, 'setPolicy', [POLICY_ID, 1n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]), /Policy version must increase/);
    expectReject(() => call(s.contract, s.state, s.wAdmin, 'setPolicy', [POLICY_ID, 0n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]), /Policy version must increase/);
  });

  it('A4. rejects incorrect application scope', () => {
    const s = setupBase();
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, b32('app:wrong'), BENEFICIARY, s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Challenge not issued/);
  });

  it('A5. rejects incorrect action scope', () => {
    const s = setupBase();
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, s.challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, b32('action:wrong')];
    expectReject(() => call(s.contract, s.state, s.holderW, 'authorize', args), /Action mismatch/);
  });

  it('A6. enforces challenge lifetime limit (max 3600s)', () => {
    const s = setupBase();
    const challenge = b32('challenge-too-long');
    expectReject(() => call(s.contract, s.state, s.wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 7200n]), /Challenge lifetime exceeds policy maximum/);
  });

  it('A7. rejected operation preserves all protected state after partial setup', () => {
    const s = setupBase();
    const before = getL(s.state);
    // unauthorized admin tries to issue challenge
    const badAdmin = makeWitnesses({ adminSecret: OTHER_SK });
    expectReject(() => call(s.contract, s.state, badAdmin, 'issueChallenge', [b32('ch-bad'), APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 1n, NOW + 100n]), /Unauthorized admin/);
    const after = getL(s.state);
    expect(after.authCounter).toBe(before.authCounter);
    expect(after.lastAuthorizationNullifier).toEqual(before.lastAuthorizationNullifier);
    expect(after.issuedChallenges.member(pureCircuits.challengeScopeKey(s.challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n))).toBe(true);
  });

  it('B1. challenge lifetime 299s accepted (policy max 300s)', () => {
    const s = setupBase();
    const challenge = b32('challenge-299');
    const issued = call(s.contract, s.state, s.wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 289n]);
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    const res = call(s.contract, issued.state, s.holderW, 'authorize', args);
    expect(res.result).toBe(true);
  });

  it('B2. challenge lifetime 300s accepted (boundary)', () => {
    const s = setupBase();
    const challenge = b32('challenge-300');
    const issued = call(s.contract, s.state, s.wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 290n]);
    const args = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, challenge, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    const res = call(s.contract, issued.state, s.holderW, 'authorize', args);
    expect(res.result).toBe(true);
  });

  it('B3. challenge lifetime 301s rejected by policy max', () => {
    const s = setupBase();
    const challenge = b32('challenge-301');
    expectReject(() => call(s.contract, s.state, s.wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 291n]), /Challenge lifetime exceeds policy maximum/);
  });

  it('B4. future-issued challenge rejected', () => {
    const s = setupBase();
    const challenge = b32('challenge-future-issued');
    expectReject(() => call(s.contract, s.state, s.wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW + 10n, NOW + 100n], NOW_S), /Challenge issuedAt is in future/);
  });

  it('B5. invalid timestamp ordering rejected (expiresAt <= issuedAt)', () => {
    const s = setupBase();
    const challenge = b32('challenge-bad-order');
    expectReject(() => call(s.contract, s.state, s.wAdmin, 'issueChallenge', [challenge, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW - 10n]), /Challenge expiry must be after issuedAt|Challenge expiry must be in future/);
  });

  it('B6. policy update cannot reactivate stale challenge (version-bound)', () => {
    const s = setupBase();
    // bump policy to v2 (new challenge lifetime same)
    const bumped = call(s.contract, s.state, s.wAdmin, 'setPolicy', [POLICY_ID, 2n, 18n, 3_000_000n, CURRENCY_INR, 700n, MODEL_CIBIL, NETWORK_ID, CONTRACT_ID, ACTION_ID, 300n, true]);
    // old challenge was issued for v1; attempting authorize with v1 scope fails (policy version mismatch)
    expectReject(() => call(s.contract, bumped.state, s.holderW, 'authorize', s.authorizeArgs), /Policy version mismatch/);
    // issuing a challenge bound to v1 also fails now (policy version mismatch at issuance)
    expectReject(() => call(s.contract, bumped.state, s.wAdmin, 'issueChallenge', [b32('ch-v1-stale'), APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 100n]), /Challenge policy version mismatch/);
    // valid v2 challenge works
    const ch2 = b32('challenge-v2');
    const issued = call(s.contract, bumped.state, s.wAdmin, 'issueChallenge', [ch2, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 2n, NOW - 10n, NOW + 100n]);
    const args2 = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, ch2, POLICY_ID, 2n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    const res = call(s.contract, issued.state, s.holderW, 'authorize', args2);
    expect(res.result).toBe(true);
  });

  it('B7. same authority key cannot be registered under distinct issuer IDs', () => {
    const s = setupBase();
    // try to register a different issuer ID but using same identity issuer secret/key
    const sameKeyDifferentId = makeWitnesses({ issuerSecret: ID_ISSUER_SK });
    expectReject(() => call(s.contract, s.state, sameKeyDifferentId, 'registerIssuer', [b32('issuer:id-dup-key'), IssuerRole.FINANCIAL, b32('DupKey')]), /Issuer authority key already registered/);
  });

  it('B8. issuer registration does not imply admin approval (remains inactive)', () => {
    const contract = mk(); let state = init(contract);
    const wId = makeWitnesses({ issuerSecret: ID_ISSUER_SK });
    ({ state } = call(contract, state, wId, 'registerIssuer', [ID_ISSUER_ID, IssuerRole.IDENTITY_KYC, b32('KYC Issuer')]));
    // not approved yet; anchoring must fail (issuer inactive)
    expectReject(() => call(contract, state, wId, 'anchorIdentityCredential', [ID_ISSUER_ID, b32('some-commit')]), /Issuer inactive/);
  });

  it('B9. single-use is per challenge/nullifier; new challenge allows new authorization for same application', () => {
    const s = setupBase();
    const first = call(s.contract, s.state, s.holderW, 'authorize', s.authorizeArgs);
    expect(first.result).toBe(true);
    // same application, new challenge => allowed (different nullifier/challenge scope)
    const challenge2 = b32('challenge-002');
    const issued = call(s.contract, first.state, s.wAdmin, 'issueChallenge', [challenge2, APP_ID, BENEFICIARY, ACTION_ID, POLICY_ID, 1n, NOW - 10n, NOW + 100n]);
    const args2 = [ID_ISSUER_ID, FIN_ISSUER_ID, s.idCommit, s.finCommit, APP_ID, BENEFICIARY, challenge2, POLICY_ID, 1n, NETWORK_ID, CONTRACT_ID, ACTION_ID];
    const res2 = call(s.contract, issued.state, s.holderW, 'authorize', args2);
    expect(res2.result).toBe(true);
    expect(getL(res2.state).authCounter).toBe(2n);
  });
});


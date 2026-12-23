import { describe, expect, it } from 'vitest';

import {
  SYNTHETIC_DEMO_POLICY,
  assertPublicStatementHasNoPrivateFields,
  deserializeEligibilityPolicy,
  deserializeFinancialCredentialPrivate,
  deserializeIdentityCredentialPrivate,
  evaluateStructuralEligibility,
  serializeDeterministic,
  toFinancialPublicRef,
  toIdentityPublicRef,
  validateChallenge,
  validateFinancialCredential,
  validateHolderBundle,
  validateIdentityCredential,
  type AuthorizationChallenge,
  type FinancialCredentialPrivate,
  type IdentityCredentialPrivate,
} from '@verishield/shared';

const NOW = '2026-06-01T00:00:00Z';
const HEX = (ch: string) => ch.repeat(64);

const identity: IdentityCredentialPrivate = {
  kind: 'identity_kyc',
  credentialId: 'cred-id-001',
  schemaVersion: 'v2',
  issuerId: 'issuer-kyc-demo-001',
  issuerRole: 'identity_kyc',
  holderBinding: HEX('a'),
  kycStatus: 'VERIFIED',
  dateOfBirth: '2000-01-01T00:00:00Z',
  ageAtLeast: 18,
  issuedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2027-01-01T00:00:00Z',
  salt: HEX('1'),
  commitment: HEX('b'),
};

const financial: FinancialCredentialPrivate = {
  kind: 'financial',
  credentialId: 'cred-fin-001',
  schemaVersion: 'v2',
  issuerId: 'issuer-fin-demo-001',
  issuerRole: 'financial',
  holderBinding: HEX('a'),
  monthlyIncomeMinor: 3_000_000n, // INR 30,000.00 (paise)
  currency: 'INR',
  creditScore: 700,
  creditScoringModel: 'CIBIL',
  issuedAt: '2026-01-01T00:00:00Z',
  expiresAt: '2027-01-01T00:00:00Z',
  salt: HEX('2'),
  commitment: HEX('c'),
};

const challenge: AuthorizationChallenge = {
  challengeId: 'chal-001',
  applicationId: 'app-001',
  beneficiary: 'merchant-demo-001',
  networkId: SYNTHETIC_DEMO_POLICY.networkId,
  contractId: SYNTHETIC_DEMO_POLICY.contractId,
  policyId: SYNTHETIC_DEMO_POLICY.policyId,
  policyVersion: SYNTHETIC_DEMO_POLICY.policyVersion,
  actionId: SYNTHETIC_DEMO_POLICY.actionId,
  issuedAt: '2026-06-01T00:00:00Z',
  expiresAt: '2026-06-01T00:05:00Z',
  consumptionStatus: 'issued',
};

describe('v2 authorization data models (Phase 1B.2)', () => {
  it('accepts a valid identity+financial bundle (independent issuers, same holder)', () => {
    const res = validateHolderBundle({ schemaVersion: 'v2', identity, financial }, NOW);
    expect(res.ok).toBe(true);
  });

  it('rejects mismatched holder bindings', () => {
    const res = validateHolderBundle({ schemaVersion: 'v2', identity, financial: { ...financial, holderBinding: HEX('f') } }, NOW);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => i.code === 'holder_binding_mismatch')).toBe(true);
  });

  it('rejects identical issuer identities (issuers must be independent)', () => {
    const res = validateHolderBundle({
      schemaVersion: 'v2',
      identity,
      financial: { ...financial, issuerId: identity.issuerId },
    }, NOW);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => i.code === 'issuer_not_independent')).toBe(true);
  });

  it('rejects invalid issuer role/type combination', () => {
    const res = validateIdentityCredential({ ...identity, issuerRole: 'financial' }, NOW);
    expect(res.ok).toBe(false);
  });

  it('enforces income exact boundary and rejects one minor unit below', () => {
    const exact = evaluateStructuralEligibility({
      bundle: { schemaVersion: 'v2', identity, financial: { ...financial, monthlyIncomeMinor: 3_000_000n } },
      policy: { ...SYNTHETIC_DEMO_POLICY, status: 'active', activeAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
      challenge,
      nowIso: NOW,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(exact.ok).toBe(true);

    const below = evaluateStructuralEligibility({
      bundle: { schemaVersion: 'v2', identity, financial: { ...financial, monthlyIncomeMinor: 2_999_999n } },
      policy: { ...SYNTHETIC_DEMO_POLICY, status: 'active', activeAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
      challenge,
      nowIso: NOW,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(below.ok).toBe(false);
    if (!below.ok) expect(below.issues.some((i) => i.code === 'income_below_minimum')).toBe(true);
  });

  it('enforces age and credit-score boundaries', () => {
    const ageFail = evaluateStructuralEligibility({
      bundle: { schemaVersion: 'v2', identity: { ...identity, ageAtLeast: 17 }, financial },
      policy: { ...SYNTHETIC_DEMO_POLICY, status: 'active', activeAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
      challenge,
      nowIso: NOW,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(ageFail.ok).toBe(false);
    if (!ageFail.ok) expect(ageFail.issues.some((i) => i.code === 'age_below_minimum')).toBe(true);

    const creditFail = evaluateStructuralEligibility({
      bundle: { schemaVersion: 'v2', identity, financial: { ...financial, creditScore: 699 } },
      policy: { ...SYNTHETIC_DEMO_POLICY, status: 'active', activeAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
      challenge,
      nowIso: NOW,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(creditFail.ok).toBe(false);
    if (!creditFail.ok) expect(creditFail.issues.some((i) => i.code === 'credit_score_below_minimum')).toBe(true);
  });

  it('rejects expired credentials', () => {
    const idExpired = validateIdentityCredential({ ...identity, expiresAt: '2026-05-01T00:00:00Z' }, NOW);
    expect(idExpired.ok).toBe(false);
    if (!idExpired.ok) expect(idExpired.issues.some((i) => i.code === 'expired_credential')).toBe(true);

    const finExpired = validateFinancialCredential({ ...financial, expiresAt: '2026-05-01T00:00:00Z' }, NOW);
    expect(finExpired.ok).toBe(false);
    if (!finExpired.ok) expect(finExpired.issues.some((i) => i.code === 'expired_credential')).toBe(true);
  });

  it('rejects invalid policy version/scope and stale policy', () => {
    const stale = evaluateStructuralEligibility({
      bundle: { schemaVersion: 'v2', identity, financial },
      policy: { ...SYNTHETIC_DEMO_POLICY, status: 'inactive' },
      challenge,
      nowIso: NOW,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.issues.some((i) => i.code === 'stale_policy')).toBe(true);

    const wrongVersion = validateChallenge({ ...challenge, policyVersion: 2 }, NOW, {
      policyId: SYNTHETIC_DEMO_POLICY.policyId,
      policyVersion: SYNTHETIC_DEMO_POLICY.policyVersion,
      networkId: SYNTHETIC_DEMO_POLICY.networkId,
      contractId: SYNTHETIC_DEMO_POLICY.contractId,
      actionId: SYNTHETIC_DEMO_POLICY.actionId,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(wrongVersion.ok).toBe(false);
    if (!wrongVersion.ok) expect(wrongVersion.issues.some((i) => i.code === 'invalid_challenge_scope')).toBe(true);
  });

  it('rejects invalid/expired/consumed challenge context', () => {
    const ctx = {
      policyId: SYNTHETIC_DEMO_POLICY.policyId,
      policyVersion: SYNTHETIC_DEMO_POLICY.policyVersion,
      networkId: SYNTHETIC_DEMO_POLICY.networkId,
      contractId: SYNTHETIC_DEMO_POLICY.contractId,
      actionId: SYNTHETIC_DEMO_POLICY.actionId,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    };

    const expired = validateChallenge({ ...challenge, expiresAt: '2026-05-31T23:59:59Z' }, NOW, ctx);
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.issues.some((i) => i.code === 'expired_challenge')).toBe(true);

    const consumed = validateChallenge({ ...challenge, consumptionStatus: 'consumed' }, NOW, ctx);
    expect(consumed.ok).toBe(false);
    if (!consumed.ok) expect(consumed.issues.some((i) => i.code === 'consumed_challenge')).toBe(true);

    const wrongBeneficiary = validateChallenge({ ...challenge, beneficiary: 'other' }, NOW, ctx);
    expect(wrongBeneficiary.ok).toBe(false);
    if (!wrongBeneficiary.ok) expect(wrongBeneficiary.issues.some((i) => i.code === 'invalid_challenge_scope')).toBe(true);
  });

  it('keeps public refs/statements free of private fields and supports BigInt round trips', () => {
    const idRef = toIdentityPublicRef(identity);
    const finRef = toFinancialPublicRef(financial);
    expect((idRef as Record<string, unknown>).dateOfBirth).toBeUndefined();
    expect((idRef as Record<string, unknown>).salt).toBeUndefined();
    expect((finRef as Record<string, unknown>).monthlyIncomeMinor).toBeUndefined();
    expect((finRef as Record<string, unknown>).creditScore).toBeUndefined();
    expect((finRef as Record<string, unknown>).salt).toBeUndefined();

    const stmt = evaluateStructuralEligibility({
      bundle: { schemaVersion: 'v2', identity, financial },
      policy: { ...SYNTHETIC_DEMO_POLICY, status: 'active', activeAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
      challenge,
      nowIso: NOW,
      applicationId: 'app-001',
      beneficiary: 'merchant-demo-001',
    });
    expect(stmt.ok).toBe(true);
    if (stmt.ok) assertPublicStatementHasNoPrivateFields(stmt.value.statement);

    const finJson = serializeDeterministic(financial);
    expect(finJson).toContain('"monthlyIncomeMinor":"3000000"');
    const round = deserializeFinancialCredentialPrivate(finJson);
    expect(round.monthlyIncomeMinor).toBe(3_000_000n);

    const policyJson = serializeDeterministic({ ...SYNTHETIC_DEMO_POLICY, status: 'active' });
    const policyRound = deserializeEligibilityPolicy(policyJson);
    expect(policyRound.minMonthlyIncomeMinor).toBe(3_000_000n);

    const idJson = serializeDeterministic(identity);
    const idRound = deserializeIdentityCredentialPrivate(idJson);
    expect(idRound.credentialId).toBe(identity.credentialId);
  });
});

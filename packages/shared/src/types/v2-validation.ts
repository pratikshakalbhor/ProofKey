import { z } from 'zod';
import {
  AuthorizationChallengeSchema,
  AuthorizationResultSchema,
  EligibilityPolicySchema,
  FinancialCredentialPrivateSchema,
  FinancialCredentialPublicRefSchema,
  IdentityCredentialPrivateSchema,
  IdentityCredentialPublicRefSchema,
  MultiCredentialHolderBundleSchema,
  PublicAuthorizationStatementSchema,
  SYNTHETIC_DEMO_POLICY,
  isKycVerified,
  type AuthorizationChallenge,
  type EligibilityPolicy,
  type FinancialCredentialPrivate,
  type FinancialCredentialPublicRef,
  type IdentityCredentialPrivate,
  type IdentityCredentialPublicRef,
  type MultiCredentialHolderBundle,
  type PublicAuthorizationStatement,
} from './v2-authorization.js';

export type ValidationIssue = { path: string; message: string; code: string };
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; issues: ValidationIssue[] };

function ok<T>(value: T): ValidationResult<T> { return { ok: true, value }; }
function fail<T = never>(issues: ValidationIssue[]): ValidationResult<T> { return { ok: false, issues }; }
function issue(path: string, code: string, message: string): ValidationIssue { return { path, code, message }; }

function zodIssues(error: { issues: Array<{ path: PropertyKey[]; message: string; code: string }> }): ValidationIssue[] {
  return error.issues.map((i) => ({
    path: i.path.map(String).join('.') || '(root)',
    code: i.code,
    message: i.message,
  }));
}

export function parseIdentityCredentialPrivate(input: unknown): ValidationResult<IdentityCredentialPrivate> {
  const parsed = IdentityCredentialPrivateSchema.safeParse(input);
  if (!parsed.success) return fail(zodIssues(parsed.error));
  return ok(parsed.data);
}

export function parseFinancialCredentialPrivate(input: unknown): ValidationResult<FinancialCredentialPrivate> {
  const parsed = FinancialCredentialPrivateSchema.safeParse(input);
  if (!parsed.success) return fail(zodIssues(parsed.error));
  return ok(parsed.data);
}

export function toIdentityPublicRef(input: IdentityCredentialPrivate): IdentityCredentialPublicRef {
  const ref = {
    kind: input.kind,
    credentialId: input.credentialId,
    schemaVersion: input.schemaVersion,
    issuerId: input.issuerId,
    issuerRole: input.issuerRole,
    holderBinding: input.holderBinding,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    commitment: input.commitment,
  } as const;
  // Parse to guarantee no private fields leak by construction.
  return IdentityCredentialPublicRefSchema.parse(ref);
}

export function toFinancialPublicRef(input: FinancialCredentialPrivate): FinancialCredentialPublicRef {
  const ref = {
    kind: input.kind,
    credentialId: input.credentialId,
    schemaVersion: input.schemaVersion,
    issuerId: input.issuerId,
    issuerRole: input.issuerRole,
    holderBinding: input.holderBinding,
    issuedAt: input.issuedAt,
    expiresAt: input.expiresAt,
    commitment: input.commitment,
  } as const;
  return FinancialCredentialPublicRefSchema.parse(ref);
}

export function validateIdentityCredential(
  input: unknown,
  nowIso: string,
): ValidationResult<IdentityCredentialPrivate> {
  const parsed = parseIdentityCredentialPrivate(input);
  if (!parsed.ok) return parsed;
  const c = parsed.value;
  const issues: ValidationIssue[] = [];
  const issuedAt = Date.parse(c.issuedAt);
  const expiresAt = Date.parse(c.expiresAt);
  const now = Date.parse(nowIso);
  if (Number.isNaN(issuedAt) || Number.isNaN(expiresAt) || Number.isNaN(now)) {
    issues.push(issue('timestamps', 'invalid_timestamp', 'Invalid ISO timestamp'));
  } else {
    if (expiresAt <= issuedAt) issues.push(issue('expiresAt', 'invalid_timestamp_order', 'expiresAt must be after issuedAt'));
    if (expiresAt <= now) issues.push(issue('expiresAt', 'expired_credential', 'Identity credential is expired'));
    if (issuedAt > now) issues.push(issue('issuedAt', 'invalid_timestamp_order', 'issuedAt cannot be in the future'));
  }
  return issues.length ? fail(issues) : ok(c);
}

export function validateFinancialCredential(
  input: unknown,
  nowIso: string,
): ValidationResult<FinancialCredentialPrivate> {
  const parsed = parseFinancialCredentialPrivate(input);
  if (!parsed.ok) return parsed;
  const c = parsed.value;
  const issues: ValidationIssue[] = [];
  const issuedAt = Date.parse(c.issuedAt);
  const expiresAt = Date.parse(c.expiresAt);
  const now = Date.parse(nowIso);
  if (Number.isNaN(issuedAt) || Number.isNaN(expiresAt) || Number.isNaN(now)) {
    issues.push(issue('timestamps', 'invalid_timestamp', 'Invalid ISO timestamp'));
  } else {
    if (expiresAt <= issuedAt) issues.push(issue('expiresAt', 'invalid_timestamp_order', 'expiresAt must be after issuedAt'));
    if (expiresAt <= now) issues.push(issue('expiresAt', 'expired_credential', 'Financial credential is expired'));
    if (issuedAt > now) issues.push(issue('issuedAt', 'invalid_timestamp_order', 'issuedAt cannot be in the future'));
  }
  if (c.monthlyIncomeMinor < 0n) issues.push(issue('monthlyIncomeMinor', 'negative_income', 'Income must be non-negative integer minor units'));
  if (!Number.isInteger(c.creditScore) || c.creditScore < 0 || c.creditScore > 1000) {
    issues.push(issue('creditScore', 'invalid_credit_score', 'Credit score must be an integer in range 0..1000'));
  }
  return issues.length ? fail(issues) : ok(c);
}

export function validateHolderBundle(
  input: unknown,
  nowIso: string,
): ValidationResult<MultiCredentialHolderBundle> {
  const parsed = MultiCredentialHolderBundleSchema.safeParse(input);
  if (!parsed.success) return fail(zodIssues(parsed.error));
  const b = parsed.data;
  const issues: ValidationIssue[] = [];
  const id = validateIdentityCredential(b.identity, nowIso);
  if (!id.ok) issues.push(...id.issues.map((i) => ({ ...i, path: `identity.${i.path}` })));
  const fin = validateFinancialCredential(b.financial, nowIso);
  if (!fin.ok) issues.push(...fin.issues.map((i) => ({ ...i, path: `financial.${i.path}` })));
  if (b.identity.holderBinding !== b.financial.holderBinding) {
    issues.push(issue('holderBinding', 'holder_binding_mismatch', 'Identity and financial credentials must have the same holder binding'));
  }
  if (b.identity.issuerId === b.financial.issuerId) {
    issues.push(issue('issuerId', 'issuer_not_independent', 'Identity and financial issuers must be independent'));
  }
  return issues.length ? fail(issues) : ok(b);
}

export function validateEligibilityPolicy(input: unknown, nowIso: string): ValidationResult<EligibilityPolicy> {
  const parsed = EligibilityPolicySchema.safeParse(input);
  if (!parsed.success) return fail(zodIssues(parsed.error));
  const p = parsed.data;
  const issues: ValidationIssue[] = [];
  const activeAt = Date.parse(p.activeAt);
  const expiresAt = Date.parse(p.expiresAt);
  const now = Date.parse(nowIso);
  if ([activeAt, expiresAt, now].some(Number.isNaN)) issues.push(issue('timestamps', 'invalid_timestamp', 'Invalid ISO timestamp'));
  else {
    if (expiresAt <= activeAt) issues.push(issue('expiresAt', 'invalid_timestamp_order', 'Policy expiresAt must be after activeAt'));
    if (p.status === 'active' && now < activeAt) issues.push(issue('activeAt', 'policy_not_active', 'Policy is not active yet'));
    if (now >= expiresAt || p.status !== 'active') issues.push(issue('status', 'stale_policy', 'Policy is expired or inactive'));
  }
  if (p.approvedIdentityIssuerId === p.approvedFinancialIssuerId) {
    issues.push(issue('approvedFinancialIssuerId', 'issuer_not_independent', 'Approved identity and financial issuers must differ'));
  }
  if (p.minMonthlyIncomeMinor < 0n) issues.push(issue('minMonthlyIncomeMinor', 'negative_income', 'Minimum income must be non-negative'));
  if (!Number.isInteger(p.minCreditScore) || p.minCreditScore < 0 || p.minCreditScore > 1000) {
    issues.push(issue('minCreditScore', 'invalid_credit_score', 'Invalid minimum credit score'));
  }
  if (p.maxChallengeLifetimeSeconds <= 0 || p.maxChallengeLifetimeSeconds > 3600) {
    issues.push(issue('maxChallengeLifetimeSeconds', 'invalid_challenge_lifetime', 'Challenge lifetime must be 1..3600 seconds'));
  }
  return issues.length ? fail(issues) : ok(p);
}

export function validateChallenge(
  input: unknown,
  nowIso: string,
  context: Pick<EligibilityPolicy, 'policyId' | 'policyVersion' | 'networkId' | 'contractId' | 'actionId'> & { applicationId: string; beneficiary: string },
): ValidationResult<AuthorizationChallenge> {
  const parsed = AuthorizationChallengeSchema.safeParse(input);
  if (!parsed.success) return fail(zodIssues(parsed.error));
  const c = parsed.data;
  const issues: ValidationIssue[] = [];
  const issuedAt = Date.parse(c.issuedAt);
  const expiresAt = Date.parse(c.expiresAt);
  const now = Date.parse(nowIso);
  if ([issuedAt, expiresAt, now].some(Number.isNaN)) issues.push(issue('timestamps', 'invalid_timestamp', 'Invalid ISO timestamp'));
  else {
    if (expiresAt <= issuedAt) issues.push(issue('expiresAt', 'invalid_timestamp_order', 'Challenge expiresAt must be after issuedAt'));
    if (now >= expiresAt) issues.push(issue('expiresAt', 'expired_challenge', 'Challenge is expired'));
    if (issuedAt > now + 60_000) issues.push(issue('issuedAt', 'invalid_timestamp_order', 'Challenge issuedAt is in the future'));
  }
  if (c.consumptionStatus === 'consumed') issues.push(issue('consumptionStatus', 'consumed_challenge', 'Challenge already consumed'));
  if (c.consumptionStatus === 'revoked' || c.consumptionStatus === 'expired') issues.push(issue('consumptionStatus', 'invalid_challenge_status', `Challenge status is ${c.consumptionStatus}`));
  if (c.policyId !== context.policyId) issues.push(issue('policyId', 'invalid_challenge_scope', 'Challenge policyId mismatch'));
  if (c.policyVersion !== context.policyVersion) issues.push(issue('policyVersion', 'invalid_challenge_scope', 'Challenge policyVersion mismatch'));
  if (c.networkId !== context.networkId) issues.push(issue('networkId', 'invalid_challenge_scope', 'Challenge networkId mismatch'));
  if (c.contractId !== context.contractId) issues.push(issue('contractId', 'invalid_challenge_scope', 'Challenge contractId mismatch'));
  if (c.actionId !== context.actionId) issues.push(issue('actionId', 'invalid_challenge_scope', 'Challenge actionId mismatch'));
  if (c.applicationId !== context.applicationId) issues.push(issue('applicationId', 'invalid_challenge_scope', 'Challenge applicationId mismatch'));
  if (c.beneficiary !== context.beneficiary) issues.push(issue('beneficiary', 'invalid_challenge_scope', 'Challenge beneficiary mismatch'));
  return issues.length ? fail(issues) : ok(c);
}

export function evaluateStructuralEligibility(args: {
  bundle: unknown;
  policy: unknown;
  challenge: unknown;
  nowIso: string;
  applicationId: string;
  beneficiary: string;
}): ValidationResult<{ bundle: MultiCredentialHolderBundle; policy: EligibilityPolicy; challenge: AuthorizationChallenge; statement: PublicAuthorizationStatement }> {
  const issues: ValidationIssue[] = [];
  const policy = validateEligibilityPolicy(args.policy, args.nowIso);
  if (!policy.ok) issues.push(...policy.issues.map((i) => ({ ...i, path: `policy.${i.path}` })));
  const bundle = validateHolderBundle(args.bundle, args.nowIso);
  if (!bundle.ok) issues.push(...bundle.issues.map((i) => ({ ...i, path: `bundle.${i.path}` })));
  if (!policy.ok || !bundle.ok) return fail(issues);

  const p = policy.value;
  const b = bundle.value;
  if (b.identity.issuerId !== p.approvedIdentityIssuerId) issues.push(issue('bundle.identity.issuerId', 'unapproved_identity_issuer', 'Identity issuer is not approved by policy'));
  if (b.financial.issuerId !== p.approvedFinancialIssuerId) issues.push(issue('bundle.financial.issuerId', 'unapproved_financial_issuer', 'Financial issuer is not approved by policy'));
  if (p.requireKycVerified && !isKycVerified(b.identity.kycStatus)) issues.push(issue('bundle.identity.kycStatus', 'kyc_not_verified', 'KYC verification is required'));
  if (b.identity.ageAtLeast < p.minAge) issues.push(issue('bundle.identity.ageAtLeast', 'age_below_minimum', 'Holder does not meet minimum age'));
  if (b.financial.currency !== p.currency) issues.push(issue('bundle.financial.currency', 'unsupported_currency', 'Currency is not supported by policy'));
  if (!p.acceptedCreditScoringModels.includes(b.financial.creditScoringModel)) issues.push(issue('bundle.financial.creditScoringModel', 'unsupported_scoring_model', 'Credit scoring model is not accepted by policy'));
  if (b.financial.monthlyIncomeMinor < p.minMonthlyIncomeMinor) issues.push(issue('bundle.financial.monthlyIncomeMinor', 'income_below_minimum', 'Monthly income is below policy threshold'));
  if (b.financial.creditScore < p.minCreditScore) issues.push(issue('bundle.financial.creditScore', 'credit_score_below_minimum', 'Credit score is below policy threshold'));

  const challenge = validateChallenge(args.challenge, args.nowIso, {
    policyId: p.policyId,
    policyVersion: p.policyVersion,
    networkId: p.networkId,
    contractId: p.contractId,
    actionId: p.actionId,
    applicationId: args.applicationId,
    beneficiary: args.beneficiary,
  });
  if (!challenge.ok) {
    issues.push(...challenge.issues.map((i) => ({ ...i, path: `challenge.${i.path}` })));
    return fail(issues);
  }
  if (issues.length) return fail(issues);

  const statement = PublicAuthorizationStatementSchema.parse({
    schemaVersion: 'v2',
    policyId: p.policyId,
    policyVersion: p.policyVersion,
    actionId: p.actionId,
    applicationId: args.applicationId,
    beneficiary: args.beneficiary,
    networkId: p.networkId,
    contractId: p.contractId,
    challengeId: challenge.value.challengeId,
    identityCredential: toIdentityPublicRef(b.identity),
    financialCredential: toFinancialPublicRef(b.financial),
  });

  return ok({ bundle: b, policy: p, challenge: challenge.value, statement });
}

export function buildAuthorizationResult(args: {
  bundle: unknown;
  policy: unknown;
  challenge: unknown;
  nowIso: string;
  applicationId: string;
  beneficiary: string;
}):
  | { ok: true; result: z.infer<typeof AuthorizationResultSchema> }
  | { ok: false; issues: ValidationIssue[] } {
  const evaluated = evaluateStructuralEligibility(args);
  if (evaluated.ok) {
    return {
      ok: true,
      result: AuthorizationResultSchema.parse({
        schemaVersion: 'v2',
        accepted: true,
        statement: evaluated.value.statement,
        checkedAt: args.nowIso,
        reasonCodes: ['STRUCTURALLY_ELIGIBLE'],
      }),
    };
  }
  return { ok: false, issues: evaluated.issues };
}

export function assertPublicStatementHasNoPrivateFields(value: unknown): void {
  const forbidden = new Set(['salt', 'dateOfBirth', 'monthlyIncomeMinor', 'creditScore', 'kycStatus', 'holderSecret', 'secret']);
  const visit = (v: unknown, path: string): void => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((x, i) => visit(x, `${path}[${i}]`)); return; }
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (forbidden.has(k)) throw new Error(`Private field leaked in public object at ${path}.${k}`);
      visit(val, `${path}.${k}`);
    }
  };
  visit(value, '(root)');
}

// ---------------------------------------------------------------------------
// Deterministic JSON-safe serialization (bigint -> decimal string)
// ---------------------------------------------------------------------------

type JsonSafe = string | number | boolean | null | JsonSafe[] | { [k: string]: JsonSafe };

function toJsonSafe(value: unknown): JsonSafe {
  if (typeof value === 'bigint') return value.toString(10);
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      // allow only safe integers/numbers used by schema (age/score/version are safe ints)
      if (!Number.isFinite(value)) throw new Error('Non-finite number is not allowed');
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (typeof value === 'object') {
    const out: { [k: string]: JsonSafe } = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = toJsonSafe(v);
    return out;
  }
  throw new Error(`Unsupported value type: ${typeof value}`);
}

export function serializeDeterministic(value: unknown): string {
  return JSON.stringify(toJsonSafe(value));
}

export function parseBigIntDecimal(value: unknown, path: string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^-?[0-9]+$/.test(value)) return BigInt(value);
  throw new Error(`Unsafe bigint value at ${path}`);
}

export function deserializeFinancialCredentialPrivate(serialized: string): FinancialCredentialPrivate {
  const raw = JSON.parse(serialized) as Record<string, unknown>;
  const candidate = { ...raw, monthlyIncomeMinor: parseBigIntDecimal(raw.monthlyIncomeMinor, 'monthlyIncomeMinor') };
  return FinancialCredentialPrivateSchema.parse(candidate);
}

export function deserializeIdentityCredentialPrivate(serialized: string): IdentityCredentialPrivate {
  return IdentityCredentialPrivateSchema.parse(JSON.parse(serialized));
}

export function deserializeEligibilityPolicy(serialized: string): EligibilityPolicy {
  const raw = JSON.parse(serialized) as Record<string, unknown>;
  const candidate = { ...raw, minMonthlyIncomeMinor: parseBigIntDecimal(raw.minMonthlyIncomeMinor, 'minMonthlyIncomeMinor') };
  return EligibilityPolicySchema.parse(candidate);
}

export { SYNTHETIC_DEMO_POLICY };
export type { PublicAuthorizationStatement };

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared primitives (V2, additive; does not replace existing v1 types)
// ---------------------------------------------------------------------------

export const V2_SCHEMA_VERSION = 'v2' as const;

export const Hex32Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/i, 'Expected 32-byte hex (64 hex chars)');

export const IsoTimestampSchema = z
  .string()
  .datetime({ offset: true })
  .or(z.string().datetime());

export const UnixSecondsSchema = z.bigint().nonnegative();

export const HolderBindingSchema = Hex32Schema; // 32-byte commitment/reference (not secret)
export const CommitmentSchema = Hex32Schema;

export const CurrencyCodeSchema = z.enum(['INR']);
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const CreditScoringModelSchema = z.enum(['CIBIL', 'EXPERIAN', 'EQUIFAX', 'CRIF']);
export type CreditScoringModel = z.infer<typeof CreditScoringModelSchema>;

export const IssuerRoleSchema = z.enum(['identity_kyc', 'financial']);
export type IssuerRole = z.infer<typeof IssuerRoleSchema>;

export const KycStatusSchema = z.enum(['VERIFIED', 'PENDING', 'FAILED', 'EXPIRED']);
export type KycStatus = z.infer<typeof KycStatusSchema>;

export function isKycVerified(status: KycStatus): boolean {
  return status === 'VERIFIED';
}

// ---------------------------------------------------------------------------
// Private credential payloads (NEVER put in public artifacts/logs/chain)
// ---------------------------------------------------------------------------

export const IdentityCredentialPrivateSchema = z
  .object({
    kind: z.literal('identity_kyc'),
    credentialId: z.string().min(1),
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    issuerId: z.string().min(1),
    issuerRole: z.literal('identity_kyc'),
    holderBinding: HolderBindingSchema,
    kycStatus: KycStatusSchema,
    dateOfBirth: IsoTimestampSchema, // private identity attribute (synthetic in demo)
    ageAtLeast: z.number().int().min(0).max(150),
    issuedAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    salt: Hex32Schema,
    commitment: CommitmentSchema,
  })
  .strict();

export type IdentityCredentialPrivate = z.infer<typeof IdentityCredentialPrivateSchema>;

export const FinancialCredentialPrivateSchema = z
  .object({
    kind: z.literal('financial'),
    credentialId: z.string().min(1),
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    issuerId: z.string().min(1),
    issuerRole: z.literal('financial'),
    holderBinding: HolderBindingSchema,
    monthlyIncomeMinor: z.bigint().nonnegative(), // integer minor units (e.g. paise)
    currency: CurrencyCodeSchema,
    creditScore: z.number().int().min(0).max(1000),
    creditScoringModel: CreditScoringModelSchema,
    issuedAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    salt: Hex32Schema,
    commitment: CommitmentSchema,
  })
  .strict();

export type FinancialCredentialPrivate = z.infer<typeof FinancialCredentialPrivateSchema>;

// ---------------------------------------------------------------------------
// Public credential references (safe to share/log/persist publicly)
// ---------------------------------------------------------------------------

export const IdentityCredentialPublicRefSchema = z
  .object({
    kind: z.literal('identity_kyc'),
    credentialId: z.string().min(1),
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    issuerId: z.string().min(1),
    issuerRole: z.literal('identity_kyc'),
    holderBinding: HolderBindingSchema,
    issuedAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    commitment: CommitmentSchema,
  })
  .strict();

export type IdentityCredentialPublicRef = z.infer<typeof IdentityCredentialPublicRefSchema>;

export const FinancialCredentialPublicRefSchema = z
  .object({
    kind: z.literal('financial'),
    credentialId: z.string().min(1),
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    issuerId: z.string().min(1),
    issuerRole: z.literal('financial'),
    holderBinding: HolderBindingSchema,
    issuedAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    commitment: CommitmentSchema,
  })
  .strict();

export type FinancialCredentialPublicRef = z.infer<typeof FinancialCredentialPublicRefSchema>;

// ---------------------------------------------------------------------------
// Multi-credential holder model (bounded: exactly 1 identity + 1 financial)
// ---------------------------------------------------------------------------

export const MultiCredentialHolderBundleSchema = z
  .object({
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    identity: IdentityCredentialPrivateSchema,
    financial: FinancialCredentialPrivateSchema,
  })
  .strict();

export type MultiCredentialHolderBundle = z.infer<typeof MultiCredentialHolderBundleSchema>;

export const MultiCredentialPublicRefsSchema = z
  .object({
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    identity: IdentityCredentialPublicRefSchema,
    financial: FinancialCredentialPublicRefSchema,
  })
  .strict();

export type MultiCredentialPublicRefs = z.infer<typeof MultiCredentialPublicRefsSchema>;

// ---------------------------------------------------------------------------
// Eligibility policy (trusted config; versioned)
// ---------------------------------------------------------------------------

export const EligibilityPolicySchema = z
  .object({
    policyId: z.string().min(1),
    policyVersion: z.number().int().positive(),
    minAge: z.number().int().min(0).max(150),
    requireKycVerified: z.literal(true),
    minMonthlyIncomeMinor: z.bigint().nonnegative(),
    currency: CurrencyCodeSchema,
    minCreditScore: z.number().int().min(0).max(1000),
    acceptedCreditScoringModels: z.array(CreditScoringModelSchema).min(1),
    approvedIdentityIssuerId: z.string().min(1),
    approvedFinancialIssuerId: z.string().min(1),
    networkId: z.string().min(1),
    contractId: z.string().min(1),
    actionId: z.string().min(1),
    maxChallengeLifetimeSeconds: z.number().int().positive(),
    activeAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    status: z.enum(['active', 'inactive']),
  })
  .strict();

export type EligibilityPolicy = z.infer<typeof EligibilityPolicySchema>;

export const SYNTHETIC_DEMO_POLICY: EligibilityPolicy = {
  policyId: 'policy-v2-demo-eligibility-001',
  policyVersion: 1,
  minAge: 18,
  requireKycVerified: true,
  minMonthlyIncomeMinor: 3_000_000n, // INR 30,000.00 in paise (minor units)
  currency: 'INR',
  minCreditScore: 700,
  acceptedCreditScoringModels: ['CIBIL', 'EXPERIAN', 'EQUIFAX', 'CRIF'],
  approvedIdentityIssuerId: 'issuer-kyc-demo-001',
  approvedFinancialIssuerId: 'issuer-fin-demo-001',
  networkId: 'local-devnet-v2-clean',
  contractId: 'authorization-v2-local',
  actionId: 'simulated-financial-eligibility-authorization',
  maxChallengeLifetimeSeconds: 300,
  activeAt: '2026-01-01T00:00:00Z',
  expiresAt: '2027-01-01T00:00:00Z',
  status: 'active',
};

// ---------------------------------------------------------------------------
// Authorization challenge (server-issued; authoritative state is off-chain)
// ---------------------------------------------------------------------------

export const ChallengeConsumptionStatusSchema = z.enum(['issued', 'consumed', 'expired', 'revoked']);
export type ChallengeConsumptionStatus = z.infer<typeof ChallengeConsumptionStatusSchema>;

export const AuthorizationChallengeSchema = z
  .object({
    challengeId: z.string().min(1),
    applicationId: z.string().min(1),
    beneficiary: z.string().min(1),
    networkId: z.string().min(1),
    contractId: z.string().min(1),
    policyId: z.string().min(1),
    policyVersion: z.number().int().positive(),
    actionId: z.string().min(1),
    issuedAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema,
    consumptionStatus: ChallengeConsumptionStatusSchema,
  })
  .strict();

export type AuthorizationChallenge = z.infer<typeof AuthorizationChallengeSchema>;

// ---------------------------------------------------------------------------
// Public authorization statement / result / protected action record
// ---------------------------------------------------------------------------

export const PublicAuthorizationStatementSchema = z
  .object({
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    policyId: z.string().min(1),
    policyVersion: z.number().int().positive(),
    actionId: z.string().min(1),
    applicationId: z.string().min(1),
    beneficiary: z.string().min(1),
    networkId: z.string().min(1),
    contractId: z.string().min(1),
    challengeId: z.string().min(1),
    identityCredential: IdentityCredentialPublicRefSchema,
    financialCredential: FinancialCredentialPublicRefSchema,
  })
  .strict();

export type PublicAuthorizationStatement = z.infer<typeof PublicAuthorizationStatementSchema>;

export const AuthorizationResultSchema = z
  .object({
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    accepted: z.boolean(),
    statement: PublicAuthorizationStatementSchema,
    checkedAt: IsoTimestampSchema,
    reasonCodes: z.array(z.string().min(1)),
  })
  .strict();

export type AuthorizationResult = z.infer<typeof AuthorizationResultSchema>;

export const ConfirmedProtectedActionRecordSchema = z
  .object({
    schemaVersion: z.literal(V2_SCHEMA_VERSION),
    actionId: z.string().min(1),
    applicationId: z.string().min(1),
    beneficiary: z.string().min(1),
    policyId: z.string().min(1),
    policyVersion: z.number().int().positive(),
    challengeId: z.string().min(1),
    nullifier: Hex32Schema,
    networkId: z.string().min(1),
    contractId: z.string().min(1),
    confirmedAt: IsoTimestampSchema,
    ledgerReference: z.string().min(1).optional(),
  })
  .strict();

export type ConfirmedProtectedActionRecord = z.infer<typeof ConfirmedProtectedActionRecordSchema>;

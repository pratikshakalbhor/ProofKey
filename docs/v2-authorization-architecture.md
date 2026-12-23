# VeriShield V2 Authorization Architecture (Phase 1B.2)

> Status: **design/spec + shared data models (local structural validation only)**. Not production-ready. No on-chain authorization claim is made by TypeScript validation.

## Problem statement and solution

VeriShield currently proves single-credential claims (degree/license/age/not-expired) against the on-chain credential registry (`packages/contracts/src/credential-registry.compact`). The V2 goal is a bounded, privacy-preserving **financial eligibility authorization**: a holder proves they satisfy a policy using **two independent credentials** (identity/KYC + financial eligibility) without revealing raw identity or financial values.

Phase 1B.2 delivers the **shared data models, deterministic serialization, structural validation, and architecture spec** needed for the next contract/proof phase. It does **not** implement the ZK circuit, on-chain authorization, or production issuer flows.

## Actors and trust boundaries

| Actor | Trust boundary | Responsibility |
|---|---|---|
| Holder wallet (browser/local vault) | Untrusted network; trusted local custody of private credentials/secret | Holds private credentials; generates proof later; never discloses raw secret/PII/financial values |
| Identity/KYC issuer | Trusted for identity credential issuance only | Issues KYC/age-eligibility credential; anchors commitment; revokes when required |
| Financial issuer | Trusted for financial credential issuance only | Issues income/credit-threshold credential; anchors commitment; revokes when required |
| Verifier / application backend | Trusted to define beneficiary/action context; not trusted for eligibility truth | Requests authorization, issues challenge, verifies confirmed on-chain result |
| Midnight contract/ledger | Source of truth for on-chain state | Enforces issuer/policy/revocation/nullifier/action rules in future circuit |
| Policy authority | Trusted config publisher | Publishes versioned eligibility policy |

## Credential lifecycle

1. **Issuance (off-chain + anchor):** issuer verifies synthetic subject data, computes commitment over private payload + salt, anchors commitment on-chain under issuer authority.
2. **Delivery:** holder receives serialized credential package out-of-band; stores in wallet-scoped local vault.
3. **Presentation/proof:** holder selects identity + financial credentials, obtains challenge/policy, generates ZK proof (future) binding both credentials to same holder secret and policy scope.
4. **Authorization:** contract verifies proof and atomically records single-use authorization (future).
5. **Revocation/expiry:** issuer revokes commitment or credential expires; future proofs fail.

## Data model tables

### Identity credential (private payload)

| Field | Type | Private/Public | Notes |
|---|---|---|---|
| credentialId | string | private payload identifier | stable id |
| schemaVersion | `"v2"` | public ref + private | model version |
| issuerId | string | public ref | identity/KYC issuer |
| issuerRole | `"identity_kyc"` | public ref | must be identity role |
| holderBinding | hex32 | public ref | commitment/reference, **not** holder secret |
| kycStatus | enum | private | `VERIFIED` required by demo policy |
| dateOfBirth | ISO datetime | private | synthetic only |
| ageAtLeast | int | private | structural eligibility input; real age proof later enforced by circuit |
| issuedAt/expiresAt | ISO datetime | public ref | expiry enforced structurally and later by circuit |
| salt | hex32 | private | never public |
| commitment | hex32 | public ref | anchor/reference |

### Financial credential (private payload)

| Field | Type | Private/Public | Notes |
|---|---|---|---|
| credentialId | string | private payload identifier | stable id |
| schemaVersion | `"v2"` | public ref + private | model version |
| issuerId | string | public ref | financial issuer |
| issuerRole | `"financial"` | public ref | must be financial role |
| holderBinding | hex32 | public ref | same as identity for same holder |
| monthlyIncomeMinor | bigint | private | integer minor units (INR paise), no floats |
| currency | `"INR"` (enum) | private payload / policy-bound | supported currency |
| creditScore | int 0..1000 | private | structural bound; policy/model check |
| creditScoringModel | enum | private payload / policy-bound | CIBIL/EXPERIAN/EQUIFAX/CRIF |
| issuedAt/expiresAt | ISO datetime | public ref | expiry checks |
| salt | hex32 | private | never public |
| commitment | hex32 | public ref | anchor/reference |

### Multi-credential holder bundle
- Exactly 1 identity credential + exactly 1 financial credential.
- Same `holderBinding` required.
- Issuer IDs must differ and roles must be independent.
- **Local validation only proves structural consistency; possession of the holder secret is enforced by future ZK circuit.**

### Eligibility policy (trusted, versioned)

| Field | Value/type |
|---|---|
| policyId/policyVersion | `policy-v2-demo-eligibility-001` / `1` |
| minAge | 18 |
| requireKycVerified | true |
| minMonthlyIncomeMinor | `3000000n` (INR 30,000.00 in paise) |
| currency | INR |
| minCreditScore | 700 |
| acceptedCreditScoringModels | CIBIL/EXPERIAN/EQUIFAX/CRIF |
| approvedIdentityIssuerId | `issuer-kyc-demo-001` |
| approvedFinancialIssuerId | `issuer-fin-demo-001` |
| networkId/contractId/actionId | local-v2 demo context |
| maxChallengeLifetimeSeconds | 300 |
| activeAt/expiresAt/status | versioned validity window |

*Illustrative demo thresholds only; not real lending requirements.*

### Authorization challenge

| Field | Notes |
|---|---|
| challengeId/applicationId/beneficiary | binds request context |
| networkId/contractId/policyId/policyVersion/actionId | scope binding |
| issuedAt/expiresAt | short-lived |
| consumptionStatus | issued/consumed/expired/revoked |

Authoritative challenge issuance, expiration, and atomic consumption must be enforced by server/ledger logic. Client-supplied status/timestamps are not authoritative.

## Public vs private data

**Private (never public/chain/log):** dateOfBirth, kycStatus details beyond proof result, monthlyIncomeMinor, creditScore, salts, holder secret, full private payloads.
**Public/reference:** credential IDs, schema versions, issuer IDs/roles, holderBinding commitment, issued/expiry timestamps, commitments, policy/challenge scope fields, nullifier/tx refs (future).
**Rule:** public serialization uses explicit public-ref/statement types and `assertPublicStatementHasNoPrivateFields()` guard in tests.

## Mermaid architecture diagram

```mermaid
flowchart LR
  subgraph Holders[Holder boundary]
    W[Wallet/Vault\nprivate creds + holder secret]
  end
  subgraph Issuers[Independent issuers]
    KYC[Identity/KYC Issuer]
    FIN[Financial Issuer]
  end
  subgraph App[Verifier/App boundary]
    V[Verifier/API\nchallenge + policy]
  end
  subgraph Chain[Midnight ledger]
    C[Authorization contract (future)\npolicy/issuer/revocation/nullifier state]
  end

  KYC -->|issue identity credential + anchor commitment| W
  FIN -->|issue financial credential + anchor commitment| W
  KYC -->|anchor/revoke commitment| C
  FIN -->|anchor/revoke commitment| C
  V -->|challenge + policy context| W
  W -->|ZK proof (no raw PII/financial/secret)| C
  C -->|confirmed authorization record| V
```

## Authorization sequence diagram

```mermaid
sequenceDiagram
  participant H as Holder Wallet
  participant V as Verifier/API
  participant C as Midnight Contract (future)

  V->>H: challenge(policyId, version, action, beneficiary, expiry)
  H->>H: load identity+financial private credentials
  H->>H: structural validation (local only)
  H->>C: ZK proof + public statement (future)
  C->>C: verify issuers/policy/expiry/revocation/binding/nullifier
  C->>C: atomic nullifier consume + action record
  C-->>V: confirmed authorization (tx/indexer)
  V-->>H: eligibility authorization granted (simulated)
```

## Eligibility policy (synthetic demo)

- Age >= 18
- KYC required = true
- Monthly income >= INR 30,000 (`3_000_000` paise)
- Credit score >= 700
- Currency INR; accepted models CIBIL/EXPERIAN/EQUIFAX/CRIF
- Approved issuers: `issuer-kyc-demo-001` (identity), `issuer-fin-demo-001` (financial)

## Challenge lifecycle

1. **Issue:** server creates challenge bound to application/beneficiary/policy/network/contract/action with short expiry.
2. **Present:** holder includes challenge in proof scope.
3. **Consume atomically:** on confirmed authorization, challenge/nullifier marked consumed; replays rejected.
4. **Expire/revoke:** unused expired/revoked challenges rejected.

## Future circuit enforcement requirements

The future ZK circuit must enforce (not TypeScript): holder-secret possession; same-holder binding across both credentials; credential authenticity/membership against anchored commitments; issuer role/approval; revocation non-membership; expiry (block-time/as-of rule); policy/version/context/beneficiary/action/challenge binding; single-use nullifier; atomic state mutation. TypeScript validation is structural/preflight only.

## Security assumptions

- Trusted issuer key management and issuance processes.
- Policy authority is trusted; policy distribution is authentic.
- Challenge issuance is unpredictable and server-authoritative.
- Ledger/indexer/proof-server used by clients are trusted for availability; on-chain state is source of truth for confirmed actions.
- Holder device protects local vault/secret.

## Privacy limitations

- No formal ZK proof, unlinkability, or anonymity-set claim.
- Public tx metadata (timing, payer, beneficiary/action/policy IDs, nullifier) may be linkable.
- Local structural checks do not prove authenticity.
- Demo uses synthetic data only.

## Ledger-v8 compatibility constraints

- Target/current artifacts: Compact compiler 0.31.1, language 0.23.0, runtime 0.16.0, ledger-v8 (`package.json` pins 8.1.2).
- No in-circuit signature verification assumed on v8 (JubjubSchnorr verify noted as later-era feature in README/contract comments).
- Avoid `disclose(secret)` for raw holder secrets; disclose only non-sensitive public values required by contract.
- Keep circuit bounded (two credentials, simple integer/range/hash/set checks) for v8 proof feasibility.

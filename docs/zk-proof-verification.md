# ZK Proof Verification (Local, Experimental)

## Problem statement
VeriShield's production `credential-registry` contract is deployed on Midnight Preprod (separate evidence in `managed/deploy/preprod.json`). This document covers **isolated local experiments** that validate real Midnight ZK proof execution for an authorization-flow contract on a v8 local devnet. The goal was to prove the flow works with real proofs and to distinguish circuit rejection, transaction submission failure, and infrastructure failure.

## Existing experimental architecture (isolated)
- **Production (not modified):** `packages/contracts/src/credential-registry.compact` (Preprod-deployed registry).
- **Experimental only:**
  - `packages/contracts/src/experimental-proof.compact` - minimal threshold/commitment gate used by `real-proof-experiment.ts`.
  - `packages/contracts/src/authorization-proof.compact` - authorization circuit with issuer/policy/revocation/nullifier checks used by `authorization-*.ts` scripts.
- **Reproducible scripts:** `real-proof-experiment.ts`, `authorization-experiment.ts`, `authorization-verification.ts` (canonical 5-scenario verification).
- **Isolated clean devnet:** `docker-compose-v2-clean.yml` (project `verishield-v2-clean`, localhost-only ports 9944/6300/8090, independent volume/container names; no shared original writable DB/wallet/blockchain storage).

No production contract changes, no dependency upgrades, no cryptographic algorithm modifications.

## Real proof vs simulation
- **Real proof path:** Midnight SDK proof provider + local proof server (`http://localhost:6300`) generates ZK proofs; transactions submitted to local node/indexer and confirmed by ledger state reads.
- **Simulation:** Compact simulator executes circuit logic locally but does not produce a submittable on-chain proof/transaction. `real-proof-experiment.ts` records simulator execution as "simulator / not a real proof".

## Wallet synchronization problem and correction
Observed failures during early local runs:
- Node rejected transactions with `Custom error: 104` (Transcript) and later `Custom error: 170` (InvalidDustSpendProof) during submission.
- These were submission/proving-context failures, not circuit-policy rejections.

Root cause (evidence-based): transactions were built/proved/submitted before full wallet/DUST synchronization.
Fix applied in verification path: use full sync (`MidnightWalletProvider.start(true)` / wait for strict shielded+dust+unshielded sync) before build/prove/submit. After this correction, the clean-devnet authorization verification completed with real proofs and ledger confirmations.

The 104/170 numeric mapping was consistent with observed behavior and user-provided official Midnight docs references; it was not re-downloaded in-session.

## Local Docker reproduction instructions (isolated clean devnet)
Prereqs: Docker Desktop, Node 22+, pnpm/npm deps installed.

```powershell
# From D:\ZK logic\verishield
docker compose -p verishield-v2-clean -f docker-compose-v2-clean.yml up -d
# wait for node/indexer/proof-server healthy, then:
npx tsx real-proof-experiment.ts
npx tsx authorization-verification.ts
```

Notes:
- Uses local undeployed network settings and synthetic credentials only.
- Do not use `docker compose down -v` or delete volumes/wallet data.
- Stop with `docker compose -p verishield-v2-clean -f docker-compose-v2-clean.yml stop` (preserves volumes).

## Five verification scenarios (authorization-verification.ts)

| # | Scenario | Credential | Intended failing precondition | Expected |
|---|---|---|---|---|
| 1 | Valid authorization | S1 (`holder-secret-001`) | none | accepted, counter/nullifier mutate |
| 2 | Duplicate/replay | S1, same action/challenge | nullifier already used | circuit rejection, no state change |
| 3 | Outdated/stale policy | S1, policy version 99 | policy version != current | circuit rejection, no state change |
| 4 | Revoked credential | S1 (revoked on-ledger first) | commitment revoked | circuit rejection after revoke confirmed, no state change |
| 5 | Inactive issuer | S2 (`holder-secret-002`, non-revoked) | issuer inactive | circuit rejection after issuer inactive confirmed, no state change |

Script order is fixed: deploy -> setPolicyVersion(POLICY_V) -> setIssuerActive(true) -> (1) valid -> (2) replay -> (3) stale policy -> (4) setRevoked(S1,true) + confirm + revoked-auth -> (5) setIssuerActive(false) + confirm + inactive-auth(S2). Every call records before/after ledger snapshot.

## Actual evidence (from `authorization-verification-evidence.json`)

**Confirmed rerun (this session, existing clean local devnet):** `verishield-v2-clean`, contract `95d158c0fb95dac47adcd7655910635b928237c987b20b276dd45460ac258015`, log `phase036-verify.log` (system clock: 2026-12-23). Real proofs, full wallet sync (`start(true)`), ledger before/after recorded.

- Scenario 1 (valid, S1 `holder-secret-001`): **accepted** tx `002b0479...` (prove ~137ms). Ledger `authCounter 0->1`, `usedNullifiersSize 0->1`.
- Scenario 2 (duplicate/replay, S1, same challenge): **rejected** `failed assert: Nullifier already used (replay)` (circuit). Ledger unchanged `1/1`.
- Scenario 3 (stale/outdated policy, S1, fresh challenge, policyVersion=99): **rejected** `failed assert: Policy version is not current` (circuit). Ledger unchanged `1/1`.
- Scenario 4 (revoked credential, S1): `revokeCommitment(S1)` **accepted** tx `0053a9d2...` (prove ~71ms); ledger confirmed `revokedCommitmentsSize 0->1`. Then authorize(S1, fresh challenge) **rejected** `failed assert: Credential has been revoked` (circuit). Ledger unchanged `1/1` after rejection.
- Scenario 5 (inactive issuer, independent S2 `holder-secret-002`): `setIssuerActive(false)` **accepted** tx `00a712bf...`; ledger confirmed `issuerActive=false`. Then authorize(S2, fresh challenge) **rejected** `failed assert: Issuer inactive` (circuit). Ledger unchanged `1/1` after rejection. Issuer restored to active after scenario (admin tx).

No infrastructure failures were classified as negative-test passes.

**Scenario 5 fixture checks (confirmed):** S2 (`holder-secret-002`, commitment `df62b10b...2fa6`) differs from S1 (`holder-secret-001`). S2 was never revoked (`revokedCommitmentsSize` remained 1, containing only S1). Current policy version was valid (`72993b6c...`). Challenge was fresh (`challenge-inactive`). Issuer was inactive in ledger before the authorize attempt (`issuerActive=false`). Rejection reason was exactly issuer inactivity (`failed assert: Issuer inactive`, classification `circuit`). Authorization counter and nullifier set remained unchanged (`1/1 -> 1/1`).

## Evidence consistency note (resolved)
The prior evidence file (2026-03-13T17:21:32Z system-clock timestamp) showed Scenario 5 reused S1 after S1 was revoked in Scenario 4. The rejection was `Issuer inactive` (contract checks issuer activity before revocation), so the triggering precondition was issuer inactivity; however the fixture was not single-failing-precondition clean because S1 was also revoked. `authorization-verification.ts` was corrected to use a separate non-revoked credential (S2). The corrected fixture was rerun on the existing clean local devnet in this session and passed; the evidence file now reflects that rerun.

**Timestamp note:** evidence/log timestamps use `new Date().toISOString()` from the machine system clock. The prior run recorded March 2026 timestamps because the system clock was set to March 2026 at that time; this rerun recorded 2026-12-23 because the system clock is currently 2026-12-23. Timestamps are environment-clock metadata, not blockchain time.

## Ledger before/after summary
- Mutating accepted txs: valid authorize (+1 counter, +1 nullifier), revoke S1 (+1 revoked commitment), set issuer inactive (issuerActive false).
- All rejected authorize attempts: no counter/nullifier/revocation-map changes.

## Experimental contract limitations
- Isolated experimental contract; not the production registry.
- Uses simple public-input model suitable for local proof validation; not a full production authorization protocol.
- Nullifier/replay domain is contract-scoped as implemented; no cross-contract/domain-separation claims beyond code.
- `disclose()` used for one-way nullifier derivation; secret is not a ledger/public output, but no formal privacy proof is claimed.

## Remaining privacy and authorization limitations
- No claim of unlinkability, anonymity-set strength, front-running resistance, or resistance to all correlation attacks.
- No public-network/preprod verification of this experimental contract.
- No multi-credential production implementation completed; this is local experimental validation only.
- Local devnet results depend on environment health (indexer/proof-server/node/wallet sync).

## Files
- `packages/contracts/src/authorization-proof.compact`
- `packages/contracts/src/experimental-proof.compact`
- `authorization-verification.ts`
- `real-proof-experiment.ts`
- `docker-compose-v2-clean.yml`
- `authorization-verification-evidence.json` (machine-generated, local)

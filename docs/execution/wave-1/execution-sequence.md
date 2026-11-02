# FIXORA
# Wave 1 Execution Sequence

**Requirements:** 21
**Wave:** 1 - Identity + Property + Policy
**Approval:** this sequence is a sequence change reserved to the owner (operating model section 1 and section 2 step 8). It takes effect when the founder approves and merges PR #146.

## Purpose

Wave 1 builds the first three business domains on the Wave 0 platform: Customer & Identity (accounts, households, roles, property access, consents), Home Intelligence (the property record, the geography and market model, the out-of-area waitlist) and Trust & Risk (policy definitions and versions behind the Wave 0 policy engine). It adds one platform requirement, retention expiry, and the first homeowner screens. It ends with one vertical slice, Account + Property, run end to end.

Scope changes from the catalog, decided by the founder on 2026-11-02:

- FIX-HO-004 to FIX-HO-007 (diagnosis screens) move to Wave 2 with the Diagnosis domain. The Staging signed-upload smoke check hand-off OD-DEP-007-04 (`docs/implementation/FIX-DEP-007-plan.md`) moves with FIX-HO-005.
- FIX-HOME-006 is new: the geography of FD-01 (`docs/01-business/founder-decisions/FD-01-launch-corridor.md`). The two pilot communities and their ZIP codes stay an open founder decision (FD-01 F-1 and F-4, before Wave 3); Wave 1 seeds placeholders and invents no names or ZIP codes.
- FIX-DATA-007 is new: retention expiry for the technical records of FD-14 statement 8 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`, follow-up F-2).
- No database-backed feature-flag store in Wave 1.
- The identity provider vendor is not chosen. It is chosen in a dedicated founder round before FIX-HO-001 starts (register ID OD-HO-001-04; the round also owns finding Z-7, step-up, recent authentication and MFA). Every Wave 1 requirement is written against the authentication port of `platform/auth` (FIX-PLAT-004) and names no vendor.

Founder decisions of 2026-11-02, second batch (binding; each decided by the founder on 2026-11-02 and recorded here and in the requirement files and ADRs it affects):

- **OD-0012-1, household roles:** `owner` and `member`; several owners allowed; the last owner cannot be removed or demoted but may always close their account, and on that closure a remaining member is promoted to owner and notified (the member with the earliest membership start, an engineering rule); tenant, guest and property manager are not household roles (grants later). Recorded as ADR-0012 R20.
- **OD-ID-005-01, household permissions:** only owners invite, revoke a property's access or close the household's grants; members view and edit property details.
- **OD-0011-1, registration screening:** none in Wave 1, revisited before beta. No screening policy and no `EvaluatePolicy` port for registration; Trust & Risk does not consume `USER_REGISTERED`.
- **OD-HOME-006-01, out-of-area property creation:** an out-of-area homeowner may create their property record while on the waitlist. No policy and no Home Intelligence `EvaluatePolicy` port in Wave 1.
- **OD-0010-1, separation of duties:** a sole `platform_admin` may approve their own policy version in Development only, with a recorded reason, marked in the audit row; Staging and Production keep two-person approval.
- **OD-0011-3, waitlist consent:** a new, fifth FD-14 consent type for the waitlist (purpose: contact me when Fixora serves my area), amending FD-14 statement 1 (dated amendment note in the FD-14 record). Its wording is for counsel (FD-14 F-1). The waitlist join works once FIX-ID-001 has seeded the type.
- **OD-ID-003-02, reinstatement and member removal:** a `ReinstateUser` command (`SUSPENDED -> ACTIVE`, `platform_admin` only, reason required, audited) is approved and added to FIX-ID-002 and FIX-ID-003 and, by a dated amendment, to the Customer & Identity specification. Member removal is deferred to the wave that ships invitations.
- **Catalog scope** (new IDs, none renumbered; the catalog grows from 210 to 219 items; neither change touches the Wave 1 sequence):
  - `FIX-ID-006` Customer & Identity: homeowner privacy controls and data export, Wave 2: consent overview and withdrawal, closing the account, requesting deletion and requesting an export, with the server data-export operation (`PrivacyExportPreparation`, specification section 16). Wave 2 is the wave before beta: the business plan's release path runs "internal alpha -> invited homeowner beta -> controlled paid pilot" (`docs/01-business/master-business-plan.md` section 14.1), the Diagnosis slice's exit gate is the first invited real user (Revised Roadmap Phase D, the catalog's Wave 2), and FD-14 is "required before beta". An export in Wave 2 also covers the diagnosis media Wave 2 creates.
  - Trust & Risk placeholders for the owned entities with no row (Trust & Risk specification sections 3 and 5), each in the first wave that needs it: `FIX-RISK-006` risk findings, Wave 2 (Phase D exercises Trust & Risk for safety policy, and Trust & Risk consumes Diagnosis's `SAFETY_ESCALATED`, specification section 10); `FIX-RISK-010` eligibility blocks, `FIX-RISK-012` manual overrides and `FIX-RISK-013` compliance decisions, Wave 3 (Phase E: policy-driven eligibility, manual verification fallback and credential compliance; `CREDENTIAL_EXPIRED`; the technician app's explicit eligibility blocks); `FIX-RISK-007` incidents, Wave 5 (Phase G, the first wave with technicians working in homes; `WORK_COMPLETED`); `FIX-RISK-008` complaints, `FIX-RISK-009` claims and `FIX-RISK-011` fraud signals, Wave 6 (Commerce payout eligibility respects claims and risk holds, `docs/04-domains/07-commerce.md` section 6; Day-4 journey 8 runs from a complaint to a payout hold; `PAYMENT_CAPTURED`), all before the Wave 8 complaint and claim workbench FIX-OPSW-009.
- Legal items stay open with safe defaults; a counsel brief is prepared separately.

## Execution Method

```text
requirement
-> Claude prompt
-> plan (decisions recorded)
-> implementation
-> tests / Definition of Done
-> merge
-> reconcile and publish progress
-> next requirement
```

Do not run all 21 in one Claude session. The lifecycle of each requirement is the operating model's (`docs/00-governance/claude-led-engineering-operating-model.md` section 2).

## Entry Gates

No Wave 1 code is written before all five hold:

1. **Wave 0 exit gate met.** All 41 Wave 0 requirements DONE on `main` and the exit criteria met, recorded by the final Wave 0 reconciliation (PR #144).
2. **Readiness proof green.** The Wave 1 readiness proof of `docs/execution/wave-0/execution-sequence.md` ("Wave 1 Readiness Proof") passes in CI on PR #145 and that PR is merged (met: merged at `5070b33`).
3. **Shared contracts accepted.** The founder accepts, through PR #147, ADR-0010 Policy engine semantics, ADR-0011 Cross-domain call pattern and ADR-0012 Role vocabulary. Every requirement waits for this gate, including those that name none of the three, so that no Wave 1 code is written against a contract that may still change.
4. **This sequence approved.** PR #146 (this sequence, the manifest, the backlog, the catalog changes and the 21 requirement files and prompts) is approved and merged by the founder.
5. **Identity provider founder round** (OD-HO-001-04) held before FIX-HO-001 starts. This gate applies to FIX-HO-001 and the requirements after it that depend on it (FIX-HO-002, FIX-HO-003, FIX-VS-001), not to the domain requirements, which run against the test provider of `@fixora/platform-auth/testing`.

## Ordered Sequence

The order follows Master Requirements Catalog section 5: shared contract and foundation, then domain foundation, then API, event and data contracts, then clients, then the vertical slice. An `ADR-NNNN` dependency is met when that ADR's status is Accepted on `main`. Wave 0 dependencies are listed where a plan or code hand-off names them; all of them are DONE.

| Seq | Requirement | Title | Dependencies |
|---:|---|---|---|
| 01 | `FIX-ID-001` | Customer & Identity: schema, aggregate and repository foundation | FIX-PLAT-004, FIX-PLAT-005, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-API-001, ADR-0012 |
| 02 | `FIX-DATA-007` | Retention registry and scheduled expiry job | FIX-DATA-002, FIX-DATA-003, FIX-API-003, FIX-EVT-003, FIX-ID-001, ADR-0012 |
| 03 | `FIX-RISK-001` | Trust & Risk: schema, aggregate and repository foundation | FIX-PLAT-006, FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001, ADR-0010 |
| 04 | `FIX-HOME-001` | Home Intelligence: schema, aggregate and repository foundation | FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-ID-001 |
| 05 | `FIX-ID-003` | Customer & Identity: state-machine and invariant enforcement | FIX-ID-001 |
| 06 | `FIX-RISK-003` | Trust & Risk: state-machine and invariant enforcement | FIX-RISK-001, ADR-0010 |
| 07 | `FIX-HOME-003` | Home Intelligence: state-machine and invariant enforcement | FIX-HOME-001 |
| 08 | `FIX-ID-002` | Customer & Identity: command/query application layer | FIX-ID-001, FIX-ID-003, FIX-API-003, FIX-API-004, ADR-0011, ADR-0012 |
| 09 | `FIX-RISK-002` | Trust & Risk: command/query application layer | FIX-RISK-001, FIX-RISK-003, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011 |
| 10 | `FIX-HOME-002` | Home Intelligence: command/query application layer | FIX-HOME-001, FIX-HOME-003, FIX-ID-002, FIX-API-003, FIX-API-004, ADR-0011 |
| 11 | `FIX-HOME-006` | Home Intelligence: geography, market model and out-of-area waitlist | FIX-HOME-001, FIX-HOME-002, FIX-ID-002, ADR-0011 |
| 12 | `FIX-HOME-004` | Home Intelligence: canonical events and consumers | FIX-HOME-002, FIX-HOME-006, FIX-EVT-001, FIX-EVT-002 |
| 13 | `FIX-ID-004` | Customer & Identity: canonical events and consumers | FIX-ID-002, FIX-HOME-004, FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004 |
| 14 | `FIX-RISK-004` | Trust & Risk: canonical events and consumers | FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, ADR-0012 |
| 15 | `FIX-ID-005` | Customer & Identity: authorization, policy, audit and failure tests | FIX-ID-002, FIX-ID-004, FIX-RISK-002, ADR-0010, ADR-0011, ADR-0012 |
| 16 | `FIX-HOME-005` | Home Intelligence: authorization, policy, audit and failure tests | FIX-HOME-002, FIX-HOME-004, FIX-HOME-006, FIX-ID-004, FIX-ID-005, FIX-RISK-002, ADR-0010, ADR-0011, ADR-0012 |
| 17 | `FIX-RISK-005` | Trust & Risk: authorization, policy, audit and failure tests | FIX-RISK-002, FIX-RISK-003, FIX-RISK-004, FIX-HOME-006, FIX-ID-005, ADR-0010, ADR-0011, ADR-0012 |
| 18 | `FIX-HO-001` | Authentication and household entry | FIX-ID-002, FIX-ID-005, FIX-API-002, FIX-SEC-001, FIX-SEC-002 |
| 19 | `FIX-HO-002` | Property onboarding | FIX-HO-001, FIX-HOME-002, FIX-HOME-005, FIX-HOME-006 |
| 20 | `FIX-HO-003` | Property dashboard / Digital Twin | FIX-HO-001, FIX-HOME-002, FIX-HOME-005 |
| 21 | `FIX-VS-001` | Account + Property end-to-end | FIX-ID-001, FIX-HOME-001, FIX-ID-004, FIX-HOME-004, FIX-HOME-006, FIX-HO-002, FIX-HO-003, ADR-0011 |

### Notes on the order and the dependencies

- **FIX-ID-001 first, alone.** It decides the domain migration layout and the real-database repository test pattern that FIX-RISK-001 and FIX-HOME-001 reuse, and it creates the system-actor registry and the actor checks of ADR-0012 that every system actor needs. These are shared contracts, so the next requirements wait for its merge (operating model section 10). It also maps the provider subject of the authentication port to an internal identifier, the audit actor of FIX-SEC-003 (FD-14 statement 3).
- **FIX-DATA-007 second.** It is the one platform requirement in the wave: a retention registry that later requirements register their data classes into, and a scheduled expiry job in the worker, writing as the system actor `retention-expiry` (ADR-0012), which is why it follows FIX-ID-001. It registers HTTP idempotency keys at 30 days first (FD-14 statement 8, which supersedes the earlier "unlimited" of `docs/implementation/FIX-API-003-plan.md` decision D6), with delivered outbox rows (30 days) and resolved job failures (one year) from the same statement. Raw diagnosis media at one year (FD-14 statement 5) plugs into the same registry in Wave 2. The worker has no scheduler or consumer runner yet (`apps/worker/README.md`, "What is deliberately not here"), so FIX-DATA-007 owns the minimal in-process scheduler it needs. It does not build the consumer runner. It registers no class that can be under a legal or claim hold, so it does not depend on the Trust & Risk hold query (ADR-0011, "Retention expiry"). FIX-ID-004 and FIX-RISK-004 run their jobs on its scheduler and depend on it.
- **Trust & Risk split (ADR-0010 Consequences).** FIX-RISK-001 holds the policy and hold tables, with each version's stored geography path. FIX-RISK-002 implements the commands, `EvaluatePolicy`, the hold query and the `PolicySource` adapter of `platform/policy` (FIX-PLAT-006) with its contract suite. FIX-RISK-005 adds the authoring routes, which read Home Intelligence's geography query (FIX-HOME-006) in the API layer; Trust & Risk declares no port (ADR-0011 S4). The hold mechanics of FD-14 F-6 are built; when a legal or claim hold applies is a legal decision and is not invented.
- **Cross-domain calls.** Customer & Identity, Home Intelligence and Trust & Risk name each other as synchronous dependencies in their specifications (`docs/04-domains/01-customer-identity.md`, `02-home-intelligence.md`, `08-trust-risk.md`, section 11). ADR-0011 settles how; the first application-layer requirement of each domain names it.
- **FIX-HOME-006** seeds one placeholder market in Texas on America/Chicago (the time zone is market data, never a code constant), with a service region, a community and ZIP-list coverage, empty and closed until coverage is set. The ZIP list is called coverage, because Marketplace & Supply owns the name `ServiceZone`. An address outside the open coverage gets the waitlist. A waitlist entry needs the homeowner's consent to keep their details, which Customer & Identity owns (FD-14, "Waitlist entries"), hence FIX-ID-002; it is the fifth FD-14 consent type that the founder decided on 2026-11-02 (OD-0011-3), seeded by FIX-ID-001. An out-of-area homeowner may still create their property record (OD-HOME-006-01). The founder's placement of the geography and the zone check in Home Intelligence on 2026-11-02 answers ADR-0011's OD-0011-4. FIX-HOME-006 declares the first port of the wave and so builds the shared port machinery of ADR-0011 (P1 to P3, the manifest `ports` validator, the `kind: command` allowlist, `ARCH_DOMAIN_CYCLE` over the port graph and the pool-saturation test).
- **FIX-HOME-004 before FIX-ID-004.** Customer & Identity consumes `PROPERTY_CREATED`, which Home Intelligence publishes. FIX-ID-004 registers the first consumer of the wave and so owns the worker's consumer runner (`apps/worker/README.md`); PR #145 delivered only a test-only queue harness. FIX-HOME-004 needs FIX-HOME-006 for the envelope's `market_id`.
- **Account closure and deletion (ADR-0011).** `CloseAccount` (FIX-ID-002) is a state change only. FIX-ID-004 builds the account-deletion path and the Identity deletion consumer; FIX-HOME-005 adds Home Intelligence's consumers of `CONSENT_WITHDRAWN` and the deletion event, which remove waitlist entries (FD-14 statement 2), because they need the FIX-ID-004 runner. Every deletion asks the Trust & Risk hold query first and fails closed. Nothing is deleted until the founder decides OD-0011-2.
- **The -005 rows before the clients.** The catalog's authorization, policy, audit and failure-test rows complete each domain's server-side authorization. They come before the homeowner screens so that the clients and the vertical slice run against it (authorization is server-side; CLAUDE.md core rules).
- **FIX-ID-005 and FIX-HOME-002.** ADR-0011 excludes a FIX-HOME-002 to FIX-ID-005 edge, because it would close a cycle (FIX-ID-005 needs FIX-ID-004, which needs FIX-HOME-004, which needs FIX-HOME-002). FIX-HOME-002 is built and tested with the fake authorizer, and FIX-HOME-005, which depends on FIX-ID-005, runs its matrix against the real one. The deployed API denies every request until FIX-ID-005 merges.
- **FIX-HO-001** owns the generated API client, as the owner decided on 2026-10-31 (`docs/implementation/FIX-API-002-plan.md`), `@fixora/auth-client` and the browser E2E harness, and the browser side of authentication. It starts only after the identity provider founder round (entry gate 5, OD-HO-001-04). Joining a household by invitation is deferred to the wave that ships invitation sending, because invitations fail closed until OD-ID-002-01 and OD-ID-003-01 are decided. Its requirement file lists that round as a dependency; the table above does not, because it carries requirement and ADR identifiers only. The choice is recorded in an ADR whose number is assigned when it is written.
- **FIX-VS-001** keeps its catalog dependencies (FIX-ID-001, FIX-HOME-001) and adds the requirements its end-to-end path crosses.
- **Owners.** A requirement file may name a narrower owner than the catalog's `platform`, as Wave 0 did (for example FIX-DATA-006, owner `recovery`): `data` for FIX-DATA-007 and `client/homeowner` for FIX-HO-001 to FIX-HO-003.
- **Owners fixed by this plan for PR #147.** The requirement files cite ADR-0010 rules as PE-n. This plan fixes the following owners, and the ADR text on PR #147 names them the same way:
  - no requirement declares a business policy or an `EvaluatePolicy` port in Wave 1: the founder decided OD-0011-1 (no registration screening) and OD-HOME-006-01 (out-of-area property creation allowed) on 2026-11-02;
  - the facade query that tells the FIX-RISK-005 approval route whether the approver is the sole `platform_admin` (ADR-0010 PE-19, OD-0010-1): FIX-ID-005;
  - `ARCH_DOMAIN_CROSS_IMPORT` (ADR-0011 S2): FIX-ID-002, the first domain facade;
  - the `ports` validator, the `kind: command` allowlist, `ARCH_DOMAIN_CYCLE` over the port graph and the P1 pool-saturation test: FIX-HOME-006; the ADR-0011 R2 projection rule waits for the first projection, and no Wave 1 requirement plans one;
  - `ARCH_POLICY_PURITY` (PE-23), the policy-version write-repository rule (PE-12) and the policy-context schema contract test (PE-25): FIX-RISK-002;
  - the `identity` permission rows of other domains (ADR-0012 R11): the declaring requirement, FIX-HOME-002, FIX-HOME-006 and FIX-RISK-005.

## Parallel Lanes

| Lane | Requirements, in order | Owner |
|---|---|---|
| P - Platform | FIX-DATA-007 | data |
| A - Customer & Identity | FIX-ID-001, FIX-ID-003, FIX-ID-002, FIX-ID-004, FIX-ID-005 | customer-identity |
| B - Trust & Risk | FIX-RISK-001, FIX-RISK-003, FIX-RISK-002, FIX-RISK-004, FIX-RISK-005 | trust-risk |
| C - Home Intelligence | FIX-HOME-001, FIX-HOME-003, FIX-HOME-002, FIX-HOME-006, FIX-HOME-004, FIX-HOME-005 | home-intelligence |
| D - Homeowner client and slice | FIX-HO-001, FIX-HO-002, FIX-HO-003, FIX-VS-001 | client/homeowner; FIX-VS-001 customer-identity/home-intelligence |

After the entry gates:

1. FIX-ID-001 runs alone: it owns the migration layout and the system-actor registry that the rest use.
2. Once FIX-ID-001 merges, lanes P, A, B and C run with up to three requirements in implementation at once, each eligible on its own dependencies. A third concurrent requirement is approved by the approval of this sequence; the operating model's default is two (section 2 step 1).
3. Lane D starts after FIX-ID-005 merges and the identity provider founder round is held. FIX-HO-002 and FIX-HO-003 may run together after FIX-HO-001 merges, although both change `apps/homeowner`: approving this sequence approves that exception to the disjoint-packages rule, on condition that both plans record the same file-ownership agreement (routes, navigation, README) before either implements.

## Controlled Parallelism and Stop Rules

Two requirements run in parallel only when they touch disjoint packages and no shared contract they rely on is undecided (operating model section 2 step 1 and section 10). Never let two agents independently define the same API, event, database or shared contract. In Wave 1 the shared contracts are ADR-0010 to ADR-0012, and these, each with one owner: the domain migration layout, the repository test pattern and the system-actor registry (FIX-ID-001); the retention registry and the worker scheduler (FIX-DATA-007); the route `access` declaration of ADR-0011 S5 and the `ARCH_DOMAIN_CROSS_IMPORT` rule (FIX-ID-002); the `PolicySource` contract suite, the definition snapshot, `ARCH_POLICY_PURITY`, the policy-version write-repository rule and the policy-context schema check (FIX-RISK-002); the port machinery of ADR-0011 P1 to P3, the manifest `ports` validator, the `kind: command` allowlist, `ARCH_DOMAIN_CYCLE` over the port graph and the pool-saturation test (FIX-HOME-006); the event-registry fields `pii_classification` and `retention_class` (FIX-HOME-004); the consumer runner (FIX-ID-004); and the generated API client, `@fixora/auth-client` and the browser E2E harness (FIX-HO-001).

Work stops, and the rest proceeds where it can, when:

- **A smoke check fails.** After any merge that touches a deployable's watched paths, the engineering lead runs the smoke check for Development and Staging. A failure or an ambiguous result stops new requirements and other deployable merges until the cause is fixed or reverted and a rerun passes in both (operating model section 7, owner decision OD-DEP-007-07).
- **A shared contract needs to change.** A requirement that finds ADR-0010, ADR-0011 or ADR-0012 insufficient stops the affected part and proposes an ADR amendment for the founder. It does not work around the contract.
- **A founder, legal or commercial value is missing.** The requirement records it as an open decision with its register ID (FD-xx, OD-xxx) and what it blocks, holds it as a governed placeholder (Architecture Constitution section 33), and stops only the part that depends on it.
- **A vendor would be chosen.** Selecting a vendor (identity provider, geocoder, client analytics) is the owner's. The work stays behind the existing port or adapter.
- **The readiness proof breaks.** If the proof suite of PR #145 fails on `main`, no Wave 1 requirement merges until it passes again.

## Wave 1 Exit Gate

Each criterion is checked on `main` by a test, a command or a recorded run.

- All 21 requirements DONE on `main`; `node scripts/progress-metrics.mjs` shows Wave 1 at 21 / 21.
- Customer & Identity, Home Intelligence and Trust & Risk each persist only in their own schema (`identity`, `home`, `risk`) and change state only through their own operations; the architecture tests (`pnpm test:architecture`) refuse a cross-domain table write or repository import.
- Cross-domain reads and calls follow ADR-0011; roles and permissions use the ADR-0012 vocabulary; policy evaluation follows ADR-0010 through the `PolicySource` of Trust & Risk, with no unresolved threshold in code.
- The five FD-14 consents of statement 1 as amended on 2026-11-02 (media capture, audio narration, AI training and evaluation, marketing, and the waitlist consent of OD-0011-3) and terms acceptance are separate, individually withdrawable records.
- Household roles are exactly `owner` and `member`: owners invite, revoke a property's access and close the household's grants, members view and edit property details, and a last owner's account closure promotes the earliest remaining member (ADR-0012 R20; integration tests). `ReinstateUser` returns a suspended account to `ACTIVE` for a `platform_admin` only, with a reason and an audit row.
- A policy version is approved by two people in Staging and Production; only in Development may a sole `platform_admin` approve their own version, with a reason and a marked audit row (ADR-0010 PE-19, OD-0010-1; route tests).
- No Wave 1 operation evaluates a business policy: registration is not screened (OD-0011-1) and out-of-area property creation is not refused (OD-HOME-006-01).
- One placeholder Texas market on America/Chicago, with a service region, a community and ZIP-list coverage, is seeded as data. An address outside the open coverage is offered the waitlist, which a homeowner joins with the waitlist consent, and may still create the property record. No pilot community name or ZIP code is invented.
- A property record distinguishes user-provided, inferred, template-derived and confirmed facts (revised roadmap Phase C exit gate).
- Each material state change writes its canonical event through the outbox in the same transaction, registered in the event registry; the first consumer runs in the worker under `consumeOnce`, and a duplicate delivery is processed once (integration test).
- Server-side authorization denies by default: each domain has negative tests for an anonymous caller (401), a caller without the permission (403, nothing written) and a resource the caller may not see (404).
- Sensitive and high-impact actions write audit records that name the actor by internal identifier only.
- The scheduled expiry job deletes HTTP idempotency keys older than 30 days, delivered outbox rows 30 days after delivery and resolved job failure records after one year (integration tests against PostgreSQL); the retention registry accepts a new data class without a code change to the job.
- Account closure deletes nothing; the account-deletion path and the waitlist consumers delete nothing while a hold is active or the hold query fails, and nothing at all until OD-0011-2 is decided (integration tests).
- The homeowner app signs in through the authentication port, creates a household, onboards a property with the zone check and waitlist, and shows the property dashboard through the generated API client; client state is not authoritative.
- FIX-VS-001 passes end to end in CI with the test provider, and on Staging with the chosen identity provider, with one correlation identifier across the API log, the audit row, the outbox row and the worker.
- The smoke check passes on Development and Staging at the last Wave 1 merge.
- Every open founder, legal or commercial decision the wave met is recorded with its register ID in the requirement that met it.

## Wave 2 Readiness

No separate synthetic proof is defined for Wave 2. FIX-VS-001 on Staging is the evidence that the domain pattern works end to end. The platform paths Wave 2 adds, private media upload and the AI worker, are owned by Wave 2 requirements; FIX-HO-005 carries the Staging signed-upload smoke check (OD-DEP-007-04).

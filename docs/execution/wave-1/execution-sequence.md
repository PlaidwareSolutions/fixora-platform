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
- The identity provider vendor is not chosen. It is chosen in a dedicated founder round before FIX-HO-001 starts. Every Wave 1 requirement is written against the authentication port of `platform/auth` (FIX-PLAT-004) and names no vendor.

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
5. **Identity provider founder round** held before FIX-HO-001 starts. This gate applies to FIX-HO-001 and the requirements after it that depend on it (FIX-HO-002, FIX-HO-003, FIX-VS-001), not to the domain requirements, which run against the test provider of `@fixora/platform-auth/testing`.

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
| 13 | `FIX-ID-004` | Customer & Identity: canonical events and consumers | FIX-ID-002, FIX-HOME-004, FIX-RISK-002, FIX-EVT-001, FIX-EVT-002, FIX-EVT-004 |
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
- **FIX-DATA-007 second.** It is the one platform requirement in the wave: a retention registry that later requirements register their data classes into, and a scheduled expiry job in the worker, writing as the system actor `retention-expiry` (ADR-0012), which is why it follows FIX-ID-001. It registers HTTP idempotency keys at 30 days first (FD-14 statement 8, which supersedes the earlier "unlimited" of `docs/implementation/FIX-API-003-plan.md` decision D6), with delivered outbox rows (30 days) and resolved job failures (one year) from the same statement. Raw diagnosis media at one year (FD-14 statement 5) plugs into the same registry in Wave 2. The worker has no scheduler or consumer runner yet (`apps/worker/README.md`, "What is deliberately not here"), so FIX-DATA-007 owns the minimal in-process scheduler it needs. It does not build the consumer runner. It registers no class that can be under a legal or claim hold, so it does not depend on the Trust & Risk hold query (an alignment item for ADR-0011, below).
- **Trust & Risk split (ADR-0010 Consequences).** FIX-RISK-001 holds the policy and hold tables, with each version's stored geography path. FIX-RISK-002 implements the commands, `EvaluatePolicy`, the hold query and the `PolicySource` adapter of `platform/policy` (FIX-PLAT-006) with its contract suite. FIX-RISK-005 adds the authoring routes, which read Home Intelligence's geography query (FIX-HOME-006) in the API layer; Trust & Risk declares no port (ADR-0011 S4). The hold mechanics of FD-14 F-6 are built; when a legal or claim hold applies is a legal decision and is not invented.
- **Cross-domain calls.** Customer & Identity, Home Intelligence and Trust & Risk name each other as synchronous dependencies in their specifications (`docs/04-domains/01-customer-identity.md`, `02-home-intelligence.md`, `08-trust-risk.md`, section 11). ADR-0011 settles how; the first application-layer requirement of each domain names it.
- **FIX-HOME-006** seeds one placeholder market in Texas on America/Chicago (the time zone is market data, never a code constant), with a service region, a community and ZIP-list coverage, empty and closed until coverage is set. The ZIP list is called coverage, because Marketplace & Supply owns the name `ServiceZone`. An address outside the open coverage gets the waitlist. A waitlist entry needs the homeowner's consent to keep their details, which Customer & Identity owns (FD-14, "Waitlist entries"), hence FIX-ID-002; which consent type that is, is OD-0011-3, and joining fails closed until it is decided. The founder's placement of the geography and the zone check in Home Intelligence on 2026-11-02 answers ADR-0011's OD-0011-4. FIX-HOME-006 declares the first port of the wave and so builds the shared port machinery of ADR-0011 (P1 to P3, the manifest `ports` validator).
- **FIX-HOME-004 before FIX-ID-004.** Customer & Identity consumes `PROPERTY_CREATED`, which Home Intelligence publishes. FIX-ID-004 registers the first consumer of the wave and so owns the worker's consumer runner (`apps/worker/README.md`); PR #145 delivered only a test-only queue harness. FIX-HOME-004 needs FIX-HOME-006 for the envelope's `market_id`.
- **Account closure and deletion (ADR-0011).** `CloseAccount` (FIX-ID-002) is a state change only. FIX-ID-004 builds the account-deletion path and the Identity deletion consumer; FIX-HOME-005 adds Home Intelligence's consumers of `CONSENT_WITHDRAWN` and the deletion event, which remove waitlist entries (FD-14 statement 2), because they need the FIX-ID-004 runner. Every deletion asks the Trust & Risk hold query first and fails closed. Nothing is deleted until the founder decides OD-0011-2.
- **The -005 rows before the clients.** The catalog's authorization, policy, audit and failure-test rows complete each domain's server-side authorization. They come before the homeowner screens so that the clients and the vertical slice run against it (authorization is server-side; CLAUDE.md core rules).
- **FIX-ID-005 and FIX-HOME-002.** ADR-0011 lists FIX-ID-005 (the `Authorizer`) as a dependency of FIX-HOME-002. That edge would make a cycle (FIX-ID-005 needs FIX-ID-004, which needs FIX-HOME-004, which needs FIX-HOME-002), so FIX-HOME-002 is built and tested with the fake authorizer, and FIX-HOME-005, which depends on FIX-ID-005, runs its matrix against the real one. The deployed API denies every request until FIX-ID-005 merges.
- **FIX-HO-001** owns the generated API client, as the owner decided on 2026-10-31 (`docs/implementation/FIX-API-002-plan.md`), `@fixora/auth-client` and the browser E2E harness, and the browser side of authentication. It starts only after the identity provider founder round (entry gate 5). Its requirement file lists that round as a dependency; the table above does not, because it carries requirement and ADR identifiers only. The choice is recorded in an ADR whose number is assigned when it is written.
- **FIX-VS-001** keeps its catalog dependencies (FIX-ID-001, FIX-HOME-001) and adds the requirements its end-to-end path crosses.
- **Owners.** A requirement file may name a narrower owner than the catalog's `platform`, as Wave 0 did (for example FIX-DATA-006, owner `recovery`): `data` for FIX-DATA-007 and `client/homeowner` for FIX-HO-001 to FIX-HO-003.
- **Alignment items for PR #147.** Where this sequence and the proposed ADRs differ, the difference is stated here for the founder rather than carried silently:
  - ADR-0010 Consequences and ADR-0011's "Waitlist" and "Geography for policy authoring" rows name FIX-HOME-002 for the geography query and the waitlist; the founder placed both in FIX-HOME-006, and FIX-RISK-005 depends on FIX-HOME-006 instead of FIX-HOME-002.
  - ADR-0011's account-deletion row names FIX-HOME-004 for the Home Intelligence consumers; they sit in FIX-HOME-005 (see above).
  - ADR-0011's Consequences make FIX-DATA-007 depend on the hold requirement; it registers no holdable class in Wave 1 (see above).
  - ADR-0011 makes FIX-HOME-002 depend on FIX-ID-005; see the cycle note above.
  - ADR-0011 and ADR-0012 still cite ADR-0010 rules as R-n; ADR-0010 now numbers them PE-n, and these requirement files use PE-n.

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

Two requirements run in parallel only when they touch disjoint packages and no shared contract they rely on is undecided (operating model section 2 step 1 and section 10). Never let two agents independently define the same API, event, database or shared contract. In Wave 1 the shared contracts are ADR-0010 to ADR-0012, and these, each with one owner: the domain migration layout, the repository test pattern and the system-actor registry (FIX-ID-001); the retention registry and the worker scheduler (FIX-DATA-007); the route `access` declaration of ADR-0011 S5 (FIX-ID-002); the `PolicySource` contract suite (FIX-RISK-002); the port machinery of ADR-0011 P1 to P3 and the manifest `ports` validator (FIX-HOME-006); the event-registry fields `pii_classification` and `retention_class` (FIX-HOME-004); the consumer runner (FIX-ID-004); and the generated API client, `@fixora/auth-client` and the browser E2E harness (FIX-HO-001).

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
- The four FD-14 consents (media capture, audio narration, AI training and evaluation, marketing) and terms acceptance are separate, individually withdrawable records.
- One placeholder Texas market on America/Chicago, with a service region, a community and ZIP-list coverage, is seeded as data. An address outside the open coverage is offered the waitlist, and joining fails closed until OD-0011-3 is decided. No pilot community name or ZIP code is invented.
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

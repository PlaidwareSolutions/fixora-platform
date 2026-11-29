# FIX-RISK-009 - Implementation Record (Trust & Risk: claims)

**Requirement:** `docs/requirements/wave-6/FIX-RISK-009.md` (Wave 6, sequence 07, P0; owner `trust-risk`). Review tier **HIGH** (a new authoritative record that Commerce will hold payouts on, six staff commands, permissions, a policy, three CONFIDENTIAL events, a retention class, a job and a consumer in another domain).
**Branch:** `req/FIX-RISK-009-claims`, worktree `/Users/nawaz/projects/fixora-wt-risk009`, from `origin/main` at `bd597d20`. Migrations reserved: `0075` (the risk tables) and `0076` (the Customer & Identity permission rows). `0070` to `0074` belong to other lanes, so `db:validate` shows a gap on this branch alone; the lead renumbers at merge. Renumbered to `0078` and `0079` when merging `d68e4942` (section 11).
**Decision rule:** the owner removed the per-requirement plan approval and auto-adopts recommended answers on process and mechanics. Every decision below is the recommended option and is marked **lead-adopted**. None sets a founder, legal or commercial value: no claim category, outcome, remediation, response target, amount or period is written anywhere in code, migrations or tests that run against production compositions.
**Binding:** OD-W6-16 is **open**; its fail-closed placeholder governs: "Staff-only; an open claim always holds payout; `ClaimSLAMonitor` has no target and only reports." OD-W6-14 is open (deferred retention class). OD-W6-01 option A (founder round 18, 2026-11-23) approved corrections W6-C1 to W6-C8 in full, so **W6-C2** (FIX-RISK-009 before FIX-COM-004, which consumes `CLAIM_OPENED` and `CLAIM_CLOSED`) and **W6-C6** (Supply's `CLAIM_OPENED` consumer is named in this plan and built in `domains/marketplace-supply` under Supply's own rules) are approved. OD-RISK-007-02 (incident severity, closing, and the link from an incident to a claim) is open: nothing here changes an incident or assumes how one relates to a claim beyond a claim naming one by id. Trust & Risk specification sections 3, 5 to 10, 15, 16, 18 and the `RetentionHold` amendment; Marketplace Supply specification section 10; Operations App Specification journey 5 ("Preserve evidence, audit, and role separation"); ADR-0010 (PE-4, PE-17, PE-19), ADR-0011 (T1, T2, T3, E1, S4, S5, S6, P1), ADR-0012 (R11, R12, R17), ADR-0017; FIX-RISK-007 (the table, policy-list, command, route, permission-migration and review-round patterns), FIX-RISK-010 (row-locked transitions), FIX-SUP-004 (Supply's consumers).

## 1. Check before building

| Source | Finding |
| --- | --- |
| `risk` schema | No claim table exists (outline: "`Claim` entity (no table exists)"). `main` ends at `0069`. `risk.incidents` (0068) exists; `risk.reject_append_only_change()` and `risk.reject_delete()` exist. |
| Event catalog | `CLAIM_OPENED`, `CLAIM_DECIDED` and `CLAIM_CLOSED` are catalogued (`docs/05-platform/canonical-event-catalog.md` lines 292 to 294; `canonical-event-registry.yaml`) and `pending` in `contracts/events/registry.json` with no schema. This requirement registers all three. No other event is needed. |
| Manifest | `domains/trust-risk/manifest.yaml` lists `Claim`, `OpenClaim`, `RecordClaimEvidence`, `DecideClaim`, `GetClaim`, `ClaimSLAMonitor` and the three events. `domains/marketplace-supply/manifest.yaml` lists `CLAIM_OPENED` as consumed. |
| Specification section 5 | `Claim: OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED`. Section 7 has commands for open, evidence and decision only (outline A-3): no command reaches `REVIEW`, `REMEDIATION` or `CLOSED`, yet `CLAIM_CLOSED` is an event Commerce consumes. |
| OD-W6-16 | Open. Categories, response targets, remediation rules, who decides and "does an open claim hold the payee's payout" are the founder's with counsel and the broker. No category, outcome or remediation list exists anywhere (searched founder rounds 18 and 19 and the counsel packages). |
| Service Execution | The public facade `getApprovedScopeVersion` and the composition reader `createIncidentWorkOrderReader` (`apps/api/src/composition/incident-work-order.ts`, FIX-RISK-007 D-7) answer a work order's id and service request id on the decision pool, `undefined` for an unknown id. That is the only cross-domain fact needed. Service Execution is not changed. |
| Media evidence | Work media live in `service.completion_evidence` (Service Execution) and `diagnosis.media_assets` (Diagnosis); neither domain's facade answers whether a media id exists. |
| Supply consumers | `recalculation-triggers.ts` (FIX-SUP-004 D-8): each consumer leaves one `supply.eligibility_recalculation_requests` row (reason CHECK of `0033` lists three reasons). Supply's eligibility reads no claim (invariants 1 and 3), so a recalculation prompted by a claim could change nothing. The Supply amendment of 2026-11-08 says "`CLAIM_OPENED` has no producer before Wave 6 and is not consumed". |
| Worker jobs | `SUPPLY_JOB_SETTINGS` fixes the Supply jobs' cadence as engineering constants (no worker variable); `createTrustRiskWorker` has no database. |
| Retention registry | One class per table; `risk-incident` is the only `risk.*` class (deferred, OD-RISK-007-01). Commerce tables are deferred classes blocked by OD-W6-14. |
| Staff routes | Every `/manage` route is `staffAccess` (two factors and the staff session); transitions use `concurrency: 'expected-version'` (If-Match, FIX-API-004). The OD-HO-001-04 item 6 power-action list does not name claims. |

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives rejected | Why |
| --- | --- | --- | --- | --- |
| D-1 | Tables (`0078`) | **`risk.claims`**: the work order and its service request as plain references (no cross-schema foreign key), an optional incident (same-schema foreign key to `risk.incidents`), the status, the decision's outcome code and the version of `trust-risk.claim-outcomes` that listed it (both null until `DECISION`, then fixed), the opener (a `user`, CHECK), the open operation id (unique), a version and the timestamps. **`risk.claim_evidence`**: one reference per row (kind `WORK_ORDER` or `INCIDENT`, the referenced id), who recorded it, when, its operation id (unique); unique per claim, kind and id; append only. **`risk.claim_transitions`**: one row per state reached after `OPEN` (from, to, actor, instant, operation id unique; unique per claim and target state); append only. No free text, no category, no amount, no party id. Guards: a claim is born `OPEN` at version 1; an update may only advance the status one step along section 5 with the version plus one, leaves every identity column unchanged, sets the outcome exactly when the status becomes `DECISION` and never changes it after; DELETE and TRUNCATE are refused on all three. **Lead-adopted** | Transition columns on the claim row; a description column | A transitions table keeps who moved the claim and when for each step without twelve nullable columns; a description about damage or injury needs a retention and erasure answer that does not exist (OD-W6-14). |
| D-2 | Commands (state machine) | Six commands, one per arrow, each a `TrustRiskOperation`: `OpenClaim` (-> `OPEN`), `RecordClaimEvidence` (adds one reference; the first one moves `OPEN -> EVIDENCE_GATHERING`, later ones keep `EVIDENCE_GATHERING`), and, by specification amendment (outline A-3, W6-C8), `SubmitClaimForReview` (`EVIDENCE_GATHERING -> REVIEW`), `DecideClaim` (`REVIEW -> DECISION`), `StartClaimRemediation` (`DECISION -> REMEDIATION`) and `CloseClaim` (`REMEDIATION -> CLOSED`). No arrow is added: a claim reaches `REVIEW` only with evidence, and every claim passes `REMEDIATION` (OD-RISK-009-01). Any other move is `CLAIM_TRANSITION_INVALID` (409). **Lead-adopted** | A separate command for `OPEN -> EVIDENCE_GATHERING`; adding `DECISION -> CLOSED` | Recording the first evidence is what starts the gathering; an arrow for a claim needing no remediation is a policy question (OD-W6-16), raised as OD-RISK-009-01. |
| D-3 | The outcome list (fail closed) | A declared policy **`trust-risk.claim-outcomes`** (`domains/trust-risk/src/policies/claim-outcomes.ts`), one parameter `outcomeCodes: string-list`, denying an empty list or an entry outside the upper-case token grammar; structure only. `DecideClaim` reads the ACTIVE version at the global scope at the command instant in the caller's transaction (the `readReasonList` pattern of FIX-RISK-007 over two injected reads): no version, a placeholder, an ambiguity, a malformed or refused list, or a missing version row is **`CLAIM_OUTCOMES_NOT_APPROVED`** (422); a code not on the list is **`CLAIM_OUTCOME_NOT_LISTED`** (422); a failed read is `RISK_INPUT_SOURCE_UNAVAILABLE` (`source: claim-outcomes`). Until the founder, counsel and the broker approve a list (OD-W6-16), **no claim can be decided, so no claim can close and an open claim keeps holding the payout**: that is the placeholder. **Lead-adopted** | Fixed `UPHELD` / `NOT_UPHELD` codes; free text | Outcomes are OD-W6-16's ("what remediation is possible"); a policy version is a closed list approved before use and retained on every decision (invariant 1). |
| D-4 | No category | A claim carries no category ("damage, injury, defective work" are OD-W6-16's categories, not decided). A category is added with its own list once OD-W6-16 is answered. **Lead-adopted** | A governed category list gating `OpenClaim` | Gating the open on an unapproved list would make the placeholder ("staff open claims; an open claim always holds payout") unreachable: no claim could ever hold a payout. |
| D-5 | Actors and role separation | Every command accepts a `user` only; any system actor is `RISK_ACTOR_NOT_PERMITTED` (nothing opens, moves or decides a claim by itself). **As a fail-safe placeholder under OD-RISK-009-03 (review MAJOR-1), not a settled rule:** the person who opened a claim may not decide it (`CLAIM_DECISION_SEPARATION_REQUIRED`, 409 `CONFLICT`, as `POLICY_APPROVAL_SEPARATION_REQUIRED`), in every environment. Who decides is OD-W6-16's; whether a second person is needed is open (OD-W6-08 leaves a second person for money actions undecided). The other steps carry no separation rule. **Lead-adopted** | A Development self-decision exception as ADR-0010 PE-19 | No decision grants an exception; tests use two staff members. |
| D-6 | Facts | The open and evidence routes read a work order through the existing composition reader over Service Execution's facade on the decision pool (`incidentWorkOrder`, FIX-RISK-007 D-7) before the command and pass its ids as input (ADR-0011 S4): unknown is **`CLAIM_WORK_ORDER_UNKNOWN`** (open) or **`CLAIM_EVIDENCE_REFERENCE_UNKNOWN`** (evidence); a rejected, malformed or mismatched answer is `RISK_INPUT_SOURCE_UNAVAILABLE` (`source: work-order`), and the command is never called. An incident is read through this domain's own `IncidentRepository` in the command's transaction: on open, an unknown incident is **`CLAIM_INCIDENT_UNKNOWN`** and an incident of another work order is **`CLAIM_INCIDENT_MISMATCH`** (both 422); as evidence, the same rule (review NOTE-1: an incident of the claim's own work order, `CLAIM_INCIDENT_MISMATCH` otherwise). The incident is never changed (OD-RISK-007-02). **Media references are not built** (G-RISK-009-1). **Lead-adopted** | Accepting media ids unverified; a new facade read in Service Execution or Diagnosis | An unverified id is not evidence; another domain's facade is outside this lane. |
| D-7 | Idempotency and concurrency | Each command takes an operation id; the route mints one per handler run and the HTTP idempotency key (FIX-API-003, 30 days) answers a replayed request. Inside the command **the operation id is looked up first** (FIX-RISK-007 review NOTE-1): an identical stored request is a replay (`replayed: true`, no audit, no event, even after the outcome list changed); the same id used for anything else is `RISK_WRITE_REJECTED`. Transitions are version-checked: the transition routes declare `concurrency: 'expected-version'` (If-Match), and the repository updates `WHERE id AND version AND status` after a row lock, so a stale version is `VERSION_CONFLICT` and a claim in another state is `CLAIM_TRANSITION_INVALID`. Evidence is appended under the claim's row lock; the same reference twice on one claim is `CLAIM_EVIDENCE_ALREADY_RECORDED` (409). Evidence is not version-checked (it adds a row; only the first one changes the status, under the lock). **Lead-adopted** | A natural key on open (one claim per work order) | Nothing decides that a work order has at most one claim. |
| D-8 | Events | `CLAIM_OPENED` v1 `{ claim_id, work_order_id, service_request_id, incident_id (uuid or null), status }`, `CLAIM_DECIDED` v1 `{ claim_id, work_order_id, service_request_id, outcome_code, policy_version_id, status }`, `CLAIM_CLOSED` v1 `{ claim_id, work_order_id, service_request_id, outcome_code, policy_version_id, status }`; strict, every field required, aggregate `Claim`, producer `trust-risk`, `market_id` null, the person as actor, `occurred_at` the stored instant of the change. Each is appended through the outbox in the transaction of its state change, after the audit row. **`CONFIDENTIAL`**, retention class `delivered-outbox-event` (the outcome code is a governed list member, not a schema enumeration, and the payload ties a damage or injury claim to a work order: FIX-RISK-007 D-11). The work order and service request ids are what Commerce (FIX-COM-004) needs to find the payout; no payee id is carried (derivable from the work order). No event for evidence, review or remediation (none is catalogued). **Lead-adopted** | `INTERNAL`; a payee id in the payload | As FIX-RISK-007 D-11; the payee is Commerce's and Supply's fact. |
| D-9 | Queries | **`GetClaim`** (by id; `CLAIM_NOT_FOUND`, 404): the claim with its evidence references and its transitions (each with the step, instant and nothing about the person), the outcome and its list label. **`ListClaims`**: exactly one filter, `work_order_id` or `status`, oldest opened first, at most 50, `truncated` flag (the queue the staff fallback needs). Permission `risk.claim.read`; each read runs in its own transaction and writes an audit row (`risk.claim.read`, resource the claim, the work order or the status queue; `after`: the count). Never the operation ids or the opener. **Lead-adopted** | Unaudited reads; newest first | Section 18: least privilege and audited; a queue is worked oldest first. |
| D-10 | Permissions (`0079`) | `risk.claim.open` (OpenClaim), `risk.claim.progress` (RecordClaimEvidence, SubmitClaimForReview, StartClaimRemediation, CloseClaim), `risk.claim.decide` (DecideClaim), `risk.claim.read` (GetClaim, ListClaims); owner `trust-risk`, no resource type (R17, as the incident keys), holder `platform_admin` only (R12), no recovery mark. A Customer & Identity migration, `ON CONFLICT DO NOTHING`. Review MINOR-6: `decideClaim` and `closeClaim` are staff power actions (a sign-in within 15 minutes), a placeholder under OD-RISK-009-03 applied as FIX-COM-002 D-14 did for capture and refund, not a founder extension of the list; the other claim routes are not. **Lead-adopted** | One key per command | Deciding is the step that needs its own key (role separation); the other progress steps carry no rule that would tell them apart. |
| D-11 | No consequence | Nothing calls `CreateEligibilityBlock`, `CreateManualOverride`, `PlaceRetentionHold`, any Commerce, Supply or Fulfillment operation, or notifies anyone. A claim may be preserved by a person placing a `RetentionHold` through the existing command and route (FD-14 F-6); nothing places one automatically. The payout hold is Commerce's, from `CLAIM_OPENED` and `CLAIM_CLOSED` (FIX-COM-004). An architecture test pins the imports of the claim modules; integration tests pin that blocks, overrides, holds, findings and incidents are unchanged. **Lead-adopted** | - | Requirement business rules; OD-W6-16 placeholder. |
| D-12 | `ClaimSLAMonitor` | A scheduled job of `fixora-worker` (`trust-risk-claim-sla-monitor`), cadence fixed as engineering constants (hourly, ten-minute bound; the `SUPPLY_JOB_SETTINGS` precedent, no variable). One run reads, in one transaction, the count of claims in each non-`CLOSED` state and the opening instant of the oldest in each, and logs one line `claim sla report` with the counts and the oldest age in whole seconds. **It has no target, compares nothing and writes nothing**: no row, no audit, no event, no notification. A failed read is logged at `warn` and the run is `failed`; the next run reads again. **Lead-adopted** | A gauge metric; a configured target | OD-W6-16 placeholder: "no target and only reports"; a metric adds a contract with no reader yet. |
| D-13 | Supply's consumer (W6-C6) | `supply.claim-opened` in `domains/marketplace-supply` (`claim-opened-consumer.ts`), under `consumeOnce`, versions `[1]`: it reads **no payload field**, writes **nothing** (the runner's marker is the only row) and reports `skipped`. Supply's specification names no consequence of a claim; its eligibility reads no claim (invariants 1 and 3), so a recalculation request would change nothing and would need a Supply migration this lane has no number for. Any consequence for a technician or contractor is the founder's (OD-RISK-009-02, links FD-09). Registered in `createSupplyWorker`'s consumers. **Lead-adopted** | A recalculation request; not consuming | W6-C6 approved building it; inventing an effect is forbidden. |
| D-14 | Retention and erasure | Three **deferred** classes, `risk-claim`, `risk-claim-evidence`, `risk-claim-transition` (`CONFIDENTIAL`), blocked by **OD-W6-14** (counsel with a CPA): kept, never purged, DELETE refused. Erasure: a claim holds references, governed codes, instants and internal user ids, which erasure keeps anonymous like audit rows (FD-14 statements 2 and 3); Trust & Risk joins no erasure list; a schema test pins the column lists. **Lead-adopted** | Not registered | As FIX-RISK-007 D-12. |
| D-15 | Routes | `POST /api/v1/manage/claims` (`openClaim`, body `{ work_order_id, incident_id? }`, 201); `POST /manage/claims/{claimId}/evidence` (`recordClaimEvidence`, body `{ kind, reference_id }`, 201); `POST /manage/claims/{claimId}/review` (`submitClaimForReview`), `/decision` (`decideClaim`, body `{ outcome_code }`), `/remediation` (`startClaimRemediation`), `/close` (`closeClaim`), each If-Match, body `{}` where it has none, 200; `GET /manage/claims/{claimId}` (`getClaim`); `GET /manage/claims?work_order_id=` or `?status=` (`listClaims`). Staff routes; not power actions. OpenAPI updated, client regenerated. **Lead-adopted** | - | The fallback of OD-W6-08 for claims is these staff routes until the Wave 8 workbench (FIX-OPSW-009). |
| D-16 | Observability | The shared `trust_risk.command` line; the context adds `claim_id` and `replayed` only (no outcome code, no work order id in the log). The route refusal counter covers the eight operations. **Lead-adopted** | - | - |
| D-17 | Specification and manifests | Dated amendment (2026-11-27, FIX-RISK-009) in `docs/04-domains/08-trust-risk.md` (tables, the six commands, the two queries, the three events, the policy, the job, retention, deferrals) and in `docs/04-domains/04-marketplace-supply.md` section 10 (the consumer). The Trust & Risk manifest gains `SubmitClaimForReview`, `StartClaimRemediation`, `CloseClaim` and `ListClaims` under an amendment comment. Register: OD-RISK-009-01, OD-RISK-009-02, G-RISK-009-1. Requirement Status IN PROGRESS. **Lead-adopted** | - | - |

None of D-1 to D-17 is a Constitution section 31 trigger: no new technology, deployable, database, queue, vendor or cross-domain dependency (the facade read and the consumer use existing interfaces). No ADR.

## 3. Acceptance criteria mapped to tests

| AC | Test (kind) |
| --- | --- |
| Every transition has a command and a test | `claim-commands.integration.test.ts`: the full path `OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED`, one case per command; every out-of-order move is `CLAIM_TRANSITION_INVALID` and writes nothing; `claim.test.ts` (the pure next-state table) |
| ... idempotent | `claim-commands.integration.test.ts`: a replay by operation id of each command returns the stored state and writes no audit row and no event; an operation id reused for another request is `RISK_WRITE_REJECTED`; a decision replay after the outcome list was retired still answers; `claim-commands.test.ts` (stubs: the operation id is looked up before any list read); `risk-claim-routes.integration.test.ts`: the same Idempotency-Key replays the first answer |
| ... audited | `claim-commands.integration.test.ts`: one audit row per state change (`risk.claim.*`, before and after status, no free text); the reads write `risk.claim.read` with a count |
| ... staff only under the placeholder | `claim-commands.integration.test.ts`: a system actor is `RISK_ACTOR_NOT_PERMITTED` for each command; the opener deciding is `CLAIM_DECISION_SEPARATION_REQUIRED`; route tests: no session, a homeowner, a technician and a staff member without the key are refused with nothing written; `risk-permissions.integration.test.ts`: the four keys are held by `platform_admin` only |
| Decide fails closed | `claim-commands.test.ts` over stubs: no version, ambiguity, placeholder, non-list, empty, malformed, another policy, missing version row are `CLAIM_OUTCOMES_NOT_APPROVED`; a failed read is retryable `RISK_INPUT_SOURCE_UNAVAILABLE`; `claim-commands.integration.test.ts`: no ACTIVE list, a placeholder, empty and malformed list (each asserted ACTIVE first), a code outside the list |
| The three events are written in the transaction of their state change and are registered | `claim-commands.integration.test.ts`: the event row exists after commit; a failing audit writer or outbox rolls back the state change; `claim-events.contract.test.ts`: registered v1, CONFIDENTIAL, examples validate, strict, builders pass envelope validation |
| `ClaimSLAMonitor` reports and changes nothing | `claim-sla-monitor.integration.test.ts`: counts per state and oldest ages are reported; every risk table, `platform.audit_events` and `platform.outbox_events` are unchanged after a run; a failing read is `failed` and writes nothing; `claim-sla-monitor.test.ts` (summary over stubs) |
| Supply's consumer is idempotent and applies no consequence | `claim-opened-consumer.integration.test.ts`: a delivery is `skipped`, a redelivery is `duplicate`, every `supply.*` row count is unchanged, no outbox event; `claim-opened-consumer.test.ts`: the handler reads no payload field (a payload of getters that throw) |
| No consequence follows | `claim-commands.integration.test.ts`: blocks, overrides, holds, findings, incidents unchanged and the only outbox types are the claim ones; `claim-consequence.architecture.test.ts`: the claim modules import no other command, consumer or domain |
| Domain and schema | `claim-repository.integration.test.ts` (insert, born OPEN, the update guard's every rule, append-only evidence and transitions, no delete or truncate, CHECKs, column lists), `claim-outcomes.test.ts` |
| Facts as input | `apps/api/src/routes/trust-risk.test.ts` (stubbed reader: unknown, rejected, mismatched and malformed answers refused with the command never called), `risk-claim-routes.integration.test.ts` |
| Retention | `platform/retention/src/registry.contract.test.ts` (the three classes are deferred, blocked by OD-W6-14) |

## 4. Files (planned)

New: `platform/database/migrations/0078_risk-claims.sql`, `0079_identity-claim-permissions.sql`; `contracts/events/trust-risk/claim_{opened,decided,closed}.v1.{schema,examples}.json`; `contracts/schemas/policy-context/trust-risk.claim-outcomes.schema.json`; in `domains/trust-risk/src`: `policies/claim-outcomes.ts` (+ test), `domain/aggregates/claim{,-repository}.ts` (+ test), `infrastructure/repositories/claim-repository.ts` (+ integration test), `application/commands/claim-commands.ts`, `claim-events.ts` (+ contract test), `claim-sla-monitor.ts` (+ tests), `application/queries/get-claim.ts`, `list-claims.ts`, the integration and architecture tests; in `domains/marketplace-supply/src/application/commands`: `claim-opened-consumer.ts` (+ tests); `apps/api/src/risk-claim-routes.integration.test.ts`.
Changed (additive): `contracts/events/registry.json`, `contracts/schemas/policy-definitions.json`, `contracts/api/openapi.yaml` and the generated files, `platform/retention/src/registry.ts` and its contract test, `domains/trust-risk` (`contracts/{application,public,events}.ts`, `permissions.ts`, `risk-errors.ts`, `request-bodies.ts`, `responses.ts`, `command-support.ts`, manifest, README), `domains/marketplace-supply` (`contracts/{application,events}.ts`), `apps/api/src/{policy-definitions.ts,routes/trust-risk.ts}`, `apps/worker/src/{bootstrap.ts,policy-definitions.ts}`, the bootstrap count tests, `docs/04-domains/08-trust-risk.md`, `docs/04-domains/04-marketplace-supply.md`, `docs/execution/wave-6/founder-decisions-needed.md`, the requirement file.

## 5. Plan critique (before code)

1. **No claim can be decided today.** With no approved outcome list, a claim stops at `REVIEW` in every environment, so `CLAIM_DECIDED` and `CLAIM_CLOSED` are never written until the founder answers OD-W6-16; Commerce's payout hold (FIX-COM-004) then stays on. That is the placeholder ("an open claim always holds payout"), and real money does not move in Wave 6 (OD-W6-09). Tests activate a list of opaque codes (`TEST_OUTCOME_A`) in the test database only.
2. **Every claim passes `REMEDIATION`.** A claim decided with nothing to remedy still needs a person to start and close remediation (two clicks, no content). OD-RISK-009-01 asks whether `DECISION -> CLOSED` may be drawn.
3. **No evidence after `REVIEW`.** The machine has no arrow back; a person who needs more evidence cannot add it once the claim is in review (OD-RISK-009-01).
4. **No media evidence.** The most natural evidence (photos) is not referenceable until a media owner offers a facade read (G-RISK-009-1).
5. **A no-op consumer.** Supply's consumer does nothing by design; it exists so that W6-C6 is closed, the event is proved readable by Supply under its registered schema, and a later decision adds behaviour in one place.
6. **The `incidentWorkOrder` name.** The claim routes reuse the incident route's work order reader (same facts, same pool); renaming it would touch the shared test harness of three files and is left as a follow-up.

## 6. Break-by-hand table

Each key rule was broken once in the source, the named test run, and the change reverted (`git checkout`); every row failed as it must (fifteen of fifteen). Commits were made before the breaks; `git status` was clean after. BH-7 and BH-9 ran against PostgreSQL 16 (`fixora_test_risk009`) under the integration lock with the migrations renamed for the run only (section 7.2).

| # | Rule broken | Mutation | Named test that failed |
| --- | --- | --- | --- |
| BH-1 | Only a person acts | the `user` check removed from `person()` | `claim-commands.test.ts`: a system actor reads nothing (open, evidence, step) |
| BH-2 | No list in force refuses the decision | no ACTIVE version answered a fixed list | `claim-commands.test.ts`: no ACTIVE version is CLAIM_OUTCOMES_NOT_APPROVED |
| BH-3 | An empty or malformed list is no list | the policy logic verdict ignored | `claim-commands.test.ts`: an empty list is CLAIM_OUTCOMES_NOT_APPROVED |
| BH-4 | A code outside the list is refused | the membership check replaced | `claim-commands.test.ts`: no list, or a code not on it, refuses the decision |
| BH-5 | The opener may not decide | the separation check disabled | `claim-commands.test.ts`: the opener may not decide |
| BH-6 | The operation id is looked up first | the step's replay lookup skipped | `claim-commands.test.ts`: a stored step of the same request answers first |
| BH-7 | Every step is audited | the step's audit write disabled | `claim-commands.integration.test.ts`: the whole path |
| BH-8 | Steps are version-checked | the version comparison disabled | `claim-commands.test.ts`: the version is checked before the state |
| BH-9 | The schema allows one step at a time | the `claims_transition` condition of `guard_claim_update` disabled | `claim-repository.integration.test.ts`: an update that skips a step ... is refused |
| BH-10 | The claim events are CONFIDENTIAL | `claim_decided` registered INTERNAL | `claim-events.contract.test.ts`: is registered at version 1 as CONFIDENTIAL |
| BH-11 | No consequence can follow | `claim-commands.ts` imports `create-eligibility-block.js` | `claim-consequence.architecture.test.ts`: claim-commands.ts imports no other command ... |
| BH-12 | Supply's consumer reads nothing | the handler reads `event.payload` | `claim-opened-consumer.test.ts`: reads no field ... and reports skipped |
| BH-13 | An unknown work order is refused at the route | the route answered unknown with the body's id | `routes/trust-risk.test.ts`: open: an unknown work order is refused and the command is never called |
| BH-14 | The monitor writes nothing | the run sent one more statement | `claim-sla-monitor.test.ts`: a run reads once, logs the report and succeeds |
| BH-15 | No evidence after REVIEW | `acceptsEvidence` admitted REVIEW | `claim-commands.test.ts`: evidence on a claim past EVIDENCE_GATHERING is CLAIM_TRANSITION_INVALID |

## 7. As built

### 7.1 Deltas from the plan

- **Separation status.** `CLAIM_DECISION_SEPARATION_REQUIRED` is 409 `CONFLICT` (as `POLICY_APPROVAL_SEPARATION_REQUIRED`), not 403.
- **Step bodies.** The four step routes carry `expected_version` in the body (the pipeline's FIX-API-004 convention; the plan said If-Match); the decision body adds `outcome_code`.
- **Test-only injections.** `ClaimCommandDeps` takes `outcomeReads` and `labelOf` so every refusing branch and the replay path run over stubs with a transaction that refuses every statement.
- **No natural key on evidence other than (claim, kind, reference).** A second reference to the same id on one claim is `CLAIM_EVIDENCE_ALREADY_RECORDED`, checked under the row lock; the unique key is the final guard.
- **Supply's consumer** takes no parameters at all (it cannot read the transaction or the event).
- **Service Execution's specification** also lists `CLAIM_OPENED` as consumed (its `contracts/events.ts` says it has no producer); W6-C6 names no builder for it, so it is not built (question Q-2 for the lead).

### 7.2 Validation (PostgreSQL 16 on localhost, database `fixora_test_risk009`, Redis database 10)

Migrations `0075` and `0076` were renamed to `0070` and `0071` for each database run only and restored (never committed).

- `pnpm build`: 55 of 55. `pnpm typecheck`: 90 of 90. `pnpm lint`: 92 of 92 (one homeowner-web warning already there). `pnpm format:check`: clean. `pnpm test:architecture`: 36 of 36.
- `pnpm test`: root node tests 1449 of 1449; turbo 78 of 81 packages, the three failures explained here: `@fixora/platform-database` (4 tests, the `0070` to `0074` migration gap of this branch alone; with the migrations renamed for the run, 24 files and 403 tests pass), `@fixora/platform-api-contract` (baseline drift, below) and one `@fixora/domain-trust-risk` architecture test fixed in `e315522b` (re-run green). Trust & Risk unit: 58 files, 934 tests.
- `pnpm events:validate`: OK, 182 catalogued, 115 registered (three more than `main`). `node scripts/engineering-control/check-planning-docs.mjs`: OK, 166 files. `pnpm db:validate`: with the renamed migrations OK, 71 migrations (0001 to 0071); on the branch as committed it reports the reserved gap, which the lead closes by renumbering at merge.
- `pnpm contracts:validate` and `pnpm test:contract` (47 of 48): the one failure is baseline drift, not this change: `origin/main` moved to `bd215e28` during the run (another lane's work-order evidence fields), so the comparison reports OAS_BREAKING on paths this branch does not touch. Against this branch's base, `node dist/cli.js validate --baseline bd597d20` is OK (234 operations, artefacts current).
- `pnpm test:integration --concurrency=1` (under the lock): 55 of 56 packages on the full run; the api package then failed 18 files, 17 with `Hook timed out in 10000ms` (load average above 10 on the shared machine) and one real failure (the authorization matrix did not list the four claim keys, fixed in `7d6e6eb4`). Re-run alone under the lock: api 81 files, 768 tests, all pass. Trust & Risk 37 files, 638 tests; Supply 16 files, 136 tests; Customer & Identity 26 files, 311 tests; worker 14 files, 75 tests; retention 2 files, 11 tests.
- The three lint fixes after the full run (`--fix` of needless type assertions and one `as const` in two integration tests, one unit test and `claim-events.ts`) change no runtime behaviour; the touched unit and contract tests were re-run green.

### 7.3 Owner and lead items

- **Migrations** built as `0075` and `0076`; renumbered to `0078` and `0079` in the merge step (section 11).
- **No configuration key** was added (the monitor's cadence is a constant), so no manifest or sealed value changes; no owner action.
- **Q-1.** The routes reuse `incidentWorkOrder` for the claim work order read (critique 6); a rename is a small follow-up.
- **Q-2.** Service Execution's specification section 10 lists `CLAIM_OPENED` too; W6-C6 names no builder for it and it is not built.

## 8. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | The outcome list: a `trust-risk.claim-outcomes` version with the founder's, counsel's and the broker's codes, created, validated, approved by two people and activated by the owner. Until then no claim is decided. Decide it together with OD-RISK-009-03 (who decides; with one named engineer every claim stops at REVIEW) and OD-RISK-009-04 (withdrawing a claim opened by mistake) | founder with counsel and the broker; owner |
| H-2 | FIX-COM-004 consumes `CLAIM_OPENED` (hold the payout of the work order) and `CLAIM_CLOSED` (release that claim's hold); `CLAIM_DECIDED` is available. The payloads carry the work order and service request ids. **Two gaps it must handle (review MAJOR-2, MINOR-5):** (a) a claim opened by mistake has no audited way out (OD-RISK-009-04), so once the hold exists a mis-keyed work order blocks a payout until that decision; FIX-COM-004 must not rely on a table edit to release it; (b) `CLAIM_OPENED` events published before FIX-COM-004 deploys are completed with no effect by the dispatcher and never reach Commerce, so FIX-COM-004 needs a backfill read (the non-CLOSED claims of a work order, a Trust & Risk facade read it may ask for) or must record the gap | FIX-COM-004 |
| H-3 | Media evidence (G-RISK-009-1) | a later Trust & Risk requirement with the media owner |
| H-4 | Categories, response targets and remediation rules (OD-W6-16); the arrows of OD-RISK-009-01; Supply's consequence (OD-RISK-009-02) | founder; lead |
| H-5 | The claim workbench (FIX-OPSW-009, Wave 8) replaces the staff routes as the fallback | Wave 8 |

## 9. Completion record

**Status: complete on this branch; DONE only by the reconciliation after merge.**

- **Every transition has a command and a test; commands are idempotent, audited and staff-only under the placeholder: met.** Six commands for the six arrows of section 5; operation id looked up first; one audit row per change; person only; the opener cannot decide (BH-1 to BH-9, BH-15).
- **The three events are written in the transaction of their state change and are registered: met.** CONFIDENTIAL, strict; a failing audit or outbox leaves nothing (BH-10).
- **`ClaimSLAMonitor` reports and changes nothing: met.** One SELECT per run, no write (BH-14).
- **Supply's consumer is idempotent and applies no consequence: met.** `supply.claim-opened` reads and writes nothing (BH-12).
- **Placeholders in force:** the outcome list (OD-W6-16, no version exists, so no claim is decided); categories, targets and remediation (OD-W6-16); retention (OD-W6-14, deferred classes); OD-RISK-009-01 and OD-RISK-009-02; media evidence (G-RISK-009-1).

## 10. Review fix round (PR #464: APPROVE WITH FIXES, two majors, six minors, notes)

| Finding | What it got |
| --- | --- |
| MAJOR-1 | The rule "the opener may not decide" stays as the fail-safe placeholder, reworded as one in D-5, the specification amendment, the requirement and the README; registered as **OD-RISK-009-03** (must the decider differ from the opener; may one person do both in Development; with one named engineer every claim stops at REVIEW; and MINOR-6's money-action question) |
| MAJOR-2 | **OD-RISK-009-04** registered: a claim opened by mistake has no audited way out; options with trade-offs and a recommendation; none built. Hand-offs H-1 and H-2 name it for FIX-COM-004 |
| MINOR-1 | `0078` (then `0075`) gains two BEFORE INSERT guards: a `risk.claim_transitions` row must target the claim's current status (`claim_transitions_matches_claim`, the FIX-RISK-008 pattern) and a `risk.claim_evidence` row is accepted only while the claim is OPEN or EVIDENCE_GATHERING (`claim_evidence_before_review`). `claim-repository.integration.test.ts` tests each (raw inserts and the repository's own path); the schema test pins 47 triggers and the two functions |
| MINOR-2 | `claim-commands.test.ts`: the step replay test now has `load` answer a real decided claim in every case (it was vacuous); new stub tests for which command audits and publishes what (open, each step, decide, evidence), a stored evidence of another request (kind, reference, claim, recorder), the duplicate reference, and the incident mismatch on open and as evidence |
| MINOR-3 | `claim-consequence.architecture.test.ts` is an allow-list (packages and `src` paths); the mutation cases include `import * as everything from '../../contracts/application.js'`, `contracts/public`, `index` and `export * from` |
| MINOR-4 | `risk-claim-routes.integration.test.ts`: a technician (organization membership and role) is 403 on the open and the list, and is in the refusal loop |
| MINOR-5 | Hand-off H-2 records the backfill gap for FIX-COM-004 |
| MINOR-6 | `decideClaim` and `closeClaim` declare `powerAction` (a sign-in within 15 minutes), the mechanism FIX-COM-002 D-14 used for capture and refund (route flag plus the `POWER_ACTIONS` pin in `staff-routes.test.ts`), stated there, in the route and in the plan as a placeholder under OD-RISK-009-03, not a founder extension. No founder-owned list was edited beyond the precedent's own pattern; no reason code was invented. OpenAPI lists `AUTH_RECENT_SIGN_IN_REQUIRED` for both |
| NOTE-1 | Evidence of kind INCIDENT must be an incident of the claim's work order (`CLAIM_INCIDENT_MISMATCH`), unit and integration tested; OpenAPI and the amendment say so |
| NOTE-2 | The amendment states the monitor's age is since opening, not time in state, and is not a service target |
| NOTE-4 | **G-RISK-009-2** registered: Service Execution's specification lists `CLAIM_OPENED` as consumed and nothing builds it |

Answers taken: migrations are renumbered by the lead at merge (final `0079` and `0080`); the `incidentWorkOrder` name stays.

Break-by-hand of the round: see section 10.1.

### 10.1 Break-by-hand (review round)

Each mutation was applied, the named test run, and the file restored with `git checkout` (R12 and R13 against PostgreSQL 16 under the lock, migrations renamed for the run only). Thirteen of thirteen failed as they must.

| # | Mutation (the reviewer's, where named) | Named test that failed |
| --- | --- | --- |
| R1 | the whole step replay comparison off (claim, target, actor and outcome) | `claim-commands.test.ts`: an operation id stored for another step or outcome is RISK_WRITE_REJECTED |
| R2 | the step replay actor comparison off | the same test (case `actor: OPENER`) |
| R3 | the evidence replay comparison off | `claim-commands.test.ts`: a stored evidence of another request is RISK_WRITE_REJECTED |
| R4 | `CLAIM_CLOSED` moved to `StartClaimRemediation` | `claim-commands.test.ts`: %s audits once and publishes exactly %s |
| R5 | `CLAIM_CLOSED` removed | the same test |
| R6 | `CLAIM_OPENED` removed | `claim-commands.test.ts`: OpenClaim publishes CLAIM_OPENED |
| R7 | the duplicate-evidence check off | `claim-commands.test.ts`: the same reference twice ... |
| R8 | the open's incident mismatch off | `claim-commands.test.ts`: an incident on another work order is CLAIM_INCIDENT_MISMATCH |
| R9 | the evidence's incident mismatch off (NOTE-1) | the same test |
| R10 | `import * as everything from '../../contracts/application.js'` in `claim-commands.ts` | `claim-consequence.architecture.test.ts`: claim-commands.ts imports only the allow-listed modules |
| R11 | `powerAction` removed from `decideClaim` | `routes/trust-risk.test.ts`: deciding and closing need a sign-in within 15 minutes |
| R12 | `guard_claim_transition_insert` condition disabled | `claim-repository.integration.test.ts`: ... a step the claim has not made is refused |
| R13 | `guard_claim_evidence_insert` condition disabled | `claim-repository.integration.test.ts`: evidence is refused once the claim is in REVIEW or later |

### 10.2 Results of the round

`pnpm typecheck` 90 of 90; `pnpm lint` 92 of 92 (one homeowner-web warning already there); `pnpm format:check` clean; `pnpm test:architecture` 36 of 36; `check-planning-docs` OK (166 files); `node dist/cli.js validate --baseline bd597d20` OK (234 operations). Unit: Trust & Risk 58 files, 943 tests; its contract suite 7 files, 104 tests; Marketplace Supply 22 files, 165 tests; apps/api 53 files, 1088 tests. Under the lock (PostgreSQL 16, `fixora_test_risk009`, migrations renamed for the run only): Trust & Risk integration 37 files, 639 tests; `risk-claim-routes.integration.test.ts` 10 tests. Not merged with `main` (the lead's instruction).

## 11. Merge with `d68e4942` (main `b60292d2` plus the staff close)

Migrations renamed to `0078_risk-claims.sql` and `0079_identity-claim-permissions.sql` (`0ba33661`) and every reference updated; `d68e4942` merged in `b8a36792`. Both sides were kept in every shared list; where the complaints lane and this lane solved the same thing in a shared file, theirs was kept and claims were added after complaints (error list, permissions, routes, manifest, retention registry, policy snapshot and deployable lists, test teardown lists). Every count is a sum and was confirmed by running its test:

| Pin | Value |
| --- | --- |
| published operations (`api.contract.test.ts`) | 254 |
| Trust & Risk routes (`api.contract.test.ts`) | 32 |
| started routes (api bootstrap) | 257 |
| staff routes under `/manage` | 96 |
| identity permissions (seeds) | 159 |
| platform_admin links (seeds) | 97 |
| declared policies (api and worker) | 18 |
| risk triggers (schema test) | 55 |
| Trust & Risk permissions | 26; commands 24, queries 14 |
| `POWER_ACTIONS` | every entry of `d68e4942` plus `closeClaim` and `decideClaim` |

Results: `pnpm contracts:generate`; `pnpm build` 55 of 55; `pnpm contracts:validate` OK (257 operations); `pnpm db:validate` OK (79 migrations, 0001 to 0079); `pnpm events:validate` OK (182 catalogued, 117 registered); `pnpm typecheck` 91 of 91; `pnpm lint` 93 of 93 (one homeowner-web warning already there); `pnpm format:check` clean; `pnpm test:architecture` 37 of 37; `pnpm test:contract` 49 of 49. Unit: apps/api 57 files, 1193 tests; apps/worker 13, 95; Trust & Risk 65, 1059; Marketplace Supply 22, 165; Customer & Identity 21, 215; platform-retention 7, 61; platform-database 24, 403. Integration under the lock (PostgreSQL 16, `fixora_test_risk009`, no rename needed): Trust & Risk 39 files, 679 tests (the claim monitor included); Supply's claim consumer 1, 1; Customer & Identity seeds and the two authorizer suites 3, 37; apps/api bootstrap, authorization matrix, staff routes, claim, complaint and risk-permission routes 6, 41; apps/worker bootstrap 1, 7; platform-retention 2, 11; platform-database migrations gate 1, 10.

## 12. Round 25 changes (2026-11-28)

**Source:** founder round 25 (2026-11-28; the record `docs/01-business/founder-decisions/founder-round-25.md` is written by another lane, which also marks the register). Branch `feat/claim-withdrawal-and-decider-rule`, worktree `/Users/nawaz/projects/fixora-wt-claimwd`, from `origin/main` at `7aea8f5e`. Migration reserved: `0084` only. Review tier **HIGH** (authorization rule, policy lifecycle refusal, contract). The owner's three items: OD-RISK-009-03 (the decider rule), OD-RISK-009-04 (the opened-in-error withdrawal) and the TEST lists of OD-W5-14, OD-W6-15 and OD-W6-16.

### 12.1 Check before building

| Source | Finding |
| --- | --- |
| Environment in code | `APP_ENV` is a required runtime key of `@fixora/platform-config` (`development`, `staging` or `production`; a missing or other value stops the process at start). The api bootstrap already composes it into `trustRiskRoutes({ environment })` (`apps/api/src/routes/trust-risk.ts`, option `environment`), and the approve route passes it to `ApprovePolicyVersion` as command input; `separationOfDuties` (`domain/state-machines/separation-of-duties.ts`, OD-0010-1) decides by it. A second precedent for "on in Development and Staging, off in Production": `interimAgreementVersion(appEnv)` (`apps/api/src/composition/supply.ts`). No client can read or set it: no request field or header reaches it. |
| Decider rule today | `createDecideClaim` refuses the opener in every environment (`CLAIM_DECISION_SEPARATION_REQUIRED`, D-5, the placeholder). |
| Recent sign-in | `decideClaim` and `closeClaim` declare `powerAction` (review MINOR-6); comments and documents call it a placeholder under OD-RISK-009-03. |
| `CLAIM_CLOSED` v1 schema | `contracts/events/trust-risk/claim_closed.v1.schema.json`: strict, **`outcome_code` (pattern `^[A-Z][A-Z0-9_]{0,63}$`) and `policy_version_id` (uuid) are required**, `status` enum `CLOSED`. A claim withdrawn from `OPEN` or `EVIDENCE_GATHERING` has never been decided, so it has neither. |
| Commerce (`req/FIX-COM-004-commerce-events`, pull request #479, unmerged) | `claimHoldConsumer` for `fixora.trust_risk.claim_closed` accepts **versions `[1]` only** and reads `claim_id`, `work_order_id` and `service_request_id`; it releases that claim's hold. |
| Event catalog | `CLAIM_OPENED`, `CLAIM_DECIDED`, `CLAIM_CLOSED` at v1; no withdrawal event. Catalog section 26: a breaking or required-field change is a new version; the last second version (FIX-SVC-006) came from a founder-approved correction (W6-C4, founder round 18). |
| TEST values in Production | Nothing in the API refuses a `TEST_` code in Production: the three policies' logic admits any upper-case token, and only the separate Production database and the staff script's missing production target keep a test version out. |

### 12.2 Decisions

| ID | Topic | Adopted option | Alternatives rejected | Why |
| --- | --- | --- | --- | --- |
| R25-1 | The environment mechanism | The configured `APP_ENV`, already composed into the Trust & Risk routes, passed by the route as command input (the `ApprovePolicyVersion` precedent). One pure function, `relaxesProductionRules(environment: unknown)` in `domains/trust-risk/src/domain/value-objects/deployment-environment.ts`, is `true` for exactly `development` or `staging` and `false` for everything else (`production`, `undefined`, `''`, another letter case, any other value): an unknown or unset environment behaves as Production (fail closed). | A new configuration key; a dependency of the application factory | No new key, no manifest change, no composition change; the precedent is in the same route file. |
| R25-2 | OD-RISK-009-03 (1) and (2) | `DecideClaim` takes `environment`; the opener deciding is `CLAIM_DECISION_SEPARATION_REQUIRED` unless `relaxesProductionRules(environment)`. The check stays where it was (after the version and state checks, before the list read). | The PE-19 "sole holder" shape | The owner decided one person may do both in Development and Staging, with no sole-holder condition. |
| R25-3 | OD-RISK-009-03 (3) | No behaviour change: `decideClaim` and `closeClaim` keep `powerAction` in every environment; the wording that called it a placeholder now cites the decision. | - | Decided as built. |
| R25-4 | OD-RISK-009-04 (withdrawal) | **Not built: stopped at the event (lead's instruction).** `CLAIM_CLOSED` v1 requires an outcome code and a policy version id, which a withdrawn claim cannot have, and an outcome code may not be invented. The two options are registered as **OD-RISK-009-05** for the owner (section 12.4). Migration `0084` is not used. | Publishing `CLAIM_CLOSED` v1 with an invented code; a withdrawal with no event (the payout hold would never be released) | Both require an owner decision; building the command without its event would close a claim and leave its hold in place. |
| R25-5 | TEST lists (OD-W5-14, OD-W6-15, OD-W6-16) | A runbook, `docs/runbooks/risk-test-lists.md`: three proposed lists, every code `TEST_`, and the owner's commands for Development and Staging (create, validate, approve by a second person, activate, retire). Drafted, not activated. | - | The owner's decision. |
| R25-6 | Production refusal of TEST values | `ApprovePolicyVersion` (the `approve` transition) refuses a version any of whose string values or string-list entries begins with `TEST_` unless `relaxesProductionRules(environment)`: new error **`POLICY_TEST_VALUES_NOT_PERMITTED`** (422, `VALIDATION`, no value echoed), checked after separation of duties and before any write. It applies to every policy (a `TEST_` value is a test value in any policy). Approval is the one gate every version passes before `ACTIVE`, and the only lifecycle step that already receives the environment. | A check in `activatePolicyVersion` (no environment there today; approval always precedes it); reusing `POLICY_VERSION_VALUES_INVALID` (its reasons are a closed set about the definition) | Server side, fail closed, same mechanism as R25-1. |

### 12.3 Acceptance mapped to tests

| Rule | Test |
| --- | --- |
| The environment function, each value | `deployment-environment.test.ts`: `development` and `staging` relax; `production`, `undefined`, `null`, `''`, `Development`, `prod`, a number refuse |
| Decider rule per environment | `claim-commands.test.ts` (stubs): the opener deciding is refused for `production`, unset and unknown values, accepted for `development` and `staging`; `claim-commands.integration.test.ts`: the same over PostgreSQL for `production` and `development` with nothing written on refusal |
| The route passes the configured environment, never a client's | `routes/trust-risk.test.ts`: the decide command receives the configured `environment`; a body field `environment` is refused (`RISK_REQUEST_INVALID`) and never reaches the command; `risk-claim-routes.integration.test.ts`: the opener deciding is refused on a production composition and accepted on a staging one |
| Recent sign-in still required | the existing `POWER_ACTIONS` pin and the MINOR-6 route test (renamed) |
| TEST values refused in Production | `policy-version-transitions.test.ts` (`approve`): refused for `production` (a list entry and a plain string value, no value in the error), an unset or unknown value approves nothing (`separationOfDuties` throws first), accepted for `development` and `staging`, separation checked first; `deployment-environment.test.ts` (`holdsTestValue`); `risk-claim-routes.integration.test.ts` (production composition): 422 `POLICY_TEST_VALUES_NOT_PERMITTED`, row counts unchanged, the version stays `VALIDATED` |

### 12.4 Register entries

- **OD-RISK-009-05** (owner; event decision for the withdrawal of OD-RISK-009-04). Options: (A) `CLAIM_CLOSED` version 2 with `outcome_code` and `policy_version_id` nullable plus a `closed_reason` (`DECIDED` or `WITHDRAWN_IN_ERROR`); catalog and registry entries for v2, version 1 retired at once (nothing else consumes it), and Commerce's `commerce.claim-closed` consumer moves to versions `[2]` (or `[1, 2]`) in FIX-COM-004 or a follow-up; (B) a new catalogued event `CLAIM_WITHDRAWN` v1 (only the owner adds an event), with a new Commerce consumer releasing the hold. In both the withdrawal itself is as the owner decided (OPEN or EVIDENCE_GATHERING to CLOSED, audited, a different person in Production, recent sign-in, operation id, expected version, migration `0084`). Placeholder: none built; a claim opened by mistake stays open and keeps any hold.

### 12.5 Out of scope

The withdrawal (R25-4); activating any TEST list (the owner does it); Production values of any list; Commerce and Service Execution code.

### 12.6 As built

- **Files.** New: `domains/trust-risk/src/domain/value-objects/deployment-environment.ts` (+ test), `docs/runbooks/risk-test-lists.md`. Changed: `claim-commands.ts` (`DecideClaimInput.environment: AppEnvironment`, the opener check), `policy-version-transitions.ts` (`approve`), `risk-errors.ts` (`POLICY_TEST_VALUES_NOT_PERMITTED`, owner `FIX-RISK-009`) and its two tests, `contracts/application.ts` (export), `apps/api/src/routes/trust-risk.ts` (the decision passes `environment`; the approve route lists the new code; comments), `contracts/api/openapi.yaml` (decide and close descriptions; approve: the new code and a `422` response) and the regenerated `contracts/generated/api/{openapi,operations}.json`, the unit, integration and route tests named in 12.3, `staff-routes.test.ts` (comments only, the `POWER_ACTIONS` list unchanged), the Trust & Risk README, the specification amendment of 2026-11-28, the Wave 5 and Wave 6 registers (Built notes; OD-RISK-009-05), `docs/runbooks/README.md`.
- **No migration** (0084 unused), no configuration key, no manifest change, no event change, no permission change.
- **Delta from 12.2:** `DecideClaimInput.environment` is typed `AppEnvironment` (required, so the compiler forces every caller to pass it); at run time any value is accepted and only exactly `development` or `staging` relaxes the rule.

### 12.7 Break-by-hand (round 25)

Commits made before each break; each file restored with `git checkout`; `git status` clean after.

| # | Mutation | Named test that failed |
| --- | --- | --- |
| BH-A | `relaxesProductionRules` returns `environment !== 'production'` | `deployment-environment.test.ts`: unset, null, empty, another letter case ... behaves as Production |
| BH-B | the opener check ignores the environment (always refuses) | `claim-commands.test.ts`: development / staging: the opener may decide |
| BH-C | the opener check never refuses | `claim-commands.test.ts`: production, unset, empty ...: the opener may not decide |
| BH-D | the route passes `'development'` instead of the configured environment | `routes/trust-risk.test.ts`: the decision passes the configured environment (staging, production) |
| BH-E | the `TEST_` check in `approve` disabled | `policy-version-transitions.test.ts`: production: a version with a TEST_ list entry or string is POLICY_TEST_VALUES_NOT_PERMITTED |
| BH-F | `holdsTestValue` ignores list values | `deployment-environment.test.ts` and `policy-version-transitions.test.ts` |
| BH-G | BH-E under PostgreSQL (under the lock) | `risk-claim-routes.integration.test.ts`: a TEST_ list is POLICY_TEST_VALUES_NOT_PERMITTED at approval and stays VALIDATED |

### 12.8 Review fix round (pull request #494: no blocker or major)

| Finding | What it got |
| --- | --- |
| 1 | `holdsTestValue` matches after `trimStart()` and upper-casing: ` TEST_X`, a tab before it, `test_x` and `Test_X` are test values; `A_TEST_B`, `a_test_b`, `TESTX` and `TESTING` are not (`deployment-environment.test.ts`) |
| 2 | The same check runs in the `activate` transition, after the reason and before the window (pure, before any write): `ActivateInput`, the lifecycle's `ActivateVersionInput`, `ActivatePolicyVersionInput` and the public `ActivatePolicyVersionCommand` gain a required `environment: AppEnvironment`; the activate route passes the configured `environment` and lists `POLICY_TEST_VALUES_NOT_PERMITTED` (OpenAPI updated, generated files regenerated). Every existing caller passes `environment: 'development'` (test databases only; the compiler found each). **The effective-date job has no activation path:** `createPolicyEffectiveDateJob` (`policy-effective-date-activation.ts`, despite its name) only retires `ACTIVE` versions whose window closed, through `RetirePolicyVersion`; it never activates, so it needs no check. Tests: `policy-version-transitions.test.ts` (production, unset, unknown and another letter case refused with no value echoed; development and staging activate; a version without a test value activates in Production); `claim-commands.integration.test.ts` (PostgreSQL): a TEST_ list approved under `staging` is refused at activation under `production` and under an unset environment, and stays `APPROVED` at its version with no new audit row or event |
| 3 | `docs/04-domains/08-trust-risk.md`: the two 2026-11-27 items that carried the placeholder wording are marked superseded by the 2026-11-28 amendment |
| 4 | `DecideClaim` with no environment at run time keeps the Production rule (fails closed); this is deliberate and unchanged. |

Break-by-hand of the fix round (committed first, each file restored with `git checkout`):

| # | Mutation | Named test that failed |
| --- | --- | --- |
| BH-H | `holdsTestValue` without `trimStart()` and upper-casing | `deployment-environment.test.ts`: leading white space and letter case do not hide a test value (` TEST_X`, tab, `test_x`, ...) |
| BH-I | upper-casing removed only | the same test (`test_x`, `Test_X`, `  test_lower`) |
| BH-J | the `activate` TEST_ check disabled | `policy-version-transitions.test.ts`: production / unset / unknown: activating a version with TEST_ values is POLICY_TEST_VALUES_NOT_PERMITTED |
| BH-K | the activate route passes `'development'` | `routes/trust-risk.test.ts`: activate passes the configured environment (staging, production) |
| BH-L | BH-J under PostgreSQL (slot script) | `claim-commands.integration.test.ts`: with production / an unset environment a TEST_ list approved elsewhere is not activated, nothing written |

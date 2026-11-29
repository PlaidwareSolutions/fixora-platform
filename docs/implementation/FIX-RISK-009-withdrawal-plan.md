# FIX-RISK-009 follow-up: the "opened in error" claim withdrawal (plan only)

**Sources.** Founder round 25, item 4 (OD-RISK-009-04 option A: "A staff action withdraws a claim that is still OPEN or EVIDENCE_GATHERING. It is audited with who did it, by a person different from the opener in Production, and it releases the payout hold"); founder round 31, OD-RISK-009-05 option A (`CLAIM_CLOSED` version 2; register text in `docs/execution/wave-6/founder-decisions-needed.md`, entry OD-RISK-009-05); `docs/implementation/FIX-RISK-009-plan.md` section 12 (R25-4, 12.4). Branch `req/FIX-RISK-009-claim-withdrawal` from `origin/train/2-base` (`f06b3713`). FIX-RISK-009 itself is DONE; this follow-up sets no requirement status. Migration number: `0099` (the next free one; it must be reserved by the lead before the build). Review tier **HIGH** (state machine, migration, event contract, a money consequence in Commerce, authorization). **This run writes the plan only; no code.**

## 1. Facts (verified in code)

### 1.1 The claim aggregate and its machine

| Fact | Where |
| --- | --- |
| Statuses `OPEN, EVIDENCE_GATHERING, REVIEW, DECISION, REMEDIATION, CLOSED`, one chain; `nextClaimStatus` is "the next in the list", `CLOSED` has none | `domains/trust-risk/src/domain/aggregates/claim.ts:17-40` |
| `hasOutcome` says `CLOSED` always has an outcome (used by tests only) | `claim.ts:43-45` |
| `claimAdvance` accepts exactly `from -> nextClaimStatus(from)`; an outcome only on `DECISION` | `claim.ts:213-244` |
| A claim holds no free text, category, amount or party id; actors are `user` only | `claim.ts:5-14`, `claim.ts:75-79`, `claim-commands.ts:187-198` |
| Table: `claims_outcome_check` requires the outcome **exactly** when status is `DECISION`, `REMEDIATION` or `CLOSED`, so a `CLOSED` row without an outcome is refused today | `platform/database/migrations/0078_risk-claims.sql:47-50` |
| Step rows: `claim_transitions_step_check` lists the five chain pairs only; `claim_transitions_claim_step_key UNIQUE (claim_id, to_status)` allows one `CLOSED` step per claim | `0078:90-100` |
| `guard_claim_update` refuses any status pair outside the five chain pairs, a version that is not `+1`, any identity change, and any outcome change except at `DECISION` | `0078:125-159` (pairs at `0078:137-145`) |
| Evidence insert guard: only while `OPEN` or `EVIDENCE_GATHERING` | `0078:196-209` |
| Repository: `lock` is `SELECT ... FOR UPDATE`; `advance` runs `ADVANCE_CLAIM_SQL` (`WHERE id AND status AND version`) and inserts the step row | `infrastructure/repositories/claim-repository.ts:75,79-80,214-220,246-271` |

### 1.2 The close path and `CLAIM_CLOSED` version 1

| Fact | Where |
| --- | --- |
| `createStep`: person, input, operation id lookup first (`findTransitionByOperation`; a stored step of the same claim, target and actor is a replay with no audit and no event), then row lock, `VERSION_CONFLICT`, `CLAIM_TRANSITION_INVALID`, the step's own rule, `advance`, audit, outbox append in the same transaction | `application/commands/claim-commands.ts:518-626` |
| `CloseClaim` = `REMEDIATION -> CLOSED`, permission `risk.claim.progress`, audit `risk.claim.close`, event `closed` | `claim-commands.ts:698-713` |
| `DecideClaim` separation: opener deciding is `CLAIM_DECISION_SEPARATION_REQUIRED` unless `relaxesProductionRules(environment)`; checked after version and state | `claim-commands.ts:653-680` (rule at `:669`); error `domain/errors/risk-errors.ts:585-592` (409 `CONFLICT`) |
| `claimClosedEvent` requires the outcome (`decided()` throws without one) and builds v1 `{claim_id, work_order_id, service_request_id, outcome_code, policy_version_id, status: 'CLOSED'}` | `application/commands/claim-events.ts:47-50,83-98` |
| Identity `CLAIM_CLOSED` at version 1; `ClaimClosedPayloadV1` | `domains/trust-risk/src/contracts/events.ts:115-121,293-301` |
| v1 schema: strict, `outcome_code` (token pattern) and `policy_version_id` (uuid) **required** | `contracts/events/trust-risk/claim_closed.v1.schema.json` |
| Registered: `contracts/events/registry.json:1553-1564` (`CONFIDENTIAL`, `delivered-outbox-event`); `docs/05-platform/canonical-event-registry.yaml:672-676`; catalog table `docs/05-platform/canonical-event-catalog.md:294` | as named |
| The outbox validates the envelope against the registered schema before any statement | `claim-events.ts:15-22` |
| Route: `POST /api/v1/manage/claims/:claimId/close`, `versioned`, `powerAction` (round 25 item 3), errors `CLAIM_STEP_ERRORS`, `operationId: crypto.randomUUID()` per handler run | `apps/api/src/routes/trust-risk.ts:473-512` (power action `:499`); decide passes the configured `environment` `:590-622` |
| Permission `risk.claim.progress` (RecordClaimEvidence, SubmitClaimForReview, StartClaimRemediation, CloseClaim); every claim key is held by `platform_admin` only | `application/commands/permissions.ts:145-148,215-223`; `platform/database/migrations/0079_identity-claim-permissions.sql` |
| Can any v1 `CLAIM_CLOSED` exist? Only after `DecideClaim`, which needs an ACTIVE `trust-risk.claim-outcomes` list; OD-W6-16 is open and Production refuses `TEST_` values at approval and activation (FIX-RISK-009 plan R25-6, 12.8 finding 2). So none in Production; in Development and Staging only if the owner activated a TEST list (not verifiable from here) | `FIX-RISK-009-plan.md` 12.2, 12.8 |

### 1.3 Commerce's consumer (FIX-COM-004, on `main` since `65140fb2`)

| Fact | Where |
| --- | --- |
| `commerce.claim-closed` consumes `fixora.trust_risk.claim_closed` **versions `[1]`**; it reads only `claim_id`, `work_order_id`, `service_request_id`, plus envelope `event_id` and `occurred_at` | `domains/commerce/src/application/commands/consumers.ts:108-117,120-150` (versions `:128`) |
| It calls `releaseClaimHold` and audits `payout.claim-hold.release` (ids and the change) unless the change is `ALREADY` | `consumers.ts:131-147` |
| `releaseClaimHold`: `INSERT ... ON CONFLICT (claim_id) DO NOTHING`; a new row is `RELEASED_UNSEEN` (close before open); else row lock, same-claim check, a second release with the same instant is `ALREADY`, a different one throws; else sets `released_event_id` once | `infrastructure/repositories/consumed-fact-repository.ts:129-160` (lock `:89`) |
| `placeClaimHold`: same shape; a placement after a release is `PLACED_AFTER_RELEASE` and holds nothing | `consumed-fact-repository.ts:95-127` |
| "Held" means `placed_event_id IS NOT NULL AND released_event_id IS NULL`; both written once by trigger; no delete | `consumed-fact-repository.ts:162-173`; `platform/database/migrations/0082_commerce-consumed-facts.sql:8-13,23-46,50-86` |
| The consumer pin: `['commerce.claim-closed', 'fixora.trust_risk.claim_closed', [1]]` | `consumers.test.ts:49` |
| No other domain consumes `CLAIM_CLOSED`. Supply consumes `CLAIM_OPENED` and records nothing (W6-C6), so a withdrawal leaves nothing there to undo | `domains/marketplace-supply/src/contracts/application.ts:465`, `contracts/events.ts:93-99` |

### 1.4 How the worker treats a version a consumer does not list

| Fact | Where |
| --- | --- |
| The router records an unlisted version as `CONTRACT_VIOLATION` in `platform.job_failures` and never applies it | `apps/worker/src/consumers.ts:307-312` |
| The redispatch sweep counts as readers only consumers whose `versions` include the row's version; a row with no owed reader is **settled** | `apps/worker/src/redispatch.ts:122-125,175-178` |
| `versions` is declared per consumer ("any other version is counted and recorded, never applied") | `platform/idempotency/src/consume.ts:136-137` |

### 1.5 The version 2 precedents and compatibility tests

| Fact | Where |
| --- | --- |
| W6-C4 (FIX-SVC-006): `SCOPE_CONFIRMED` and `SCOPE_CHANGE_APPROVED` v2 = v1 plus one field; v2 always (nullable field) so a consumer reads one version; v1 **not consumed by anyone**, so retired at once: no longer published, registry entry and schema kept so delivered events still validate | `docs/implementation/FIX-SVC-006-plan.md:57` (D-9); `domains/service-execution/src/contracts/events.ts:57-62,105-109` (`RETIRED_SERVICE_EVENTS`); `contracts/events/README.md:147-158`; catalog amendment `canonical-event-catalog.md:541-546` |
| FIX-SVC-008 `PART_INSTALLED` v2: v1 **was consumed**; its consumers list `[1, 2]` in the same change and v1 is retired at once | `contracts/events/README.md:160-166`; `canonical-event-catalog.md:548-553` |
| Compatibility test: every Home consumer lists the version Service Execution publishes; both `PART_INSTALLED` consumers read `[1, 2]` | `apps/worker/src/event-versions.test.ts:9-56` |
| Multi-version catalog support already exists (README rule and `scripts/validate-workspace.mjs` change came with FIX-SVC-006) | `contracts/events/README.md:18-23` |
| No architecture test in `tests/architecture` checks event versions (searched) | `tests/architecture/src` |
| `oneOf` is already used in event schemas (Ajv 2020) | e.g. `contracts/events/engagement/notification_failed.v1.schema.json`; `platform/events/src/schema.ts:1-2` |

## 2. Design

| ID | Topic | Adopted | Rejected | Why |
| --- | --- | --- | --- | --- |
| W-1 | Command | `WithdrawClaim` in `claim-commands.ts`, **not** through `createStep` (whose target is `nextClaimStatus(from)`, `:533`): its own function with the same order. (1) a person (`RISK_ACTOR_NOT_PERMITTED`); (2) input `claimId`, `expectedVersion`, `operationId`, `environment`; (3) operation id lookup (a stored step with the same claim, `to = CLOSED`, `from` in {OPEN, EVIDENCE_GATHERING}, same actor, and the claim's outcome `null` is a replay: no audit, no event; anything else `RISK_WRITE_REJECTED`); (4) row lock, `CLAIM_NOT_FOUND`, `VERSION_CONFLICT`; (5) status in {OPEN, EVIDENCE_GATHERING} else `CLAIM_TRANSITION_INVALID` (`operation: 'withdraw'`); (6) separation; (7) the step, audit, event | Reusing `createStep` with a second target; an outcome code `WITHDRAWN` (round 25 option B, not chosen) | Keeps the one chain and `claimAdvance` unchanged; the order matches the other steps |
| W-2 | Separation | In Production the claim's opener (`claim.openedBy`) may not withdraw it: new error **`CLAIM_WITHDRAWAL_SEPARATION_REQUIRED`** (409 `CONFLICT`, not retryable, owner FIX-RISK-009), unless `relaxesProductionRules(environment)` (only exactly `development` or `staging` relax; unset or unknown is Production). The route passes the configured `APP_ENV` as `DecideClaim` does (`trust-risk.ts:616`); no request field reaches it | Reusing `CLAIM_DECISION_SEPARATION_REQUIRED` (its message says "decided") | Round 25 item 4 text; the R25-1 mechanism |
| W-3 | Permission | Reuse **`risk.claim.progress`** (held by `platform_admin` only, `0079`). No new key, no role link, no identity migration | A new `risk.claim.withdraw` key | Round 25 says "a staff action" and names no role, so a new key would need a guessed holder. Open question OQ-WD-1 |
| W-4 | Recent sign-in | The route declares `powerAction: true` in every environment | No power action | Round 25 item 3: "A recent sign-in stays required to decide or close a claim"; a withdrawal closes the claim and releases a payout hold. Stricter reading; OQ-WD-2 |
| W-5 | Reason | **No free text.** The reason is the fixed code `WITHDRAWN_IN_ERROR` carried by the event's `closed_reason` and the audit row; the request body admits no field (the `claimStep` parser, which refuses unknown fields) | A typed note | No claim command records any reason or free text (`claim.ts:11`; the 0078 header lines 19-25); a note is personal-data risk and its reveal is OD-PLAT-009-01's pattern. OQ-WD-3 |
| W-6 | Arrows | Two new arrows, `OPEN -> CLOSED` and `EVIDENCE_GATHERING -> CLOSED`, by WithdrawClaim only; no outcome is written. A dedicated repository method `withdraw(tx, {claimId, from, expectedVersion, actor, operationId})` with its own UPDATE (`WHERE id AND status = from AND version`, `SET status = 'CLOSED'`, outcome untouched) and the step row | Widening `claimAdvance` | Leaves the chain validator and its tests as they are |
| W-7 | Migration `0099_risk-claim-withdrawal.sql` (risk schema only) | (a) drop and re-add `claims_outcome_check`: outcome and list version both or neither; required in `DECISION` and `REMEDIATION`; forbidden in `OPEN`, `EVIDENCE_GATHERING`, `REVIEW`; either in `CLOSED`. (b) drop and re-add `claim_transitions_step_check` with the two new pairs. (c) `CREATE OR REPLACE FUNCTION risk.guard_claim_update()` with the two new pairs; the existing `ELSIF` already forbids an outcome change on them. No new column, table, function or trigger; existing rows satisfy the looser constraints, so no backfill | A stored `closed_reason` column (generated, `0010` precedent, or written) | A `CLOSED` claim without an outcome can only be a withdrawal: `REMEDIATION` rows carry an outcome (CHECK) and the guard forbids changing it, so the reason is derivable, and the steps list of `GetClaim` shows `OPEN -> CLOSED` or `EVIDENCE_GATHERING -> CLOSED`. Smallest migration. The `ClaimResponse` schema needs only its description changed ("both null before the decision and on a withdrawn claim") |
| W-8 | Audit | `risk.claim.withdraw`, actor the person, resource `claim`, `before: {status}`, `after: {status: 'CLOSED', closedReason: 'WITHDRAWN_IN_ERROR'}`; ids and codes only | - | Round 25 "audited with who did it" |
| W-9 | Event | `CLAIM_CLOSED` **version 2** for every close. Schema `claim_closed.v2.schema.json`: strict; required `claim_id`, `work_order_id`, `service_request_id`, `outcome_code`, `policy_version_id`, `closed_reason`, `status` (`CLOSED`); `oneOf`: `closed_reason: DECIDED` with both codes non-null (v1 patterns), or `closed_reason: WITHDRAWN_IN_ERROR` with both `null`. `CONFIDENTIAL`, `delivered-outbox-event`, `business_fact`. Builders: `claimClosedEvent` (CloseClaim, `DECIDED`) and `claimWithdrawnEvent` (`WITHDRAWN_IN_ERROR`, throws if the claim has an outcome), both at the step row instant by the person. `ClaimClosedPayloadV2`; identity `CLAIM_CLOSED` at version 2; `RETIRED_TRUST_RISK_EVENTS = [CLAIM_CLOSED v1]` (the `RETIRED_SERVICE_EVENTS` pattern). v1 stays registered, never published again. Registry JSON, canonical YAML, catalog table note and a dated catalog amendment, README note | Dual publishing; a separate `CLAIM_WITHDRAWN` (option B, not chosen) | Round 31 option A; W6-C4 shape |
| W-10 | Commerce | `commerce.claim-closed` lists **versions `[1, 2]`**, one handler, no branch on `closed_reason`: it still reads only the three ids (present and identical in both versions). Section 3 says why `[1]` must stay | `[2]` only | Round 31: "Commerce keeps one path that releases a payout hold"; section 3 |
| W-11 | Idempotency | Route: `Idempotency-Key` (FIX-API-003) and `If-Match` (`versioned`); command: operation id lookup first; database: `claim_transitions_claim_step_key` allows one `CLOSED` step per claim, so at most one `CLAIM_CLOSED` per claim whatever path closed it; consumer: `consumeOnce` marker plus the write-once `released_event_id` | - | Existing layers |
| W-12 | Specification | Dated amendments: Trust & Risk sections 5, 7, 9 (the arrows, the command, v2), the 2026-11-28 "Not decided here" item superseded; Commerce section 10 (`[1, 2]`); catalog amendment; the Wave 6 register entries OD-RISK-009-04 and OD-RISK-009-05 get a dated "Built" line | - | Round 25 says the lead writes the section 5 amendment: OQ-WD-5 |

### 2.1 Concurrency

**Withdraw racing decide.** They cannot both act on one claim: `DecideClaim` needs `REVIEW` (`claim-commands.ts:576`), the withdrawal needs `OPEN` or `EVIDENCE_GATHERING`, and the only way into `REVIEW` is `SubmitClaimForReview`, which takes the same row lock and raises the version. If the submission commits first, a withdrawal at the old version is `VERSION_CONFLICT` and at the new one `CLAIM_TRANSITION_INVALID`; if the withdrawal commits first, submission and decision are `VERSION_CONFLICT` or `CLAIM_TRANSITION_INVALID` and nothing leaves `CLOSED` (no arrow from `CLOSED` in the guard). `RecordClaimEvidence` is not versioned but locks the row: after a withdrawal it is `CLAIM_TRANSITION_INVALID`, and the evidence guard (`0078:196-209`) backs it. Two withdrawals: the second is `VERSION_CONFLICT`; the step unique key is the last line.

**Withdraw racing Commerce's hold placement.** `CLAIM_OPENED` and `CLAIM_CLOSED` go to two separate consumers, so the release can be applied before the placement (a slow or retried `CLAIM_OPENED`, a parked one replayed later). Then: the release inserts a row with only `released_event_id` (`RELEASED_UNSEEN`); the later placement finds the row, sets `placed_event_id` and returns `PLACED_AFTER_RELEASE` (`consumed-fact-repository.ts:95-127`). Held is `placed AND NOT released` (`:168`), so nothing is held. If the two run at the same instant, PostgreSQL makes the second `INSERT ... ON CONFLICT DO NOTHING` wait for the first's commit and then the row lock (`:89`) serializes the update; neither write can be undone (write-once triggers, no delete). **When a hold is released, and when it is not (corrected after review A-M1):** a hold is held only while `released_event_id IS NULL`; the withdrawal appends `CLAIM_CLOSED` v2 in its own transaction (it commits with the claim's `CLOSED` or not at all); the outbox relays it and the sweep redispatches it while `commerce.claim-closed` is still owed it; once applied, `released_event_id` is set for good and any later placement holds nothing. That guarantee holds **only while the delivery succeeds within its retries**. A delivery that exhausts its retries, reaches a worker that does not read its version, or passes the sweep's cutoff gets an open `platform.job_failures` record, the sweep then counts Commerce as not owed and settles the row, and no supported path delivers it again (G-PLAT-EVT-REDELIVER-1, section 11 fact 1): that claim's hold stays in place. Visible (the record), not silent, but not recoverable today; acceptable only because no payout reads a hold yet. The deploy-order case is section 3.

## 3. Version transition

- **What "retired at once" means here.** The producer stops publishing v1 in the same change (W-9); v1 stays registered so stored and delivered rows still validate (README rule `contracts/events/README.md:18-23`). That is safe for the producer side.
- **Why the consumer must keep version 1.** Unlike W6-C4, v1 has a consumer. With `[2]` only, a v1 row still unpublished or unsettled at deploy would be recorded `CONTRACT_VIOLATION` by the router (`consumers.ts:307-312`) and then **settled by the sweep as owed to no one** (`redispatch.ts:122-125,177`): that claim's hold would never be released automatically. `[1, 2]` costs nothing (v1 carries the same three ids) and is the FIX-SVC-008 precedent. Expected v1 population: none in Production (1.2, last row); possibly some in Development or Staging.
- **Deploy order (the real exposure).** `fixora-api` (producer) and `fixora-worker` (consumer) are separate deployables. If the new API runs while the old worker (`[1]`) is still live, a v2 `CLAIM_CLOSED` reaching the old worker is recorded `CONTRACT_VIOLATION` and the old sweep settles it: no automatic release; an operator must replay the failure record after the new worker is up. Exposure exists only for a withdrawal or close made in that gap (no claim can be decided in Production, and withdrawals do not exist before this ships). Placeholder and options in OQ-WD-4.
- **Removing version 1 from Commerce later** needs a check that no v1 row is unsettled or parked in any environment; not part of this change (OQ-WD-6).

## 4. Tests that can fail (by name, to be written)

| Rule | Test |
| --- | --- |
| Arrows | `claim.test.ts`: the chain is unchanged; `withdrawable` is exactly OPEN and EVIDENCE_GATHERING |
| Command order and refusals | `claim-commands.test.ts` (stubs): a system actor reads nothing; a stale version is `VERSION_CONFLICT`; REVIEW, DECISION, REMEDIATION and CLOSED are `CLAIM_TRANSITION_INVALID`; production, unset, empty, `Production`: the opener is `CLAIM_WITHDRAWAL_SEPARATION_REQUIRED`; development and staging: the opener may withdraw; a replay returns `replayed: true` with no audit and no event; the same operation id on another claim is `RISK_WRITE_REJECTED` |
| Over PostgreSQL | `claim-commands.integration.test.ts`: withdraw from OPEN and from EVIDENCE_GATHERING: one step row, version +1, outcome null, one audit row `risk.claim.withdraw`, one outbox row v2 `WITHDRAWN_IN_ERROR`; every refusal writes no row, audit or event (row counts); a decided close publishes v2 `DECIDED` with both codes |
| Race 1 | `claim-commands.integration.test.ts`: "withdraw racing submit-for-review on two connections: exactly one wins, the other is VERSION_CONFLICT or CLAIM_TRANSITION_INVALID, one step row, at most one CLAIM_CLOSED"; "after a withdrawal, evidence, submission and decision are refused and the claim stays CLOSED" |
| Database guards | `claim-repository.integration.test.ts`: raw SQL `OPEN -> CLOSED` with an outcome is `claims_outcome_fixed`; `REVIEW -> CLOSED` and `DECISION -> CLOSED` are `claims_transition`; a second `CLOSED` step is `claim_transitions_claim_step_key`; `CLOSED -> OPEN` is `claims_transition`; step rows `(REVIEW, CLOSED)` refused by `claim_transitions_step_check` |
| Event contract | `claim-events.contract.test.ts`: v2 registered and v1 registered but retired; `DECIDED` without a code, `WITHDRAWN_IN_ERROR` with a code, a missing `closed_reason`, an unknown reason are refused by the schema; the withdrawal builder throws on a decided claim; no payload carries free text or an actor |
| Commerce one path | `consumers.test.ts`: the pin becomes `[1, 2]`; v1 and v2 (both reasons) call `releaseClaimHold` with the same input and write the same audit |
| Race 2 | `apps/worker/src/commerce-worker.integration.test.ts`: "a withdrawal's CLAIM_CLOSED v2 applied before CLAIM_OPENED: RELEASED_UNSEEN, then PLACED_AFTER_RELEASE, nothing held (openClaimHoldsOf empty)"; and the two delivered concurrently on two connections, either order, nothing held |
| Transition | `apps/worker/src/event-versions.test.ts`: "Commerce lists the version Trust & Risk publishes for CLAIM_CLOSED, and still reads version 1"; `commerce-worker.integration.test.ts`: "a version 1 CLAIM_CLOSED left in the outbox at deploy is still applied and released"; `redispatch` case: "an unsettled v1 CLAIM_CLOSED is owed to commerce.claim-closed (not settled unread)" |
| Route | `routes/trust-risk.test.ts`: the configured environment is passed, a body field `environment` or `reason` is `RISK_REQUEST_INVALID`; `risk-claim-routes.integration.test.ts`: 200 with v2, the production composition refuses the opener, a stale If-Match is 409, a missing recent sign-in is refused |
| Break-by-hand | the separation check off; the state check widened to REVIEW; the migration pair `(REVIEW, CLOSED)` added; Commerce `[2]` only; the withdrawal builder sending `DECIDED`; each must turn a named test above red |

## 5. Count pins and shared numbers

| Pin | Change |
| --- | --- |
| Migrations | +1: `0099_risk-claim-withdrawal.sql` (must be reserved); migrations gate count; bundled table and function lists in `platform/database/src/testing.ts` unchanged (no new table or function) |
| Routes | +1 `withdrawClaim` in `apps/api/src/pins/routes.txt` and `staff-routes.txt` (under `/manage`); Trust & Risk route literal `api.contract.test.ts:226` 37 -> 38; published operations +1 (`unpublished-operations.txt` unchanged) |
| `POWER_ACTIONS` | +`withdrawClaim` (`apps/api/src/staff-routes.test.ts`) |
| Permission keys and role links | none (W-3); `permissions.test.ts` operation lists: `WithdrawClaim` added to `risk.claim.progress`; key count 27 unchanged |
| Errors | +1 `CLAIM_WITHDRAWAL_SEPARATION_REQUIRED` (risk error tests) |
| Events | registry entries +1 (`CLAIM_CLOSED` v2), canonical YAML +1, catalogued types unchanged; `events:validate` registered count +1 |
| System actors | none |
| OpenAPI | one operation; `ClaimResponse` description only; regenerate `contracts/generated/api/*` |

## 6. Review tier HIGH: what the reviewer must attack

The migration (constraint replacement on a table that may already hold rows in Development and Staging; that no existing row breaks; that the guard still forbids every other arrow and any outcome change); that the withdrawal cannot reach a claim in REVIEW or later under any interleaving; the separation check's environment handling (fail closed); that the route lets no client set environment or reason; the v2 `oneOf` (no decided close without codes, no withdrawal with codes); that Commerce has one release path and reads nothing new; the deploy-order exposure and the `[1, 2]` reasoning; that no free text is stored or logged; that the event count per claim is at most one.

## 7. Open questions (register in the Wave 6 register on the build branch; none is a founder value)

| ID | Question | Owner | Placeholder (fail closed) |
| --- | --- | --- | --- |
| OQ-WD-1 | A distinct permission key for the withdrawal? | lead (a holder other than `platform_admin` would be the owner's) | Reuse `risk.claim.progress` (`platform_admin` only) |
| OQ-WD-2 | Does the round 25 "recent sign-in to decide or close" cover the withdrawal? | owner (confirm) | Required in every environment (`powerAction`) |
| OQ-WD-3 | A free-text note on a withdrawal? | owner with counsel (personal data; OD-PLAT-009-01 pattern) | None: the fixed `WITHDRAWN_IN_ERROR` only |
| OQ-WD-4 | Deploy order: the worker with `[1, 2]` must be live before the API publishes v2 | lead | Split the build into two merges (A: v2 registered and Commerce `[1, 2]`, producer unchanged; B: migration, command, route, producer at v2), or one merge with a runbook step "deploy the worker first, then replay any `CONTRACT_VIOLATION` record of `commerce.claim-closed`". Recommended: two merges |
| OQ-WD-5 | Round 25 says the lead writes the section 5 amendment | lead | The build drafts it under the 2026-11-03 delegation; the lead approves it in review |
| OQ-WD-6 | When may Commerce drop version 1? | lead | Never in this change; only after an environment check finds no unsettled or parked v1 row |
| OQ-WD-7 | Migration number `0099` | lead | Not used until reserved |

## 8. Contradictions found between the decision records and the code

- Round 25's register text (`FIX-RISK-009-plan.md` 12.4) and OD-RISK-009-05 name migration **`0084`**; `0084` is now `0084_identity-platform-record-read-permissions.sql`. The next free number is `0099`.
- Round 31 option A says "version 1 retired at once since only Commerce consumes it". "Only Commerce consumes it" is true (1.3), but that is the reason the consumer must keep reading v1 (section 3), unlike W6-C4 where nobody consumed it. The OD-RISK-009-05 text itself allowed `[2]` or `[1, 2]`; `[1, 2]` is read as within the decision.
- Round 31 says "a decided close carries both codes, a withdrawal neither"; the 0078 CHECK (`:47-50`) makes a `CLOSED` claim without codes impossible today, so the decision requires the migration (W-7). Not a conflict of authority, a required change.

## 9. Not verified

Whether any claim has been decided or closed in Development or Staging (a TEST outcome list activated by the owner); whether the operator replay of a `CONTRACT_VIOLATION` record for `commerce.claim-closed` applies the event after the new worker is deployed (the `resolveFailure` path at `consumers.ts:277,285` exists; the replay route was not traced); Railway's deploy order of `fixora-api` and `fixora-worker` in one release.

## 10. Lead rulings (2026-11-29; the owner may reopen)

| Question | Ruling |
| --- | --- |
| OQ-WD-1 | Reuse `risk.claim.progress` |
| OQ-WD-2 | A recent sign-in is required in every environment |
| OQ-WD-3 | No free text; the fixed code `WITHDRAWN_IN_ERROR` only |
| OQ-WD-4 | **Split into two merges on two branches** (one train is one merge and one deploy; the API and the worker deploy separately). **Part A** (`req/FIX-RISK-009-claim-withdrawal`, train 2): `CLAIM_CLOSED` v2 registered (schema with the `oneOf`, registry, canonical YAML, catalog text), Commerce's `commerce.claim-closed` on `[1, 2]` with one handler, the producer unchanged (v1), the event-versions test, the Commerce tests. No migration, route or command. **Part B** (`req/FIX-RISK-009-claim-withdrawal-b`, cut from Part A's head, for the train after Part A is deployed): the migration (`0099` provisionally, renumbered at stacking), `WithdrawClaim`, the staff route, `POWER_ACTIONS`, the producer at v2 for every close, the pins, the races, the Production separation rule (round 25: "by a person different from the opener in Production"), and the runbook note that Part B must not deploy before Part A's worker is live |
| OQ-WD-5 | The build drafts the section 5 amendment; the lead approves it in review |
| OQ-WD-6 | Commerce keeps `[1, 2]`; dropping version 1 is not in this work |
| OQ-WD-7 | `0099` provisionally (Part B) |

## 11. Facts settled during the build

1. **A published event a consumer failed is never redelivered (corrected after review A-M1; platform gap G-PLAT-EVT-REDELIVER-1, Wave 8 register; G-RISK-009-3 points to it).** The sweep counts a consumer as owed only if it reads the version, has no marker and has no open failure record for the event (`apps/worker/src/redispatch.ts:164-170`; `platform/outbox/src/dispatch-sql.ts:70-71`); a row nobody is owed is settled (`redispatch.ts:175-177,196-199`), a row past the cutoff is recorded `EVENT_REDISPATCH_EXPIRED` and settled (`redispatch.ts:178,183-199`), and only unsettled rows are read again (`dispatch-sql.ts:65`). An open record is written for a refused version (`apps/worker/src/consumers.ts:307-312`) and for exhausted retries (`consumers.ts:172-181,329-354`). Resolving the record only sets its status (`dispatch-sql.ts:31-32`), `retryParked` needs `published_at IS NULL` (`dispatch-sql.ts:20-21`), and clearing `redispatch_settled_at` while the record is open would be settled again. So replaying a `CONTRACT_VIOLATION` record of `commerce.claim-closed` does not apply the event, and neither does anything else. The split (Part A's worker before Part B's API) removes the version case for the withdrawal; the retry-exhaustion case remains, mitigated only because `openClaimHoldsOf` and `loadClaimHold` have no production caller (`domains/commerce/src/infrastructure/repositories/consumed-fact-repository.ts:162,175`). The pinning test is in `apps/worker/src/redispatch.integration.test.ts`.
2. **The migration must be safe on existing rows.** Before `0099` a claim row can be in exactly these states (the `0078` CHECKs and guards): `OPEN`, `EVIDENCE_GATHERING` and `REVIEW` with no outcome; `DECISION`, `REMEDIATION` and `CLOSED` with both outcome columns set; step rows only for the five chain pairs. The `0099` constraints are supersets of the `0078` ones for every such row (they add `CLOSED` without an outcome and two step pairs, and remove nothing), so no row can fail them. Part B tests this by applying the migrations up to `0098`, writing one claim in each of the six states with its step rows, applying `0099`, and checking every row is unchanged and still reads (section 13).

## 12. Part A as built

- **Files.** New: `contracts/events/trust-risk/claim_closed.v2.schema.json` and `.v2.examples.json` (a `DECIDED` and a `WITHDRAWN_IN_ERROR` example). Changed: `contracts/events/registry.json` (v2 entry), `docs/05-platform/canonical-event-registry.yaml` (v2 entry), `docs/05-platform/canonical-event-catalog.md` (dated amendment), `contracts/events/README.md`, `domains/commerce/src/application/commands/consumers.ts` (`CLAIM_HOLD_VERSIONS`: claim-opened `[1]`, claim-closed `[1, 2]`; the handler unchanged), `docs/04-domains/07-commerce.md` (dated amendment, section 10), `docs/execution/wave-6/founder-decisions-needed.md` (OD-RISK-009-05: lead rulings, Part A built; new gap G-RISK-009-3), the tests below. Producer, migration, routes, permissions, OpenAPI: unchanged.
- **Tests (each can fail).** `claim-events.contract.test.ts`, "FIX-RISK-009 withdrawal: CLAIM_CLOSED version 2" (7 cases): both versions registered `CONFIDENTIAL`; both examples validate at v2; `DECIDED` without a code or a list version, `WITHDRAWN_IN_ERROR` with either, an unknown or free-text reason, another status and an extra note are refused; every field required; a v2 payload is not a v1 payload and the reverse; the producer is still v1. `consumers.test.ts`: the version pin `[1, 2]`; v1, v2 `DECIDED` and v2 `WITHDRAWN_IN_ERROR` each make the one `releaseClaimHold` call with the three ids and the same audit row. `apps/worker/src/event-versions.test.ts` (worker composition): each Commerce claim consumer lists the version Trust & Risk publishes; `commerce.claim-closed` reads `[1, 2]`. `apps/worker/src/commerce-worker.integration.test.ts` (real outbox and router, PostgreSQL): v2 `DECIDED` and `WITHDRAWN_IN_ERROR` release a placed hold once over two deliveries; each delivered before the placement leaves nothing held; a v2 withdrawal and the placement delivered concurrently, both orders, leave nothing held; a v1 close is still applied.
- **Break-by-hand** (committed first, restored with `git checkout`): A-1 versions `[1]`: the pin test, the event-versions test and five worker integration tests failed. A-2 versions `[2]`: the existing close test and "a version 1 close ... is still applied" failed. A-3 the handler skips `WITHDRAWN_IN_ERROR`: both one-path unit tests failed. A-4 the schema's `oneOf` removed: the four code-pairing refusals failed.
- **Checks** (scoped to `@fixora/domain-commerce`, `@fixora/domain-trust-risk`, `@fixora/worker`, `--concurrency=2`): build 32 of 32 tasks; typecheck 34 of 34; lint 34 of 34 (after fixing one test-file assertion); `pnpm format:check` clean; unit: commerce 27 files 534 tests, trust-risk 68 files 1151, worker 15 files 102; `pnpm --filter @fixora/architecture-tests run test` 38 files 251 tests; `pnpm test:architecture` 40 of 40; `node --test scripts/*.test.mjs` 240 pass 0 fail; `node scripts/validate-workspace.mjs` OK; `pnpm contracts:validate` OK (285 operations); `pnpm events:validate` OK (184 catalogued, 130 registered, was 129); `pnpm db:validate` OK (98 migrations); `test:contract` scoped 33 of 33; `check-planning-docs` OK. Integration (slot script, PostgreSQL 16 `fixora_test_withdraw`, Redis under the run prefix): `commerce-worker.integration` 9 tests, `consumers.integration` and `redispatch.integration` 16 tests, Commerce `consumed-fact-repository.integration` 6 tests.

### 12.1 Part A review fix round (2026-11-29)

- **Base.** `origin/train/2-base` (`de5cc413`) merged into the branch; no conflict.
- **A-M1 (MAJOR).** The redelivery gap restated as the platform gap **G-PLAT-EVT-REDELIVER-1** (Wave 8 register, owner platform (outbox/worker), blocks live payouts); every reviewer statement was checked against the code and holds (section 11 fact 1 cites the lines). G-RISK-009-3 is a pointer to it. Section 2.1 no longer says a hold cannot stay forever: it says when a release is and is not guaranteed. New pinning test in `apps/worker/src/redispatch.integration.test.ts`, "G-PLAT-EVT-REDELIVER-1 (today's behaviour) ...": an open `EVENT_CONTRACT_VIOLATION` record makes a `[1, 2]` worker's sweep settle a `CLAIM_CLOSED` v2 row with nothing sent or applied, twice. Break-by-hand: the sweep's open-record filter removed, and this test and the existing "Failure ..." test failed.
- **Checks after the merge** (scoped as in section 12): typecheck 35 of 35, lint 35 of 35, format clean; unit commerce 534, trust-risk 1151, worker 102; architecture package 251, `test:architecture` 41 of 41; `node --test` 240 pass; contracts (285 operations), events (130 registered) and db (98 migrations) validation OK; `test:contract` 34 of 34; planning docs OK (208 files). Integration: worker commerce, consumers and redispatch 3 files 26 tests; Commerce consumed-fact repository 6 tests.


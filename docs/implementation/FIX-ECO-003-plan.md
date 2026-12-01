# FIX-ECO-003 - Implementation Record

**Requirement:** `docs/requirements/wave-10/FIX-ECO-003.md` (READY; IN PROGRESS on this branch). Wave 10, sequence 02 of 8, P0, owner `ecosystem`. Review tier **STANDARD** (operating model section 13): pure domain rules with no migration, route, permission, event, job, contract, provider call or personal-data store; the one specification change (the amendment of D-3 and D-4) is a dated note the lead ratifies at review, as FIX-ENG-003 D-3.
**Branch:** the builder worktree branch, from `origin/main` at `2fc62d22` (FIX-ECO-001 merged as migration `0094`; FIX-ECO-006 merged with `platform/integrations`). Not pushed; no pull request (the lead pushes).
**Decisions that bind (not reopened):** founder round 24 (2026-11-27): OD-W10-01 A to OD-W10-05 A; lead-adopted OD-W10-06 to OD-W10-16 A, in particular OD-W10-09 A (`ACKNOWLEDGED` only on a 2xx within the timeout; a timeout or lost answer is never acknowledged), OD-W10-11 A (no automatic degrade or recovery until a versioned policy value is named; **the value is not named**), OD-W10-12 A (closed keys, deny by default, a revoked entitlement stops the next delivery), OD-W10-14 A (a person resolves failures through a governed, audited command). FIX-ECO-006 plan D-8 (the transport's outcomes and `deliveryStateAfter`) binds the delivery machine.
**Edits:** `domains/ecosystem/src/domain/state-machines/**` (new: tables, operations, answers, invariant rules, their tests), `domains/ecosystem/src/domain/errors/ecosystem-rule-errors.ts` (+ test), the minted-change check in `integration-repository.ts` and `webhook-delivery-repository.ts` with the matching edits of the two FIX-ECO-001 repository suites and one new suite `state-save.integration.test.ts`, the domain README, `turbo.json` (this plan as a test input), one dated amendment note in `docs/04-domains/13-ecosystem.md`, the requirement status line, this plan. **No migration** (D-11), no contract, no manifest change, no route, no event, no job, no `apps/**`, no `docs/progress/**`.

## 1. Check before building (facts read on `origin/main` at `2fc62d22`)

| Step | Finding |
| --- | --- |
| Dependency | FIX-ECO-001 merged: `integrations.state` and `webhook_deliveries.state` are named CHECKs over the seven and five section 5 states; both roots carry `version`; `saveIntegrationState` and `saveDeliveryState` write any state they are given ("which moves are legal is FIX-ECO-003's", FIX-ECO-001 D-6, D-9). FIX-ECO-001 plan section 7 hands over: the edges (A-1, A-2), "entitlement current at creation" as a pure rule (the composite key cannot see a revocation), secret non-disclosure as a pure rule |
| Specification section 5 | `Integration`: `DRAFT -> CONFIGURED -> TESTING -> ACTIVE`; a `\-> FAILED` branch whose backslash (column 21) sits between `CONFIGURED` (ends column 18) and `TESTING` (starts column 23), so its source is ambiguous (A-1); `ACTIVE -> DEGRADED -> ACTIVE`; `-> DISABLED` continuing from `ACTIVE`. `WebhookDelivery`: `PENDING -> SENT -> ACKNOWLEDGED`, `\-> RETRYING -> FAILED_FINAL` branching right after `SENT`. No arrow out of `FAILED`, no `RETRYING -> SENT` |
| Sections 6, 7, 17 | Six invariants; ten commands (no degrade, recover, retest or rotate command); "Provider outage degrades integration and retries"; "Provider/network ambiguity never becomes assumed success" |
| FIX-ECO-006 (merged) | `DeliveryOutcome` kinds `ACKNOWLEDGED` (2xx), `REFUSED_BEFORE_SEND` (nothing sent, no attempt counted), `NOT_DELIVERED`, `REJECTED`, `AMBIGUOUS`; `deliveryStateAfter` maps a pre-send refusal to `FAILED_FINAL` "from `PENDING` (never through `SENT`)", a 2xx to `ACKNOWLEDGED`, retryable or ambiguous to `RETRYING` while attempts remain else `FAILED_FINAL`, a refusal to `FAILED_FINAL`. Its plan section 7 hands FIX-ECO-002/004 "binding FIX-ECO-003's machine to `deliveryStateAfter`". `testConnection` answers `{ healthy }` or throws a provider failure |
| Precedent | FIX-ENG-003 (`domains/engagement/src/domain/state-machines/**`): tables in `transitions.ts`, pure operations returning `{ change, transition }`, minted changes checked by the repositories, a `machines.test.ts` that parses section 5 and drives every (state, operation) pair through the real operation, `plan-table.test.ts`, `sources.test.ts`, no migration. FIX-COM-003 the same shape |
| Claude prompt | None for Wave 10; the requirement, the specification, the register, the outline and the precedents are the inputs |

Nothing stops the work. No ADR is needed: no technology, vendor, boundary or deployable changes; the specification arrows are added by a dated amendment under the standing delegation (D-3, D-4).

## 2. Specification section 24 decision list

| Item | For FIX-ECO-003 |
| --- | --- |
| aggregate | `Integration` and `WebhookDelivery` (FIX-ECO-001 D-1) |
| command/query | None. Pure operations the FIX-ECO-002 commands and FIX-ECO-004 jobs call |
| state transition | Section 3: eleven integration rows, seven delivery rows |
| invariants | Section 5: 1 to 6 as pure rules or structural scans |
| authorization | None (no route). The actor kind (staff or automation) is an input of the health moves and disable (D-8) |
| policy | The OD-W10-11 hook, unnamed: no automatic transition (D-8). The retry setting is an input (D-6) |
| persistence owner | `ecosystem`; no migration (D-11) |
| sync dependencies | None called. Integration state and the entitlement are facts the caller reads in its transaction (D-7) |
| published events | None (FIX-ECO-004); each operation returns a transition record for its outbox |
| consumed events | None |
| idempotency | Rules on the delivery id and the partner's event id (invariant 3); `aggregate_operations` is FIX-ECO-002's |
| audit | None written; records carry closed values and ids for FIX-ECO-002's audit |
| failure behavior | Stable refusals (D-12); every unknown fails closed; ambiguity is never acknowledged (D-5) |
| tests | Section 6 |

## 3. Transition tables

The code tables are `domains/ecosystem/src/domain/state-machines/transitions.ts`; `plan-table.test.ts` reads these rows and the code and fails when they differ. `machines.test.ts` parses specification section 5 and the dated amendment and holds each table's (from, to) pairs **equal** to the drawing's unambiguous arrows plus the amendment's, with the ambiguous `FAILED` branch resolved to exactly one of its candidates. A pair not listed is refused with `ECOSYSTEM_INVALID_STATE_TRANSITION`.

### Integration

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `DRAFT` | `configureIntegration` | `CONFIGURED` | Section 5 chain; section 7 `ConfigureIntegration` |
| `CONFIGURED` | `startIntegrationTest` | `TESTING` | Section 5 chain; section 7 `TestIntegration` |
| `TESTING` | `activateIntegration` | `ACTIVE` | Section 5 chain; section 7 `ActivateIntegration`; passed test only (D-5) |
| `ACTIVE` | `degradeIntegration` | `DEGRADED` | Section 5; staff command `DegradeIntegration` by amendment (D-8) |
| `DEGRADED` | `recoverIntegration` | `ACTIVE` | Section 5; staff command `RecoverIntegration` by amendment (D-8) |
| `ACTIVE` | `disableIntegration` | `DISABLED` | Section 5; section 7 `DisableIntegration`; staff only (D-8) |
| `TESTING` | `failIntegrationTest` | `FAILED` | Amendment 2026-12-01 resolves the A-1 branch (D-3); `TestIntegration` |
| `FAILED` | `configureIntegration` | `CONFIGURED` | Amendment 2026-12-01 (D-3): reconfigure |
| `FAILED` | `startIntegrationTest` | `TESTING` | Amendment 2026-12-01 (D-3): retest |
| `DEGRADED` | `disableIntegration` | `DISABLED` | Amendment 2026-12-01 (D-3) |
| `DISABLED` | `configureIntegration` | `CONFIGURED` | Amendment 2026-12-01 (D-3) |

`DRAFT` is initial. No state is terminal; `DISABLED` comes back only through `CONFIGURED`, a test and an activation.

### WebhookDelivery

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `PENDING` | `dispatchDelivery` | `SENT` | Section 5 chain; `DeliverWebhook`; recheck of D-7 |
| `SENT` | `acknowledgeDelivery` | `ACKNOWLEDGED` | Section 5 chain; confirmed answer only (D-5) |
| `SENT` | `scheduleDeliveryRetry` | `RETRYING` | Section 5 branch; retry due (D-6) |
| `RETRYING` | `abandonDelivery` | `FAILED_FINAL` | Section 5 branch; a pre-send refusal at the retry (D-4) |
| `RETRYING` | `resendDelivery` | `SENT` | Amendment 2026-12-01 (D-4): the retry is made; recheck of D-7 |
| `SENT` | `failDelivery` | `FAILED_FINAL` | Amendment 2026-12-01 (D-4): a definite refusal or the last attempt (D-6) |
| `PENDING` | `refuseDeliveryBeforeSend` | `FAILED_FINAL` | Amendment 2026-12-01 (D-4); FIX-ECO-006 D-8 pre-send refusal |

`PENDING` is initial. `ACKNOWLEDGED` and `FAILED_FINAL` are terminal.

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-ENG-003 shape: pure functions of the loaded aggregate and explicit inputs, each returning the minted change `{ id, state, version-read }` and one frozen `TransitionRecord` (aggregate, operation, id, version read, from, to; plus the actor on health moves, the answer class on answer moves, the final reason and `escalate: true` on every move into `FAILED_FINAL`, the retry setting and attempts made), or throwing having written nothing. No clock, no database, no environment, no import beyond `@fixora/platform-errors` and own modules (`sources.test.ts`). The table is checked first, so an illegal pair is always the transition refusal | Methods on aggregate classes; a transition service | FIX-ECO-002 loads, calls, saves under the version, audits, in one transaction |
| D-2 | No status written except through an operation (specification section 5: "Controllers MUST NOT set status fields directly") | **Minted changes** (FIX-ENG-003 D-2): every change is frozen and registered in a module-private `WeakSet`; `saveIntegrationState` and `saveDeliveryState` refuse any other with a `TypeError` before any statement (a hand-built object, a spread copy). `sources.test.ts`: only the two operation modules import `mintChange`, the repositories take only `isMintedChange`, only tests reach `minted.test-support.ts`, no non-test source outside `transitions.ts` names a target state, and no SQL but the two save statements writes a `state` column. The FIX-ECO-001 suites mint their persistence probes through `testChange`. **No hand-off to FIX-ECO-002 is needed for this:** the only state setters are routed through the machines now | A legal-edge trigger (a migration duplicating the table, FIX-ENG-003 D-12); a hand-off leaving the setters open | FIX-ECO-002 can persist only what a rule returned |
| D-3 | A-1, the `Integration` edges | Adopted (engineering reading, owner's standing rule): `FAILED` leaves `TESTING` only (a failed test; a configuration the command refuses moves nothing); out of `FAILED` by reconfigure (`-> CONFIGURED`) or retest (`-> TESTING`); `DEGRADED -> DISABLED` exists (switch off a misbehaving partner without recovering it first); `DISABLED -> CONFIGURED` exists (back only through a new test). Nothing else: no `DISABLED -> ACTIVE`, no disable of a never-operating integration, no `ACTIVE -> TESTING`. Commands: `ConfigureIntegration`, `TestIntegration` (start, retest and the failed result), `ActivateIntegration`, `DisableIntegration`, and new staff commands `DegradeIntegration`, `RecoverIntegration`, `RotateIntegrationCredential` (a child write, no state move). Recorded in the amendment | `CONFIGURED -> FAILED` (no event of a configured integration is a "failure" that is not a refused command); `FAILED` terminal (a transient partner fault would need a new integration) | FIX-ECO-002 commands |
| D-4 | A-2, the `WebhookDelivery` edges and what `SENT` means | `SENT` = an attempt was made: the request may have reached the partner. Order of one attempt (bound to FIX-ECO-006 D-8): the gate `assertAttemptPermitted` (D-7) runs **before the call only**; the transport attempts with the delivery's own id; then in one transaction a pre-send refusal ends `PENDING -> FAILED_FINAL` (or `RETRYING -> FAILED_FINAL`, `abandonDelivery`) and **never passes through `SENT`**, otherwise `dispatchDelivery` / `resendDelivery` record the attempt and the answer step follows. **Recording an attempt that was made is never refused by deliverability** (review m1): both take the delivery only, so an entitlement revoked or an integration disabled between the call and the recording cannot hide an attempt that may have reached the partner (the amendment's `SENT` definition; Constitution section 23). A crash between the call and the commit leaves the delivery where it was; the next attempt carries the same id, which the receiver deduplicates (invariant 3; FIX-ECO-006's documented departure from ADR-0019). Added arrows: `RETRYING -> SENT` (the retry; without it no retry could succeed), `SENT -> FAILED_FINAL` (a definite refusal or the last attempt, without a fabricated `RETRYING` entry; FIX-ECO-006 `deliveryStateAfter` already maps there), `PENDING -> FAILED_FINAL` (pre-send refusal, outline section 9). `NOT_DELIVERABLE` must be shown by refusing facts (`STILL_DELIVERABLE` otherwise), so automation cannot fail a deliverable delivery by assertion | `SENT` written before the call (FIX-ENG-003 D-4): a transport pre-send refusal would then pass through `SENT`, contradicting FIX-ECO-006's binding requirement | FIX-ECO-002 `DeliverWebhook`, FIX-ECO-004 `WebhookDeliveryRetry` |
| D-5 | What `ACKNOWLEDGED` means; ambiguity (AC-2; Constitution section 23; OD-W10-09 A) | `classifyDeliveryAnswer` is **total**: `CONFIRMED` only for `{ kind: 'ACKNOWLEDGED', status }` with an integer status 200 to 299; `NOT_DELIVERED`, `REJECTED` as stated; **everything else is `AMBIGUOUS`** (timeout, lost answer, invalid answer, `ACKNOWLEDGED` without a 2xx, a lower-case kind, an unknown kind, a pre-send refusal after an attempt, `null`, a bare string or number). `acknowledgeDelivery` refuses anything not `CONFIRMED` (`ANSWER_NOT_CONFIRMED`) and `deliveryAnswerStep` never names it for such an answer. An ambiguous answer is retried with the same id while the setting allows, else ends `FAILED_FINAL`. Tests: nineteen non-confirmed answers, each refused and each never stepping to acknowledgement at any attempt count or setting. The integration test answer: `PASSED` only for `healthy === true`; anything else (a provider failure passed as `null`, `healthy: false`, `'true'`) is `NOT_PASSED`, so an ambiguous probe never activates and fails the test instead | An `UNRESOLVED` class that leaves the delivery `SENT` (FIX-ENG-003 D-5): the receiver deduplicates by id, so a retry is safe here, unlike a notice | FIX-ECO-006 outcomes as the input |
| D-6 | Retry and `FAILED_FINAL` (OD-W10-09 A; OD-W10-14 A) | `deliveryAnswerStep(answer, attemptsMade, retrySettings)` decides the one move due from `SENT`: confirmed acknowledges; `REJECTED` ends (`PARTNER_REJECTED`); retryable or ambiguous retries while `maxAttempts` is a positive safe integer and `attemptsMade < maxAttempts`, else ends (`RETRY_SETTINGS_UNCONFIGURED`, `RETRY_BUDGET_EXHAUSTED`). **No number is chosen**: the setting is FIX-ECO-006's named engineering setting, an input here; a missing or malformed setting means no retry (nothing more leaves). `scheduleDeliveryRetry` and `failDelivery` each refuse when the other is due. **`FAILED_FINAL` is terminal for automation and for the machine**: no arrow leaves it; every entry carries `escalate: true` and its reason, and the person's resolution is the governed, audited command of OD-W10-14 A (FIX-ECO-004, FIX-ECO-005), which records a resolution and moves no state | A staff arrow out of `FAILED_FINAL` now (no command or source names one) | FIX-ECO-004 binds the setting |
| D-7 | The recheck before an attempt; `DISABLED` (invariant 6; OD-W10-12 A) | Only `ACTIVE` and `DEGRADED` operate (`OPERATING_INTEGRATION_STATES`): a `DISABLED` integration, or one never activated, delivers nothing (the pre-call gate `assertAttemptPermitted` refuses `ECOSYSTEM_DELIVERY_NOT_PERMITTED`, `INTEGRATION_NOT_OPERATING`, so no attempt is made; it also refuses any delivery not `PENDING` or `RETRYING` by the table) and accepts no inbound event (`assertInboundAccepted`, `ECOSYSTEM_INBOUND_NOT_ACCEPTED`). A `DEGRADED` integration still delivers (section 17: "degrades integration and retries"). The entitlement must be the one the delivery names, of its partner, for its event type, and never revoked (`revokedAt` and `revokedByUserId` both null; any revocation, whatever its time, is final; a re-grant is a new row the delivery does not name): else `ENTITLEMENT_NOT_CURRENT`. Facts of another integration are the caller's `TypeError` | Delivering from `TESTING` (a test is the port's `testConnection`, not a delivery) | FIX-ECO-002 reads the integration and the entitlement and calls the gate before the transport call, never in the recording transaction (review m1) |
| D-8 | Automatic health moves (OD-W10-11 A) and disable | `degradeIntegration` and `recoverIntegration` take an actor `{ kind: 'STAFF' \| 'AUTOMATION' }`; automation is refused `ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED` (`HEALTH_POLICY_UNNAMED`) while `INTEGRATION_HEALTH_POLICY.policyName` is `null`, which it is: **the rule hook names OD-W10-11 and no value**; the requirement that names the value replaces the hook. `disableIntegration` refuses automation always (`STAFF_ONLY`: no policy lets automation disable). The actor is recorded on the transition | A fixed threshold (an invented value; OD-W10-11 B rejected) | The OD-W10-11 value's requirement |
| D-9 | Invariants 1 to 3 | **1** (adapters only) is structural: the FIX-ECO-001 boundary scan allows no import but own modules, the platform and `node:crypto`, and `invariants.test.ts` scans every production source for `fetch(`, `node:http(s)`, `net`, `tls`, `dns`, `undici`, `axios`, `WebSocket` (with plants). **2** `assertExternalProvenance`: source (label format), external id and source version (tokens) and last-synced time (a valid `Date`) all present, else `ECOSYSTEM_PROVENANCE_INCOMPLETE` naming the field. **3** `deliveryIdempotencyKey` (the delivery's own id, the same on every attempt), `deliveryCreateStep` (one delivery per event per endpoint: `CREATE` or `ALREADY_CREATED`), `inboundEventKey` (partner + partner event id; an event without an id is refused `EVENT_ID_MISSING`) and `inboundStep` (`PROCESS` or `DUPLICATE`) | | FIX-ECO-002 `RecordInboundWebhook`, FIX-ECO-004 consumer |
| D-10 | Invariants 4 to 6 | **4** (outage isolation; "no Ecosystem transition is a precondition of a core command"): `deliveryAnswerStep` names delivery operations only, so a partner answer never moves the integration; automation never degrades (D-8); and a workspace scan holds that no `domains/*`, `platform/*` or `packages/*` package depends on `@fixora/domain-ecosystem` (only the composition roots in `apps/`), and the public entry exports vocabularies only (FIX-ECO-001 contract test). **5** `credentialReferenceView` (id, integration, purpose, endpoint, registration and retirement only: never the variable name, which is CONFIDENTIAL and could hold a mistyped secret, FIX-ECO-001 D-7 residual risk) and `disclosureFindings` / `assertNoSecretDisclosure` (a key naming a secret or a variable name, or a value in the `INTEGRATION_SECRET_` format, nested and cyclic-safe; the error names the path, never the value). **6** `isEntitlementCurrent`, `assertDeliveryCreatable` (**the FIX-ECO-001 hand-off**: a delivery is created only under a current entitlement) and the D-7 recheck (a revocation stops the next attempt) | Showing the variable name to staff in ordinary reads (FIX-MGMT-009: "secrets never shown after creation") | FIX-ECO-002 query DTOs; FIX-ECO-004 create |
| D-11 | Migration | **None.** Every rule is enforceable in code (D-2); the schema already holds the state sets, the version and the entitlement chain. A legal-edge trigger would duplicate the table in SQL (FIX-ENG-003 D-12) | A trigger; a CHECK tying `state` to evidence (no evidence column exists) | |
| D-12 | Errors | Six codes, owner `FIX-ECO-003`, list `ECOSYSTEM_RULE_ERRORS`: `ECOSYSTEM_INVALID_STATE_TRANSITION` (409; `details` aggregate, from, operation), `ECOSYSTEM_PRECONDITION_NOT_MET` (409; `details.precondition`: `TEST_NOT_PASSED`, `TEST_PASSED`, `ANSWER_NOT_CONFIRMED`, `ANSWER_CONFIRMED`, `RETRY_NOT_DUE`, `RETRY_STILL_ALLOWED`, `STILL_DELIVERABLE`), `ECOSYSTEM_DELIVERY_NOT_PERMITTED` (422, POLICY; `INTEGRATION_NOT_OPERATING`, `ENTITLEMENT_NOT_CURRENT`), `ECOSYSTEM_AUTOMATIC_TRANSITION_NOT_PERMITTED` (422, POLICY; `HEALTH_POLICY_UNNAMED`, `STAFF_ONLY`), `ECOSYSTEM_INBOUND_NOT_ACCEPTED` (409; `INTEGRATION_NOT_OPERATING`, `EVENT_ID_MISSING`), `ECOSYSTEM_PROVENANCE_INCOMPLETE` (422, VALIDATION; `details.field`). Fixed messages; closed `details`. A malformed argument is a `TypeError` | | FIX-ECO-002 lists them in the API contract |

## 5. Acceptance criteria mapped to tests

All under `domains/ecosystem/src`.

| Criterion | Test |
| --- | --- |
| AC-1 Every allowed edge has a test; every disallowed edge is refused with its stable code | `domain/state-machines/machines.test.ts` (tables equal section 5 + amendment; 49 integration and 35 delivery (state, operation) pairs through the real operations; every (from, to) pair); `plan-table.test.ts`; `integration-operations.test.ts`, `delivery-operations.test.ts` (each edge's evidence) |
| AC-2 A timeout or an unknown answer never produces `ACKNOWLEDGED` | `delivery-operations.test.ts` "AC-2" block (classifier; nineteen non-confirmed answers refused and never stepped to acknowledgement; a timeout retried with the same id or ended) |
| AC-3 Each invariant has a test that fails when the rule is removed by hand | `invariants.test.ts` (one block per invariant, plus `DISABLED`); section 8 |
| AC-4 The A-1 / A-2 amendment is drafted with the plan | `docs/04-domains/13-ecosystem.md`, "Amendment 2026-12-01"; `machines.test.ts` parses it |
| Hand-off: entitlement current at creation | `invariants.test.ts` invariant 6 (seven non-current cases refused; a revocation stops the next attempt) |
| No status written directly | `sources.test.ts`; `infrastructure/repositories/state-save.integration.test.ts` (a forged or copied change refused before any statement, real PostgreSQL; two moves from one read: `VERSION_CONFLICT`) |
| OD-W10-11, OD-W10-14 | `integration-operations.test.ts` (automation refused; staff only disables); `delivery-operations.test.ts` (every `FAILED_FINAL` entry flagged); `machines.test.ts` (nothing leaves `FAILED_FINAL`) |

## 6. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W10-11 (adopted A; value open) | No automatic degrade or recovery | `INTEGRATION_HEALTH_POLICY.policyName` is `null`; automation is refused (D-8) |
| OD-W10-12 (adopted A) | Deny by default | Applied (D-7, D-10) |
| OD-W10-14 (adopted A) | A person resolves | `FAILED_FINAL` terminal and flagged; the resolution command is FIX-ECO-004/005's (D-6) |
| OD-W10-09 (adopted A) | Retry count, backoff, timeout are FIX-ECO-006's settings | An input; none chosen here; missing means no retry (D-6) |
| OD-W10-09 A wording (review m2, **for the lead to ratify**) | OD-W10-09 A says "a timeout or lost answer is `RETRYING`, never acknowledged". This build sends an ambiguous answer `SENT -> FAILED_FINAL` (`RETRY_SETTINGS_UNCONFIGURED` or `RETRY_BUDGET_EXHAUSTED`) when no retry setting exists or the attempts are spent, as FIX-ECO-006's `deliveryStateAfter` already does. A **deliberate divergence** from the letter: the safer reading (nothing more leaves Fixora without a setting; the budget is finite; the delivery is still never acknowledged and is flagged for a person, OD-W10-14 A) | Kept; ambiguity still never becomes `ACKNOWLEDGED` |

No new register entry: every value used is decided or held as a placeholder above. Nothing is invented.

## 7. Hand-offs

- **FIX-ECO-002:** the commands load, call these operations, save the minted change under the version, and audit the transition record; add `DegradeIntegration`, `RecoverIntegration` (staff, D-8) and `RotateIntegrationCredential` (D-3) to its command list; call `assertAttemptPermitted` with freshly read facts **before** the transport call and record the attempt with `dispatchDelivery` / `resendDelivery` afterwards without re-checking deliverability (review m1; a refusal at the gate ends the delivery with `refuseDeliveryBeforeSend` / `abandonDelivery`, `NOT_DELIVERABLE`); return `credentialReferenceView` (D-10) and pass every read model through `assertNoSecretDisclosure`; `RecordInboundWebhook` calls `assertInboundAccepted`, `inboundEventKey`, `inboundStep` and `assertExternalProvenance`; an attempt counter column (FIX-ECO-006 hand-off) supplies `attemptsMade`.
- **FIX-ECO-004:** the consumer calls `assertDeliveryCreatable` in the transaction of `createDeliveryForEvent` (FIX-ECO-001 hand-off) and `deliveryCreateStep`; `WebhookDeliveryRetry` follows the D-4 order (gate before the call, recording never gated) with `deliveryAnswerStep` (it replaces `deliveryStateAfter` as the state decision; `countsAsAttempt` still counts); the staff resolution of a flagged `FAILED_FINAL` (OD-W10-14 A) moves no state.
- **The OD-W10-11 value's requirement:** replaces the hook of D-8 with the policy reference and its evaluation.

## 8. Break-by-hand record

Each rule broken once by a scripted one-edit mutation (`eco003-break.py` in the builder scratchpad), the named test run, the file restored; `git status` afterwards shows only the intended changes. 27 of 27 failed as required (B26, B27 and the re-run of B18 after the review fix).

| # | Rule | Mutation | Test that failed |
| --- | --- | --- | --- |
| B1 | Table equals the amended specification | drop the `DEGRADED -> DISABLED` row | `machines.test.ts` |
| B2 | No illegal edge | add `FAILED -> ACTIVE` | `machines.test.ts` |
| B3 | `FAILED_FINAL` terminal (OD-W10-14) | add `FAILED_FINAL -> SENT` | `machines.test.ts` |
| B4 | `ACKNOWLEDGED` needs a 2xx | classifier returns `CONFIRMED` for any `ACKNOWLEDGED` | `delivery-operations.test.ts` |
| B5 | An unknown answer is ambiguous | the classifier's default returns `CONFIRMED` | `delivery-operations.test.ts` |
| B6 | `acknowledgeDelivery` needs a confirmed answer | check removed | `delivery-operations.test.ts` |
| B7 | Retry budget | `>=` to `>` | `delivery-operations.test.ts` |
| B8 | OD-W10-11: no automatic health move | the hook's negation removed | `integration-operations.test.ts` |
| B9 | Disable is staff only | the actor check made unreachable | `integration-operations.test.ts` |
| B10 | Activation needs a passed test | check removed | `integration-operations.test.ts` |
| B11 | Invariant 2 | source version check made `true` | `invariants.test.ts` |
| B12 | Invariant 3, inbound | `inboundStep` always `PROCESS` | `invariants.test.ts` |
| B13 | Invariant 3, outbound | `deliveryCreateStep` always `CREATE` | `invariants.test.ts` |
| B14 | Invariant 4 | `domains/engagement/package.json` depends on `@fixora/domain-ecosystem` | `invariants.test.ts` |
| B15 | Invariant 5, view | `credentialReferenceView` includes the variable name | `invariants.test.ts` |
| B16 | Invariant 5, value scan | the variable-format value check removed | `invariants.test.ts` |
| B17 | Invariant 6, revocation time | `revokedAt === null` removed | `invariants.test.ts` |
| B18 | Invariant 6, pre-call gate | the entitlement recheck removed | `delivery-operations.test.ts` (review m3 test) |
| B19 | `DISABLED` delivers nothing | `DISABLED` added to the operating states | `invariants.test.ts` |
| B20 | `DISABLED` accepts no inbound | the inbound refusal made unreachable | `invariants.test.ts` |
| B21 | Invariant 1 | a `fetch(` planted in `answers.ts` | `invariants.test.ts` |
| B22 | `NOT_DELIVERABLE` must be shown | the `STILL_DELIVERABLE` refusal replaced by a move | `delivery-operations.test.ts` |
| B23 | Minted change, integration save | `isMintedChange(change) \|\| true` | `state-save.integration.test.ts` (PostgreSQL) |
| B24 | Minted change, delivery save | the same | `state-save.integration.test.ts` (PostgreSQL) |
| B25 | The amendment drives the table | `DEGRADED -> DISABLED` removed from the amendment text | `machines.test.ts` |
| B26 | Review m1: the gate runs before the call | `assertDeliverable` removed from `assertAttemptPermitted` | `delivery-operations.test.ts` |
| B27 | Review m1: recording an attempt is never gated | `dispatchDelivery` takes facts again and re-checks deliverability | `delivery-operations.test.ts` ("review m1" test) |

## 9. Validation (real numbers)

Run on 2026-12-01 in the builder worktree, Node 24.21.0, PostgreSQL 16 (database `fixora_test_eco`).

| Gate | Result |
| --- | --- |
| `domains/ecosystem` lint | clean |
| `domains/ecosystem` typecheck | clean |
| `domains/ecosystem` unit (`vitest run`) | 17 files, 268 tests passed (after the review fix) |
| `domains/ecosystem` contract | 6 tests passed |
| `domains/ecosystem` integration (`DATABASE_URL=.../fixora_test_eco`) | 7 files, 49 tests passed (the new `state-save.integration.test.ts` included) |
| `pnpm format:check` | all files formatted |
| `pnpm test:architecture` | 42 of 42 tasks successful |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `pnpm run contracts:validate`, `pnpm run events:validate` | exit 0 (unchanged) |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (233 files) |
| `node --test scripts/*.test.mjs` (`turbo.json` changed) | 302 of 303 passed; the one failure is `PROGRESS_STATUS_MISMATCH`: the requirement file says IN PROGRESS and the progress report does not, because a builder does not edit `docs/progress/**`; the lead's `node scripts/reconcile.mjs --sync` in the pull request clears it |
| Break-by-hand | 27 of 27 mutations failed their named test (section 8); tree restored |
| `pnpm run db:validate`, migrations gate | not run: no migration (D-11) |

## Review record (tier STANDARD, independent review of head `0731f46d`, 2026-12-01)

No blocker, no major. Fixed in the second commit of the branch.

| Id | Finding | Outcome |
| --- | --- | --- |
| m1 | `dispatchDelivery` / `resendDelivery` re-ran the deliverability check on facts read in the recording transaction: a revocation or a disable between the transport call and the recording would leave an attempt that was made unrecorded, with only the "nothing was sent" exit (the amendment's `SENT` definition; Constitution section 23) | **Fixed.** New pre-call gate `assertAttemptPermitted(delivery, facts)`; `dispatchDelivery(delivery)` and `resendDelivery(delivery)` record an attempt without any deliverability check. Test "review m1" (recording after a revocation or disable still gives `SENT`; the recorders take one argument). D-4, D-7 and the FIX-ECO-002/004 hand-offs updated. Broken by hand: B26, B27 |
| m2 | OD-W10-09 A says a timeout or lost answer is `RETRYING`; the code ends an ambiguous answer `FAILED_FINAL` when no retry setting exists or the budget is spent | **Documented, kept** (the safer behaviour): section 6 states the divergence for the lead to ratify |
| m3 | No direct test for an attempt under a revoked entitlement at the pre-call check | **Fixed.** Test "review m3" (first attempt and retry refused `ENTITLEMENT_NOT_CURRENT`); B18 re-run against it |
| m4 | The status stays IN PROGRESS on the branch | **Lead's step:** the pull request sets DONE and runs `node scripts/reconcile.mjs --sync` (owner decision 2026-11-29) |

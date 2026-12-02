# FIX-ENG-003 - Implementation Record

**Requirement:** `docs/requirements/wave-7/FIX-ENG-003.md` (READY; IN PROGRESS on this branch). Review tier STANDARD (one independent reviewer, 2026-11-25; record at the end): the change is pure domain rules with no migration, route, permission, event, contract, provider or personal-data store, so the HIGH triggers of the earlier Engagement and Service Execution records (a migration, CONFIDENTIAL records, a retention change) do not apply; the one specification change (the two arrows of D-3) went to the engineering lead, who ratified it on 2026-11-25.
**Branch:** `req/FIX-ENG-003-engagement-state-machine`, worktree `/Users/nawaz/projects/fixora-eng003`, from `origin/main` at `0a8b7acf` (FIX-ENG-001 merged as migration `0059`). Not pushed; no pull request yet.
**Early start:** founder round 19 (OD-W7-02) lets the messaging foundation (FIX-ENG-001, FIX-ENG-003, FIX-ENG-002) run beside Wave 5.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; founder round 19: OD-W7-03 option B (in-app plus email; email switched off until counsel and a provider), OD-W7-06 option A (private feedback only: no star score, nothing published, nothing shown to the contractor as a rating; referrals Wave 9), OD-W7-07 (sign-off means the work was done as described; no auto-close), OD-W7-08 (record facts, no scores), OD-W7-04 / FD-13 (homeowner-entered warranty only; not this requirement's concern); lead-adopted OD-W7-18 option A (the catalogue is FIX-ENG-002's) and OD-W7-19 option A (a failed notice stays `FAILED_FINAL` with its reason; a person sees it). Open, with fail-closed placeholders kept here: OD-W7-10 (no time-based send; no external message without a quiet-hours configuration), OD-W7-12 and OD-W7-18 on "non-essential" (every notice needs a positive consent and preference check), OD-ENG-001-01 (no feedback content stored, so no submission), OD-ENG-001-03 (no suppression lift: a suppression stays in force).
**Edits:** `domains/engagement/**` (the rules, their tests, the minted-change check in two repositories and the matching edits of the FIX-ENG-001 repository tests, README), `turbo.json` (one test input), one dated amendment note in `docs/04-domains/09-engagement.md` (D-3, D-9, D-10), two new entries in `docs/execution/wave-7/founder-decisions-needed.md`, the requirement status line, this plan. **No migration** (D-12), no contract, no manifest change, no route, no event, no job, no provider SDK, no network call, no `apps/**`, no `docs/progress/**`.

## 1. Check before building (facts read on `origin/main` at `0a8b7acf`)

| Step | Finding |
| --- | --- |
| Dependency | FIX-ENG-001 merged: migration `0059_engagement-foundation.sql`, eight tables, `notifications.state` CHECK with the seven section 5 values, `reviews.state` with `REQUESTED` and `SUBMITTED` and the `reviews_submission_undecided_check` (OD-ENG-001-01), the guard triggers (identity fixed, results written once, append-only template versions and suppressions, no delete), six repositories; `saveNotification` and `saveReview` write any state they are given ("which moves are legal is FIX-ENG-003's"); `delivery_attempts.outcome_code` is an opaque code ("the outcome vocabulary is FIX-ENG-003 and FIX-ENG-006's") |
| Specification section 5 | `Notification: CREATED -> QUEUED -> SENT -> DELIVERED` and, on the next line, `\-> FAILED -> RETRYING -> FAILED_FINAL`. The backslash sits at column 20, one column left of `SENT` (column 21); the requirement reads it as `SENT -> FAILED` ("with `SENT -> FAILED -> RETRYING -> FAILED_FINAL`"). Six arrows. `RETRYING` has one exit, `FAILED_FINAL`: as drawn a retry can never succeed, and a failure that must not be retried has to pass through `RETRYING` (D-3). `Review: REQUESTED -> SUBMITTED -> MODERATED/PUBLISHED where applicable` |
| Specification sections 6, 7, 16, 17 | Invariants 1 to 6; commands `CreateNotification`, `QueueNotification`, `SendMessage`, `RecordDeliveryStatus`, `SubmitReview`; jobs `SendNotification`, `RetryDelivery`, `ProcessProviderDeliveryWebhook`; "Provider/network ambiguity never becomes assumed success"; "Never broaden contact eligibility to improve delivery" |
| Constitution sections 5 and 23 | Section 5: state changes only through explicit operations; illegal transitions fail explicitly. Section 23: "Ambiguous external outcomes MUST remain ambiguous until reconciled", "notification queued != delivered"; review requests continue safely |
| FIX-ENG-001 hand-offs (plan section 7) | The `Notification` and `Review` machines; the outcome vocabulary and when a failure is final; the retry rule; whether private feedback needs abuse moderation (`MODERATED` not built); the suppression lift once OD-ENG-001-03 is decided |
| Precedent | FIX-SVC-003 (`docs/implementation/FIX-SVC-003-plan.md`, `domains/service-execution/src/domain/state-machines`): tables in `transitions.ts`; pure operations returning `{ change, transition }`; a `machines.test.ts` that parses section 5 and drives every (state, operation) pair through the real operation; `plan-table.test.ts`; `sources.test.ts`; no transition service; no legal-edge trigger (D-11 there) |
| Claude prompt | None for Wave 7 (`docs/prompts/` holds waves 0 to 2). The requirement, the specification, round 19, the register and the precedents are the inputs |

Nothing stops the work. No ADR is needed: no technology, vendor or boundary changes; two section 5 arrows are added by a dated amendment note under the owner's standing delegation for specification amendments (D-3), stated here and in the report, not silently.

## 2. Specification section 24 decision list

| Item | For FIX-ENG-003 |
| --- | --- |
| aggregate | `Notification` (with its `DeliveryAttempt` children) and `Review` (FIX-ENG-001 D-1) |
| command/query | None. Pure operations the FIX-ENG-002 commands and the FIX-ENG-004 / FIX-ENG-006 jobs call |
| state transition | Section 3: eight notification rows (six drawn, two by amendment), one review row |
| invariants | Section 5: each of 1 to 6 as a pure rule |
| authorization | None (no route; FIX-ENG-002 and FIX-ENG-005). No actor is an input: every move is a system step |
| policy | None evaluated. The retry budget is an input (D-7); quiet hours have no configuration (D-9) |
| persistence owner | `engagement`; no migration (D-12) |
| sync dependencies | None called. Consent, preference and suppressions are inputs the caller reads (D-8) |
| published events | None (FIX-ENG-004). Each operation returns a `TransitionRecord` for its outbox |
| consumed events | None |
| idempotency | Unchanged: `engagement.aggregate_operations`, used by FIX-ENG-002 |
| audit | None written; transition records carry closed values and ids for FIX-ENG-002's audit |
| failure behavior | Stable refusals (D-13); every unknown fails closed; an ambiguous outcome stays `SENT` |
| tests | Section 6 |

## 3. Transition tables

The code tables are `domains/engagement/src/domain/state-machines/transitions.ts`; `plan-table.test.ts` reads these rows and the code and fails when they differ. `machines.test.ts` parses specification section 5 and its dated amendments and holds the notification (from, to) pairs **equal** to their arrows, and the review pairs equal to the section 5 arrows minus exactly those into `MODERATED` and `PUBLISHED`. A pair not listed is refused with `ENGAGEMENT_INVALID_STATE_TRANSITION`.

### Notification

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `CREATED` | `queueNotification` | `QUEUED` | Section 5 chain; section 7 `QueueNotification` |
| `QUEUED` | `dispatchNotification` | `SENT` | Section 5 chain; section 7 `SendMessage`; invariants 2 and 4 (D-4, D-8) |
| `SENT` | `recordDelivered` | `DELIVERED` | Section 5 chain; section 7 `RecordDeliveryStatus`; section 17 (D-5) |
| `SENT` | `recordDeliveryFailed` | `FAILED` | Section 5 branch; `RecordDeliveryStatus` (D-5) |
| `FAILED` | `scheduleRetry` | `RETRYING` | Section 5 branch; section 16 `RetryDelivery` (D-7) |
| `RETRYING` | `abandonRetry` | `FAILED_FINAL` | Section 5 branch; invariants 2 and 6 (D-7, D-10) |
| `RETRYING` | `resendNotification` | `SENT` | Amendment 2026-11-24 (D-3); invariants 2 and 4 |
| `FAILED` | `failNotification` | `FAILED_FINAL` | Amendment 2026-11-24 (D-3); invariant 6 (D-10) |
| `QUEUED` | `refusePromotional` | `FAILED_FINAL` | Amendment 2026-12-02 (FIX-ENG-007 D-7): promotional notices only, not escalated (D-8) |

`DELIVERED` and `FAILED_FINAL` are terminal. `CREATED` is the initial state (the insert's default).

### Review

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `REQUESTED` | `submitReview` | `SUBMITTED` | Section 5; section 7 `SubmitReview`; refused until OD-ENG-001-01 (D-11) |

`SUBMITTED` is terminal: no `MODERATED` and no `PUBLISHED` (D-11). `REQUESTED` is initial.

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-SVC-003 shape: pure functions of the loaded aggregate and explicit inputs, each returning the change to save under the version it read and one `TransitionRecord` (aggregate, operation, id, version read, from, to; plus the delivery attempt id on the delivery moves and the final reason and escalation flag on the moves into `FAILED_FINAL`), or throwing having written nothing. No clock, no database, no import beyond `@fixora/platform-errors` and own modules (`sources.test.ts`). No transition service (FIX-SVC-003 D-2: FIX-ENG-002 owns the command shape) | Methods on aggregate classes; a `run*(tx)` service | FIX-ENG-002 loads, calls, saves in one transaction; FIX-ENG-004 publishes from the records |
| D-2 | No status column writable except through an operation (AC-3) | **Minted changes.** Every change an operation returns is frozen and registered in a module-private `WeakSet` (`state-machines/changes.ts`); `saveNotification` and `saveReview` refuse with a `TypeError` any change that is not registered, before any statement. A change cannot be built by hand, copied (`{ ...change }` is a new object) or altered (frozen). The insert never takes a state (the database default is the initial state). `sources.test.ts` holds that only state-machine modules and test files import the minting function, that no non-test source outside `transitions.ts` names a target state, and that no SQL outside the two repositories' save statements writes a `state` column. The FIX-ENG-001 repository suites mint their hand-made persistence probes through a test-only helper (`minted.test-support.ts`) the scan forbids in production code | A legal-edge trigger (a migration duplicating the table in SQL; FIX-SVC-003 D-11, FIX-FUL-003 D-2 rejected it); a repository that re-derives legality from `(from, operation)` (a legal edge could still be saved without its guard, e.g. `DELIVERED` with no evidence) | FIX-ENG-002 can only persist what a rule returned |
| D-3 | The two arrows the drawing lacks | **Ratified by the engineering lead 2026-11-25.** **Added by the dated amendment of 2026-11-24 in the specification:** `RETRYING -> SENT` (`resendNotification`: the retry is made; without it no retry can ever succeed, though section 16 names `RetryDelivery` and the requirement calls retry counts engineering configuration) and `FAILED -> FAILED_FINAL` (`failNotification`: a failure that will not be retried ends without a fabricated `RETRYING` entry, the brief's lesson 9). `machines.test.ts` reads section 5 plus amendment blocks, so the table is held equal to the amended specification. The drawn `RETRYING -> FAILED_FINAL` stays, for a retry abandoned at the recheck (D-7). No other arrow is added: notably none out of `QUEUED` other than to `SENT` (D-6) and none out of a terminal state | The drawing as is (retries could never succeed; non-retryable failures would pass through `RETRYING`); `FAILED -> RETRYING` for every failure (a false history entry) | FIX-ENG-004 `RetryDelivery` and FIX-ENG-006 |
| D-4 | What `SENT` means | `SENT` = an attempt was handed to the channel: the provider (or the inbox) may or may not hold it. `dispatchNotification` and `resendNotification` require the notification's delivery attempts with the **latest one open** (no outcome yet), numbered 1..n with no hole; the first send needs exactly one attempt, a resend at least two. a resend also takes the retry policy and is bounded by it (every earlier attempt exactly `FAILED_TRANSIENT`, at most `maxAttempts` attempts, the one being made included; review m2). So the caller appends the attempt (FIX-ENG-001 child write, under the version) and moves to `SENT` in the same transaction, then calls the channel immediately after the commit (the consent read must not go stale, review m1); the answer lands later (D-5). A timeout or a lost answer writes nothing, so the attempt stays open and the notice `SENT`, never more (section 17). **Limit (review m4):** the operations trust the aggregate and attempts the caller loaded; they cannot tell a fabricated aggregate from a loaded one. AC-3 holds for the write path: only a minted change is saved, and the compare-and-set on `version` at save is the guard against a stale or invented read | `SENT` only once the provider accepted (an ambiguous hand-off would then have no state at all) | FIX-ENG-006's adapter call order |
| D-5 | Delivery outcomes and ambiguity (section 17; AC-2; review M1, lead ruling 2026-11-25) | The outcome vocabulary FIX-ENG-001 D-7 left open: `DELIVERY_OUTCOMES = DELIVERED, FAILED_TRANSIENT, FAILED_PERMANENT, UNKNOWN` (engineering vocabulary, not a founder value). An attempt's outcome is written once (migration `0059`), so the rules separate two kinds of "not known": **no outcome (NULL)** is the open attempt: a timeout, a lost answer or one not yet received writes nothing, and a later provider fact may still be recorded on that attempt; **`UNKNOWN` is only a terminal provider answer that can never be mapped**, and it is a dead end for that attempt. `classifyOutcome(code)` is total: NULL is `OPEN`; exactly `DELIVERED` is delivered; `FAILED_TRANSIENT` and `FAILED_PERMANENT` are failures; `UNKNOWN` and any code outside the list are `UNRESOLVED`. `recordDelivered` needs the latest attempt delivered and `recordDeliveryFailed` a failure; an open one refuses both (`OUTCOME_PENDING`), an unresolved one too (`OUTCOME_UNRESOLVED`); the notice stays `SENT` (Constitution section 23). `deliveryOutcomeStep` (same classifier, lesson 7) returns the answer move due, `AWAIT_ANSWER` for an open attempt, or `NEEDS_PERSON` with `escalate: true`, reason `OUTCOME_UNRESOLVED` and the attempt id for an unresolved one: **no arrow carries an unresolved `SENT` notice**, so none is invented; it stays `SENT` and flagged, and what arrow (if any) should end it is a lead item under OD-ENG-003-01. An unresolved attempt is never delivered and never failed, so the notice can never be retried or permanently failed from it either. The database column stays opaque | A CHECK on `outcome_code` (a migration that fixes FIX-ENG-006's vocabulary early); `UNKNOWN` for a timeout (it would burn the write-once slot, so no later answer could ever be recorded: the M1 finding); an `ACCEPTED` outcome (it would shut out the later `DELIVERED` the same way) | FIX-ENG-006 |
| D-6 | A notice withheld at the first send | `dispatchNotification` refuses (`ENGAGEMENT_DELIVERY_NOT_PERMITTED`) when the recheck fails (D-8); nothing moves and the notice stays `QUEUED`. No arrow out of `QUEUED` to a final state is invented: what such a notice becomes (a final state with a reason, or held for a later recheck) is product mechanics registered as **OD-ENG-003-01** (lead). The refusal is non-retryable, so FIX-ENG-004's send job must not loop on it | `QUEUED -> FAILED_FINAL` now (an arrow no source draws; "failed" for a deliberate hold) | The decision adds one arrow by amendment |
| D-7 | Retry (section 16; "retry counts are engineering configuration") | `scheduleRetry` and `failNotification` are decided by one pure function, `failureStep(notification, attempts, retryPolicy)`: a retry is due exactly when the latest attempt is `FAILED_TRANSIENT`, a retry policy is configured and fewer than `maxAttempts` attempts exist (`maxAttempts` counts every attempt, the first included). Otherwise the notice ends `FAILED_FINAL` with the reason `FAILURE_PERMANENT`, `RETRY_POLICY_UNCONFIGURED` or `RETRY_BUDGET_EXHAUSTED`. Each operation refuses when the other is the due step (`RETRY_STILL_ALLOWED`, or the reason), so the path is deterministic. The policy is an input `{ policyName, policyVersion, maxAttempts }`; **no number is chosen here** (FIX-ENG-004 configures it with its job); a missing or malformed policy (`maxAttempts` not a positive safe integer, a name outside the platform policy-name format) means no retry (fail closed: less contact). **No upper cap is chosen** (review m6): validating the configuration's values, a cap included, is FIX-ENG-004's. `scheduleRetry`'s record carries the policy name, version and `maxAttempts` it used. Backoff is not a rule input: a time-based resend belongs to the job, and no time is read here. `abandonRetry` (`RETRYING -> FAILED_FINAL`, reason `NOT_ELIGIBLE`) is allowed exactly when the recheck at the retry refuses; `resendNotification` exactly when it passes | Choosing a retry count (the requirement leaves it to engineering configuration with its job); retrying a permanent failure | FIX-ENG-004 binds the configuration |
| D-8 | The recheck before delivery (invariants 1 and 2; section 17; OD-W7-12, OD-W7-18) | `deliveryEligibility(notification, facts)` runs on every move into `SENT` (first send and every resend) and decides `abandonRetry`. Facts: a consent fact and a preference fact read **live from Customer & Identity** (each carries `source: 'CUSTOMER_IDENTITY'`; a projection row or any other source is a `TypeError`, invariant 1) and the user's suppression rows. **No notice is treated as essential**: there is no input that skips any check (OD-W7-12 and OD-W7-18 undecided; the requirement's fail-closed rule). Eligible only when no suppression of the recipient exists on the notification's channel, consent is granted and the preference is enabled; an unknown (null) consent or preference is refused. Every fact must name the notification's own recipient and channel, a fact of another user or channel is a `TypeError`, and no rule takes a channel or recipient input, so **a retry can never change channel or recipient** ("never broaden contact eligibility"; the database also fixes both). A suppression counts whatever its `effectiveAt`: no lift exists (OD-ENG-001-03), so it stays in force | An essential bypass (undecided); reading the projection (invariant 1); honouring a suppression only from its effective time (a future one would let a message through first) | FIX-ENG-002 reads the facts through the Customer & Identity port at decision time |
| D-9 | Quiet hours and frequency (OD-W7-10) | **No external message without a quiet-hours configuration:** every `EMAIL` move into `SENT` is refused (`QUIET_HOURS_UNCONFIGURED`), and no configuration input exists, because its shape (whose time zone, which window) is part of what OD-W7-10 decides; the requirement that records OD-W7-10 adds the configured input, which is FIX-ENG-002 (it reads configuration at decision time and passes it to the rule; no later row in the sequence names it otherwise). `IN_APP` is not held (the placeholder's "in-app only"). No frequency cap, schedule or lead time exists anywhere; no time is read | A quiet-hours evaluator with an invented shape; constants | The OD-W7-10 requirement |
| D-10 | Escalation (invariant 6; OD-W7-18, OD-W7-19) | Which notices are critical is undecided (OD-W7-18 "critical or not"), so **every move into `FAILED_FINAL` is flagged** `escalate: true` in its transition record with its reason (fail closed: a person sees every final failure, OD-W7-19 option A). Nothing is created here: the `OpsCase` or the audited-script fallback is FIX-ENG-004 and FIX-ENG-005's | Flagging none until the catalogue says which are critical | FIX-ENG-004, FIX-ENG-005 |
| D-11 | Review machine (OD-W7-06 option A; OD-ENG-001-01; FIX-ENG-001 hand-off on moderation) | One row, `REQUESTED -> SUBMITTED` (`submitReview`). The operation checks the state, then **always refuses** with `ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED`: no feedback content may be stored until the founder names the questions (OD-ENG-001-01), and the schema refuses too. Nothing settling the form is built (no answer input). `PUBLISHED` is ruled out by "nothing published". **`MODERATED` is not built:** whether private feedback needs abuse moderation depends on whether any answer is free text, which OD-ENG-001-01 decides; registered as **OD-ENG-003-02** (founder, with OD-ENG-001-01). `SUBMITTED` is terminal. `Referral`: no machine (Wave 9) | A form input with an invented shape; a `MODERATED` row now | The OD-ENG-001-01 expand migration and its requirement |
| D-12 | Migration | **None.** Every rule is enforceable in code (D-2) and the database already fixes identity, channel, recipient, template version and results (FIX-ENG-001). The requirement's "None, unless the plan finds a guard needs a database constraint": none is needed | A legal-edge trigger (D-2); an outcome CHECK (D-5) | |
| D-13 | Errors | Five codes, owner `FIX-ENG-003`, list `ENGAGEMENT_RULE_ERRORS`: `ENGAGEMENT_INVALID_STATE_TRANSITION` (409; `details` aggregate, from, operation), `ENGAGEMENT_PRECONDITION_NOT_MET` (409; `details.precondition`, one closed name), `ENGAGEMENT_TEMPLATE_VERSION_MISMATCH` (409; invariant 4), `ENGAGEMENT_DELIVERY_NOT_PERMITTED` (422, POLICY; `details.reason` one of `SUPPRESSED`, `CONSENT_NOT_GRANTED`, `PREFERENCE_NOT_ENABLED`, `QUIET_HOURS_UNCONFIGURED`), `ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED` (409; OD-ENG-001-01). Messages are fixed text; `details` hold closed values only, never an id, a provider reference or wording. A malformed argument (a foreign attempt, a fact of another user) is a `TypeError` | | FIX-ENG-002 lists them in the API contract |
| D-14 | Template version per send (invariant 4) | Every move into `SENT` takes the loaded template version and requires it to be the notification's own (`id` and channel); a resend therefore renders the same version as the first send (the database fixes `template_version_id`) | | FIX-ENG-002 renders from it |
| D-15 | Provider ids as metadata (invariant 5) | No rule reads, compares or branches on a provider reference: attempts are named by id and notification; `sources.test.ts` holds that `providerReference` appears in no rule source, and a test shows two attempts differing only in the reference give the same result | | FIX-ENG-006 looks attempts up by reference in its own repository read |
| D-16 | Invariant 3 (failure never touches the business transaction) | As pure rules: the outcome classifier and the step helpers are total (every code, null or garbage maps to a move or to "stay"; never an exception), the rules import nothing from another domain and their records name Engagement aggregates only. The structural half (the notice is created after, and apart from, the producer's commit) is FIX-ENG-004's consumer, stated in the hand-offs | | |
| D-17 | Observability and Turbo | The rules log and count nothing (FIX-SVC-003 D-15). `turbo.json` adds this plan to the domain's test inputs (the plan-table test reads it) | | |

## 5. Invariants and where each is enforced

| Invariant | Pure rule (this requirement) | Database (FIX-ENG-001) |
| --- | --- | --- |
| 1 Consent canonical in Customer & Identity | `deliveryEligibility`: facts only from `CUSTOMER_IDENTITY`; a projection is refused | Projection never newer-overwritten |
| 2 Recheck before non-essential delivery | `deliveryEligibility` on every move into `SENT` and in `abandonRetry`; no essential bypass; suppressions in force regardless of time; email held (D-9) | |
| 3 Failure never rolls back the business transaction | Total classifier and step helpers; no cross-domain reach (D-16) | |
| 4 Templates versioned | `requireOwnTemplateVersion` on every move into `SENT` | Composite key; template versions append only; `template_version_id` fixed |
| 5 Provider ids are metadata | No rule reads the reference (D-15) | No key holds it |
| 6 Critical failure may escalate | Every move into `FAILED_FINAL` flagged with its reason (D-10) | |
| Section 17 ambiguity | `classifyOutcome`; `recordDelivered` only on an exact `DELIVERED`; an open attempt waits, an unresolved one is flagged for a person (D-5) | Results written once |
| Section 17 never broaden | No channel or recipient input; facts must match (D-8) | Recipient and channel fixed |
| AC-3 status only through an operation | Minted changes (D-2) | |

## 6. Acceptance criteria mapped to tests

All tests are under `domains/engagement/src`.

| Criterion | Test |
| --- | --- |
| AC-1 Every transition of the machines in scope has an operation and a test; illegal transitions are refused with stable codes | `domain/state-machines/machines.test.ts`: the section 5 arrows (and the amendment's) parsed from the specification equal the table's pairs; every (state, operation) pair of both machines driven through the real operation (7 x 8 notification, 2 x 1 review), legal exactly where a row exists, every other pair `ENGAGEMENT_INVALID_STATE_TRANSITION`; every (from, to) pair; terminal and initial states; `plan-table.test.ts`; `notification-operations.test.ts` and `review-operations.test.ts` (each row's guard) |
| AC-2 An ambiguous provider outcome can never reach `DELIVERED` | `invariants.test.ts` (section 17): every non-`DELIVERED` code, null, unknown and garbage refuse `recordDelivered` in every state; a breadth-first reachability walk over the table through the real operations (a node is the state plus the attempts' outcomes; from each node every operation and, on an open attempt, every answer of the set): with only unresolved answers it reaches exactly `CREATED`, `QUEUED`, `SENT`, and with the whole vocabulary it reaches all seven states and every `DELIVERED` node rests on an exact `DELIVERED` (review m8); NULL then `DELIVERED` delivers; `notification-operations.test.ts`: a terminal `UNKNOWN` is never delivered, never failed and flagged `NEEDS_PERSON` |
| AC-3 No status column is writable except through an operation | `sources.test.ts` (no state literal outside the tables; any reference to `changes.js` or `minted.test-support`, whatever the syntax (named, namespace, side-effect or dynamic import, re-export, `require`), only in the allowed files, with a plant for each syntax (review m5); the repositories take only `isMintedChange`; no other SQL writes `state`); `repository-minting.test.ts` (a hand-made, copied or altered change is a `TypeError` in both repositories before any statement); `state-machine-rules.integration.test.ts` (on real PostgreSQL: the full paths through the repositories; a hand-made change writes nothing; a race between two operations at one version, exactly one wins) |
| Invariants 1 to 6, never broaden, retry rule | `invariants.test.ts` (one `describe` per invariant and per section 17 rule), `notification-operations.test.ts` |
| Errors | `engagement-rule-errors.test.ts` |

Break-by-hand: section 10.

## 7. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W7-10 (open) | Quiet hours, reminders, frequency | Applied: every `EMAIL` send refused (`QUIET_HOURS_UNCONFIGURED`); no time read; no cap (D-9) |
| OD-W7-12, OD-W7-18 (non-essential) | What is essential | Applied: no essential bypass; every notice needs granted consent and an enabled preference (D-8) |
| OD-W7-18 (critical) | Which notices are critical | Applied: every final failure flagged for escalation (D-10) |
| OD-W7-19 (lead-adopted A) | Failure fallback | Applied: a final failure stays `FAILED_FINAL` with its reason; nothing resends by hand (no arrow out of a terminal state) |
| OD-ENG-001-01 (open) | Feedback questions | Applied: `submitReview` always refuses; no answer input (D-11) |
| OD-ENG-001-03 (open) | Lifting a suppression | Applied: no lift operation; every suppression of the recipient on the channel blocks, whatever its time (D-8) |
| **OD-ENG-003-01 (new, lead)** | What a notice withheld at its first send becomes (recheck refused while `QUEUED`) | Stays `QUEUED`, nothing sent; the refusal is non-retryable (D-6). Options: (A) a `QUEUED -> FAILED_FINAL` arrow with reason `NOT_ELIGIBLE`, flagged like every final failure; (B) held `QUEUED` for a later recheck when consent or preference changes; (C) as placeholder. Recommendation A for the alpha (no silent backlog; the person sees it through OD-W7-19). Option B revives contact once consent returns and may not be adopted by the lead without the founder. **Also in its scope (review M1, lead item):** what ends a `SENT` notice whose attempt holds a terminal `UNKNOWN`; placeholder: it stays `SENT`, flagged `NEEDS_PERSON` by `deliveryOutcomeStep` (D-5). Registered |
| **OD-ENG-003-02 (new, founder with OD-ENG-001-01)** | Does private feedback pass abuse moderation (Trust & Risk, specification section 11) before staff read it | No `MODERATED` state or moderation (D-11). Moot if every answer is a fixed choice; needed if any is free text. Registered |

Nothing is invented.

## 8. Hand-offs

- **FIX-ENG-002 (commands):** call one operation per command and save its minted change (D-2); call the channel immediately after the commit that moved the notice to `SENT`, so the consent read is not stale (review m1); pass the retry policy to `resendNotification` (review m2); **add the quiet-hours configuration input once OD-W7-10 is decided** (D-9); **the live facts are not minted here (review m3):** minting them would fix an importer path for FIX-ENG-002's Customer & Identity port adapter before that plan exists, so FIX-ENG-002's plan must include an architecture or source test that the code building the consent and preference facts imports only Customer & Identity's public port (and never the Engagement projection repository); for a send, in one transaction: load the notification, append the attempt (FIX-ENG-001 child write under the version), reload, read consent, preference (live, Customer & Identity port, never the projection) and suppressions, load the template version, call `dispatchNotification` / `resendNotification`, save; the channel call happens after the commit. Map `ENGAGEMENT_DELIVERY_NOT_PERMITTED` and `ENGAGEMENT_REVIEW_SUBMISSION_UNDECIDED` into the API contract. Decide whether the retry configuration is a governed policy evaluated through `EvaluatePolicy` (ADR-0010 PE-22) or engineering configuration, and where it lives. Map the notification type to its topic for the preference fact (OD-W7-18). The in-app channel records an attempt and its `DELIVERED` outcome, then `recordDelivered`.
- **FIX-ENG-004 (events, consumers, jobs):** publish from the transition records (`NOTIFICATION_SENT`, `_DELIVERED`, `_FAILED`; `escalate` and the final reason on `FAILED_FINAL`); create notices in the consumer's own transaction after the producer's commit (invariant 3, the structural half); the `RetryDelivery` job reads `failureStep` and binds the retry configuration and the backoff; the send job must not loop on `ENGAGEMENT_DELIVERY_NOT_PERMITTED` (OD-ENG-003-01); **detect and escalate a stale `SENT`** (review m1): a crash between the commit and the channel call, or no answer within the job's window, leaves an open attempt nobody completes, so a job finds `SENT` notices whose latest attempt stays open past a configured age and flags them for a person; it also surfaces every `NEEDS_PERSON` step (D-5); validate the retry configuration's values, an upper cap included (review m6).
- **FIX-ENG-005:** what a flagged final failure creates (OD-W7-19).
- **FIX-ENG-006:** map every provider status into `DELIVERY_OUTCOMES`; **on a timeout, a lost answer or one not yet received write nothing** (the attempt stays open, `outcomeCode` NULL, and the later webhook records its fact on it); write `UNKNOWN` **only** for a terminal provider answer that can never be mapped, knowing it ends that attempt and reaches a person (review M1); never write `DELIVERED` on a timeout; **use the delivery attempt id as the provider idempotency key**, so a channel-level retry of the same attempt cannot send twice (review m1); then call `deliveryOutcomeStep`; email stays refused until OD-W7-10 adds a quiet-hours configuration (FIX-VS-010's test-mode email needs that decision or a lead-approved test configuration).
- **The requirement that decides OD-ENG-001-01:** adds the answer input to `submitReview` and drops the schema guard; OD-ENG-003-02 with it.
- **The requirement that decides OD-ENG-001-03:** the lift (a new suppression record or operation), and `deliveryEligibility` honours it.

## 9. Validation (real numbers)

Run on the branch head with local PostgreSQL 16 (`fixora_test_eng003`, created fresh), one test process at a time. No migration, so no numbering stand-in was needed.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | lockfile up to date (no dependency change) |
| `pnpm build` | 54 of 54 tasks successful |
| `pnpm lint` | 89 of 89 tasks successful; one pre-existing warning in `homeowner-web`, untouched |
| `pnpm format:check` | all files pass |
| `pnpm typecheck` | 87 of 87 tasks successful |
| `pnpm test:architecture` | 1 file, 31 tests passed |
| `pnpm run contracts:validate` | OK, 214 operations, unchanged |
| `pnpm run test:contract` | 46 of 46 tasks successful |
| `pnpm run events:validate` | OK, 180 catalogued event types, 88 registered contracts, unchanged |
| `pnpm run db:validate` | OK, 61 migrations (0001..0061), unchanged |
| `check-planning-docs.mjs` | OK, 147 files (146 on `origin/main`: this plan) |
| `pnpm run workspace:test` | 1424 passed, 0 failed |
| The whole unit step (`pnpm exec turbo run test --concurrency=1`) | 78 of 78 tasks successful (74 replayed from the cache by input hash), 7450 tests passed, 0 failed (rerun after the review round, on `origin/main` merged) |
| Domain unit / contract | 17 files, 145 tests after the review round (136 before it; 9 files, 54 tests on `origin/main`) / 1 file, 5 tests |
| Domain integration (real PostgreSQL) | 6 files, 69 tests after the review round (67 before it; 5 files, 60 on `origin/main`; `state-machine-rules.integration.test.ts`: 9 tests, the race run 5 rounds) |
| Pins moved | None of the repository-wide pins (routes, published operations, staff routes, permission census, declared policies, retention classes, events, migrations). Domain-local: a new rule-error list of 5 (`engagement-rule-errors.test.ts`); the FIX-ENG-001 error list (7) and repository-method walk (23) unchanged; `turbo.json` gains one test input |
| Not run | the repository-wide `pnpm test:integration` and `pnpm test:e2e` (CI runs them); `platform/database` integration (no migration or bundled-list change); PostgreSQL 18 (CI); no browser proof (no client) |

## 10. Break-by-hand record

Each rule was broken once by a scripted one-edit mutation of the named file, the named suites were run (integration on local PostgreSQL 16 against `fixora_test_eng003`), and the file was restored; `git status` showed the tree unchanged afterwards. **42 of 42 caught.** The first round caught 40: row 35 did not apply (its target line was not the file's first import; re-pointed, caught) and row 42 was missed: no test drove a refused (state, operation) pair with inputs that would also fail a guard, so moving the state check after a guard went unseen. `machines.test.ts` gained "the state is checked first" (all 48 refused pairs with failing inputs), and row 42 is now caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | Row `RETRYING -> SENT` removed (D-3) | `machines`, `plan-table` |
| 2 | Invented row `QUEUED -> FAILED_FINAL` (OD-ENG-003-01) | `machines` |
| 3 | `DELIVERED` no longer terminal | `machines` |
| 4 | Review row removed | `machines`, `plan-table` |
| 5 | `UNKNOWN` classified as delivered (section 17, AC-2) | `invariants`, `notification-operations` |
| 6 | A code outside the vocabulary classified as delivered (AC-2) | `invariants` |
| 7 | `recordDelivered`: ambiguity check removed | `notification-operations` |
| 8 | Suppression check removed (invariant 2) | `invariants` |
| 9 | Unknown consent passes (invariant 2) | `invariants` |
| 10 | Unknown preference passes (OD-W7-12 placeholder) | `invariants` |
| 11 | Email no longer held without quiet hours (OD-W7-10) | `invariants` |
| 12 | A projection accepted as the consent source (invariant 1) | `invariants` |
| 13 | A fact of another user accepted (never broaden) | `invariants` |
| 14 | A suppression of another user accepted | `invariants` |
| 15 | Essential bypass added (OD-W7-12, OD-W7-18) | `invariants`, `sources` |
| 16 | First send: template version not checked (invariant 4) | `invariants`, `notification-operations` |
| 17 | Resend: template version not checked (invariant 4) | `invariants`, `notification-operations` |
| 18 | Resend: no recheck (invariant 2) | `invariants`, `notification-operations`, `state-machine-rules.integration` |
| 19 | First send with an earlier attempt allowed | `notification-operations` |
| 20 | A send with a closed latest attempt allowed (D-4) | `notification-operations` |
| 21 | Resend after an attempt that did not fail | `notification-operations` |
| 22 | A permanent failure retried (D-7) | `notification-operations` |
| 23 | Retry budget ignored (D-7) | `notification-operations`, `invariants`, `state-machine-rules.integration` |
| 24 | A zero budget accepted as configured | `notification-operations` |
| 25 | `failNotification` while a retry is due | `notification-operations` |
| 26 | Final failure not flagged (invariant 6) | `invariants`, `notification-operations` |
| 27 | Abandoned retry not flagged (invariant 6) | `invariants` |
| 28 | `abandonRetry` while still eligible | `notification-operations` |
| 29 | `submitReview` returns instead of refusing (OD-ENG-001-01) | `review-operations`, `machines` |
| 30 | `saveNotification`: minted check removed (AC-3) | `repository-minting`, `sources` |
| 31 | `saveReview`: minted check removed (AC-3) | `repository-minting`, `sources` |
| 32 | Minted changes no longer frozen | `repository-minting`, `machines` |
| 33 | A state literal in a repository source | `sources` |
| 34 | A rule reads a provider reference (invariant 5) | `sources` |
| 35 | `mintChange` imported by a repository | `sources` |
| 36 | A plan row changed | `plan-table` |
| 37 | An amendment arrow removed from the specification | `machines` |
| 38 | `deliveryOutcomeStep` names `recordDelivered` for an ambiguous outcome | `invariants`, `notification-operations` |
| 39 | The earliest attempt read as the latest | `notification-operations` |
| 40 | A hole in the attempt numbers accepted | `notification-operations` |
| 41 | Attempts of another notification accepted | `notification-operations` |
| 42 | The state checked after a guard in `recordDelivered` | `machines` (after the added test) |

**Review round (2026-11-25): 55 of 55 caught**, the whole table run again on the revised code. Rows 7, 21 and 38 were re-pointed at the revised code (the pending and unresolved split, the transient-only resend, the structured step), rows 6 and 17 did not apply on the first run (target text moved) and were re-pointed, then caught; rows 43 to 55 are the review's new rules. Rows 5, 6, 44 and 46 were rerun after the reachability walk was reshaped for lint, all caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 43 | `UNKNOWN` read as open: it waits forever and is not flagged (M1) | `notification-operations`, `state-machine-rules.integration` |
| 44 | No answer yet read as unresolved: the write-once slot is burnt (M1) | `notification-operations`, `invariants`, `state-machine-rules.integration` |
| 45 | An unresolved answer not flagged for a person (M1) | `notification-operations`, `state-machine-rules.integration` |
| 46 | `UNKNOWN` read as a failure (M1: never permanently failed) | `notification-operations`, `invariants` |
| 47 | Resend after a permanent earlier failure (m2) | `notification-operations` |
| 48 | Resend without a retry policy (m2) | `notification-operations` |
| 49 | Resend not bounded by the budget (m2) | `notification-operations` |
| 50 | `scheduleRetry`'s record drops the policy (m6) | `notification-operations` |
| 51 | A non-integer budget accepted (m6) | `notification-operations` |
| 52 | Namespace import of `changes.js` in a repository (m5) | `sources` |
| 53 | Re-export of `mintChange` from a value-object module (m5) | `sources` |
| 54 | Dynamic import of the test minting helper in production code (m5) | `sources` |
| 55 | A repository takes `mintChange` beside the check (m5) | `sources` |

Not broken by hand: the race test (compare-and-set is FIX-ENG-001's, broken there, row 36); the totality tests of invariant 3 (they assert the absence of a throw, which every mutation above that throws instead is caught by the operation suites).

## 11. Completion

Built in the Wave 7 lane A sequence-02 slot under the founder's early start (round 19, OD-W7-02). Reviewed at tier STANDARD (record below); the lead ratified D-3 on 2026-11-25. DONE only by the reconciliation after merge to `main`. After merge: nothing to apply on Development or Staging (no migration, no route, no Railway variable, no permission, no event, no contract change).

## Review record (tier STANDARD, one independent reviewer, 2026-11-25)

No Blocker; one Major and eight minors (the seven relayed to this lane, m1 to m6 and m8, plus the notes, are below). Lead rulings: the two arrows of D-3 ratified (2026-11-25); the tier is STANDARD (pure domain rules, see the header); M1 ruled as below. `origin/main` (a docs-only reconciliation) was merged first.

| Item | Finding | Outcome |
| --- | --- | --- |
| M1 | Outcomes are written once, and the plan told FIX-ENG-006 to write `UNKNOWN` for anything unmappable: that burns the slot, so an ambiguous attempt could never be resolved | Fixed per the lead's ruling: NULL is the open attempt (a timeout or a late answer writes nothing, the later fact is recorded on it); `UNKNOWN` is only a terminal unmappable answer, a dead end for the attempt. `classifyOutcome` returns `OPEN` / `DELIVERED` / `FAILED` / `UNRESOLVED`; `recordDelivered` and `recordDeliveryFailed` refuse `OUTCOME_PENDING` and `OUTCOME_UNRESOLVED`; `deliveryOutcomeStep` returns `AWAIT_ANSWER` or `NEEDS_PERSON` with `escalate: true` and the attempt id, keeping the notice `SENT` (no arrow invented; the arrow question is OD-ENG-003-01's lead item). D-5, the specification amendment, the FIX-ENG-006 hand-off and the register changed. Tests: NULL then `DELIVERED` delivers (unit and integration); `UNKNOWN` never delivered, never failed, flagged (unit and integration, which also shows the slot cannot be rewritten). Break-by-hand rows 43 to 46 |
| m1 | Hand-offs missing | FIX-ENG-004 detects and escalates a stale `SENT`; FIX-ENG-006 uses the attempt id as the provider idempotency key; FIX-ENG-002 calls the channel immediately after the commit (D-4, section 8) |
| m2 | `resendNotification` accepted any earlier failure and no budget | Every earlier attempt must be exactly `FAILED_TRANSIENT`; the retry policy is an input and bounds `attempts.length`. Tests for each; rows 47 to 49 |
| m3 | Live facts could be fabricated | Not minted: minting would fix an importer path for FIX-ENG-002's port adapter before its plan exists. The FIX-ENG-002 hand-off requires its plan to add an architecture or source test that the fact builder imports only Customer & Identity's public port |
| m4 | Operations trust the supplied aggregate | Stated in D-4: AC-3 holds for the write path; the version compare-and-set on save is the guard |
| m5 | The scan saw only named imports | Any quoted reference to `changes.js` or `minted.test-support` is held to the allowed files, whatever the syntax, with a plant per syntax; the repositories may take only `isMintedChange`. Rows 52 to 55 |
| m6 | Retry record and policy validation | `scheduleRetry`'s record carries the policy name, version and `maxAttempts`; `readRetryPolicy` refuses a non-integer or non-positive budget (tests for negative, zero, fractional, infinite); no upper cap is invented, validation of the values handed to FIX-ENG-004 (D-7). Rows 50, 51 |
| m8 | The "exhaustive walk" in section 6 was not one | A breadth-first reachability walk over the table through the real operations added (`invariants.test.ts`), with a non-vacuity control; section 6 reworded to what it does |
| Notes | Quiet-hours input; OD-ENG-003-01 option B | D-9 names FIX-ENG-002 as the requirement that adds the input once OD-W7-10 is decided; the register and section 7 say option B may not be adopted by the lead without the founder |

# FIX-GROW-003 - Implementation Record

**Requirement:** `docs/requirements/wave-9/FIX-GROW-003.md` (READY; IN PROGRESS on this branch). Wave 9, sequence 02 of 16, P0, owner `growth`. Review tier **STANDARD** (operating model section 13): pure domain rules with no migration, route, permission, event, job, contract, provider call or personal-data store; the one specification change (the amendment of D-3 and D-5) is a dated note the lead ratifies at review, as FIX-ENG-003 D-3 and FIX-ECO-003 D-3.
**Branch:** the builder worktree branch, from `origin/main` at `901d61b9` with `origin/claude/project-thread-8fo9qh` merged (FIX-GROW-001, pull request #549, then migration `0105_growth-foundation.sql`). At merge the lead re-applied this requirement's two commits onto `main` at `89ebb611`, where FIX-GROW-001 is merged with its migration renumbered `0108_growth-foundation.sql`; this requirement adds no migration.
**Decisions that bind (not reopened):** founder round 27 (2026-11-28): OD-W9-04 (i) (the seasonal maintenance reminder only; "`ValidateCampaign` accepts that type only and refuses every other with the stable 'campaign type undecided' code"), OD-W9-06 second person ("a second staff member, different from the proposer, approves each campaign send"; the stricter reading in every environment), OD-W9-07 (the allowlist; equipment type and past service gated until counsel, OD-W9-22). Deferred with fail-closed placeholders: OD-W9-05 ("every recipient is `SUPPRESSED` with reason 'frequency policy undecided'"), OD-W9-10 ("facts only, no 'converted' claim"). Lead-adopted: OD-W9-24 A ("a campaign run that fails stops (`PAUSED`), sends nothing more"). FD-12 open (outline A-9). FIX-GROW-001 decisions D-1 to D-26 and lead items G-GROW-001-1 and G-GROW-001-3.
**Edits:** `domains/growth/src/domain/state-machines/**` (new: tables, operations, facts, invariant rules, minted changes, their tests), `domains/growth/src/domain/errors/growth-rule-errors.ts` (+ test), the minted-change check in `campaign-repository.ts` and `recipient-repository.ts`, the expected-state compare of the campaign save (`campaign-repository.ts`, `sql.ts`, the `CampaignStateChange` type in `model.ts`; review m-2) and the D-7 campaign lock in `recipient-repository.ts`, the matching edits of the two FIX-GROW-001 repository suites and one new suite `state-save.integration.test.ts`, the domain README, `turbo.json` (this plan as a test input), one dated amendment note in `docs/04-domains/10-growth.md`, three lead items in the Wave 9 register (and the status lines of G-GROW-001-1 and G-GROW-001-3), the requirement status line, this plan. **No migration** (D-11), no contract, no manifest change, no route, no event, no job, no `apps/**`, no `docs/progress/**`.

## 1. Check before building (facts read on the branch)

| Step | Finding |
| --- | --- |
| Dependency | FIX-GROW-001 (PR #549, about to merge; merged into this branch): `campaigns.state` and `campaign_recipients.state` are named CHECKs over the seven and eight section 5 states; campaigns carry `version` (compare-and-set), recipients are saved by compare-and-set on the expected state; `saveCampaignState` and `saveRecipientState` wrote any state they were given ("which moves are legal is FIX-GROW-003's", D-1, D-11). The schema holds the evidence shape: a reason code exactly in `SUPPRESSED`, `INELIGIBLE`, `FAILED`; `consent_checked_at` required from `SEND_REQUESTED` on and written once (invariant 2 in storage); a version a run names refuses every change (invariant 4 in storage). Hand-offs to this row: the edges, invariant 4 as a pure rule beside the schema guard, the rule codes, G-GROW-001-3 |
| Specification section 5 | `Campaign`: `DRAFT -> VALIDATED -> SCHEDULED -> RUNNING -> PAUSED -> COMPLETED`; a `\-> CANCELLED` whose backslash (column 25) sits inside `SCHEDULED` (columns 22 to 30), so `SCHEDULED -> CANCELLED` is sure. No resume, no `RUNNING -> COMPLETED`. `Recipient`: the chain `CANDIDATE -> ELIGIBLE -> SEND_REQUESTED -> SENT -> CONVERTED` and a second line `-> SUPPRESSED / INELIGIBLE / FAILED` indented to column 10, right after `CANDIDATE` (ends column 8), but in the syntax that continues from the last target (`CONVERTED`): its source is ambiguous (A-1) |
| Sections 6, 7, 17 | Six invariants; commands `ValidateCampaign`, `ScheduleCampaign`, `StartCampaignRun`, `PauseCampaign`, `EvaluateRecipient`, `RequestCampaignSend`, `RecordCampaignConversion` (no resume, complete or cancel command); "If consent/eligibility is uncertain, suppress"; "Provider/network ambiguity never becomes assumed success" |
| Register | OD-W9-06's approval step "between `VALIDATED` and `SCHEDULED`, if any" (outline section 9) has no state; G-GROW-001-1: no drafter or approver column exists; G-GROW-001-3: no run machine, "FIX-GROW-003 reads the campaign's state (`RUNNING`, `PAUSED`, `COMPLETED`) ... as the campaign's state, or proposes a run machine by amendment". No source names a consent-read freshness bound |
| Precedents | FIX-ECO-003 (the newest, `domains/ecosystem/src/domain/state-machines/**`) and FIX-ENG-003: tables in `transitions.ts`, pure operations returning `{ change, transition }`, minted changes checked by the repositories, `machines.test.ts` parsing section 5 and driving every (state, operation) pair through the real operation, `plan-table.test.ts`, `sources.test.ts`, a `state-save.integration.test.ts`, no migration |
| Claude prompt | None for Wave 9; the requirement, the specification, the register, the outline and the precedents are the inputs |

Nothing stops the work. No ADR is needed: no technology, vendor, boundary or deployable changes; the specification arrows are added by a dated amendment under the standing delegation (D-3, D-5).

## 2. Specification section 24 decision list

| Item | For FIX-GROW-003 |
| --- | --- |
| aggregate | `Campaign` and `CampaignRecipient` (FIX-GROW-001 D-1); `CampaignRun` has no machine (D-6) |
| command/query | None. Pure operations the FIX-GROW-002 commands and FIX-GROW-004 jobs call |
| state transition | Section 3: eight campaign rows, eight recipient rows |
| invariants | Section 4 (D-7 to D-12): 1 to 6 as pure rules, plus the founder-decided refusals |
| authorization | None (no route). The approver is an input of the approval step (D-4) |
| policy | None evaluated. The frequency decision, the consent-read freshness bound, the attribution rule and the economics rules are inputs; absent, each fails closed |
| persistence owner | `growth`; no migration (D-11) |
| sync dependencies | None called. Consent, preference, suppression and the audience match are facts the caller reads in its transaction |
| published events | None (FIX-GROW-004); each operation returns a transition record, and `sendRequestFor` the references a send request carries |
| consumed events | None |
| idempotency | The FIX-GROW-001 keys; a move saved twice from one read is a `VERSION_CONFLICT` or a `GROWTH_WRITE_CONFLICT` |
| audit | None written; records carry closed values and Growth ids for FIX-GROW-002's audit |
| failure behavior | Stable refusals (D-13); every unknown suppresses or refuses; ambiguity never becomes `SENT` |
| tests | Section 6 |

## 3. Transition tables

The code tables are `domains/growth/src/domain/state-machines/transitions.ts`; `plan-table.test.ts` reads these rows and the code and fails when they differ. `machines.test.ts` parses specification section 5 and the dated amendment and holds each table's (from, to) pairs **equal** to the drawing's unambiguous arrows plus the amendment's, with the ambiguous recipient branch resolved explicitly. A pair not listed is refused with `GROWTH_INVALID_STATE_TRANSITION`.

### Campaign

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `DRAFT` | `validateCampaign` | `VALIDATED` | Section 5 chain; `ValidateCampaign`; OD-W9-04, OD-W9-07, invariant 6 |
| `VALIDATED` | `approveCampaign` | `SCHEDULED` | Section 5 chain; `ScheduleCampaign` is the approval step, carrying the approver, of the validated version only (D-4) |
| `SCHEDULED` | `startCampaignRun` | `RUNNING` | Section 5 chain; `StartCampaignRun`; the campaign's own run, of the approved version only (D-4, D-6) |
| `RUNNING` | `pauseCampaign` | `PAUSED` | Section 5 chain; `PauseCampaign`; staff or a failed run (OD-W9-24) |
| `PAUSED` | `completeCampaign` | `COMPLETED` | Section 5 chain; the open run ends |
| `SCHEDULED` | `cancelCampaign` | `CANCELLED` | Section 5 branch (sure: the backslash sits under `SCHEDULED`) |
| `RUNNING` | `completeCampaign` | `COMPLETED` | Amendment 2026-12-01 (D-3): a run that ends without a pause |

`DRAFT` is initial. `COMPLETED` and `CANCELLED` are terminal. A pause is final: `PAUSED` leads only to `COMPLETED` (review M-2; resuming is lead item G-GROW-003-2).

### CampaignRecipient

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `CANDIDATE` | `markEligible` | `ELIGIBLE` | Section 5 chain; `EvaluateRecipient`; every fact known and permitting (D-8) |
| `ELIGIBLE` | `requestSend` | `SEND_REQUESTED` | Section 5 chain; `RequestCampaignSend`; invariant 2 (D-7, D-8) |
| `SEND_REQUESTED` | `recordSent` | `SENT` | Section 5 chain; Engagement's exact acceptance only (D-9) |
| `SENT` | `recordConversion` | `CONVERTED` | Section 5 chain; `RecordCampaignConversion`; refused until OD-W9-10 (D-10) |
| `CANDIDATE` | `suppressRecipient` | `SUPPRESSED` | Amendment 2026-12-01 resolves A-1 (D-5): an uncertain or refusing fact |
| `CANDIDATE` | `markIneligible` | `INELIGIBLE` | Amendment 2026-12-01 resolves A-1 (D-5): a definite non-match |
| `ELIGIBLE` | `suppressRecipient` | `SUPPRESSED` | Amendment 2026-12-01 (D-5): the recheck immediately before a send |
| `SEND_REQUESTED` | `recordSendFailure` | `FAILED` | Amendment 2026-12-01 (D-5): Engagement refused or failed the send |

`CANDIDATE` is initial. `CONVERTED`, `SUPPRESSED`, `INELIGIBLE` and `FAILED` are terminal.

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-ECO-003 shape: pure functions of the loaded aggregate and explicit inputs, each returning the minted change and one frozen `TransitionRecord` (aggregate, operation, id, the version read for a campaign, from, to; plus the version validated or approved and the approver, the run, the pause cause, the reason code, the consent-read instant, the attribution policy), or throwing having written nothing. The table is checked first, so an illegal pair is always the transition refusal. No clock (`at` is an input), no database, no environment, no import beyond `@fixora/platform-errors` and own modules (`sources.test.ts`). Convenience deciders `evaluateRecipient` and `sendDecision` call the one operation the facts call for | Methods on aggregate classes; a transition service | FIX-GROW-002 loads, calls, saves, audits, in one transaction |
| D-2 | No status written except through an operation (section 5: "Controllers MUST NOT set status fields directly") | **Minted changes** (FIX-ENG-003 D-2, FIX-ECO-003 D-2): every change is frozen and registered in a module-private `WeakSet`; `saveCampaignState` and `saveRecipientState` refuse any other with a `TypeError` before any statement. A campaign save compares both the version and the state read (`WHERE id = $1 AND version = $3 AND state = $4`, review m-2): a row moved under the same version is `GROWTH_WRITE_CONFLICT`. `sources.test.ts`: only the two operation modules import `mintChange`, the repositories take only `isMintedChange`, only tests reach `minted.test-support.ts`, no non-test source outside `transitions.ts` names a target state, and no SQL but the two saves (and the lifecycle save, D-14) writes a `state` column. The FIX-GROW-001 suites mint their persistence probes through `testChange`. **Every Growth state setter of a section 5 machine is routed now; no hand-off is needed** | A legal-edge trigger duplicating the table in SQL (FIX-ENG-003 D-12) | FIX-GROW-002 can persist only what a rule returned |
| D-3 | The `Campaign` edges | The drawing as drawn (six arrows; `CANCELLED` from `SCHEDULED` is sure). Added by amendment: **`RUNNING -> COMPLETED`** only (a run that ends normally completes without a pause it never had; read literally, every completion would pass through `PAUSED`). **No resume (review M-2):** the first draft added `PAUSED -> RUNNING` (`ResumeCampaign`); the review ruled that a new command and edge is not the builder's to add, so a pause is final and `PAUSED` leads only to `COMPLETED`; whether a campaign may resume, after which kind of pause and by whom, is lead item G-GROW-003-2. Nothing else: no cancel from `DRAFT` or `VALIDATED` (they send nothing), no `COMPLETED -> SCHEDULED` (a next season's reminder is a new campaign, D-6), no `VALIDATED -> DRAFT` (an edit is a new version, validated again by FIX-GROW-002's flow) | A literal reading (complete only from `PAUSED`); `PAUSED -> RUNNING` (withdrawn at review M-2) | FIX-GROW-002 adds a complete step to its command list; no resume command |
| D-4 | The approval step (OD-W9-06; G-GROW-001-1; outline section 9) | **`ScheduleCampaign` is the approval**: `approveCampaign` moves `VALIDATED -> SCHEDULED`, carries `{ campaignVersionId, draftedByUserIds, approvedByUserId }`, and refuses `GROWTH_APPROVER_IS_DRAFTER` when the approver wrote any part of the version (its creation, audience, trigger or rules: a list, so a co-author cannot approve either). No development exception (unlike ADR-0010 PE-19: the register says the stricter reading binds every environment). **The approval is tied to the validated content (review M-1):** `approveCampaign` takes the loaded version and the id `validateCampaign` validated (an input, since no column records it), and refuses a version of another campaign (`VERSION_NOT_OF_CAMPAIGN`) or any version but the validated one (`VERSION_NOT_VALIDATED`); the approval must name the loaded version (else a `TypeError`). `startCampaignRun` refuses a run of another campaign (`RUN_NOT_OF_CAMPAIGN`) or of any version but the approved one (`RUN_VERSION_NOT_APPROVED`). Recording the validated and approved ids, and freezing the content from validation, is FIX-GROW-002's (lead item G-GROW-003-3). **No new state and no migration:** the pure rule takes drafters and approver as inputs, so the machine needs no column; recording them durably is FIX-GROW-002's (G-GROW-001-1 hand-off, unchanged: a drafter list per version and the approval, by expand migration with its command) | An `APPROVED` state (a new state, a CHECK change and a migration for no rule that needs it); a `0106` drafter column now (the machine does not need it; the command that writes it is FIX-GROW-002's) | FIX-GROW-002 `ScheduleCampaign` |
| D-5 | A-1, the `Recipient` edges | The second line is read two ways by `spec-states.test-support.ts` and reported ambiguous for each target, never guessed. Adopted (engineering reading): `SUPPRESSED` and `INELIGIBLE` leave `CANDIDATE` (the evaluation); `SUPPRESSED` also leaves `ELIGIBLE` (the recheck immediately before a send, invariant 2: without it a recipient whose consent changed after evaluation could only be sent or left forever); `FAILED` leaves `SEND_REQUESTED` only (Engagement refused or failed the send: a failure of a send requires a send request). Nothing leaves `CONVERTED` (the syntactic reading is rejected for all three). No `CANDIDATE -> FAILED`: an evaluation that cannot complete is uncertain, so it suppresses (section 17). No `SENT -> FAILED`: once Engagement accepted, a later bounce is Engagement's record | `CONVERTED -> SUPPRESSED` and the like (the syntax reading); `CANDIDATE -> FAILED` | FIX-GROW-002 `EvaluateRecipient`, `RequestCampaignSend` |
| D-6 | G-GROW-001-3, the run | **The engineering-recommended reading** of the register placeholder: no `CampaignRun` machine; the campaign's `RUNNING`, `PAUSED`, `COMPLETED` are the state of its **one** run. `startCampaignRun` needs a run of this campaign (`RUN_NOT_OF_CAMPAIGN`), of the approved version, not yet started; `completeCampaign` needs that run open (started, not ended), else `RUN_NOT_OPEN`. `SCHEDULED -> RUNNING` happens once and nothing returns to `SCHEDULED`, so one campaign starts one run; a next season's reminder is a new campaign. FIX-GROW-002 writes `recordRunStarted` / `recordRunEnded` in the transaction of the move. Recorded as a proposed amendment | A run state column and machine (a migration and a second state carrying the same fact) | FIX-GROW-002 `StartCampaignRun`, `PauseCampaign` |
| D-7 | `PAUSED` stops further send requests in the same transaction | Two layers. (1) Pure: `requestSend` refuses `GROWTH_SEND_NOT_PERMITTED` (`CAMPAIGN_NOT_RUNNING`) unless the campaign it is given is `RUNNING`, and (`RUN_NOT_OPEN`) unless the recipient's run is open. (2) Persistence, so a decision taken from a `RUNNING` read cannot commit after a pause: `saveRecipientState`, for a move into `SEND_REQUESTED`, first reads the campaign's state with `SELECT ... FOR SHARE OF` the campaign row and refuses the same code unless it is `RUNNING`. A pause that committed is seen; a pause in flight holds the row, the send request waits and then reads its committed `PAUSED` (READ COMMITTED re-reads a locked row's latest version) and is refused; a send request that took the share lock first commits before the pause, which waits for it. Share locks do not block each other, so a run's fan-out does not serialize. Tested with two open transactions both ways | Only the pure check (a send decided before the pause could commit after it); a campaign version compare on every send request (serializes the fan-out) | FIX-GROW-002 `RequestCampaignSend` |
| D-8 | Invariant 2 and section 17: what a recipient's facts are | `recipient-facts.ts`, **total** classifiers. A contact read (`origin`, `readAt`, `marketingConsent`, `preference`, `suppressed`) and an audience read (`origin`, `readAt`, `matchesAudience`) count only with `origin: 'OWNING_DOMAIN_READ'` and every field of the closed shape; anything else (missing, `null`, a failed read, an unknown value, a cache, a model output) is `CONSENT_UNKNOWN`, `ELIGIBILITY_UNKNOWN` or the `*_SOURCE_NOT_AUTHORITATIVE` reason, and suppresses. **Evaluation** (`evaluationStep`): an uncertain audience read suppresses, a definite non-match is `INELIGIBLE` (`OUTSIDE_AUDIENCE`), then consent, preference, suppression, then frequency; only all-known-and-permitting is `ELIGIBLE`. **Send recheck** (`sendStep(facts, at)`): an unknown read suppresses; **the freshness bound is NOT DECIDED** and no number is chosen: it is an input `{ policyName, policyVersion, maxReadAgeMs }`, and an absent or malformed bound **refuses the send and moves nothing** (`holdSend`; `requestSend` throws `GROWTH_SEND_NOT_PERMITTED` with `details.reason: 'CONSENT_FRESHNESS_UNDECIDED'`): the recipient stays `ELIGIBLE` and nothing is sent (review m-4: suppression would be final for the run over an engineering gap, not a fact about the person); an unknown or non-authoritative contact read is checked first and still suppresses with its own reason (review m-6); a read older than the bound, or dated after `at`, moves nothing (`CONSENT_READ_STALE`: the command reads again); a refusing read or frequency decision suppresses; otherwise `SEND_REQUESTED` with `consentCheckedAt` = the read's instant, which FIX-GROW-001's write-once column keeps | Suppressing on a stale read (a re-read fixes it; suppression is final for the run); suppressing when the bound is undecided (the first draft; withdrawn at review m-4) | FIX-GROW-002 reads through the Customer & Identity port; lead item G-GROW-003-1 names the bound |
| D-9 | OD-W9-05 and the reasons | The frequency policy decision is an input (FIX-GROW-002 evaluates it): absent is `FREQUENCY_POLICY_UNDECIDED` (**the register's placeholder: every recipient `SUPPRESSED` with reason "frequency policy undecided"**), `DENY` is `FREQUENCY_LIMIT_REACHED`, anything malformed `FREQUENCY_DECISION_UNKNOWN`. Closed reason codes (upper-case, FIX-GROW-001's `reason_code` format): ten suppression reasons, `OUTSIDE_AUDIENCE`, `ENGAGEMENT_REFUSED`, `ENGAGEMENT_FAILED`. The reason is always the decision's, never the caller's: `suppressRecipient` takes the facts, not a reason. Engagement's answer is classified totally: `SENT` only for exactly `{ kind: 'ACCEPTED' }`, `FAILED` only for `REFUSED` or `FAILED`; anything else is ambiguous and moves nothing (section 17) | A caller-supplied reason | FIX-GROW-004 binds Engagement's answer to the classifier |
| D-10 | Invariant 5 and OD-W9-10 | `attributionFact(recipient, observed)` returns the one write attribution makes: a Growth fact naming the observed event by reference (id, type, a copy of its instant), only for a recipient sent to (`NOT_SENT` otherwise); the observed event is never changed (tested against a snapshot). `recordConversion` (`SENT -> CONVERTED`) takes the attribution rule as an input; OD-W9-10 is deferred, so it is absent and the move is refused `GROWTH_ATTRIBUTION_RULE_UNDECIDED` (**the placeholder: facts only, no "converted" claim**); with a rule, the event must fall within its window after the send (`OUTSIDE_ATTRIBUTION_WINDOW`) | | FIX-GROW-004 `AttributionProjection` records facts |
| D-11 | Invariants 1, 3, 4, 6 and the founder-decided refusals; migration | **1**: `sendRequestFor(recipient, run)` returns exactly the campaign, run, recipient, user and property references; `assertNoDeliveryDetail` refuses any key, at any depth, naming a channel, address, email, phone, contact, template, content, body, subject, message, locale, quiet hours or delivery (`GROWTH_DELIVERY_NOT_OWNED`, naming the key path); a scan holds that no Growth source calls `fetch`, a network module, a mail or push library, Engagement or a messaging package. **3**: only `OWNING_DOMAIN_READ` facts count (D-8); a scan holds that no source imports an AI, model or Intelligence module. **4**: `assertVersionMutable(versionId, runs)` refuses `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` once any run names the version, the same line as the schema guard (a run names its version from creation, which is at least "once a run starts"). **6**: `assertDemandSourcePermitted(source, economicsRules?)`: the capacity source (`CAPACITY_DEMAND_SCAN`, the specification's `CapacityDemandScan` job) without economics rules (FD-12 open) is `GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED` (`ECONOMICS_RULES_UNDECIDED`); with rules it is still not a decided type; staff-scheduled passes; anything else is an undecided type. **OD-W9-04**: `GROWTH_CAMPAIGN_TYPE_UNDECIDED` for any type but the seasonal reminder. **OD-W9-07 / OD-W9-22**: `GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED` outside the allowlist, `GROWTH_SEGMENT_ATTRIBUTE_GATED` (`AWAITING_COUNSEL`) for equipment type and past service. `validateCampaign` applies OD-W9-04, invariant 6 (to the trigger) and OD-W9-07 to the version, and needs an audience, a trigger and a segment. **No migration**: the schema already holds the state sets, the version, the evidence shape and invariant 4; every rule is enforceable in code (D-2, D-7) | A legal-edge trigger; a drafter column now (D-4) | FIX-GROW-002 `ValidateCampaign`, `CreateSegment`; FIX-GROW-004's event and `CapacityDemandScan` |
| D-12 | Machine definitions hold no threshold, window or count (Constitution section 13 rule 5) | The definitions hold states and operations only (`machines.test.ts` walks each definition and finds no number), and no rule source holds a numeric literal but 0 and 1 (`sources.test.ts`, with plants). The freshness bound, frequency decision, attribution window and economics rules are inputs | Named constants for the values (an invented value) | |
| D-13 | Errors | Ten codes, owner `FIX-GROW-003`, list `GROWTH_RULE_ERRORS`: `GROWTH_INVALID_STATE_TRANSITION` (409; aggregate, from, operation), `GROWTH_PRECONDITION_NOT_MET` (409; `details.precondition`: `AUDIENCE_MISSING`, `TRIGGER_MISSING`, `SEGMENTS_MISSING`, `VERSION_NOT_OF_CAMPAIGN`, `VERSION_NOT_VALIDATED`, `RUN_NOT_OF_CAMPAIGN`, `RUN_VERSION_NOT_APPROVED`, `RUN_ALREADY_STARTED`, `RUN_NOT_OPEN`, `NOT_ELIGIBLE`, `NOT_INELIGIBLE`, `NOT_SUPPRESSED`, `CONSENT_READ_STALE`, `OUTCOME_NOT_ACCEPTED`, `OUTCOME_NOT_FAILED`, `OUTSIDE_ATTRIBUTION_WINDOW`, `NOT_SENT`), `GROWTH_CAMPAIGN_TYPE_UNDECIDED` (422 POLICY), `GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED` (422 VALIDATION), `GROWTH_SEGMENT_ATTRIBUTE_GATED` (422 POLICY), `GROWTH_APPROVER_IS_DRAFTER` (422 POLICY), `GROWTH_CAPACITY_CAMPAIGN_NOT_PERMITTED` (422 POLICY), `GROWTH_SEND_NOT_PERMITTED` (409; `CAMPAIGN_NOT_RUNNING`, `RUN_NOT_OPEN`, `CONSENT_FRESHNESS_UNDECIDED`), `GROWTH_ATTRIBUTION_RULE_UNDECIDED` (422 POLICY), `GROWTH_DELIVERY_NOT_OWNED` (422 VALIDATION; `details.field`). Invariant 4 reuses `GROWTH_CAMPAIGN_VERSION_IMMUTABLE`. Fixed messages; closed `details`, never an id. A malformed argument (a non-uuid approver, an approval naming another version, an unknown pause cause) is a `TypeError`. A campaign save under a stale state or version is `GROWTH_WRITE_CONFLICT` (FIX-GROW-001's code) | | FIX-GROW-002 lists them in the API contract |
| D-14 | `LifecycleState` | Not routed through minted changes: it is not a section 5 machine and has no edges in any source (OD-W9-26 A names the vocabulary only; its moves are recomputed from registered events by FIX-GROW-004's `LifecycleRecalculation`). Its expected-state compare-and-set stays. Hand-off: FIX-GROW-004 routes `saveLifecycleState` through its recalculation rule's minted change when it defines one | Inventing lifecycle edges | FIX-GROW-004 |

## 5. Acceptance criteria mapped to tests

All under `domains/growth/src`.

| Criterion | Test |
| --- | --- |
| AC-1 Every transition of both machines has an explicit operation and a test; every illegal transition is refused with a stable code | `domain/state-machines/machines.test.ts` (tables equal section 5 + amendment; 42 campaign and 56 recipient (state, operation) pairs through the real operations; every (from, to) pair; terminal and initial states; no number in a definition); `plan-table.test.ts`; `campaign-operations.test.ts`, `recipient-operations.test.ts` (each edge's evidence and refusals) |
| AC-2 Each invariant has a test that fails when the rule is broken by hand | `invariants.test.ts` (one block per invariant 1 to 6 and the founder-decided refusals), `recipient-operations.test.ts` (invariant 2, D-7), `state-save.integration.test.ts` (D-7 in PostgreSQL); section 8 |
| AC-3 An uncertain consent or eligibility input yields `SUPPRESSED` (tested) | `recipient-operations.test.ts` "AC-3" block: twelve uncertain contact reads and eight uncertain audience reads, each suppressing at evaluation and at the send recheck, and refused by `markEligible` / `requestSend` |
| AC-4 No route, event or job exists | No file under `apps/**`, `contracts/**` or `domains/growth/src/contracts/**` changes; `public.contract.test.ts` (FIX-GROW-001) still holds the runtime exports to the vocabularies and the events entry empty |
| The approval step (OD-W9-06) | `campaign-operations.test.ts` "approveCampaign" (each drafter refused, a sole drafter refused, the approved version required at start); "review M-1" (a version of another campaign, a version other than the validated one, an approval naming another version, a run of another campaign) |
| OD-W9-04, OD-W9-05, OD-W9-07 | `campaign-operations.test.ts` (type, allowlist, gate), `recipient-operations.test.ts` (frequency placeholder), `invariants.test.ts` |
| No status written directly | `sources.test.ts`; `infrastructure/repositories/state-save.integration.test.ts` (forged and copied changes refused before any statement; two moves from one read: `VERSION_CONFLICT`; review m-2: a row moved under the same version is `GROWTH_WRITE_CONFLICT`) |
| `PAUSED` stops further send requests in the same transaction | `recipient-operations.test.ts` (pure); `state-save.integration.test.ts` (pause committed; pause in flight; send first) |

## 6. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W9-04 (i) (decided) | Seasonal reminder only | Applied (D-11) |
| OD-W9-05 (deferred) | Frequency and quiet hours | No decision passed: every recipient `SUPPRESSED`, `FREQUENCY_POLICY_UNDECIDED` (D-9) |
| OD-W9-06 (decided, second person) | A second staff member approves | Applied (D-4); recording drafter and approver is FIX-GROW-002's (G-GROW-001-1) |
| OD-W9-07 / OD-W9-22 (decided; two attributes gated) | Allowlist | Applied (D-11) |
| OD-W9-10 (deferred) | Attribution | No rule passed: `recordConversion` refused; facts only (D-10) |
| FD-12 (open) | Economics rules | Capacity-driven campaigns refused (D-11) |
| **G-GROW-003-1 (new, lead item)** | The consent-read freshness bound of invariant 2 ("immediately before") and which policy or configuration owns it | No bound passed: no send is requested; `requestSend` refuses `GROWTH_SEND_NOT_PERMITTED` (`CONSENT_FRESHNESS_UNDECIDED`) and the recipient stays `ELIGIBLE` (D-8, review m-4). No number is proposed |
| **G-GROW-003-2 (new, lead item; replaced at review M-2)** | Resuming a paused campaign: whether a campaign may resume after a pause, whether a pause for `RUN_FAILED` may be resumed, and by whom | No resume: a pause is final, `PAUSED` leads only to `COMPLETED` (D-3) |
| **G-GROW-003-3 (new, lead item; review M-1)** | Recording the validated and the approved version: no column records which version `ValidateCampaign` validated or `ScheduleCampaign` approved | The ids are inputs to `approveCampaign` and `startCampaignRun` (D-4); FIX-GROW-002 records both by expand migration with its commands and freezes the content from validation (a version guard from validation, or the run created at approval) |
| Amendment (D-3, D-5, D-6, **for the lead to ratify**) | The proposed reading of section 5 and of G-GROW-001-3 | Applied as drafted; a different ruling changes the tables and the amendment together (the machine tests hold them equal) |

Registered in `docs/execution/wave-9/founder-decisions-needed.md` section 2 (d). Nothing is invented.

## 7. Hand-offs

- **FIX-GROW-002:** the commands load, call these operations, save the minted change (campaign under its version, recipient under its state), write the run's start and end in the transaction of `startCampaignRun` and `completeCampaign`, and audit the transition record; add a complete step (D-3; no resume command, G-GROW-003-2) to its command list; `ScheduleCampaign` passes the loaded version, the validated version id and the version's drafters and approver (and records drafters, approver and the approved id: G-GROW-001-1, G-GROW-003-3); `StartCampaignRun` passes the approved version id it recorded; `ValidateCampaign` records the validated id and freezes the content from then (G-GROW-003-3); `ValidateCampaign` passes the version contents and the audience's segments; `EvaluateRecipient` passes the audience read and the live contact read with `origin: 'OWNING_DOMAIN_READ'` only when they come from the owning domain's port, and the frequency decision it evaluated; `RequestCampaignSend` calls `sendDecision` with a fresh contact read, the freshness bound (G-GROW-003-1) and the command's instant, and on `CONSENT_READ_STALE` reads again; every edit of a version calls `assertVersionMutable` with the campaign's runs before the repository.
- **FIX-GROW-002, review m-1 (who may mint an authoritative read):** only the Customer & Identity port adapter produces contact and audience reads with `origin: 'OWNING_DOMAIN_READ'`; no command, controller or test helper outside it builds one. Ideally the adapter mints them (a module-private registry, as `mintChange` does), and `recipient-facts.ts` then accepts only a minted read.
- **FIX-GROW-002, review m-3 (lock order):** a transaction that touches a campaign and its recipients locks the campaign first, then the recipient; a transaction whose recipient save took the campaign row `FOR SHARE` (D-7) never then bumps the campaign's version (two such share-to-exclusive upgrades deadlock), so a pause or completion runs in its own transaction, waits for in-flight send requests and never deadlocks with them.
- **FIX-GROW-002, review m-5 (read age against transaction time):** once G-GROW-003-1 names a bound, `RequestCampaignSend` checks the read's age against the transaction's own time (the instant the save commits under, not a caller clock read before the transaction), so a long-held transaction cannot request a send on a read older than the bound.
- **FIX-GROW-004:** the send-request event carries `sendRequestFor`'s object and passes `assertNoDeliveryDetail`; Engagement's answer is bound to `classifySendOutcome` (`recordSent`, `recordSendFailure`); `AttributionProjection` writes `attributionFact` only; `CapacityDemandScan` calls `assertDemandSourcePermitted`; `LifecycleRecalculation` routes the lifecycle save through a minted change (D-14).
- **The lead:** ratify the amendment (D-3, D-5, D-6) and answer G-GROW-003-1, G-GROW-003-2, G-GROW-003-3.

## 8. Break-by-hand record

Each rule broken once by a scripted one-edit mutation (`grow3-break.py` in the builder scratchpad: the file is copied to the scratch directory, edited, the named test file run, and restored from the copy). A case counts only when vitest reports a failed test **in the named file**; a suite failing in setup counts as no catch. **40 of 40 caught** (B34 to B40 added at the review round, run once each). Before and after the run the hash of the working-tree diff was identical (the tree was restored). The first run of B19 and B20 also failed the suite's teardown (a race test left its first transaction open after its assertion failed); the race tests now release that transaction before asserting, and both rows were run again and caught on their tests only.

| # | Rule | Mutation | Test that failed |
| --- | --- | --- | --- |
| B1 | Table equals the amended specification | `RUNNING -> COMPLETED` row dropped | `machines.test.ts` |
| B2 | No illegal campaign edge | `COMPLETED -> CANCELLED` row added | `machines.test.ts` |
| B3 | Nothing leaves `CONVERTED` (A-1) | `CONVERTED -> SUPPRESSED` row added | `machines.test.ts` |
| B4 | The amendment drives the table | `RUNNING -> COMPLETED` removed from the amendment text | `machines.test.ts` |
| B5 | D-12: a definition holds no number | a count added to the campaign definition | `machines.test.ts` |
| B6 | OD-W9-06: the approver is not a drafter | the check compares the version id instead | `campaign-operations.test.ts` |
| B7 | The run runs the approved version | the version check made unreachable | `campaign-operations.test.ts` |
| B8 | OD-W9-04: seasonal reminder only | the type check made unreachable | `campaign-operations.test.ts` |
| B9 | OD-W9-07: the allowlist | the allowlist check made unreachable | `campaign-operations.test.ts` |
| B10 | OD-W9-22: the counsel gate | the gate made unreachable | `campaign-operations.test.ts` |
| B11 | Invariant 6: economics undecided | the capacity refusal made unreachable | `invariants.test.ts` |
| B12 | Invariant 2: the read's time is checked | `age > maxReadAgeMs` removed | `recipient-operations.test.ts` |
| B13 | Invariant 2: no invented bound | a default bound when none is passed | `recipient-operations.test.ts` |
| B14 | Section 17: an unknown read suppresses | a missing contact read classified `PERMITTED` | `recipient-operations.test.ts` (AC-3) |
| B15 | Invariant 3: a model output is not authoritative | the audience origin check made unreachable | `invariants.test.ts` |
| B16 | OD-W9-05: no frequency policy suppresses | an absent decision classified `PERMITTED` | `recipient-operations.test.ts` |
| B17 | Evaluation needs the frequency decision | the evaluation's frequency check made unreachable | `recipient-operations.test.ts` |
| B18 | D-7 pure: a paused campaign requests nothing | the campaign-state check made unreachable | `recipient-operations.test.ts` |
| B19 | D-7 persistence: the campaign is read before a send request | the call removed from `saveRecipientState` | `state-save.integration.test.ts` (PostgreSQL; three D-7 tests) |
| B20 | D-7 persistence: the campaign row is share-locked | `FOR SHARE OF c` removed | `state-save.integration.test.ts` (PostgreSQL; the two race tests) |
| B21 | D-2: minted campaign change only | `isMintedChange(change) \|\| true` | `state-save.integration.test.ts` (PostgreSQL) |
| B22 | D-2: minted recipient change only | the same | `state-save.integration.test.ts` (PostgreSQL) |
| B23 | Section 17: ambiguity is never `SENT` | the outcome classifier's default returns `ACCEPTED` | `recipient-operations.test.ts` |
| B24 | Ambiguity is never `FAILED` | an unclassified outcome recorded as a failure | `recipient-operations.test.ts` |
| B25 | OD-W9-10: no conversion without a rule | a default attribution rule | `recipient-operations.test.ts` |
| B26 | The attribution window | the upper bound removed | `recipient-operations.test.ts` |
| B27 | Invariant 4: any run freezes the version | only a started run freezes it | `invariants.test.ts` |
| B28 | Invariant 1: delivery keys refused | `channel` dropped from the key list | `invariants.test.ts` |
| B29 | Invariant 1: no transport | a `fetch(` planted in `recipient-facts.ts` | `invariants.test.ts` |
| B30 | Invariant 5: the observed event is not shared | the fact keeps the event's own `Date` | `invariants.test.ts` |
| B31 | D-2: no state literal outside the tables | `{ state: 'RUNNING' }` planted in a repository | `sources.test.ts` |
| B32 | D-2: repositories never mint | `mintChange` imported by the recipient repository | `sources.test.ts` |
| B33 | The plan table equals the code | a plan row's target changed | `plan-table.test.ts` |
| B34 | M-1: the approved version is the campaign's | the `VERSION_NOT_OF_CAMPAIGN` check removed | `campaign-operations.test.ts` |
| B35 | M-1: the approved version is the validated one | the `VERSION_NOT_VALIDATED` check removed | `campaign-operations.test.ts` |
| B36 | M-1: the run is the campaign's | the `RUN_NOT_OF_CAMPAIGN` check removed | `campaign-operations.test.ts` |
| B37 | M-2: a pause is final | a `PAUSED -> RUNNING` row added | `machines.test.ts` |
| B38 | m-2: a campaign save compares the state read | `AND state = $4` removed | `state-save.integration.test.ts` (PostgreSQL) |
| B39 | m-4: no bound holds the send, the recipient stays `ELIGIBLE` | the hold replaced by a suppression | `recipient-operations.test.ts` |
| B40 | m-6: a non-authoritative read names its reason at the recheck | every non-authoritative origin classified `CONSENT_UNKNOWN` | `recipient-operations.test.ts` |

Not broken by hand: the parser's own plant tests and the error-list test (each asserts a fixed list).

## 9. Validation (real numbers)

Run on 2026-12-01 in the builder worktree, Node 24.21.0, PostgreSQL 16 (database `fixora_test_grow`, recreated for this run).

| Gate | Result |
| --- | --- |
| `domains/growth` lint, typecheck, build | clean |
| `domains/growth` unit (`pnpm test`) | 16 files, 274 tests passed (FIX-GROW-001: 9 files, 64 tests); after the review round 16 files, 271 tests passed (the resume tests removed, the M-1 tests added) |
| `domains/growth` contract (`pnpm test:contract`) | 1 file, 4 tests passed |
| `domains/growth` integration (`DATABASE_URL=.../fixora_test_grow`) | 6 files, 44 tests passed (the new `state-save.integration.test.ts`: 6); after the review round 6 files, 45 tests passed (the m-2 test added) |
| `pnpm format:check` | all files pass (the specification is format-frozen and was not reformatted) |
| `pnpm test:architecture` | 42 of 42 tasks; 36 tests passed |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (236 files) |
| `pnpm run events:validate` | OK, 184 catalogued event types, 135 registered contracts (unchanged) |
| `pnpm run contracts:validate` | **fails on the branch base, not on this change**: it reports `OAS_BREAKING` for paths `origin/main` gained after this branch's base `901d61b9` (ops manual actions, reconciliation-item resolve, #543 and its neighbours); this branch touches no contract file. Clears once the branch is brought up to `main` |
| `node --test scripts/*.test.mjs` (`turbo.json` changed) | 302 of 303 passed; the one failure is `PROGRESS_STATUS_MISMATCH` (the requirement is IN PROGRESS and the progress report does not list it: a builder does not edit `docs/progress/**`; the lead's `node scripts/reconcile.mjs --sync` in the pull request clears it) |
| Break-by-hand | 33 of 33 (section 8); after the review round B2, B4 and B34 to B40 run again, 9 of 9; tree restored (diff hash identical before and after) |
| `pnpm run db:validate`, migrations gate, retention, worker pin | not run: no migration, no retention class, no worker change (D-11) |

## 10. Review record (tier STANDARD)

Independent review on 2026-12-01: no blocker, two majors, six minors. The lead's rulings, all applied in one review-round commit (no migration, no route, event or job; `main` not merged):

| Finding | Ruling | Applied |
| --- | --- | --- |
| M-1 The approval was not tied to the validated content, and a run of another campaign was a `TypeError` | `approveCampaign` refuses a version of another campaign or other than the validated one, with stable codes, the validated id an input; `startCampaignRun` refuses a run of another campaign or of a non-approved version; recording the ids is a lead item for FIX-GROW-002, no migration | D-4, D-6, D-13 (`VERSION_NOT_OF_CAMPAIGN`, `VERSION_NOT_VALIDATED`, `RUN_NOT_OF_CAMPAIGN`); G-GROW-003-3 registered; tests in `campaign-operations.test.ts` "review M-1"; B34 to B36 |
| M-2 `PAUSED -> RUNNING` (`ResumeCampaign`) added a command and an edge the specification does not have | Removed from the table and the amendment; `PAUSED` leads only to `COMPLETED`, `RUNNING -> COMPLETED` kept; resume (and whether a `RUN_FAILED` pause may be resumed, by whom) is a lead item replacing the old G-GROW-003-2 | D-3, section 3 table, the amendment in `10-growth.md`, G-GROW-003-2 replaced, G-GROW-001-3 note; parser and plan-table tests updated; B37 |
| m-1 Anyone could build an `OWNING_DOMAIN_READ` fact | Hand-off | Section 7 (FIX-GROW-002, review m-1) |
| m-2 A campaign save compared only the version | Compare the expected state too, with a test | `CampaignStateChange.expectedState`; `AND state = $4`; `GROWTH_WRITE_CONFLICT`; `state-save.integration.test.ts`; B38 |
| m-3 Lock order between campaign and recipient | Hand-off | Section 7 (FIX-GROW-002, review m-3) |
| m-4 An undecided freshness bound suppressed (final for the run) | Refuse the send, leave the recipient `ELIGIBLE`, stable code, test | `holdSend`; `GROWTH_SEND_NOT_PERMITTED` (`CONSENT_FRESHNESS_UNDECIDED`); D-8, G-GROW-003-1 placeholder, invariant 2 text of the amendment; B39 |
| m-5 Read age against which clock | Hand-off | Section 7 (FIX-GROW-002, review m-5) |
| m-6 The reason for a non-authoritative read at the send recheck was not asserted | Assert it | `recipient-operations.test.ts` (`CONSENT_SOURCE_NOT_AUTHORITATIVE` at the recheck); B40 |

Gates after the round: section 9 (growth lint, typecheck, build, unit, contract and integration; `pnpm format:check`; the planning-docs check).

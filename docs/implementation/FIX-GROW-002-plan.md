# FIX-GROW-002 - Implementation Record

**Requirement:** `docs/requirements/wave-9/FIX-GROW-002.md` (READY; IN PROGRESS on this branch). Wave 9, sequence 03 of 16, P0, owner `growth`. Review tier **STANDARD** (operating model section 13): staff routes, permissions and an expand migration inside one domain, with ports to three others that the composition root binds; no event, job, provider call or personal-data store.
**Branch:** the builder worktree branch, from `origin/main` at `94229c2b` (FIX-GROW-001 and FIX-GROW-003 merged). Migrations `0117` and `0118`: the next free numbers on `origin/main` (which ends at `0116`) at the review-round merge. The lead asked for `0118`/`0119` to leave `0117` to FIX-INT-001, but `db:validate` requires contiguous versions (`MIGRATION_VERSION_GAP`) and every integration suite applies the set, so the gates could not run with a gap; once FIX-INT-001 merges, the rename is `0117 -> 0118`, `0118 -> 0119` (file names, header lines, and the references in this plan, the growth README, the Wave 9 register and the header of `application.contract.test.ts`). Merged with `origin/main` at `3c6b3de4` in the review round.
**Decisions that bind (not reopened):** founder round 27 (2026-11-28): OD-W9-04 (i) (the seasonal maintenance reminder only), OD-W9-06 (`platform_admin` only, `ops_agent` none; "a second staff member, different from the proposer, approves each campaign send", every environment), OD-W9-07 (the allowlist; equipment type and past service gated until counsel, OD-W9-22), OD-W9-08 A (no offers). Deferred with fail-closed placeholders: OD-W9-05 (frequency: every recipient `SUPPRESSED`), OD-W9-10 (no conversion claim), OD-W9-26 A (no lifecycle state recorded). Lead-adopted: OD-W8-24 A (power actions reported to the owner). FIX-GROW-001 D-1 to D-26, FIX-GROW-003 D-1 to D-14 and its review hand-offs m-1, m-3, m-5. ADR-0010, ADR-0011 (S2 to S6, P1), ADR-0012 (R11, R12, R16 to R18), ADR-0014. FD-14 statement 1 (consent read live from its owner).
**Edits:** `domains/growth/src/application/**` (new: commands, ports, queries and their tests), `domains/growth/src/contracts/application.ts` (+ contract test), `domains/growth/src/domain/errors/growth-application-errors.ts`, the repositories (drafter and decision columns, `loadCampaignDecisions`, `recordValidation`, `recordApproval`, `listVersionDrafters`, `countRecipientsByState`) and the FIX-GROW-001 scans and suites that list columns or methods, `domains/growth/{package.json,manifest.yaml,README.md}`, migrations `0126_growth-campaign-approval.sql` and `0127_identity-growth-campaign-permissions.sql`, `platform/database/src/testing.ts` (the bundled function list), `apps/api` (the routes, the port adapters, the bootstrap and the three test harnesses, the pins, the route catalogue and the authorization suites), `contracts/api/openapi.yaml` and its generated artefacts, the Customer & Identity seed test and pins, the retention registry (`growth-aggregate-operation` moved to FIX-GROW-004), `pnpm-lock.yaml`, one dated amendment note in `docs/04-domains/10-growth.md`, three lead items and two status lines in the Wave 9 register, the requirement status line, this plan. No event, job, consumer, worker change or `docs/progress/**`.

## 1. Check before building (facts read on the branch)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-GROW-001 (schema, repositories, `growth.aggregate_operations`) and FIX-GROW-003 (pure operations returning `{ change, transition }`; repositories save only minted changes) are merged. FIX-ID-002/005 (`staffGrants` in the caller's transaction, the FIX-PLAT-010 D-16 rule), FIX-HOME-002/006 (`GetProperty`, `ListServiceRegions`), FIX-RISK-002 (`EvaluatePolicy`), FIX-API-003/004 (idempotency keys, expected version), FIX-PLAT-006/008 (audit writer, observability) are merged |
| Hand-offs carried in | FIX-GROW-003 section 7: save minted changes under the version and state read; write the run's start and end in the same transaction; add a complete step; m-1 only the port reads mint an authoritative read; m-3 lock order campaign then recipient, pause in its own transaction; m-5 read age against the transaction's own time. G-GROW-001-1 and G-GROW-003-3: record drafter, validated version and approver |
| Specification sections 7, 8, 11, 13 to 18 | Eleven commands, seven queries, the section 7 order (authorise, load, compare version, rule, mutate, persist and audit); section 14 records the policy decision; section 15 audits actor, reason and version; section 17 "If consent/eligibility is uncertain, suppress" |
| Ports | ADR-0011 S2 (ports under `src/application/ports/`), S4 (the composition root binds them), P1 (no cycle). Growth calls Customer & Identity, Home Intelligence and Trust & Risk; none of them calls Growth, so the graph stays acyclic |
| Precedents | FIX-ENG-002 (consent read live through a port, one `./application` entry), FIX-OPS-002/005 (staff routes under `/api/v1/manage/`, power actions), FIX-PLAT-010 D-16 (approval re-checks grants in the transaction) |
| Claude prompt | None for Wave 9; the requirement, specification, register, outline and precedents are the inputs |

Nothing stops the work. No ADR is needed: no technology, vendor, boundary or deployable changes.

## 2. Specification section 24 decision list

| Item | For FIX-GROW-002 |
| --- | --- |
| aggregate | `Campaign` (with versions, triggers, rules, decisions), `AudienceDefinition`/`Segment`, `CampaignRun`, `CampaignRecipient`; `LifecycleState` refused (D-13) |
| command/query | Section 3 below (D-3); seven queries (D-16) |
| state transition | Only through FIX-GROW-003 operations (minted changes); no edge added |
| invariants | 1 (no delivery detail), 2 (live re-read before the send), 3 (no model decides), 4 (frozen from validation, D-6), 6 (FIX-GROW-003's refusal) |
| authorization | Route `access` before any transaction; four permissions, `platform_admin` only (D-9); OD-W9-06 second person and grant re-check in the transaction (D-4, D-8) |
| policy | Trust & Risk `growth.promotional-frequency` through a port; undeclared or no active version is undecided and suppresses (D-12) |
| persistence owner | `growth`; expand migration 0117 (D-4 to D-6); 0118 owned by Customer & Identity (identity rows, R11) |
| sync dependencies | Four ports (D-10), adapters on the decision pool in `apps/api` (D-12); the staff grants in the caller's transaction (D-8) |
| published events | None (FIX-GROW-004) |
| consumed events | None |
| idempotency | Staff POSTs: FIX-API-003 keys, required; recipient commands: idempotent by state (D-13) |
| audit | One row per change, actor, action, reason, before and after versions; no person, property or segment value (D-14) |
| failure behavior | Any failed or unknown port answer suppresses (D-11, D-12); stable codes (D-15) |
| tests | Section 4 |

## 3. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | `@fixora/domain-growth/application` exports `composeGrowthApplication({ database, logger, telemetry?, ports, ... })` returning `commands` (run in the route's transaction) and `queries` (own read transaction). The commands never open, commit or authorise; refusals propagate so the caller's unit of work rolls back (the FIX-OPS-002 and FIX-ENG-002 shape). An incomplete port set is refused at composition | A command layer that opens its own transactions | The routes and a FIX-GROW-004 job share the commands |
| D-2 | Section 7 order, version and idempotency | Load, compare `expected_version` (`VERSION_CONFLICT`, `details.current_version`), call the FIX-GROW-003 operation, save the minted change under the version and state read, audit, all in the caller's transaction. Every staff POST requires an idempotency key (FIX-API-003) and retries serialization twice | Comparing in SQL only | A replay answers the stored result |
| D-3 | The commands in scope | `CreateCampaign`, `CreateCampaignVersion`, `ValidateCampaign`, `ScheduleCampaign`, `StartCampaignRun`, `PauseCampaign`, **`CompleteCampaign`** (the FIX-GROW-003 hand-off; `RUNNING`/`PAUSED -> COMPLETED`, the run's end written in the transaction), `CreateSegment`, `EvaluateRecipient`, `RequestCampaignSend`; `RecordCampaignConversion` and `UpdateLifecycleState` exist and are refused (D-13). Not built: `CancelCampaign` (no section 7 command), `CreateOffer` (OD-W9-08 A), `GetCapacityOpportunity` (OD-W9-04, A-9), `ResumeCampaign` (G-GROW-003-2) | Building cancel or resume | Section 7 amended by a dated note |
| D-4 | Drafters (OD-W9-06; G-GROW-001-1) | Expand migration 0117: nullable `created_by_user_id` on campaigns, versions, audience definitions and segments (a staff user by reference, no foreign key); the commands always write it. `ScheduleCampaign` collects every drafter of the version (campaign, version, audience, each segment) plus the validator (the proposer) and refuses an approver among them (`GROWTH_APPROVER_IS_DRAFTER`, 422); a part with no drafter refuses (`GROWTH_DRAFTER_UNKNOWN`, 409) | A separate approval table; only the campaign's drafter | A co-author of a segment cannot approve |
| D-5 | Decisions recorded (G-GROW-003-3) | `growth.campaigns` gains `validated_version_id/by/at` and `approved_version_id/by/at`, each written once (`campaigns_decision_fixed`), approved = validated, approver is not the validator (CHECKs). The "version of this campaign" check is a trigger (`campaigns_decision_version`), **not a composite foreign key**: a key back to `campaign_versions` closes a reference cycle with `campaign_versions.campaign_id` that the test teardown cannot order, and a version is never deleted. A decision column at insert is refused | Composite foreign keys (built first; removed for the cycle) | The schema refuses a writer that bypasses the command |
| D-6 | Frozen from validation (G-GROW-003-3, first option) | `*_validated` guards refuse a trigger, eligibility or suppression rule on, or an update of, a validated version (mapped to `GROWTH_CAMPAIGN_VERSION_IMMUTABLE`); the command refuses a new version on a campaign that is not `DRAFT` (`GROWTH_CAMPAIGN_NOT_DRAFT`). `ScheduleCampaign` creates the run, so the `*_run_started` guards freeze it again | Freezing only at the run | What was approved is what runs |
| D-7 | Segments (OD-W9-07, OD-W9-22) | `CreateSegment` applies the allowlist and the counsel gate before any write (the FIX-GROW-003 rule), takes an existing definition or a new one, and audits the attribute only, never the value | Copying the value into the audit row | Diagnosis outcomes and gated attributes never reach a write |
| D-8 | Grant re-check (FIX-PLAT-010 D-16 pattern) | In the approval's own transaction, after the second-person check: the approver's `campaign.approve` grant is share-locked and re-read (`GROWTH_APPROVER_INELIGIBLE`), and the proposer must still hold `campaign.draft` (`GROWTH_PROPOSER_INELIGIBLE`). Through the `CampaignStaffGrants` port, bound to Customer & Identity `./application` `staffGrants` in the caller's transaction (**worth review**: a port that runs in Growth's transaction, as FIX-PLAT-010 D-16) | Trusting the route's pre-transaction check only | A grant revoked mid-request cannot approve |
| D-9 | Permissions and power actions | Four keys, owner `growth`, no resource type: `campaign.read` (**added**: the reads need a key; OD-W9-06 named three), `campaign.draft`, `campaign.approve`, `campaign.run`; seeded to `platform_admin` only by 0118 (a Customer & Identity migration, R11). `scheduleCampaign` and `startCampaignRun` are **power actions** (recent sign-in and two factors, ADR-0014); pause and complete are not (they stop sending). Lead item G-GROW-002-2 | Reusing `campaign.draft` for reads | `ops_agent` holds none (seed test) |
| D-10 | Ports (ADR-0011 S2, P1) | `MarketingContact` (C&I `GetContactFacts`), `PropertyServiceRegion` and `ServiceRegionStatus` (Home `GetProperty`, `ListServiceRegions`), `FrequencyPolicy` (Trust & Risk `EvaluatePolicy`), `CampaignStaffGrants` (C&I `GetPermissions`), declared in the manifest. The equipment and past-service port is declared in the requirement but **not composed**: both attributes are gated (OD-W9-22) | Composing an unused port | The graph stays acyclic |
| D-11 | The facts of a recipient | Audience: a region segment matches when Home lists the region `OPEN`, the property is in it and not archived; a region Home does not list (no ZIP coverage) is **not open** (`INELIGIBLE`); no property or a failed read is unknown. Contact: the channels are the audience's `COMMUNICATION_PREFERENCE` segment values (lead item **G-GROW-002-1**); none means unknown; every channel must agree on consent and be `ENABLED`. Suppression: a version holding any suppression or eligibility rule is unknown (no rule vocabulary). Every unknown suppresses (section 17) | A default channel | No send on a guess |
| D-12 | Adapters and who mints an authoritative read (review m-1) | Only `commands/recipient-reads.ts` builds an `OWNING_DOMAIN_READ` (a scan test). The `apps/api` adapters run on the decision pool; the frequency adapter maps `POLICY_NOT_DECLARED` and `POLICY_UNRESOLVED`/`NO_ACTIVE_VERSION` to `UNDECIDED` (`FREQUENCY_POLICY_UNDECIDED`), `review` and every fault reject (unknown, suppressed). Lead item **G-GROW-002-3**: the definition is not declared and the FIX-GROW-004 job actor is not in `EVALUATE_SYSTEM_ACTOR_KEYS` | Treating `review` as deny | Each port failure tested |
| D-13 | Recipient, conversion and lifecycle commands | `EvaluateRecipient` and `RequestCampaignSend` are system commands with no route, **idempotent by state** (a recipient no longer `CANDIDATE`/`ELIGIBLE` answers unchanged and writes nothing), so they write no `aggregate_operations` key; the `growth-aggregate-operation` retention class therefore names FIX-GROW-004 (its jobs) as its activator. `RequestCampaignSend` re-reads consent, preference and frequency; with no freshness bound (G-GROW-003-1) it is refused **before any port read** and the recipient stays `ELIGIBLE` (review m-7). `EvaluateRecipient` refuses unless the campaign is `RUNNING` (`GROWTH_CAMPAIGN_NOT_RUNNING`, `details.state`; review m-7). `RecordCampaignConversion` (`GROWTH_ATTRIBUTION_RULE_UNDECIDED`, OD-W9-10) and `UpdateLifecycleState` (`GROWTH_LIFECYCLE_RULE_UNDECIDED`, OD-W9-26 A) are refused | Idempotency keys on system commands | FIX-GROW-004 wires them to its jobs |
| D-14 | Runtime: actor, reason, audit, clock, locks | The actor is the route's staff user or a registered system actor by its registry uuid. Every staff mutation needs a reason (non-blank, one bounded line, no control character). One audit row per change (`growth.<aggregate>.<action>`, snake case), actor, reason, before and after state and version; no recipient user, property or segment value in an audit row, log or error. Review m-5: the decision instant is `runtime.clock()` read **inside the transaction after the reads** (a slight reading of "transaction time": the read cannot be older than the decision, and a long transaction moves the instant forward). Review m-3: the recipient commands share-lock the campaign row (`lockCampaignForShare`) **before** the port reads, so a pause or completion waits for an in-flight decision and the campaign state the decision read holds until commit; pause and complete run in their own transactions | `now()` of the transaction start | Audits the reason |
| D-15 | Errors | Owner `FIX-GROW-002`: `GROWTH_REQUEST_INVALID` (400, `details.fields`), `GROWTH_SEGMENT_NOT_FOUND` (404), `GROWTH_CAMPAIGN_NOT_DRAFT`, `GROWTH_DRAFTER_UNKNOWN`, `GROWTH_APPROVER_INELIGIBLE`, `GROWTH_PROPOSER_INELIGIBLE` (409), `GROWTH_LIFECYCLE_RULE_UNDECIDED`, `GROWTH_ATTRIBUTION_RULE_UNDECIDED` (422 policy), and the not-found codes the queries need; FIX-GROW-001 and FIX-GROW-003 codes reused | New codes for rule refusals | Stable codes in the contract |
| D-16 | Queries | `GetCampaign` (state, version, decisions), `GetCampaignRun` (counts per recipient state), `GetCampaignRecipientStatus`, `GetCampaignAttributions` (facts only), `GetSegment`, `GetLifecycleState`; purpose-built snake-case DTOs; a malformed id rejects, an unknown one is not found. Staff only (`campaign.read`) | Exposing persistence rows | The Management screen (FIX-MGMT-010) |
| D-17 | Routes | Fourteen under `/api/v1/manage/growth` (section 6); closed bodies, no query parameters, ids minted per handler run, in `contracts/api/openapi.yaml` with `x-fixora-error-codes` equal to the route's codes | Homeowner routes | Contract tests pin them |

## 4. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| AC-1 Each command in scope with the section 7 order, idempotency and expected version, against real PostgreSQL | `domains/growth/src/application/commands/campaign-commands.integration.test.ts` (22), `recipient-commands.integration.test.ts` (21), `apps/api/src/growth-routes.integration.test.ts` (idempotent replay, `VERSION_CONFLICT` with the current version) |
| AC-2 A consent withdrawn between evaluation and send request is `SUPPRESSED` | `recipient-commands.integration.test.ts` "a consent withdrawn after the evaluation suppresses at the send" |
| AC-3 A failed consent, preference, property or policy read suppresses (per port) | `recipient-commands.integration.test.ts` "fail closed" block (seven cases: contact rejects, malformed consent, malformed preference, property rejects, unknown property, frequency rejects, malformed decision), "a contact read that fails at the send suppresses"; `recipient-reads.test.ts`; `apps/api/src/composition/growth.test.ts` (each adapter) |
| AC-4 A segment with a disallowed attribute is refused | `campaign-commands.integration.test.ts` (off the allowlist; gated until counsel) |
| AC-5 Routes in OpenAPI; authorization negative tests for every route and actor kind | `apps/api/src/api.contract.test.ts` (catalogue), `staff-routes.test.ts` (pins, power actions), `growth-routes.integration.test.ts` (anonymous 401, no role and `ops_agent` 403 `AUTH_FORBIDDEN`, one factor 401 `AUTH_MULTI_FACTOR_REQUIRED`, stale sign-in 401 `AUTH_RECENT_SIGN_IN_REQUIRED`, no growth row written), `authorization-matrix.integration.test.ts`, `home-permissions.integration.test.ts`, the Customer & Identity seed test |
| OD-W9-06 second person | `campaign-commands.integration.test.ts` (drafter refused, segment co-author refused, drafter unknown, grants revoked) and the route test (own approval 422) |
| OD-W9-05 placeholder | `recipient-commands.integration.test.ts` "OD-W9-05 undecided" (no person, property or region in the audit row or logs) |

## 5. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W9-05 (deferred) | Frequency policy | Every recipient `SUPPRESSED`, `FREQUENCY_POLICY_UNDECIDED` (D-12) |
| OD-W9-10 (deferred) | Attribution | `RecordCampaignConversion` refused (D-13) |
| OD-W9-26 A (placeholder) | Lifecycle derivation | `UpdateLifecycleState` refused (D-13) |
| G-GROW-003-1 | Consent-read freshness bound | No send requested; the recipient stays `ELIGIBLE` (D-13) |
| G-GROW-001-2 | The Engagement message of a version | No channel or template recorded |
| **G-GROW-002-1 (new)** | The channel consent and preference are read on | From the audience's communication preference segments; none suppresses (D-11) |
| **G-GROW-002-2 (new)** | Two new power actions | Applied under OD-W8-24 A, reported to the owner (D-9) |
| **G-GROW-002-4 (new; review m-6)** | A validated campaign that cannot be approved has no way out | Stays `VALIDATED`, sends nothing; an edge needs a section 5 amendment and a command (for FIX-MGMT-010) |
| **G-GROW-002-3 (new)** | The frequency definition and the evaluating actor | Undeclared reads as undecided; a refused actor as unknown; both suppress (D-12) |
| G-GROW-001-1, G-GROW-003-3 | Recorded by 0117 | Status lines updated in the register |

Registered in `docs/execution/wave-9/founder-decisions-needed.md` section 2 (d). No value is invented.

## 6. Route table

| Operation | Route | Permission | Power |
| --- | --- | --- | --- |
| createCampaign | POST `/campaigns` | draft | |
| getCampaign | GET `/campaigns/{campaignId}` | read | |
| createCampaignVersion | POST `/campaigns/{campaignId}/versions` | draft | |
| validateCampaign | POST `/campaigns/{campaignId}/validation` | draft | |
| scheduleCampaign | POST `/campaigns/{campaignId}/schedule` | approve | yes |
| startCampaignRun | POST `/campaigns/{campaignId}/run` | run | yes |
| pauseCampaign | POST `/campaigns/{campaignId}/pause` | run | |
| completeCampaign | POST `/campaigns/{campaignId}/completion` | run | |
| getCampaignRun | GET `/campaign-runs/{campaignRunId}` | read | |
| getCampaignRecipientStatus | GET `/campaign-recipients/{campaignRecipientId}` | read | |
| getCampaignAttributions | GET `/campaign-recipients/{campaignRecipientId}/attributions` | read | |
| createSegment | POST `/segments` | draft | |
| getSegment | GET `/segments/{segmentId}` | read | |
| getLifecycleState | GET `/lifecycle-states/{userId}` | read | |

All under `/api/v1/manage/growth`; every POST takes an idempotency key and, where it changes a campaign, `expected_version` and `reason`.

## 7. Hand-offs

- **FIX-GROW-004** (recorded in `docs/requirements/wave-9/FIX-GROW-004.md`, Hand-offs Carried In; review m-4): the jobs call `EvaluateRecipient` and `RequestCampaignSend` as a registered system actor and add that actor's key to Trust & Risk `EVALUATE_SYSTEM_ACTOR_KEYS`; declare `growth.promotional-frequency` (no values); write `CAMPAIGN_SEND_REQUESTED` v1 in the `RequestCampaignSend` transaction with the payload agreed with FIX-ENG-007 (I-1 of its plan draft: `sendRequestFor`'s references plus `campaign_type`); activate the `growth-aggregate-operation` expiry (D-13); the erasure participant covers the new staff `created_by_user_id`, `validated_by_user_id` and `approved_by_user_id` columns as well as recipients.
- **FIX-GROW-005:** the authorization and failure battery builds on the route denial matrix here.
- **FIX-MGMT-010:** the Management screen uses the fourteen routes.
- **The lead:** ratify the amendment note, answer G-GROW-002-1 and G-GROW-002-3, report G-GROW-002-2 to the owner, review D-8 (a port in the caller's transaction) and the D-14 reading of review m-5.

## 8. Break-by-hand record

Each rule broken once by a scripted one-edit mutation (`grow2-break.py` in the builder scratchpad: the file is copied aside, edited, the named test file run, and restored from the copy). A case counts only when vitest reports a failed test **in the named file**. Integration cases ran against PostgreSQL 16; the migration case (B6) works because each suite applies the migration files itself.

| # | Rule | Mutation | Test that failed |
| --- | --- | --- | --- |
| B1 | OD-W9-06: every drafter of every part counts | the version's drafter list dropped (validator only) | `campaign-commands.integration.test.ts` (segment co-author approves) |
| B2 | OD-W9-06: an unknown drafter refuses | the `complete` check made unreachable | `campaign-commands.integration.test.ts` (`GROWTH_DRAFTER_UNKNOWN`) |
| B3 | D-8: the approver's grant re-read in the transaction | the `lockApproverGrant` check made unreachable | `campaign-commands.integration.test.ts` |
| B4 | D-8: the proposer still holds `campaign.draft` | the `proposerStillEligible` call removed | `campaign-commands.integration.test.ts` |
| B5 | D-6: only a draft takes a new version | the `GROWTH_CAMPAIGN_NOT_DRAFT` check removed | `campaign-commands.integration.test.ts` |
| B6 | D-6: a validated version is frozen in the schema | the 0117 guard's `EXISTS` made false | `campaign-commands.integration.test.ts` (PostgreSQL) |
| B7 | D-2: the expected version is compared | the compare made unreachable | `campaign-commands.integration.test.ts` (`VERSION_CONFLICT`) |
| B8 | D-14: every staff mutation names a reason | the reason check of the campaign commands removed | `campaign-commands.integration.test.ts` |
| B9 | D-14: the audit row carries the reason | the reason dropped from the audit row | `campaign-commands.integration.test.ts` |
| B10 | D-7: the OD-W9-22 gate before any write | `assertSegmentAttributePermitted` removed from `CreateSegment` | `campaign-commands.integration.test.ts` |
| B11 | Invariant 2: consent re-read at the send | the send decision given `GRANTED` instead of the fresh read | `recipient-commands.integration.test.ts` (AC-2) |
| B12 | Section 17: a failed contact read suppresses | a failed read answered as granted and allowed | `recipient-commands.integration.test.ts` (AC-3) |
| B13 | Section 17: a failed region read suppresses | an unknown region read counted as a match | `recipient-commands.integration.test.ts` (AC-3) |
| B14 | OD-W9-05: undecided is its own reason | the `UNDECIDED` branch made unreachable | `recipient-commands.integration.test.ts` |
| B15 | G-GROW-003-1: no bound, no send | a default bound when none is configured | `recipient-commands.integration.test.ts` |
| B16 | D-11: a suppression rule makes the read unknown | the rule check removed | `recipient-reads.test.ts` |
| B17 | Review m-1: only `recipient-reads.ts` builds an authoritative read | `AUTHORITATIVE_READ` planted in `queries.ts` | `recipient-reads.test.ts` |
| B18 | D-9: `scheduleCampaign` is a power action | `power: false` on the route | `apps/api` `staff-routes.test.ts` |
| B19 | D-12: `review` is not a frequency answer | the `review` rejection made unreachable | `apps/api` `composition/growth.test.ts` |
| B20 | D-12: no active version is undecided | the `NO_ACTIVE_VERSION` mapping made unreachable | `apps/api` `composition/growth.test.ts` |
| B21 | D-17: a stale sign-in cannot approve | `power: false` on the route | `apps/api` `growth-routes.integration.test.ts` (PostgreSQL, Redis) |

| B22 | Review m-1: a version with no audience refuses the approval | `OR audience IS NULL` removed from the 0117 guard | `approval-guard.integration.test.ts` (PostgreSQL) |
| B23 | Review M-1: a segment drafter cannot approve, in the schema | the segment clause of `campaigns_approver_is_drafter` made false | `approval-guard.integration.test.ts` |
| B24 | Review M-1: a validation is written once, in the schema | the validation half of `campaigns_decision_fixed` made false | `approval-guard.integration.test.ts` |
| B25 | Review M-1: a campaign is created undecided | the insert check made false | `approval-guard.integration.test.ts` |
| B26 | Review m-7: only a running campaign is evaluated | the `RUNNING` check made unreachable | `recipient-commands.integration.test.ts` |
| B27 | Review m-7: no bound, no port read | the freshness pre-check made unreachable | `recipient-commands.integration.test.ts` |
| B28 | Review m-3: the campaign is share-locked before the port reads | `lockCampaignForShare` replaced by `loadCampaign` | `recipient-commands.integration.test.ts` (the pause race) |
| B29 | Review nit: a past run date is refused | the date check made unreachable | `campaign-commands.integration.test.ts` |

21 of 21 caught in the first round and 8 of 8 (B22 to B29) in the review round; the tree restored each time (the code diff and the hashes of the new files identical before and after). Not broken by hand: the error-list and export-list contract tests (each asserts a fixed list) and the query not-found answers.

## 9. Validation (real numbers)

### First build (2026-12-01, head `63533e24`)

Node 24.21.0, PostgreSQL 16 (`fixora_test_grow2`, a database per package), Redis db 11.

| Gate | Result |
| --- | --- |
| `domains/growth` lint, typecheck, build | clean |
| `domains/growth` unit / contract / integration | 290 (18 files) / 8 / 88 (8 files) passed |
| `apps/api` lint, typecheck; unit; contract | clean; 1462 (70 files); 7 passed |
| `apps/api` integration (all) | 107 files: 989 passed, 1 failed, 1 todo (1207 s). The failure is `vertical-slice.integration.test.ts` AC-12, an artefact of this environment: the test treats the database password as a forbidden log value, the local password is `postgres` (the user name too), and the worker log names that user; this branch changes no worker code |
| Customer & Identity seeds; database migrations gate; testing unit and integration | 6; 12; 14 and 3 passed |
| `platform/retention` unit, contract | 82, 25 passed |
| `db:validate`; `contracts:validate`; `format:check`; `test:architecture`; `workspace:validate`; planning docs | OK (116 migrations); OK (332 operations); pass; 44/44 tasks, 36 tests; OK; OK (251 files) |
| `node --test scripts/*.test.mjs` | 341 of 342; the failure is `PROGRESS_STATUS_MISMATCH` (a builder does not edit `docs/progress/**`; the lead's reconcile clears it) |

### Review round (2026-12-01, merged with `origin/main` at `3c6b3de4`)

| Gate | Result |
| --- | --- |
| `domains/growth` lint, typecheck | clean |
| `domains/growth` unit / contract | 291 (18 files) / 8 passed |
| `domains/growth` integration | 9 files, 116 tests passed (new `approval-guard.integration.test.ts`: 24; the campaign commands: 23; the recipient commands: 24) |
| `apps/api` lint, typecheck | clean |
| `apps/api` unit / contract | 1510 (71 files) / 7 passed |
| `apps/api` integration: `growth-routes`, `authorization-matrix`, `home-permissions` | 3 files, 16 tests passed |
| Customer & Identity seeds | 6 passed |
| `platform/database` migrations gate | 12 passed |
| `pnpm run db:validate` | OK, 118 migrations (0001..0118) |
| `pnpm run contracts:validate` (against `origin/main` after the merge) | OK, 355 operations; generated artefacts current (regenerated with `contracts:generate`, not hand-merged) |
| `pnpm format:check` | all files pass |
| `pnpm test:architecture` | 44 of 44 tasks; 36 tests passed |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `node --test scripts/*.test.mjs` | 348 of 349; the one failure is `PROGRESS_STATUS_MISMATCH`, as before |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (254 files) |
| Break-by-hand | 8 of 8 (B22 to B29) |
| Not re-run this round | the whole `apps/api` integration suite (20 minutes; the three suites the round touches were run), retention (unchanged) |

## 10. Review record (tier STANDARD)

Independent review of `63533e24`: approve with fixes, no blocker. The lead's rulings, applied in one fix round:

| Finding | Ruling | Applied |
| --- | --- | --- |
| M-1 The 0117 database guards had no direct test | Raw writes against each guard, the constraint name asserted | `approval-guard.integration.test.ts` (24 tests: each of the four drafters and the validator as approver; each unknown drafter; no audience; a foreign validated version; a decision at insert; validation and approval written once; campaign and version drafters fixed; `campaigns_second_person_check` and `campaigns_approved_validated_check` behind the trigger, disabled inside the refused transaction; a validated version updated or given a trigger, eligibility or suppression rule); B22 to B25 |
| m-1 An approved version with no audience passed the audience and segment checks vacuously | Refuse it | `OR audience IS NULL` raises `campaigns_drafter_unknown`; tested; B22 |
| M-2 Merge `main`; renumber the migrations | Done, both sides kept, generated files regenerated | `0117`/`0118`, not `0118`/`0119`: `db:validate` refuses a gap (`MIGRATION_VERSION_GAP`) and every integration suite applies the set; a two-file rename once FIX-INT-001 takes `0117` (header) |
| m-2 The denial loop lacked the partner and homeowner kinds | Add them; widen the nothing-written count | homeowner, technician, contractor_admin, a real no-role user (registration grants homeowner, so the old "no role" caller was a homeowner); a stale sign-in on `startCampaignRun`; `campaign_versions`, `audience_definitions` and `platform.audit_events` counted |
| m-3 The campaign was locked only at the save | Lock before the port reads | `lockCampaignForShare` in the recipient context load; the pause race test; B28; recorded on G-GROW-003-1 |
| m-4 FIX-GROW-004 hand-offs | Record them in its requirement | `docs/requirements/wave-9/FIX-GROW-004.md` Hand-offs Carried In (expiry, erasure columns, actor key, policy declaration, `CAMPAIGN_SEND_REQUESTED` v1 with `campaign_type` per the FIX-ENG-007 plan draft I-1) |
| m-5 Status | Stays IN PROGRESS | Unchanged |
| m-6 A stuck `VALIDATED` campaign | Lead item | G-GROW-002-4 |
| m-7 Evaluation of a campaign not running; port reads with no bound | Refuse both, tested | `GROWTH_CAMPAIGN_NOT_RUNNING` (409, `details.state`); the send refused before any port read; B26, B27 |
| Nit: "refused 409" comment | Fix | The route test header says 422 |
| Nit: a past `scheduled_for` | Refuse | `GROWTH_REQUEST_INVALID` (`scheduled_for`) before anything is read; the test dates are a week ahead of now; B29 |

## At merge (2026-12-01)

The lead merged `origin/main` (FIX-INT-001 merged with `0124_intelligence-foundation.sql`; `0117` to `0123` taken by other lanes) and renamed the two migrations `0126_growth-campaign-approval.sql` and `0127_identity-growth-campaign-permissions.sql` (file name, header line, README, register and contract-test comment; no SQL changed). The numbers `0117`/`0118` in the sections above are the provisional ones. Conflicts: the identity harness imports (both kept) and the retention contract's deferred-class pins (`growth-aggregate-operation` now blocked by FIX-GROW-004, with `main`'s intelligence entries kept). The FIX-INT-001 upgrade case of `platform/database/src/migrations-gate.integration.test.ts` (D-21) snapshots a Growth campaign before the intelligence foundation; since `0125` now follows the foundation and adds seven nullable decision columns to `growth.campaigns`, the snapshot leaves those columns out (the stored row must survive unchanged; the expand-only columns read NULL on it). Migrations gate: 13 of 13.

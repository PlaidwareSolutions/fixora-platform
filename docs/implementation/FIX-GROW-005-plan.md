# FIX-GROW-005 - Implementation Record (Growth: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-9/FIX-GROW-005.md` (READY; completed by this pull request). Wave 9, sequence 09 of 16, P0, owner `growth`. Review tier **HIGH** (consent and contact eligibility, authorization, audit).
**Branch:** `claude/project-thread-34vzjk`, stacked on FIX-GROW-004 Part A (pull request #624, which replaced #616); it merges after #624.
**A proving requirement** (the FIX-ENG-005, FIX-FUL-005 and FIX-SVC-005 shape): the deliverable is test evidence. One production change, for the one defect the review found (section 9, M-1).
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W9-05 (deferred, placeholder: everyone suppressed), OD-W9-06 (founder round 27: only `platform_admin` holds the campaign keys, the operations agent none; a second person approves), OD-W9-24 A (pause and audit row), FIX-GROW-002 D-1 to D-17, FIX-GROW-003 D-1 to D-14, FIX-GROW-004 Part A D-1 to D-15, the FIX-ENG-005 house pattern.

## 1. Check before building (facts read on the branch)

| Source | Finding |
| --- | --- |
| Routes | `apps/api/src/routes/growth.ts` declares **14** staff routes under `/api/v1/manage/growth`; two power actions (`scheduleCampaign`, `startCampaignRun`); keys `campaign.read`, `campaign.draft`, `campaign.approve`, `campaign.run`, none resource-typed |
| Commands | `application.commands` exposes **12**: eight staff (`userActor`): `createCampaign`, `createCampaignVersion`, `validateCampaign`, `scheduleCampaign`, `startCampaignRun`, `pauseCampaign`, `completeCampaign`, `createSegment`; four system or staff (`growthActor`): `evaluateRecipient`, `requestCampaignSend`, `recordCampaignConversion` (refused, OD-W9-10), `updateLifecycleState` (refused, OD-W9-26) |
| Ports | `MarketingContact` (consent and preference), `PropertyRegion`, `FrequencyPolicy` (OD-W9-05), `CampaignStaffGrants`; every rejection or unknown shape is read as unknown and suppresses (`recipient-reads.ts`) |
| Policy | One policy read, `growth.promotional-frequency` through Trust & Risk; not declared (G-GROW-004-1), so `UNDECIDED` everywhere on `main`. The consent-freshness bound (G-GROW-003-1) is undecided: no send is requested on `main` |
| Audit | 15 action literals in `src/` (9 staff and run-failure, 6 erasure) plus the recipient moves `growth.recipient.<operation>` |
| Consumers | 6 (FIX-GROW-004): `growth.consent-withdrawn`, `growth.preference-changed`, `growth.deletion-due`, `growth.erasure-requested`, `growth.deletion-cleared`, `growth.deletion-vetoed` |
| Jobs | 2 on the core scheduler (`growth-evaluate-campaign-audience`, `growth-process-campaign-recipients`), each in a loop of its own (FIX-DATA-007) |

No ADR, no migration, no contract change (the requirement: no new routes, events or data).

## 2. Decisions (all lead-adopted)

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the tests live | HTTP matrix in `apps/api/src/growth-matrix.integration.test.ts` (real pipeline, real `Authorizer`, migrated seeds, real staff-grant port). Domain batteries over real PostgreSQL with scripted ports: `consent-battery`, `authorization-audit`, `failures`, `isolation` (`domains/growth/src/application/commands/`) | One file |
| D-2 | Actor kinds over HTTP | 10: anonymous, homeowner, technician (partner role only), contractor administrator (partner role only), no role, operations agent, staff (`platform_admin`, two factors, young session, recent sign-in), staff one factor, staff session too old, staff not recent. "System" is not an HTTP caller; it is covered at command level (D-3) | Fewer kinds |
| D-3 | Two-way inventories | HTTP rows equal `growthRoutes(stubGrowthRoutes())` by operation id, permission, method, path prefix and power flag; command rows equal the keys of `application.commands`; audit literals equal a source scan of `src/` | A count only |
| D-4 | Nothing written | A fingerprint: an md5 of the ordered rows of every `growth` base table (read from `information_schema`, so a new table joins it) and the audit row ids of the staff, every Growth system actor and the refused actor, read through the platform reader (a domain names no `platform` table in SQL, ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE). A Growth event is written only with its state change (FIX-GROW-004 D-2), so an outbox row cannot appear without a changed table. The HTTP suite also counts the `growth.%` audit and `fixora.growth.%` outbox rows. Equal before and after every refusal and every redelivery | Counts of one table |
| D-5 | One refusal answer | Within a row every 403 (status, error code and message, `content-type`, `cache-control`, `idempotency-replayed`) is one answer, and an unknown id answers it too | Status only |
| D-6 | Allowed answers | Each allowed cell runs against a fresh fixture and must answer the success status and, where it shows state, the right one. `validateCampaign` on an already validated version answers 409 (proves the caller was let through); `getLifecycleState` answers 404 (OD-W9-26: none recorded) | Treating any non-401/403 as allowed |
| D-7 | Consent recheck (step 2) | Three fact changes through the live read (consent withdrawn, preference off, preference never set) before the evaluation and between the evaluation and the send, and the two suppression consumers (marketing `CONSENT_WITHDRAWN`, marketing-off preference change) at three points, the third with the consumer committing after the send has read the recipient and while it waits on Trust & Risk: the send is refused `GROWTH_WRITE_CONFLICT` by its compare-and-set. Always `SUPPRESSED`, never `CAMPAIGN_SEND_REQUESTED`. A positive control proves the send count is live. A fact read live cannot change between the send's read and its commit in a way Growth can see; only a suppression (the consumers) can, so that window is proved through them | One shared case |
| D-8 | Port failures (step 3) | Each port (contact, region, frequency) x timeout, error, malformed answer, an answer of `null` (and, for contact, `undefined` and a non-object; for frequency, a non-positive policy version), resolved through the port, at the evaluation and, for contact and frequency, at the send: `SUPPRESSED` with its reason. **A port that never settles is not proved suppressed**: no per-port deadline exists (G-GROW-005-2) | |
| D-9 | Policy (step 4) and audit (step 5) | Undecided suppresses everyone, at evaluation and at send; a DENY at send suppresses; a version change applies to the next decision only (the evaluation keeps v1, the send records v2, the next evaluation v2); every decision's audit row carries the section 14 record (subject = the audit resource, `frequency_policy` with name, version, decision, decision id, evaluated at, and `reason_code`). Staff audit: create, version, segment, validate, approve, start, pause, complete, each with the actor, the reason and the campaign version; no display name, audience name, recipient user id, property id or channel in any Growth audit row | Spot checks |
| D-10 | Duplicate delivery and concurrency | All six consumers: delivered twice (second `duplicate`), a concurrent pair (one `applied`), the handler again with no marker; nothing changes after the first application. Races: two approvals (the loser `VERSION_CONFLICT` or the transition refusal), pause vs complete, a staff pause vs the audience job's run-failure pause (OD-W9-24), three sends of one recipient forced to overlap (all read `ELIGIBLE` before any decides): exactly one commits with one event and one audit row. A start cannot race a pause: a pause is legal only from `RUNNING` (FIX-GROW-003 review M-2), so the requirement's "start and pause racing" is proved as the two pauses. A stale `expected_version` on every versioned command: `VERSION_CONFLICT`, nothing written. A retried decision: `unchanged`, nothing written | Notice consumers only |
| D-11 | Failure isolation (step 6) | While the send job waits on a port that does not answer, with its transaction open, a stand-in service job on the same scheduler keeps its 200 ms interval and commits every tick in well under a second, and every relation lock of the waiting Growth backend is on a `growth` relation (or a catalog). Sampled at the send's frequency read; a stuck evaluation holds the same kind of transaction (G-GROW-005-2). The terminal failure (pause, `growth.campaign.run_failed`, OD-W9-24 A) is FIX-GROW-004's `jobs.integration.test.ts` | Asserting it by reading code |
| D-12 | Second person (step 7) | A proposer who did not draft cannot approve; the drafter cannot approve though holding the grant; a third approves. Over HTTP: the proposer is refused 422 `GROWTH_APPROVER_IS_DRAFTER`; an approval's idempotent replay answers the stored result and writes nothing. FIX-GROW-002's suite keeps the segment-drafter, lost-grant and unknown-drafter cases | |
| D-13 | Break by hand | Each key rule broken once in the source, the named suite run, the file restored (section 10) | |

## 3. HTTP matrix (14 routes x 10 kinds, real `Authorizer`)

Allowed: `staff` and `staffNotRecent` on the 12 ordinary routes; `staff` only on the two power actions. Denied: anonymous 401 `AUTH_REQUIRED`; staff one factor 401 `AUTH_MULTI_FACTOR_REQUIRED`; staff too old 401 `AUTH_SESSION_TOO_OLD`; staff not recent on a power action 401 `AUTH_RECENT_SIGN_IN_REQUIRED`; every other kind 403 `AUTH_FORBIDDEN` (the operations agent included, OD-W9-06). 26 allowed cells, 114 denied cells; the suite fails if either count shrinks.

## 4. Command-level matrix (domain, real PostgreSQL)

Eight staff commands refuse a registered system actor, an unregistered one, a user with no id, a malformed id, an unknown actor type and no actor (`TypeError`), writing nothing. `evaluateRecipient` and `requestCampaignSend` refuse an unregistered system actor (at the audit writer, rolled back), a name instead of an id, a user with no id and no actor, with no Growth decision code and nothing written; the same input with the registered job actor is then decided. `recordCampaignConversion` and `updateLifecycleState` refuse every actor, the registered job included (OD-W9-10, OD-W9-26 placeholders), so their actor cell is moot.

## 5. Acceptance criteria mapped to tests

| Criterion | Proof |
| --- | --- |
| The authorization matrix is complete and every refused cell is tested | `growth-matrix.integration.test.ts` (inventory, 14 rows, cell counts); `authorization-audit.integration.test.ts` (command rows equal the command keys) |
| Every path to `SEND_REQUESTED` passes a live consent, preference, suppression and frequency check (tested by breaking each) | `consent-battery.integration.test.ts`; break-by-hand B-1, B-2, B-3, B-7 |
| Failure isolation from service operations is tested | `isolation.integration.test.ts`; FIX-GROW-004 `jobs.integration.test.ts` for the pause |
| Audit rows exist for every staff action and carry no message content | `authorization-audit.integration.test.ts` step 5 and the literal inventory; B-6 |

## 6. Open decisions

OD-W9-05 (frequency policy undecided: everyone suppressed, proved), OD-W9-06 (applied, proved), OD-W9-24 (A, placeholder proved by FIX-GROW-004's jobs suite). Nothing invented: every policy version, freshness bound and decision used is a test fixture.

## 7. Production changes

`domains/growth/src/application/commands/recipient-reads.ts`: a contact or region answer that is not an object (`null`, a string) is unknown and suppresses the recipient (review M-1). Before, it threw a `TypeError` that the jobs classify as a contract fault, pausing the whole campaign (`RUN_FAILED`) for one adapter answer. The frequency read already treated it as unknown.

## 8. Gaps registered (Wave 9 register)

- **G-GROW-005-1** Engagement's suppression list is not read by Growth. Growth's "suppression" input is the campaign version's suppression rules (none can be written) and the FIX-GROW-004 consumers; a staff suppression created in Engagement (`createSuppression`) is enforced only at delivery (FIX-ENG-007's recheck). Placeholder: as built; recommended: FIX-ENG-007 proves its recheck refuses a suppressed person, so no promotional message is delivered whichever side reads it.
- **G-GROW-005-2** A port that never answers holds the job's transaction and one pooled connection until it answers, at the evaluation and at the send alike: no per-port deadline and no idle-in-transaction timeout. Its locks are Growth's only (D-11), so no service path waits on it; each stuck job holds one connection. Same position as FIX-ENG-005 D-7 and FIX-FUL-005 H-F5-1. Recommended: a per-port deadline as an engineering setting when the real region adapter and the candidate source are composed (G-GROW-004-2).

## 9. Findings

**M-1 (fixed).** See section 7; proved by the `null` and non-object cases of `consent-battery` and B-11. Observation: a recipient command on a recipient already past its source state answers `unchanged` before the actor reaches the audit writer, so an unregistered system actor gets the read-only answer; nothing is written and no route reaches the command. Not changed.

## 10. Break-by-hand table

| # | Rule broken (source) | Suite | Result |
| --- | --- | --- | --- |
| B-1 | `NOT_SET` read as allowed (`recipient-reads.ts`) | `consent-battery` | 3 failed |
| B-2 | A port rejection escapes instead of suppressing (`recipient-reads.ts` `settle`) | `consent-battery` | contact and region timeout and error cases failed |
| B-3 | The send reuses a permit instead of evaluating the frequency policy again (`recipient-commands.ts`) | `consent-battery` | 6 failed |
| B-4 | The second-person check removed (`invariant-rules.ts`) | `authorization-audit` | step 7 failed |
| B-5 | The recipient compare-and-set drops its state condition (`recipient-repository.ts`) | `failures` | the send race failed |
| B-6 | A staff audit row loses its reason (pause, `campaign-commands.ts`) | `authorization-audit` | step 5 failed |
| B-7 | The contact consumers leave `ELIGIBLE` recipients alone (`recipient-repository.ts`) | `consent-battery` | both consumer cases failed |
| B-8 | `scheduleCampaign` no longer a power action (`routes/growth.ts`) | `growth-matrix` | 3 failed |
| B-9 | `pauseCampaign` authorised on `campaign.read` (`routes/growth.ts`) | `growth-matrix` | the inventory failed |
| B-10 | The expected-version check removed (`runtime.ts`) | `failures` | the stale-version test failed |
| B-11 | A non-object port answer read as an answer again (`recipient-reads.ts`, the M-1 fix) | `consent-battery` | the three `null` cases failed |

Every file was restored after its run (`git status` clean of source changes).

## 11. Completion record

### What changed

- Production: `recipient-reads.ts` (M-1).
- Tests: `domains/growth/src/application/commands/consent-battery.integration.test.ts` (40), `authorization-audit.integration.test.ts` (16), `failures.integration.test.ts` (12), `isolation.integration.test.ts` (1), `battery.test-support.ts`; `apps/api/src/growth-matrix.integration.test.ts` (17).
- Docs: this record; the requirement set DONE; the Wave 9 register (G-GROW-005-1, G-GROW-005-2); the progress ledger row.

### Independent review (HIGH, 2026-12-02)

An independent reviewer read the requirement, this record, the suites and the code under test, and ran the suites. No blocker. Three majors and eight minors, all addressed:

| Finding | Resolution |
| --- | --- |
| M-1 a port answering `null` threw a `TypeError` (a campaign-level fault) instead of suppressing | Fixed in `recipient-reads.ts` (section 7); `null` and non-object cases added; B-11 |
| M-2 the "empty answer" cases never reached the code (the scripted port turned them into errors) | The answers are now resolved through the port (`Promise.resolve(undefined)`, `null`, a string) |
| M-3 "start racing a pause" could not fail (a pause is legal only from `RUNNING`) | Replaced by a staff pause racing the job's run-failure pause; docstring and D-10 corrected |
| m-1 the live-fact "during the send's own read" cases equalled the "between" cases | Removed; the in-flight window is proved through the consumers (D-7) |
| m-2 the consumer-during-send case did not wait for the send's read, and accepted any error | It waits on the send's contact read and asserts `GROWTH_WRITE_CONFLICT` |
| m-3 the system-actor refusals accepted any error | Asserted per cell; the registered actor is then decided; the two placeholder commands recorded as moot (section 4) |
| m-4 the audit version check was weak | Each campaign row starts at the version the previous one ended at and moves it on; the last equals the pause's answer |
| m-5 the unknown-id 403 check swapped only three ids | Every id of the fixture is swapped |
| m-6 the approval race did not check the loser's code | Checked |
| m-7 the lock scan read every idle-in-transaction backend | Narrowed to the Growth backend; the evaluation-side hold is in G-GROW-005-2 |
| m-8 the audit literal scan saw only single quotes | Single, double and template quotes |

The local check also found ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE on the first draft (test SQL naming `platform` tables); the fingerprint and counts now read audit rows through the platform reader.

### Validation

Local gates (2026-12-02, after the review fixes): growth and api typecheck and lint green; growth integration 218 of 218 (17 files); api growth matrix 17 of 17; architecture tests 251 of 251; `node --test scripts/*.test.mjs` 382 pass, 1 skipped; prettier clean; `progress-metrics --check` OK (202 DONE). CI is recorded on the pull request.

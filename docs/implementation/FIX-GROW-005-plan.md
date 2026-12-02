# FIX-GROW-005 - Implementation Record (Growth: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-9/FIX-GROW-005.md` (READY; completed by this pull request). Wave 9, sequence 09 of 16, P0, owner `growth`. Review tier **HIGH** (consent and contact eligibility, authorization, audit).
**Branch:** `claude/project-thread-34vzjk`, stacked on FIX-GROW-004 Part A (pull request #624, which replaced #616); it merges after #624.
**A proving requirement** (the FIX-ENG-005, FIX-FUL-005 and FIX-SVC-005 shape): the deliverable is test evidence. No production source changed: no proof found a defect (section 9).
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
| D-4 | Nothing written | A fingerprint: an md5 of the ordered rows of every `growth` base table (read from `information_schema`, so a new table joins it), the count of `growth.%` audit rows and of `fixora.growth.%` outbox rows. Equal before and after every refusal and every redelivery | Counts of one table |
| D-5 | One refusal answer | Within a row every 403 (status, error code and message, `content-type`, `cache-control`, `idempotency-replayed`) is one answer, and an unknown id answers it too | Status only |
| D-6 | Allowed answers | Each allowed cell runs against a fresh fixture and must answer the success status and, where it shows state, the right one. `validateCampaign` on an already validated version answers 409 (proves the caller was let through); `getLifecycleState` answers 404 (OD-W9-26: none recorded) | Treating any non-401/403 as allowed |
| D-7 | Consent recheck (step 2) | Three fact changes through the live read (consent withdrawn, preference off, preference never set) at three points (before the evaluation, between evaluation and send, during the send's own read), and the two suppression consumers (marketing `CONSENT_WITHDRAWN`, marketing-off preference change) at three points, the third with the consumer committing while the send waits on Trust & Risk: always `SUPPRESSED`, never `CAMPAIGN_SEND_REQUESTED`. A positive control proves the send count is live | One shared case |
| D-8 | Port failures (step 3) | Each port (contact, region, frequency) x timeout, error, malformed answer (and an empty contact answer, a non-positive policy version), at the evaluation and, for contact and frequency, at the send: `SUPPRESSED` with its reason. **A port that never settles is not proved suppressed**: no per-port deadline exists (G-GROW-005-2) | |
| D-9 | Policy (step 4) and audit (step 5) | Undecided suppresses everyone, at evaluation and at send; a DENY at send suppresses; a version change applies to the next decision only (the evaluation keeps v1, the send records v2, the next evaluation v2); every decision's audit row carries the section 14 record (subject = the audit resource, `frequency_policy` with name, version, decision, decision id, evaluated at, and `reason_code`). Staff audit: create, version, segment, validate, approve, start, pause, complete, each with the actor, the reason and the campaign version; no display name, audience name, recipient user id, property id or channel in any Growth audit row | Spot checks |
| D-10 | Duplicate delivery and concurrency | All six consumers: delivered twice (second `duplicate`), a concurrent pair (one `applied`), the handler again with no marker; nothing changes after the first application. Races: two approvals, start vs pause, pause vs complete, three sends of one recipient forced to overlap (all read `ELIGIBLE` before any decides): exactly one commits with one event and one audit row. A stale `expected_version` on every versioned command: `VERSION_CONFLICT`, nothing written. A retried decision: `unchanged`, nothing written | Notice consumers only |
| D-11 | Failure isolation (step 6) | While the send job waits on a port that does not answer, with its transaction open, a stand-in service job on the same scheduler keeps its 200 ms interval and commits every tick in well under a second, and every relation lock of the waiting backend is on a `growth` relation (or a catalog). The terminal failure (pause, `growth.campaign.run_failed`, OD-W9-24 A) is FIX-GROW-004's `jobs.integration.test.ts` | Asserting it by reading code |
| D-12 | Second person (step 7) | A proposer who did not draft cannot approve; the drafter cannot approve though holding the grant; a third approves. Over HTTP: the proposer is refused 422 `GROWTH_APPROVER_IS_DRAFTER`; an approval's idempotent replay answers the stored result and writes nothing. FIX-GROW-002's suite keeps the segment-drafter, lost-grant and unknown-drafter cases | |
| D-13 | Break by hand | Each key rule broken once in the source, the named suite run, the file restored (section 10) | |

## 3. HTTP matrix (14 routes x 10 kinds, real `Authorizer`)

Allowed: `staff` and `staffNotRecent` on the 12 ordinary routes; `staff` only on the two power actions. Denied: anonymous 401 `AUTH_REQUIRED`; staff one factor 401 `AUTH_MULTI_FACTOR_REQUIRED`; staff too old 401 `AUTH_SESSION_TOO_OLD`; staff not recent on a power action 401 `AUTH_RECENT_SIGN_IN_REQUIRED`; every other kind 403 `AUTH_FORBIDDEN` (the operations agent included, OD-W9-06). 26 allowed cells, 114 denied cells; the suite fails if either count shrinks.

## 4. Command-level matrix (domain, real PostgreSQL)

Eight staff commands refuse a registered system actor, an unregistered one, a user with no id, a malformed id, an unknown actor type and no actor (`TypeError`), writing nothing. The four system-or-staff commands refuse an unregistered system actor (at the audit writer, rolled back), a name instead of an id, a user with no id and no actor, writing nothing.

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

None.

## 8. Gaps registered (Wave 9 register)

- **G-GROW-005-1** Engagement's suppression list is not read by Growth. Growth's "suppression" input is the campaign version's suppression rules (none can be written) and the FIX-GROW-004 consumers; a staff suppression created in Engagement (`createSuppression`) is enforced only at delivery (FIX-ENG-007's recheck). Placeholder: as built; recommended: FIX-ENG-007 proves its recheck refuses a suppressed person, so no promotional message is delivered whichever side reads it.
- **G-GROW-005-2** A port that never answers holds the job's transaction and one pooled connection until it answers: no per-port deadline and no idle-in-transaction timeout. Its locks are Growth's only (D-11), so no service path waits on it; each stuck job holds one connection. Same position as FIX-ENG-005 D-7 and FIX-FUL-005 H-F5-1. Recommended: a per-port deadline as an engineering setting when the real region adapter and the candidate source are composed (G-GROW-004-2).

## 9. Findings

No defect found in production code. Observation: a recipient command on a recipient already past its source state answers `unchanged` before the actor reaches the audit writer, so an unregistered system actor gets the read-only answer; nothing is written and no route reaches the command. Not changed.

## 10. Break-by-hand table

| # | Rule broken (source) | Suite | Result |
| --- | --- | --- | --- |
| B-1 | `NOT_SET` read as allowed (`recipient-reads.ts`) | `consent-battery` | 3 failed |
| B-2 | A port rejection escapes instead of suppressing (`recipient-reads.ts` `settle`) | `consent-battery` | contact timeout, error, empty answer cases failed |
| B-3 | The send reuses a permit instead of evaluating the frequency policy again (`recipient-commands.ts`) | `consent-battery` | 6 failed |
| B-4 | The second-person check removed (`invariant-rules.ts`) | `authorization-audit` | step 7 failed |
| B-5 | The recipient compare-and-set drops its state condition (`recipient-repository.ts`) | `failures` | the send race failed |
| B-6 | A staff audit row loses its reason (pause, `campaign-commands.ts`) | `authorization-audit` | step 5 failed |
| B-7 | The contact consumers leave `ELIGIBLE` recipients alone (`recipient-repository.ts`) | `consent-battery` | both consumer cases failed |
| B-8 | `scheduleCampaign` no longer a power action (`routes/growth.ts`) | `growth-matrix` | 3 failed |
| B-9 | `pauseCampaign` authorised on `campaign.read` (`routes/growth.ts`) | `growth-matrix` | the inventory failed |
| B-10 | The expected-version check removed (`runtime.ts`) | `failures` | the stale-version test failed |

Every file was restored after its run (`git status` clean of source changes).

## 11. Completion record

### What changed

- Tests: `domains/growth/src/application/commands/consent-battery.integration.test.ts` (36), `authorization-audit.integration.test.ts` (17), `failures.integration.test.ts` (12), `isolation.integration.test.ts` (1), `battery.test-support.ts`; `apps/api/src/growth-matrix.integration.test.ts` (17).
- Docs: this record; the requirement set DONE; the Wave 9 register (G-GROW-005-1, G-GROW-005-2); the progress ledger row.

### Validation

Recorded in the pull request after the local gates and CI.

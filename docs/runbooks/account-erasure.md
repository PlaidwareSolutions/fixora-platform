# Runbook: Account erasure (FIX-ID-006 Part B, ADR-0017)

Status: built, **switched off**. Nothing in any real environment records, vetoes, clears or erases an account through this path until the owner completes the steps in "Switching it on". The delay before a deletion request is due is the governed placeholder (`OD-0011-2`: counsel approved the approach and the safe defaults on 2026-11-11, round 14, and returned no value), so `AccountDeletionWorkflow` publishes nothing in any environment. Closing an account opens a deletion request (origin `CLOSURE`); a person can also ask explicitly (origin `REQUEST`).

## What happens, in order

1. **Due (Customer & Identity).** `AccountDeletionWorkflow` selects a closed, not-erased user with an open `REQUESTED` request past the delay, moves the request to `DUE` and publishes `USER_DELETION_DUE`.
2. **Intent (Customer & Identity).** The consumer `customer-identity.deletion-due` records a tombstone in `identity.deletion_intents` (one open intent per user) and publishes `ACCOUNT_ERASURE_REQUESTED`. No data is touched.
   - **Beside step 2: held report (Service Execution, since G-SVC-DEL-1, founder round 31).** When the intent is recorded, the same `ACCOUNT_ERASURE_REQUESTED` reaches the consumer `service-execution.erasure-held-report`, which writes one audit row `account-erasure.held` on the user: every Service Execution table, from the retention registry, held under its class (for example `service.work_orders` held under class `service-work-order`, blocked by OD-W5-11; `service.needs_person_records` held under class `service-needs-person-record`, blocked by OD-W8-12), except `service.aggregate_operations`, which expires under class `service-aggregate-operation` with the registry's window; and `erased: 0`. Nothing is erased, no `service` row is read or written, and no event is published. The report does not wait for the veto, the clearance or the erase, and never holds up Identity's erasure. One report per intent and generation: a redelivery, or a second event for the same intent and generation, writes nothing (two consumer markers, kept 30 days by `consumer-dedupe-marker`; after that a hand republish of the same generation would write a second, identical report). A re-opened intent (generation 2 and later) publishes the event again and is reported again.
3. **Veto or clearance (Trust & Risk).** The consumer `trust-risk.identity-deletion-requested` reads the decided `trust-risk.deletion-veto-window` and the subject's holds in its own schema, exactly as for Diagnosis and Home (`docs/runbooks/diagnosis-media-deletion.md`): a hold vetoes, otherwise the sweep `trust-risk.deletion-sweep` re-checks the hold at the end of the window and publishes the clearance. A released hold re-opens a veto with a fresh window. **The veto window is enforced here; Customer & Identity never computes it.**
4. **Apply (Customer & Identity).** `customer-identity.deletion-cleared`, `.deletion-vetoed` and `.deletion-reopened` store the answer on the intent. A veto moves the request to `HELD` (the person sees it as due, without a reason); a re-open returns it to `DUE` with a fresh generation.
5. **Erase (Customer & Identity).** `runErasureHardDeletePass` (actor `customer-identity.hard-delete`, exposed on the worker object) erases, through `EraseUserPersonalData`, the user of each intent that is cleared and past its window; the intent becomes `DELETED`, the request `COMPLETED`. The anonymous internal user id and every audit row stay (FD-14 statements 2 and 3). Since FIX-ID-008 (2026-11-27) the same statement list also deletes the user's contact addresses (`identity.contact_addresses`, email only), in the same transaction; no other path deletes them, and no audit row, event or log line ever held one. Since the FIX-ID-008 review round (2026-11-27, G-ID-008-1) the same transaction also deletes the person's HTTP idempotency records (`platform.idempotency_records`, namespace `http:`, matched by `actor_id`, the `provider:subject` of each identity reference): `EraseUserPersonalData` reads the identity references first and passes them to `forgetHttpRecordsOf` of `@fixora/platform-idempotency` before the erase deletes the references. Those records otherwise kept each request's fingerprint (an address, for the contact-address route) and the provider subject for up to 30 days. Consumer and webhook markers are not touched. Check after a run: no `http:` record carries an erased person's `provider:subject` (the erase leaves no identity reference to look it up by, so check before the run with the subject in hand, or trust the integration test). Accounts erased before this change are not backfilled: their HTTP records expire within the 30-day window (FD-14 statement 8), and erasure is switched off in real environments, so no real person is affected. A data-export request still in flight from the `CLOSED` account during the erasure can leave one record (empty body, no address) until it expires.

## Switching it on (owner actions, in this order; none is done by the build)

**The delay is the last switch.** A request becomes due only once the delay has a value, and a due request publishes `ACCOUNT_ERASURE_REQUESTED`. If no Trust & Risk consumer is composed to receive it, the event row is settled by redispatch with no consumer owed it and the intent strands as `REQUESTED` forever (symptom: a `REQUESTED` intent in `identity.deletion_intents` with no row in `risk.deletion_decisions`). So the receiving side comes first:

1. Done (round 14): counsel approved the implemented erasure semantics.
2. A deployment change composes, in `fixora-worker`: the Trust & Risk consumer (`createIdentityDeletionRequestedConsumer`) with its event route, the sweep job (shared with Diagnosis and Home), and a scheduled job for `runErasureHardDeletePass`. The four Customer & Identity consumers are already composed and inert.
3. Create, approve and activate a `trust-risk.deletion-veto-window` policy version. **Until a version is ACTIVE no intent can clear.**
4. Only then give the workflow its delay rule. The value is decided: **14 days** (founder round 15, 2026-11-14, `docs/01-business/founder-decisions/founder-round-15.md`), but it is applied only at this step, after steps 2 and 3. Before this step nothing is due, in any environment.

**Before step 4 for real users (FIX-ENG-001, 2026-11-24; FIX-ENG-004, 2026-11-25):** Engagement holds rows by user id. Since FIX-ENG-004 it is an erasure participant that follows the account's own intent (plan D-12; OD-ENG-004-02): `engagement.deletion-due` (`USER_DELETION_DUE`) and `engagement.erasure-requested` (`ACCOUNT_ERASURE_REQUESTED`) record its tombstone in `engagement.erasure_intents`; `engagement.deletion-cleared` and `engagement.deletion-vetoed` store Trust & Risk's answer for the account intent (all four are composed in `fixora-worker` and inert until something is due). Its erasure pass `runErasureHardDeletePass` (actor `engagement.erasure-hard-delete`, exposed on the Engagement worker object, **not scheduled**) deletes the user's notifications, delivery attempts, preference projections and review requests for a CLEARED tombstone past its window; the database refuses those deletes in every other case. Suppressions and audit rows are kept (OD-W7-14). **GATE (FIX-ENG-004 review M-4): the Engagement erasure pass may not be scheduled until the owner has decided OD-ENG-004-02** (holds on a work order or service request do not stop it: Trust & Risk checks holds on the user only). When it is scheduled, it is scheduled **together with Identity's pass**, in the same deployment change, so lag between the two never lengthens the time after a clearance in which no veto can arrive. Nothing in the build schedules it (pinned by `domains/engagement/src/application/commands/worker-shape.test.ts` and the worker bootstrap suite). Until it runs, a cleared person's engagement records stay (watch `engagement.erasure_intents` rows in `CLEARED` past their `erasable_from`). Once a tombstone is CLEARED or DELETED no consumer writes that person's rows again, and each pass re-sweeps the people erased in the last 30 days (the consumer redelivery horizon, the consumer-dedupe-marker window of FD-14 statement 8) to remove a row a delivery already in flight committed late.

**Before step 4 for real users (FIX-OPS-001, 2026-11-28; G-OPS-001-1):** Operations holds rows keyed by user ids (staff who acted on a case, and the subject of a case or a manual action by reference), and an internal note's free text may name a person, which no erasure by user id can find. No Operations erasure participant exists yet, and every `operations` table refuses DELETE (OD-W8-12: deferred retention). Do not activate erasure for real users before the Operations participant G-OPS-001-1 asks for is merged.

**Before step 4 for real users (G-SVC-DEL-1, 2026-11-29):** Service Execution keeps every work-order record (OD-W5-11, OD-W8-12; every `service` table refuses DELETE) and only REPORTS its tables held under their classes in the run (the held report beside step 2). The erasure half of G-SVC-DEL-1 is open: do not activate erasure for real users on the strength of the report. The report is evidence of what is kept, never a signal that activation is safe.

**Recovering a stranded intent** (it was recorded before step 2 was done): do not edit the tables. With the consumer composed, republish the intent through the outbox mechanisms of the Diagnosis runbook ("Recovering a stuck delivery"): the row either was parked (`retryParked`) or settled without a consumer owed, in which case ask engineering to re-publish the stored `ACCOUNT_ERASURE_REQUESTED` envelope to the new consumer. Nothing was erased in the meantime.

## Confirm every participant domain reported (G-SVC-DEL-1; G-SVC-DEL-2)

Nothing central knows which domains should answer the run (G-SVC-DEL-2): a domain with no consumer stays silent. Until that gap is closed, check each intent by hand after its `ACCOUNT_ERASURE_REQUESTED` was delivered:

```sql
SELECT after_summary->>'domain' AS domain, (after_summary->>'generation')::int AS generation, occurred_at
FROM platform.audit_events
WHERE action = 'account-erasure.held' AND after_summary->>'intent_id' = $1
ORDER BY occurred_at;
```

- **Domains expected to report today:** `service-execution`. Add `operations` once G-OPS-001-1's held report lands. Each expected domain shows one row per generation of the intent; a missing row means its consumer has not run (look in `platform.job_failures` for `event-consumer:<domain>.erasure-held-report`).
- **Erasing participants** (Customer & Identity, Engagement, and the Home and Diagnosis consumers of `USER_DELETION_DUE`) are checked through their own records and runbooks, not through this read.
- **The report lists tables only, never content.** Some Service Execution tables hold free text that can name a person (`service.customer_concerns.statement`, the technician's finding text): the report says they are held, as every table is; it does not say whether the person is named in them.
- **Reading the summary.** The staff audit read (FIX-PLAT-009) lists the row by action and user but withholds `after_summary`, as for every row; read it with the query above (engineer) until the per-row reveal of OD-PLAT-009-01 is built. By user: `WHERE action = 'account-erasure.held' AND resource_type = 'user' AND resource_id = $1`.
- **FIX-PROD-005's erasure test must assert completeness:** every domain that holds the person's data either erased it or reported it held. The contract test `platform/retention/src/erasure-coverage.contract.test.ts` accounts for every domain (participant, held reporter, arbiter or a named exemption); it does not prove an exempt domain's data is handled.

## Behaviour to know

- The exposure window of ADR-0017 applies: once an intent is `CLEARED` no veto will arrive for it; a hold placed then is not noticed until the pass reads the intent under its lock (a veto event that already arrived wins).
- A cleared intent whose user cannot be erased (not closed, unknown) is retained and rolled back, never completed.
- Recovering a stuck delivery: as in the Diagnosis runbook (consumer names `event-consumer:customer-identity.*`).
- The old consumer that asked a hold port and then erased (check-then-act) is retired; the registry entry `customer-identity.account-deleted` stays (append-only).

## Operator notes

- **Head of line.** The pass takes the oldest cleared intents first. An intent that is retained for good (a user that cannot be erased, a request in an impossible state) is selected again on every pass, and `batchSize` of them starve the rest. **Watch the retained count** of each pass summary and look at the cause rather than raising the batch size, as in the Home runbook.

## Watching it

- Intents by state (`identity.deletion_intents`), requests by state (`identity.deletion_requests`), decisions by state (`risk.deletion_decisions`).
- The retained count of the erasure pass summary; a `REQUESTED` intent older than the veto window with no decision row (the stranded symptom above, or an unreadable veto-window policy).
- `platform.job_failures` rows `event-consumer:customer-identity.*`, `event-consumer:service-execution.erasure-held-report`, `event-consumer:trust-risk.identity-deletion-requested` and `event-consumer:engagement.deletion-*` / `engagement.erasure-requested` (a decision that arrived before its request retries as `ENGAGEMENT_ERASURE_OUT_OF_ORDER` until the request lands).

## What not to do

Edit `identity.deletion_intents`, `identity.deletion_requests` or `risk.deletion_decisions` by hand, or erase a user by hand: the guards refuse the first two and a hold could be lost by the last. A hold is placed through Trust & Risk (`PlaceRetentionHold`).

# Privacy export (FIX-ID-006 Part C; founder round 15)

Status: built; **composed for Development and Staging by configuration (owner cue of 2026-11-22; live once the owner seals the worker's storage pair and the configuration is applied, see the activation record below); switched off in Production.** Where the keys are not set, the Customer & Identity application composes no export storage, so `POST /api/v1/me/data-export` and the download link answer 503 `IDENTITY_EXPORT_UNAVAILABLE` and write nothing; the preparation job and the cleanup pass are composed nowhere. Round 15 (`docs/01-business/founder-decisions/founder-round-15.md`) set the values: one zip of per-domain JSON files plus an index, generated asynchronously with a 24-hour target and a 30-day outer deadline, other members' personal data never included, the finished bundle kept 7 days.

## What happens, in order

1. **Request (Customer & Identity).** `RequestDataExport` records an `identity.export_requests` row (one open per user) and publishes `PRIVACY_EXPORT_REQUESTED` (ids only). It needs a sign-in within 15 minutes; a closed account may still ask.
2. **Sections (the contributing domains).** `home-intelligence.privacy-export`, `diagnosis-ai.privacy-export` and (since FIX-ENG-004, OD-ENG-001-02 option A) `engagement.privacy-export` each build the requester's own section from their own tables and write a private object `exports/privacy/<export-id>/<domain>.json` through the storage port. No media bytes or links, no other member's record.
3. **Assembly (Customer & Identity).** `PrivacyExportPreparation` writes Identity's own section (since FIX-ID-008 it includes the person's own contact addresses, the address itself among them, under `contact_addresses`), checks that every other section exists and only then builds `bundle.zip` (the sections plus `index.json`), marks the request `READY` and publishes `PRIVACY_EXPORT_READY`. **An export is COMPLETE or FAILED, never partial:** a request still missing a section after the job's `failAfterMs` setting becomes `FAILED` and nothing is downloadable.
4. **Download.** `IssueExportDownloadLink` hands the requester a short-lived signed read after a recent sign-in; the audit row never holds the link; the route is not idempotent so no stored response keeps the link.
5. **Expiry.** The retention class `identity-privacy-export` (7 days after ready; active since 2026-11-23, see below) marks `READY` requests `EXPIRED`; `runExportObjectCleanupPass` (actor `customer-identity.export-cleanup`) deletes the section and bundle objects through the store's confirmed delete and records `objects_deleted_at`. A failed export's objects are cleaned the same way.

## Switching it on (owner-cued deployment change; the composition exists since 2026-11-22, an environment turns it on by its configuration)

Compose, in this order: the export object storage (a private bucket path `exports/privacy/`, never public) in the API process (for the download link) and in the process that runs the jobs; the Home and Diagnosis consumers (`createPrivacyExportConsumer`) with the `PRIVACY_EXPORT_REQUESTED` route; the preparation job with its `failAfterMs` (founder data: the 24-hour target and 30-day outer deadline are round 15's, not code); the cleanup pass; then flip the retention class to active (one reviewed registry change with `{ days: 7 }` and source round 15, plus its binding in `apps/worker/src/retention.ts`) and pass the storage to the API composition so the request stops answering 503. Until then nothing can be requested.

### Activation record: Development and Staging (owner cue of 2026-11-22)

The owner gave the cue on 2026-11-22 (the FIX-VS-002 Staging journey needs a real export). What the composition does, and what is still to come:

- **Composed (this change).** `fixora-api` passes the export runtime to Customer & Identity when the five storage keys and the four `PRIVACY_EXPORT_*` keys are set (the keys without the store refuse the start). `fixora-worker` composes the Home and Diagnosis section consumers, the assembly job and the cleanup job (`privacy-export-cleanup`, the scheduled form of `runExportObjectCleanupPass`) when the storage keys, the four values and the two `PRIVACY_EXPORT_JOB_*` values are ALL set; any other combination refuses the start, naming a key of each missing part. With none set nothing changes.
- **Values (both manifests).** Fail after 30 days and ready for 7 days (founder round 15), download link 300 seconds, storage call 10 seconds, job interval 60 seconds with a 30-second bound (engineering values).
- **Order on a hosted environment: seal, then apply.** The owner seals `R2_ACCESS_KEY` and `R2_SECRET_KEY` on `fixora-worker` (a token limited to the environment's bucket) BEFORE `scripts/railway/apply.mjs` writes the plain values: a partial set stops the worker at configuration, by design. A reference to the API's sealed pair was tried on Development and does not resolve, so the worker carries its own pair.
- **What the worker's storage pair can reach.** The token is limited to the environment's bucket, not to the `exports/privacy/` prefix, and the same bucket holds the diagnosis media. `fixora-worker` could not reach any object before this change; with its pair it can sign, read and delete every object of that bucket. Accepted for Development and Staging (synthetic data); a prefix-limited token or a separate export bucket is decided before Production.
- **Finished exports are deleted (retention class active since 2026-11-23).** The class `identity-privacy-export` is active with the founder's window of 7 days (round 15, OD-ID-006-02). The hourly retention job marks a `READY` request `EXPIRED` once `ready_at` is 7 days past, and the cleanup job then deletes its bundle and section objects and records it. The first run after this change also expires every older `READY` request. Where no export storage is composed (Production today) no request exists and the class finds nothing. **Still missing: the storage lifecycle backstop.** If the cleanup job were stopped, objects would stay; the bucket tooling refuses any lifecycle rule (FIX-DEP-005 D7) and has to learn this one first. It lands before any real person's export is requested.
- **The cleanup job runs one pass per run**, twenty requests at most, never-cleaned requests first. The pass re-visits a cleaned request for 30 days, so a backlog drains over the following runs.
- **Still to do from the Staging proof checklist below:** items 1 to 3 and 5 are exercised by the FIX-VS-002 Staging journey (request, ready, download, the archive names its sections); item 4 (expiry and deletion) is switched on by the retention class and is proven on Staging when the export of 2026-11-22 passes 7 days (2026-11-29): the row reads `EXPIRED` and its objects are gone; item 6 waits for the lifecycle backstop. **Production is unchanged:** it sets none of these keys.

## Erasure dominates export; the cleanup pass is part of activation

Erasing a user marks every open export request of that user FAILED in the erase transaction, and the preparation job itself refuses to assemble for an erased user, so an export in flight never becomes READY. The objects already written (and the bundle of an already-READY export) are removed by `runExportObjectCleanupPass`, which selects the requests of erased users in any state. **The cleanup pass must be scheduled at activation**: without it nothing deletes those objects. The pass re-visits a request for 30 days after its objects were deleted (the consumer redelivery horizon, FD-14 statement 8), so a section a consumer writes late is removed; `remove` is idempotent. The composition must pass explicit `downloadLinkSeconds` (at most 600; 300 recommended), `failAfterMs` and `readyWindowMs` (7 days, round 15): there is no fallback to the store's signed-URL cap, and no export can stay open past the failure setting or be downloaded past the ready window.

**Deploy check (FIX-ENG-004 review m-6).** The assembly and every section consumer run in `fixora-worker`, so an API deployed ahead of the worker cannot strand an export. The real exposure at the release that adds the Engagement section: an export still `PREPARING` when the new worker starts, whose `PRIVACY_EXPORT_REQUESTED` event was already settled by the old worker, never receives `engagement.json` and becomes `FAILED` at `failAfterMs`. **Before deploying that release to Staging (and any later environment with export live), check that no request is `PREPARING`** (`SELECT count(*) FROM identity.export_requests WHERE state = 'PREPARING'` is 0); if one is, wait for it to finish. A request that failed this way can simply be made again.

**Infrastructure backstop (owner/deploy action):** an R2 lifecycle rule expiring objects under the `exports/privacy/` prefix (a few days beyond the 7-day window) so nothing outlives the application's own deletion even if a late write falls outside the re-sweep.

## Staging proof checklist (before activation)

1. Real R2: `write` through the signed PUT with `if-none-match: *` (a repeat answers 412 and counts as written), `inspect`/HEAD size equals the stored bundle size, `read` through a signed GET, the `attachment` disposition on the download link.
2. The bucket path is private (no public access, no `r2.dev`), and a link older than its lifetime is refused.
3. A real `unzip -t` and a normal unzip of a downloaded bundle; the index lists the sections.
4. Retention: a READY request past 7 days becomes EXPIRED and the cleanup pass deletes the objects; an erased user's objects are deleted.
5. The Home and Diagnosis consumers write their sections through the worker's consumer path with the real store.
6. The lifecycle rule above is in place.

## Watching it

Requests by state (`identity.export_requests`), the age of `PREPARING` requests, the retained count of the cleanup pass, `platform.job_failures` rows `event-consumer:home-intelligence.privacy-export`, `event-consumer:diagnosis-ai.privacy-export` and (since FIX-ENG-004) `event-consumer:engagement.privacy-export` (a failing section means the export stays `PREPARING` and later `FAILED`).

## Not done here

The notification when the copy is ready is Engagement's since FIX-ENG-004 (`engagement.privacy-export-ready`, an in-app notice once a template version exists and the person can read in-app notices); the screen still tells the person to return to the page.

# Engagement records for the OD-W7-19 engineer (FIX-ENG-004; review m-4)

Until Operations exists (Wave 8), the named engineer of OD-W7-19 option A reads these audit rows and acts only through Engagement commands. Queries (read-only):

- **A consumer refused a decided case** (`engagement.consumer.needs-person`; reason `RECORD_UNKNOWN` or `ENGAGEMENT_TEMPLATE_NOT_CONFIGURED`; one row per event): `SELECT occurred_at, actor_id, reason, after_summary FROM platform.audit_events WHERE action = 'engagement.consumer.needs-person' ORDER BY occurred_at DESC`.
- **An unmappable delivery answer** (`engagement.notification.needs-person`; reason `OUTCOME_UNRESOLVED`; one row per attempt): the same query with that action.
- **An attempt that stayed open** (`engagement.notification.stale-sent`; once per notice, held by `engagement.notifications.stale_flagged_at`): the same query with that action, or `SELECT id, state_changed_at FROM engagement.notifications WHERE stale_flagged_at IS NOT NULL ORDER BY stale_flagged_at DESC`.
- **A first send withheld by the recheck** (`engagement.notification.withheld`; reason the closed code; once per notice and reason, held by `withheld_at`): `SELECT withheld_reason, count(*) FROM engagement.notifications WHERE state = 'QUEUED' AND withheld_at IS NOT NULL GROUP BY 1`. A withheld notice is never retried (OD-ENG-003-01 placeholder C).
- **A final failure** (`NOTIFICATION_FAILED` with `final: true`, `escalate: true`, and the command's audit row `engagement.notification.failed-final`): `SELECT id, state_changed_at FROM engagement.notifications WHERE state = 'FAILED_FINAL' ORDER BY state_changed_at DESC`.

**Expected noise.** While no template version exists on an environment (the catalogue's wording is created by a platform administrator; none is seeded, OD-W7-13), every notice event writes one `engagement.consumer.needs-person` row with reason `ENGAGEMENT_TEMPLATE_NOT_CONFIGURED` and creates nothing. That is one row per event, not a fault; it stops once the six catalogue templates have a version.

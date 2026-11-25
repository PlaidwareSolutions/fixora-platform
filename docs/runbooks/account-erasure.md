# Runbook: Account erasure (FIX-ID-006 Part B, ADR-0017)

Status: built, **switched off**. Nothing in any real environment records, vetoes, clears or erases an account through this path until the owner completes the steps in "Switching it on". The delay before a deletion request is due is the governed placeholder (`OD-0011-2`: counsel approved the approach and the safe defaults on 2026-11-11, round 14, and returned no value), so `AccountDeletionWorkflow` publishes nothing in any environment. Closing an account opens a deletion request (origin `CLOSURE`); a person can also ask explicitly (origin `REQUEST`).

## What happens, in order

1. **Due (Customer & Identity).** `AccountDeletionWorkflow` selects a closed, not-erased user with an open `REQUESTED` request past the delay, moves the request to `DUE` and publishes `USER_DELETION_DUE`.
2. **Intent (Customer & Identity).** The consumer `customer-identity.deletion-due` records a tombstone in `identity.deletion_intents` (one open intent per user) and publishes `ACCOUNT_ERASURE_REQUESTED`. No data is touched.
3. **Veto or clearance (Trust & Risk).** The consumer `trust-risk.identity-deletion-requested` reads the decided `trust-risk.deletion-veto-window` and the subject's holds in its own schema, exactly as for Diagnosis and Home (`docs/runbooks/diagnosis-media-deletion.md`): a hold vetoes, otherwise the sweep `trust-risk.deletion-sweep` re-checks the hold at the end of the window and publishes the clearance. A released hold re-opens a veto with a fresh window. **The veto window is enforced here; Customer & Identity never computes it.**
4. **Apply (Customer & Identity).** `customer-identity.deletion-cleared`, `.deletion-vetoed` and `.deletion-reopened` store the answer on the intent. A veto moves the request to `HELD` (the person sees it as due, without a reason); a re-open returns it to `DUE` with a fresh generation.
5. **Erase (Customer & Identity).** `runErasureHardDeletePass` (actor `customer-identity.hard-delete`, exposed on the worker object) erases, through `EraseUserPersonalData`, the user of each intent that is cleared and past its window; the intent becomes `DELETED`, the request `COMPLETED`. The anonymous internal user id and every audit row stay (FD-14 statements 2 and 3).

## Switching it on (owner actions, in this order; none is done by the build)

**The delay is the last switch.** A request becomes due only once the delay has a value, and a due request publishes `ACCOUNT_ERASURE_REQUESTED`. If no Trust & Risk consumer is composed to receive it, the event row is settled by redispatch with no consumer owed it and the intent strands as `REQUESTED` forever (symptom: a `REQUESTED` intent in `identity.deletion_intents` with no row in `risk.deletion_decisions`). So the receiving side comes first:

1. Done (round 14): counsel approved the implemented erasure semantics.
2. A deployment change composes, in `fixora-worker`: the Trust & Risk consumer (`createIdentityDeletionRequestedConsumer`) with its event route, the sweep job (shared with Diagnosis and Home), and a scheduled job for `runErasureHardDeletePass`. The four Customer & Identity consumers are already composed and inert.
3. Create, approve and activate a `trust-risk.deletion-veto-window` policy version. **Until a version is ACTIVE no intent can clear.**
4. Only then give the workflow its delay rule. The value is decided: **14 days** (founder round 15, 2026-11-14, `docs/01-business/founder-decisions/founder-round-15.md`), but it is applied only at this step, after steps 2 and 3. Before this step nothing is due, in any environment.

**Before step 4 for real users (FIX-ENG-001, 2026-11-24; FIX-ENG-004, 2026-11-25):** Engagement holds rows by user id. Since FIX-ENG-004 it is an erasure participant that follows the account's own intent (plan D-12; OD-ENG-004-02): `engagement.deletion-due` (`USER_DELETION_DUE`) and `engagement.erasure-requested` (`ACCOUNT_ERASURE_REQUESTED`) record its tombstone in `engagement.erasure_intents`; `engagement.deletion-cleared` and `engagement.deletion-vetoed` store Trust & Risk's answer for the account intent (all four are composed in `fixora-worker` and inert until something is due). Its erasure pass `runErasureHardDeletePass` (actor `engagement.erasure-hard-delete`, exposed on the Engagement worker object, **not scheduled**) deletes the user's notifications, delivery attempts, preference projections and review requests for a CLEARED tombstone past its window; the database refuses those deletes in every other case. Suppressions and audit rows are kept (OD-W7-14). **At step 2, also schedule the Engagement pass** beside Identity's; until it runs, a cleared person's engagement records stay (watch `engagement.erasure_intents` rows in `CLEARED` past their `erasable_from`).

**Recovering a stranded intent** (it was recorded before step 2 was done): do not edit the tables. With the consumer composed, republish the intent through the outbox mechanisms of the Diagnosis runbook ("Recovering a stuck delivery"): the row either was parked (`retryParked`) or settled without a consumer owed, in which case ask engineering to re-publish the stored `ACCOUNT_ERASURE_REQUESTED` envelope to the new consumer. Nothing was erased in the meantime.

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
- `platform.job_failures` rows `event-consumer:customer-identity.*`, `event-consumer:trust-risk.identity-deletion-requested` and `event-consumer:engagement.deletion-*` / `engagement.erasure-requested` (a decision that arrived before its request retries as `ENGAGEMENT_ERASURE_OUT_OF_ORDER` until the request lands).

## What not to do

Edit `identity.deletion_intents`, `identity.deletion_requests` or `risk.deletion_decisions` by hand, or erase a user by hand: the guards refuse the first two and a hold could be lost by the last. A hold is placed through Trust & Risk (`PlaceRetentionHold`).

# Privacy export (FIX-ID-006 Part C; founder round 15)

Status: built; **composed for Development and Staging by configuration (owner cue of 2026-11-22; live once the owner seals the worker's storage pair and the configuration is applied, see the activation record below); switched off in Production.** Where the keys are not set, the Customer & Identity application composes no export storage, so `POST /api/v1/me/data-export` and the download link answer 503 `IDENTITY_EXPORT_UNAVAILABLE` and write nothing; the preparation job and the cleanup pass are composed nowhere. Round 15 (`docs/01-business/founder-decisions/founder-round-15.md`) set the values: one zip of per-domain JSON files plus an index, generated asynchronously with a 24-hour target and a 30-day outer deadline, other members' personal data never included, the finished bundle kept 7 days.

## What happens, in order

1. **Request (Customer & Identity).** `RequestDataExport` records an `identity.export_requests` row (one open per user) and publishes `PRIVACY_EXPORT_REQUESTED` (ids only). It needs a sign-in within 15 minutes; a closed account may still ask.
2. **Sections (the contributing domains).** `home-intelligence.privacy-export`, `diagnosis-ai.privacy-export` and (since FIX-ENG-004, OD-ENG-001-02 option A) `engagement.privacy-export` each build the requester's own section from their own tables and write a private object `exports/privacy/<export-id>/<domain>.json` through the storage port. No media bytes or links, no other member's record.
3. **Assembly (Customer & Identity).** `PrivacyExportPreparation` writes Identity's own section, checks that every other section exists and only then builds `bundle.zip` (the sections plus `index.json`), marks the request `READY` and publishes `PRIVACY_EXPORT_READY`. **An export is COMPLETE or FAILED, never partial:** a request still missing a section after the job's `failAfterMs` setting becomes `FAILED` and nothing is downloadable.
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

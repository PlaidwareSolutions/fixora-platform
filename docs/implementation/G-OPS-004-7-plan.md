# G-OPS-004-7: a submitted case and an uploaded photo reach the staff timeline (plan)

**Status:** built, in review. **Register:** G-OPS-004-7 (Wave 8 register, section 30).
**Review tier:** HIGH: it changes how events are delivered. No migration, contract, setting, queue or permission changes.

## 1. The fault in one example

A homeowner uploads a photo and submits a case. Two events are recorded. The staff timeline of the case should show "photo uploaded" and "submitted", and it shows neither. Two reviewers measured 4 of each event recorded and no timeline entry.

**Why.** `EVENT_QUEUE_ROUTES` sent both events to `ai-media` alone (FIX-DIAG-009, plan D-6: "nothing else reads them"). The timeline is a consumer of the main worker, which reads `core-jobs`. The timeline registered both events, so the plan's reason was wrong, and no test compared the two lists.

**What else followed.** The redispatch sweep saw a consumer that was owed the event and looked for its job on `ai-media`. While the AI job was kept, nothing happened. Once it was cleaned up, the sweep sent the event to `ai-media` again, and so on. After about 28 days it filed a failure record for a person. That accident was also the only thing that brought a lost AI job back, because the sweep knew no reader on `ai-media`.

## 2. Decisions

| # | Decision | Rejected | Why |
| --- | --- | --- | --- |
| E-1 | An event type maps to a **list** of queues. The two Diagnosis events go to `core-jobs` and `ai-media`; every other event stays on `core-jobs` | Remove the timeline's registration; let the AI worker write the timeline | The first loses the entries and the return of lost AI jobs. The second crosses a domain boundary |
| E-2 | One job per queue, each with the event id as its job id. A publish that reaches only one queue fails, and the outbox publishes again; a queue ignores an id it still holds | A second outbox row per queue | One event stays one row |
| E-3 | The AI worker writes a **finished marker** when a delivery has ended: `diagnosis.ai-media-finished`, `diagnosis.ai-case-finished`, in the existing marker table | Use `diagnosis.media-uploaded` | That marker says an upload was accepted, not that the work is done |
| E-4 | A delivery that ended in a failure record has no marker. The open record owns it, as for every consumer | A marker for failures too | A person or a later success closes a record |
| E-5 | The sweep judges **each queue alone**: who is owed, whether the job is there, and where to send. The row is settled when no half is owed | One answer per event | A job on one queue says nothing about the other |
| E-6 | A delivery with its marker runs nothing | Rely on the stored state alone | It holds also for a case that was sent back and submitted again |
| E-7 | After the per-case lease is held, the case is read again before the provider is called | Trust the reading made before the lease | A delivery that waited could make a second paid call for a finished analysis |
| E-8 | An operator's redelivery closes an expiry record only when the AI half is finished too | Count the main worker's consumers only | The record stands for both halves |
| E-9 | Two tests compare the lists: every extra queue has one finished marker, and every event the timeline reads reaches `core-jobs` | A comment | The comment was the fault |

## 3. No analysis twice

| When the AI worker stops | The next delivery |
| --- | --- |
| Before the provider is called | Goes on from the stored state |
| After the answer **and** its result are saved, before the marker | Finds the work done and writes the marker. **No second paid call** (proven) |
| After the provider answered, **before the result is saved** | **Pays once more.** The answer was only in memory. One result is saved (proven) |

**The third row is not new and cannot be avoided here.** The provider offers no way to ask for an answer again, and saving the raw answer first would store what a homeowner's media led to in a second place. What limits it:

- one extra call for each such stop, and a stop counts as an attempt (`DIAGNOSIS_PROCESSING_MAX_ATTEMPTS`); after the last one a failure record owns the delivery and nothing is sent again;
- each billed answer writes its own cost record before the result is judged (FIX-DIAG-012), except one that is lost with the process;
- the per-case lease allows one call at a time. The lease is in Redis, so if Redis is emptied **during** a call, the job comes back within about a minute and a second call can start beside the first. The count of attempts starts again too. One result is saved.

No provider is switched on in any environment today, so no such call can be made.

## 4. At deployment

| Events | What happens |
| --- | --- |
| Published in the last 28 days or so, not settled | The timeline half is sent to `core-jobs` in the first runs of the sweep. The missing entries appear, with the time the event happened |
| AI jobs waiting on `ai-media` | They stay, one each |
| AI work finished before the deployment | It has no marker. Once its job is cleaned up it is sent once more, finds nothing to do and writes the marker |
| Already past the cutoff | They stay failure records for a person. Their timeline entries are not filled in |

**The two workers can be deployed in either order**, and either can be rolled back alone, with the one exception below:

- **New main worker, old AI worker.** The timeline is filled. Finished AI work has no marker, so it is sent to `ai-media` again each time its job is cleaned up, as before this change. The old worker finds the work done.
- **Old main worker, new AI worker.** The old one still sends to `ai-media` alone and repeats. The new AI worker sees its marker and runs nothing. The timeline half stays owed, and the new main worker sends it.

A row is never settled by an old main worker while the timeline is owed, except at the cutoff.

**The exception: an old main worker and a lost Redis job together.** The old sweep knows only the timeline half. When that half is done and the AI half is still owed, it settles the event. If Redis then loses the AI job, nothing sends it again, not even the new sweep, and no failure record is written. It needs both an old main worker (during the deployment, or after a rollback) and a Redis loss; before this change that job came back. After such a combination, look for cases that stay in `SUBMITTED` and for photos that stay unprocessed. The review proved this case with the old sweep's code.

## 5. Limits

- **While AI processing is off**, the AI half stays open and still files a failure record after about 28 days. That is unchanged, and the record is now true: the AI work was never done. The job itself still waits on `ai-media`. If it runs later, the record stays open until a person closes it.
- An operator's redelivery command reaches consumers of the main worker only. It cannot send the AI half again.
- Timeline entries of events past the cutoff need a rebuild of the projection (as G-OPS-004-6).

## 6. ADRs and earlier plans

No ADR changes: the outbox, the marker rule and the four queues of the Initial Deployment Specification (section 16) stay as they are. Corrected in place, each with a dated note: FIX-EVT-003 D5, and FIX-DIAG-009 section 1, D-6, D-16 and H-2.

## 7. Proof

- **The real worker** (`startWorker`) on PostgreSQL and Redis: both events reach the timeline, their jobs wait on `ai-media`, and an event an older worker sent to `ai-media` alone is filled in by the sweep.
- **The real sweep, dispatcher and router**, with Redis emptied: both halves come back; then only the unfinished one; then none.
- **The AI worker's own processors** on PostgreSQL: the three stops of section 3, both mixed states of section 4, a cancelled case, and a failure without a marker.
- Hand breaks: section 8.
- **Not proven:** the two deployables side by side in one test. They meet only in the marker names, which both read from `AI_WORKER_DELIVERIES`. Nothing was run on a hosted environment.

## 8. Hand breaks

Each was made by hand, the named suite failed, and it was taken back: the route without `core-jobs`; the sweep sending to every queue; the sweep without the AI half; AI failure records ignored; the worker composed without one AI delivery; an expiry record closed without the AI half; the case marker not written, written before the work, and not read; no second reading under the lease; a cancelled upload without its marker; the upload marker not written. All 12 were caught.

## 9. Rollback

Revert the pull request. Markers already written are ignored by the older code and expire after 30 days. The two events go to `ai-media` alone again.

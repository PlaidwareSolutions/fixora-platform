# Diagnosis review (interim Operations fallback)

**Owner:** diagnosis-ai (FIX-DIAG-005). **Record:** `docs/implementation/FIX-DIAG-005-plan.md` (D-1 to D-17). **Decisions:** OD-W2-05 (2026-11-03: reviews in the internal alpha are run by a named engineer through an audited script or API client; `FIX-OPSW-001` and `FIX-OPSW-005` before the invited beta) and the founder decisions of 2026-11-05 under OD-W2-04.

This runbook says how a person reads and concludes the cases that need one while the Operations domain does not exist. It writes no safety wording, no hazard and no threshold: those are open (OD-W2-04) and the guidance text is counsel's.

## The gap to specification section 25 item 11

Item 11 of the Diagnosis specification's Definition of Done ("Ops fallback exists for material automation failure") cannot be met by an `OpsCase`: the Operations domain is Wave 8. The interim fallback is the three parts below. It is **not** a substitute for the Operations domain, serves the internal alpha only, and **cannot serve invited users** (turnaround, staffing beyond the named engineer and a screen are open under OD-W2-05 and are the founder's).

| Part | What it is | Where |
| --- | --- | --- |
| Human review queue | `GET /api/v1/manage/diagnostic-reviews` lists the reviews waiting for a person, oldest first | `listHumanReviewQueue`, permission `diagnostic.review.read` |
| Failure records | Media job failures, retries that ran out and outbox failures are rows a person reads, not logs | `platform.job_failures` (open rows), `platform.outbox_events` (undelivered), `diagnosis.media_assets.processing_failure_code` |
| This runbook | The steps below | `docs/runbooks/diagnosis-review.md` |

No script is committed yet. Until one is, the named engineer drives the routes below as a `platform_admin` principal, and every step is audited (an audit row with the engineer's internal id). A script that wraps these routes is a hand-off to the work that builds the reviewer surface (OD-W2-05).

## Who may do what

- A **reviewer** is a `platform_admin` assignment in Wave 2 (ADR-0012 R12). The routes below refuse everyone else with 403: a homeowner, a household member, a user of another household and platform staff who hold no Diagnosis permission.
- The person who **starts** a review is its named reviewer. Only that person closes a safety case (`CloseWithSafetyGuidance`); a second administrator cannot. A system actor never can.
- **Nothing here is a result.** A safety close ends the case as `CLOSED`; no recommendation, scope or estimate is created, and the household's result read answers "not ready".

## Steps

1. **Find the work.** List the queue. A case waits there because the AI analysis produced `HUMAN_REVIEW_REQUIRED`, `SAFETY_ESCALATION` or `UNSUPPORTED`, a provider failed or returned malformed output, or the case was routed to review (step 2).
2. **Find a held case, and know why it may not reach you yet.** A case the safety check refused, whose media failed, or that was submitted while no safety policy was active is *held*. `GET /api/v1/manage/diagnostics/held` lists the held cases that sit in `MEDIA_PROCESSING`, oldest first, each with the case id, **the case version to send**, and the closed reasons (`SAFETY_CHECK_REFUSED`, `NO_ACTIVE_SAFETY_POLICY`, `MEDIA_FAILED`). Route one with `POST /api/v1/manage/diagnostics/{id}/route-to-review` at that version: it moves to `REVIEW_REQUIRED` and a review appears in the queue (step 1). The orchestrator of `FIX-DIAG-007` does the same automatically, but it is **not switched on in any environment** (no queue route, no storage variable, no provider; a release item for the owner). So today a submitted case still sits in `SUBMITTED`, where the route refuses it (`DIAGNOSIS_INVALID_STATE_TRANSITION`), and this step **does not work today** for a real case in a deployed environment; it works for a case the orchestrator has moved to `MEDIA_PROCESSING`. `StartAnalysis` refuses a refused or no-policy case on purpose (`DIAGNOSIS_SAFETY_CHECK_NOT_ALLOWED`). Routing does not clear the refusal: it is read, unchanged, afterwards. A case whose uploaded media never becomes final is not held, so it is not listed; an engineer finds it by its open job failure row (`ai-media:RunOrchestrator`).
3. **Read the evidence.** `GET /api/v1/manage/diagnostics/{id}/evidence` returns short-lived signed links for the verified media. Every read is audited. Do not copy a link, a media file or a transcript out of the system.
4. **Start the review.** `POST /api/v1/manage/diagnostic-reviews/{id}/start`. This names you as the reviewer.
5. **Conclude.**
   - A case with a recorded safety escalation, or one the safety check refused, is concluded only by `POST /api/v1/manage/diagnostic-reviews/{id}/close-with-safety-guidance`, citing an approved guidance reference (`guidance_id`, `guidance_version`). A reference is not text. The approved list is configuration; a release composition must supply counsel-approved references (the production composition supplies none today, so production does not start), and the placeholder reference is refused there. **A reviewer cannot clear a refusal and cannot send the case to AI analysis**: completing such a review with a result or with more evidence is refused (`DIAGNOSIS_CASE_HELD`, `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`).
   - A case held only because **no safety policy was active** (listed with `NO_ACTIVE_SAFETY_POLICY`; founder decision, round 4, decision 2) is concluded by the reviewer who started it with `POST /api/v1/manage/diagnostic-reviews/{id}/conclude-with-result`: a recommendation code you enter, an optional scope, and optional private notes. The household reads it as a **preliminary** result written by a person. It carries **no price, range or estimate figure** (a code or scope with a digit, a number word, a currency amount or a money key is refused) and no wording is supplied for you: the code vocabulary is not defined yet, so use the code your engineer lead gave you and invent none. **A result may not tell the homeowner to do the repair themselves**: no do-it-yourself outcome exists in Wave 2 (amendment A-14), a code that names one (`DIY`, "yourself") is refused, and the scope text must not say it either; the filter on prose is best effort, so the duty is yours. It does not clear the check and does not send the case to AI analysis. A real `deny`, a check that names a policy, and an escalated case are refused (`DIAGNOSIS_CASE_HELD`, `DIAGNOSIS_SAFETY_ESCALATION_ACTIVE`) and end only in the safety close above; `complete` still cannot give them a result.
   - Any other case is concluded with `complete` (a result, or more evidence when a limit is configured) as before.
6. **Record the close.** The audit row and the event `DIAGNOSTIC_CASE_SAFETY_CLOSED` are written with the close; nothing else needs to be recorded by hand.

## If the named reviewer is not available

A review stays `IN_PROGRESS` under the person who started it, and only that person can close a safety case. If they leave or are unavailable, the case is stranded: no operation reassigns a review, and no second administrator can close it. This is deliberate and fails closed; a hand-over is a later decision and is listed in the plan (section 7). Do not edit `diagnosis` tables to work around it.

## What is not decided here

The hazards that always stop automation, the review thresholds, the guidance wording and its approval, the turnaround target and who staffs the queue beyond the named engineer. Do not invent them in a script or a reply.

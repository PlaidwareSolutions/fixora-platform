# FIXORA
# Wave 4 Exit Readiness Plan (FIX-VS-004 Part 2 through the real screens)

**Status:** PROPOSED (planning only; no code). Drafted 2026-11-24 on branch `docs/wave-4-exit-readiness` from `main` `ba444a0e`.
**Owner decision it follows:** 2026-11-24, **Option A, build the missing pieces properly**: the book-match-dispatch journey must work through the real screens, because the cofounder will test the product in the browser, not through the staff script. Closing the wave through script stand-ins for the homeowner and technician steps (the "option B" rows of the run sheet's Readiness appendix) is no longer on the table.
**Input:** the Readiness appendix R-1 to R-14 of `docs/runbooks/dispatch-staging-run.md`, re-verified line by line against the code on `ba444a0e` (section 1). Staging itself was not called: everything here is read from the repository.
**Rule:** nothing here invents a founder, legal or commercial value. Every value the founder owns is a question in section 4 with a fail-closed placeholder. The draft requirements are in `docs/execution/wave-4/exit-readiness/` (section 5 says why they are not yet under `docs/requirements/wave-4/`).

---

## Part I: in plain language

### What is wrong, in one paragraph

Every screen on the Wave 4 journey was built and tested, but most of them were tested against a pretend server. The real server does not yet send several things those screens wait for, and in two places it actively refuses the screen. As a result, on Staging today: a homeowner's new diagnosis never reaches a person, so no result exists to book from; the "Request a technician" button never appears; a technician cannot save their own availability (the server says "not allowed"); no job trade exists, so no technician can ever be matched; a technician who has accepted a job has no screen to set the visit time and, once they leave the offer page, no screen that lists the job at all; "I'm on my way" and "I've arrived" never appear; and the homeowner cannot see the appointment unless someone hand-builds a web address. Matching itself only happens when a staff member runs three commands by hand, although the Wave 4 goal says "automated matching".

### What we propose

Eight small pieces of work, plus a browser test of the whole journey on the local stack before anyone touches Staging:

| # | Piece | Who it is for | Size |
| --- | --- | --- | --- |
| 1 | Diagnosis cases are processed on Staging (videos checked, case handed to a person), with no AI | homeowner, reviewer | L |
| 2 | The reviewer names the trade when they publish a result | reviewer, homeowner | S |
| 3 | Trades and skills can be created by staff; a technician sets their own availability; staff can add a skill to an active technician | staff, technician | M |
| 4 | "Request a technician" appears on a result, with the times the homeowner may pick, and leads back to an existing request | homeowner | M |
| 5 | The server says which visit actions are allowed, tells the homeowner which appointment belongs to a request, and lists a technician's jobs | homeowner, technician | M |
| 6 | The technician's "My jobs" list and "Set the visit time" form | technician | M |
| 7 | The two decided rules for a suspended technician and a staff takeover (GAP-1, GAP-2) | staff | M |
| 8 | Matching runs by itself in the worker (no staff command needed) | everyone | M |
| 2a | A browser test of the whole journey on the local stack, real server, nothing mocked | engineering | M |

### How long

With three to four lanes in parallel, each piece independently reviewed and run through the 50-minute battery: **about 8 working days to the Staging exit run, 10 to 12 with two lanes**, plus up to 2 days of buffer if a review finds a major issue or the media tool behaves differently on Railway than locally. The longest chain is pieces 5, 6 and 2a (the technician's screens and the journey test), with piece 1 running beside it.

### What the cofounder can test, and when (four lanes)

| About day | The cofounder can try on Staging |
| --- | --- |
| 2 to 3 | The technician saves their own availability; the contractor screens show a real trade |
| 4 | A homeowner submits a new diagnosis and sees "a person is reviewing"; after a staff review, the result appears |
| 5 | The homeowner presses "Request a technician", picks times, and can come back to the request from the result |
| 6 | The technician accepts, sets the visit time, marks on the way and arrived; the homeowner sees each step without a hand-built address |
| 7 | A booking reaches the technician's offer list by itself, with nobody at Fixora acting (piece 8) |
| 8 | The recorded exit run |

### The questions for the founder (detail in section 4)

1. Approve the eight new rows and their place in Wave 4.
2. Which trades does the pilot start with, or may we use a clearly labelled test list until you name them?
3. May we switch diagnosis case processing on for Staging, without AI (a person writes every result)?
4. Which times may a homeowner pick when booking (for example mornings and afternoons, 1 to 14 days ahead)?
5. Is the evidence for "two accepts at once" acceptable as planned (one technician pressing twice on Staging, the two-technician race proven in tests)?

The other questions are product mechanics the lead adopts under the owner's standing rule (section 4 marks each).

---

## Part II: engineering detail

## 1. What is wrong: the verified gap list

Each gap: what the person sees, the evidence on `ba444a0e`, and why the earlier tests did not catch it. "Earlier pass" is the Readiness appendix of the run sheet.

### 1.1 The earlier pass, item by item

| Item | Verdict | Correction |
| --- | --- | --- |
| R-1 | **Confirmed, under-sized** (said "medium") | Much more than a switch is missing; see G-1. It is the largest piece of work, not a configuration step |
| R-2 | Confirmed; one design point wrong | The fix it proposed (a `booking_offer` field added to Diagnosis's `GetPreliminaryResult`) would put a Fulfillment answer inside a Diagnosis response. Recommend a Fulfillment read instead (G-2). It also missed that the server must generate the windows the homeowner may pick (`allowed_windows`), which needs a founder value (G-12) |
| R-3 | Confirmed; evidence imprecise; one larger gap missed | `apps/technician/src/lib/appointment-actions.ts:22-27` lists four operations (reschedule, cancel, **en route, arrived**), not "only reschedule and cancel". Missed: a technician has **no screen that lists their assigned jobs** (G-6). Who schedules is decided (OD-W4-04 A: the technician picks the arrival window), so no decision is needed |
| R-4 | Confirmed; a conflict missed | The homeowner app reads the **same field name** `allowed_actions` with an **incompatible shape** (an object, not a list of words), and the technician's appointment page calls a homeowner-only route (G-4) |
| R-5 | Confirmed; one gap missed | No screen anywhere sets a technician's skills, even before review (G-5) |
| R-6 | Confirmed | Decision stands (section 4, D-10) |
| R-7 | Confirmed (timing only) | Out of date by the time the build lands; re-read at the run |
| R-8 | Confirmed | Rule N of Service Execution (2026-11-24) could not be found on `main` (section 8) |
| R-9 | Confirmed; consequence missed | `FIX-VS-004`'s own Business Objective says "with **automated matching**" (`docs/requirements/wave-4/FIX-VS-004.md:17`), as does the Wave 4 exit gate. Staff-driven matching meets the fallback half, arguably not the automated half (G-9) |
| R-10 | Confirmed | Proposed as Part 2a (section 2.9) |
| R-11, R-12, R-13 | Confirmed | Unchanged |
| R-14 | **Wrong in one row** | It lists `setTechnicianAvailability` as "a screen step". The screen exists but the real server refuses it with 403 (G-3) |

### 1.2 The gaps

**G-1. No diagnosis case can reach a published result on Staging (R-1, expanded).**
- *Seen:* a homeowner submits a case; it stays "sent, waiting" for ever; staff cannot route it (`DIAGNOSIS_INVALID_STATE_TRANSITION`) and cannot conclude it.
- *Evidence, what is and is not composed on Staging:*
  - `fixora-ai-worker` runs on Staging (`deploy/railway/staging.json:453-503`) as the **placeholder**: `apps/ai-worker/src/main.ts:30-36` calls `startAiWorker` with no `media` option, so `bootstrap.ts:260-266` logs "placeholder: no AI or media processing" and consumes no queue.
  - The case moves `SUBMITTED -> MEDIA_PROCESSING` only through `startMediaProcessing`, whose only production caller is the orchestrator (`apps/ai-worker/src/analysis/orchestrator.ts:445-456`). The held-case route accepts only `MEDIA_PROCESSING` (`domains/diagnosis-ai/src/domain/state-machines/transitions.ts:67`). The orchestrator also **routes a held case to review itself** (`orchestrator.ts:458-478`), so once it runs, the staff `routeHeldCaseToReview` step of the run sheet is not needed.
  - The orchestrator cannot be composed while `DIAGNOSIS_AI_PROVIDER` is `none`: `resolveAnalysis` throws "analysis was requested but DIAGNOSIS_AI_PROVIDER is none" unless a test injects a provider (`bootstrap.ts:122-133`). A provider-less, route-only mode is **code that does not exist**.
  - A held case is routed only when no upload is still pending (`orchestrator.ts:458-466`), and a reviewer's result needs at least one **processed** upload (`safety-operations.ts:330-340`, A-27, founder round 5). Processing needs the media pipeline, whose real ports **do not exist in code**: no `MediaToolkit` adapter (FFmpeg probe, frames, audio) and no `DerivedObjectWriter` adapter (`apps/ai-worker/src/media/ports.ts:1-8`: "the real adapters ... are not built"; CI runs on fakes). Every media kind, photos included, goes through `toolkit.probe` (`media/pipeline.ts:247`); the homeowner app captures video only.
  - Events reach `ai-media` only through `EVENT_QUEUE_ROUTES`, which is empty (`platform/queues/src/topology.ts:26`); FIX-DIAG-006 D-14 and FIX-DIAG-007 D-13 left the two entries (`media_uploaded`, `diagnostic_case_submitted`) for switch-on.
  - FIX-DIAG-006 review m3 is **open and must be fixed before activation**: a configuration refusal (`DIAGNOSIS_MEDIA_LIMITS_NOT_SET`) turns an asset terminally `FAILED` after retries, with no reprocessing path (`docs/implementation/FIX-DIAG-006-plan.md:113`).
  - Configuration: `fixora-ai-worker` has no `storage` (R2) variables and no sealed R2 credentials in either manifest; the image has no FFmpeg; the worker settings (concurrency, attempts, job bound, step bound) have no variables.
  - Case `c159d494` can never move: its `diagnostic_case_submitted` event was published to `core-jobs` on 2026-11-22, where nothing consumes it. A **new** case is needed, not "if it still sits in SUBMITTED".
  - What is fine: the reviewer routes are all under `/api/v1/manage/` (`apps/api/src/routes/diagnosis.ts:496-633`), reachable by the staff script; Staging is not a release composition, so any well-formed recommendation code is accepted (`reviewer-result-commands.ts:94`) and placeholder result wording is served.
- *Why earlier tests missed it:* FIX-VS-002 Part 1 played the worker leg with the same commands and a SQL `PROCESSED` mark (`FIX-VS-002-plan.md:14,23`); its Staging run ended, as planned, at "sent, waiting".

**G-2. "Request a technician" never appears (R-2).**
- *Seen:* the result page has no booking action.
- *Evidence:* `apps/homeowner/src/components/booking/booking-entry.tsx:18` renders only when the result carries `booking_offer`; nothing under `apps/api` or `domains` produces it (FIX-HO-008 hand-off H-1, `docs/implementation/FIX-HO-008-plan.md:20,87`). Diagnosis carries no trade: the case has no category, and the interim recommendation codes are trade-neutral (`docs/01-business/founder-decisions/safety-wording-interim-2026-11.md` section b). The booking command needs `property_id`, `diagnostic_case_id`, `trade_code`, `urgency` and the homeowner's windows (`apps/api/src/routes/fulfillment.ts:375-420`); the trade is checked against the active scheduling version's `bookableTradeCodes`.
- *Why missed:* `tests/e2e/src/specs/ho-008-service-request.spec.ts` runs against a **stubbed** API origin ("the real server does not send a booking offer yet").

**G-3. A technician cannot save or even read their own availability (new).**
- *Seen:* the Availability page fails ("not allowed"); nobody else can set it through a screen either.
- *Evidence:* `setTechnicianAvailability` needs `technician.availability.set` and `getTechnicianAvailability` needs `technician.read` (`apps/api/src/routes/supply.ts:592-622`); migration `0032_identity-supply-permissions.sql:65-84` grants both to `contractor_admin` and `platform_admin` only, and the technician role holds four self permissions. The Supply matrix **asserts** the technician's refusal (`apps/api/src/supply-matrix.integration.test.ts:150-161, 504-527, 548-560`: "wrong role (technician of A)", FORBIDDEN). The contractor app only reads availability (FIX-CON-008), and the staff script refuses the mutation (not under `/manage/`). OD-W4-11 decided "the technician sets their own" (round 12) but no permission or self route was added.
- *Why missed:* `tech-004-schedule.spec.ts` runs the availability editor against a **mocked** origin; VS-004 Part 1 sets availability as the company administrator (`vs-004-book-match-dispatch.integration.test.ts:274-284`).

**G-4. "I'm on my way" and "I've arrived" never appear; the homeowner's reschedule and cancel never appear (R-4, expanded).**
- *Evidence:* the technician reads `allowed_actions` as a list of words (`apps/technician/src/lib/appointments.ts:52-72`); the homeowner reads `allowed_actions` as an object `{reschedule: {windows}, cancel: {reason_codes}}` (`apps/homeowner/src/lib/tracking/appointment-view.ts:110-139`; FIX-HO-009 hand-off H-3). The server sends neither (`domains/marketplace-fulfillment/src/domain/aggregates/dto.ts:49-56`). `getAppointment` is a **homeowner** route (`apps/api/src/routes/fulfillment.ts:545-558`, `service-request.read` on the property), so the technician page is refused and falls back to its list (FIX-TECH-004 hand-off H4). The two shapes must therefore live on different responses: one field name with two shapes cannot be one contract.
- *Why missed:* `tech-004`, `tech-005`, `ho-009`, `ho-010` specs all run against mocked origins.

**G-5. No trade, no skill, and no way to make either (R-5, expanded).**
- *Evidence:* as the earlier pass found (`0029_supply-foundation.sql:37-45`, no seed; `facade.ts:103-120`; `composition/fulfillment.ts:139-140,158-174`; `SUPPLY_SKILLS_LOCKED` from review on, `technician-commands.ts:551-593`, decision FIX-SUP-002 D14 "re-review does not exist yet"). Added: **no Supply command creates a trade or a skill** (the specification says the lists "arrive as data", FIX-SUP-001 D-12, and adds only `ListTrades`), and **no client calls `assignTechnicianSkills`** (the contractor app shows a skill count only, FIX-CON-003 D-9). The trade configuration screen is catalog row `FIX-MGMT-003` (Wave 8, Management app).
- *Why missed:* VS-003 Part 2a and VS-004 Part 1 never needed a trade; Part 1 inserts the three rows by SQL (`vs-004-book-match-dispatch.integration.test.ts:269`).

**G-6. A technician cannot find an accepted job, and cannot find a staff-assigned job at all (new; R-3 expanded).**
- *Seen:* after accepting, the job is visible only on that offer's page; once the technician leaves it, nothing lists it until a visit is scheduled, and scheduling has no screen. A job assigned by a person (the forced-failure run's request F) never had an offer, so it appears **nowhere**.
- *Evidence:* the offers list returns `OFFERED` only (`domains/marketplace-fulfillment/src/application/queries/queries.ts:169,188-207`); `assignTechnician` creates no offer (`dispatch-commands.ts`, from line 54); the only technician lists are offers and appointments (route list in `apps/api/src/routes/fulfillment.ts`); `scheduleAppointment` (`/technician/service-requests/:requestId/appointment`, technician-only, `appointment-commands.ts:277-366`) is called by no client.
- *Why missed:* each screen was specified from its own requirement; no test walked from the accept to the schedule.

**G-7. The homeowner cannot see the appointment, or get back to the request (new and HO-009 H-1).**
- *Evidence:* `ServiceRequestDto` carries no appointment id (`dto.ts:21-28`); the homeowner card needs `&appointment=` in the address (FIX-HO-009 H-1); there is no homeowner list of requests (no such route; the homeowner app calls `getServiceRequest` only with an id from the address). Closing the tab loses the request.
- *Why missed:* `ho-009` and `ho-010` run against stubs.

**G-8. The same result can be booked any number of times (new, a product-mechanic gap).** `createServiceRequest` checks no open request for the same case (`request-commands.ts`, no such read; no unique index on `diagnostic_case_id`, `0041_fulfillment-foundation.sql:70,87`). The run sheet relies on this (requests M, F and R from one case). Not a defect today; the booking offer should at least show the homeowner their existing requests (D-9).

**G-9. Matching never runs by itself (R-9).** `FULFILLMENT_MATCHING_WIRED = false` (`apps/worker/src/fulfillment-config.ts:43`); wiring needs guard F8 widened (FIX-FUL-004 D-11, hand-off H-2, naming the lead and FIX-VS-004 as takers). Consequence: on Staging a booking sits at "Looking for a technician" until staff run three commands, and the exit gate's "automated matching" is not shown.

**G-10. GAP-1 and GAP-2 decided, not built (R-8).** Pins at `vs-004-book-match-dispatch.integration.test.ts:1647,1664`; rule from founder round 17. FIX-SVC-003 D-5 records that the decided takeover dead-ends in Service Execution until OD-SVC-003-01 is answered.

**G-11. Not blocking the exit, but the cofounder will notice (record, no build).**
- The technician never sees the customer's address or contact: OD-W4-09 is open and the server correctly sends no `customer_disclosure` (FIX-TECH-004 H2). A real visit cannot happen without it.
- Every technician time is shown in UTC with a label (FIX-TECH-004 H1); no market time zone exists on technician responses.
- No booking wording (OD-W4-08): `notice` is null, the screen says nothing about commitment.
- The Operations review queue exists but is not usable by staff (its rule R-1); the reviewer leg stays on the staff script (OD-W2-05), which matches OD-W4-01.

**G-12. The homeowner's selectable windows need a founder value (new).** The client lets the homeowner tick only windows the server lists (`allowed_windows`, `lib/booking/offer.ts:55-80`, no client date arithmetic). The scheduling version holds the arrival window (120 min), the lead and horizon (1 to 14 days) and the reschedule count, but **not** which blocks of a day are offered (morning, afternoon, whole day) or the hours. Those are operating hours: a founder value, needed as policy data before the booking offer can be computed (D-4).

### 1.3 Why this class of seam happened

Client requirements were allowed to read provisional fields "as `unknown`" with a hand-off to the server, and their browser suites mocked the server to exercise those fields. Each hand-off was recorded, but no requirement owned closing them, and no test walked the journey across two people against the real server. Section 2.9 proposes the rule and the check that stop it recurring.

## 2. The proposed requirements

Numbering: next free ids per prefix in `docs/06-build/master-requirements-catalog.yaml` (DIAG 008, SUP 005, FUL 005, TECH 019 are the highest). All are Wave 4: they close the Wave 4 exit gate. Rows from other waves' prefixes in Wave 4 have precedent (Wave 7 added FIX-ID-008 in round 19). Risk tiers follow the repository's review tiers (HIGH, STANDARD).

| Id | Title | Owner / apps | Size | Tier | Needs decisions | Depends on | Runs beside |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **FIX-DIAG-009** | Diagnosis case processing on Staging without an AI provider | diagnosis-ai; `apps/ai-worker`, `platform/queues`, manifests | L | HIGH | D-3 (owner cue) | FIX-DIAG-006, 007 | all others |
| **FIX-DIAG-010** | The reviewer names the bookable trade on a published result | diagnosis-ai; `apps/api` | S | STANDARD | D-2b | FIX-DIAG-007, FIX-SUP-006 (trade read port) | DIAG-009, FUL-007, TECH-020, FUL-008 |
| **FIX-SUP-006** | Supply operability for dispatch: trade and skill reference data, staff skill change on an active technician, the technician's own availability | marketplace-supply; Identity permission seed; staff script | M | HIGH | D-5 (lead), D-2a (data only) | FIX-SUP-002, 005, FIX-TECH-004 | all others |
| **FIX-FUL-006** | Booking from a published result: the booking offer | marketplace-fulfillment; `apps/api`, `apps/homeowner` (offer source) | M | HIGH | D-2b, D-4, D-9 | FIX-DIAG-010, FIX-SUP-006 (trade exists), FIX-HO-008 | DIAG-009, FUL-007, TECH-020 |
| **FIX-FUL-007** | The visit read model: allowed actions, the request's appointment, the technician's jobs | marketplace-fulfillment; `apps/api`, `apps/homeowner` (appointment from the request) | M | HIGH | none (OD-W4-04, OD-W4-10 interim) | FIX-FUL-002, 003 | DIAG-009, DIAG-010, SUP-006 |
| **FIX-TECH-020** | Technician: my jobs and setting the visit time | `apps/technician` | M | STANDARD | none | FIX-FUL-007 | DIAG-009, FUL-006, FUL-008 |
| **FIX-FUL-008** | The suspended-assignee rule and the staff takeover (GAP-1, GAP-2) | marketplace-fulfillment; staff script | M | HIGH | D-6 (lead, sequencing) | FIX-FUL-007 (shares the allowed-actions function) | DIAG-009, TECH-020, FUL-009 |
| **FIX-FUL-009** | Automatic matching in the worker | marketplace-fulfillment; `apps/worker`, `apps/api` composition | M | HIGH | D-7 (lead) | FIX-SUP-006 (a matchable technician exists) | DIAG-009, TECH-020, FUL-008 |
| FIX-VS-004 Part 2a | The book-match-dispatch journey in two browsers on the local stack | `tests/e2e` | M | HIGH | D-12 | all of the above except FIX-FUL-008 (optional) and FIX-DIAG-009 (see 2.9) | none (it is the gate) |

Not proposed (follow-ups recorded, not exit blockers): a contractor skill picker for onboarding new technicians (the staff command of FIX-SUP-006 covers the pilot; the Management screen is `FIX-MGMT-003`, Wave 8); the address disclosure (OD-W4-09); the provider flip (OD-W2-09 and the registered versions); a technician time zone (FIX-TECH-004 H1).

### 2.1 FIX-DIAG-009 Diagnosis case processing on Staging without an AI provider

- **Delivers:** a real `MediaToolkit` adapter (probe, key frames, audio track; FFmpeg behind the port, the binary supplied by the image: a system package or a pinned static-binary dependency, through the dependency audit); a real `DerivedObjectWriter` over the platform byte store (create-only, `if-none-match`); `main.ts` composing the media jobs from configuration, off unless an explicit processing switch is set; a **route-only orchestrator mode** for `DIAGNOSIS_AI_PROVIDER=none`: the case moves `SUBMITTED -> MEDIA_PROCESSING -> REVIEW_REQUIRED` for any hold, and a case whose check allows (impossible on Staging while no safety policy is active) is never analysed and never silently stuck (the plan picks the fail-safe path, for example the existing failure route to review with telemetry naming the truth, the FIX-DIAG-007 P2-4 precedent); the two `EVENT_QUEUE_ROUTES` entries; the m3 fix (a configuration refusal is not terminal); manifest variables for both environments (storage on `fixora-ai-worker`, worker settings, the switch at off); the runbook update (`diagnosis-slice.md`, `diagnosis-review.md`).
- **Does not:** select or flip an AI provider; register model, prompt or rule versions; add a transcription vendor (transcription stays skipped, as the pipeline already allows); activate a safety policy; touch production; change the evidence floor.
- **Owner cues:** seal the R2 credentials on `fixora-ai-worker` (Development and Staging); say yes to the switch on Staging. No new spend beyond R2 storage of derived frames (existing account).
- **Risk notes:** memory (`fixora-ai-worker` has 0.5 CPU and 512 MB; a 60-second clip is within reach but the plan measures it); the FFmpeg supply chain (vendored binary or package); every derived object is private R2 and never logged.

### 2.2 FIX-DIAG-010 The reviewer names the bookable trade

- **Delivers:** an additive `trade_code` on `concludeHeldCaseWithResult` (and `completeHumanReview`), validated against Supply's trade list through a read port (ADR-0011 S4), stored on the recommendation record and exposed on `GetPreliminaryResult` as an opaque code; a Diagnosis specification amendment (lead-delegated). Optional when no trade fits (the result then offers no booking).
- **Does not:** choose a trade list; let the AI path set a trade (the AI path stays unpublishable on Staging, A-51); change the result wording.
- **Conditional:** only if D-2b picks "the reviewer names it". If the founder prefers "the homeowner picks", this row is dropped and FIX-FUL-006 offers a list instead.

### 2.3 FIX-SUP-006 Supply operability for dispatch

- **Delivers:** (a) staff commands `CreateTrade` and `CreateSkill` under `/api/v1/manage/` (platform staff, recent second factor, audited, idempotent; opaque codes only; no delete), entered in the staff script's catalogue; (b) a staff command that changes the skills of a technician from `REVIEW` on, by a person independent of the technician's company (the Supply invariant-4 independence check), with a recorded reason, audited, publishing what a skill change publishes today; contractor administrators stay locked out (D14 unchanged for them); (c) the technician's own availability: a self-scoped read and write (a technician-self permission granted to the `technician` role and checked against the caller's own technician row, or a self route), matrix rows flipped from deny to allow for the technician's own record only, and the technician app pointed at it if the route changes; (d) Supply specification amendments; (e) the authorization matrix.
- **Does not:** seed any trade or skill (the codes are entered by staff on Staging, from D-2a); build a screen (`FIX-MGMT-003`, Wave 8); change eligibility rules.

### 2.4 FIX-FUL-006 Booking from a published result

- **Delivers:** a Fulfillment-owned read `GetBookingOffer` for a case (for example `GET /api/v1/diagnostics/{caseId}/booking-offer`, homeowner, `service-request.create` on the property), composed in `apps/api` from Diagnosis (case status and trade), Home Intelligence (the property's area) and the active `fulfillment.scheduling` version: present only when the case awaits the decision, the trade is bookable, the property is in an area with a scheduling version, and windows exist; `allowed_windows` generated from the scheduling version's lead, horizon and the new governed **offered-window shape** (D-4, a policy schema field, never a constant); the case's existing requests (ids and states) so the homeowner can get back to them (D-9); the homeowner app reading the offer from this route (the parser `lib/booking/offer.ts` is unchanged; only its source changes); a stable out-of-area refusal code (FIX-HO-008 H-3) if the plan finds it cheap.
- **Does not:** add a price, terms or a commitment sentence (OD-W4-08 stays fail-closed: `notice` null); add preferences (FIX-HO-008 H-2); limit bookings per case unless D-9 says so; add a Fulfillment field to a Diagnosis response.
- **Why a separate read and not `booking_offer` inside `GetPreliminaryResult`:** the result is Diagnosis's response; an answer computed from Fulfillment's policy and Home Intelligence's area belongs to Fulfillment's contract, and the API composes reads (ADR-0011 S4, the service-zone-options precedent). Lead-adoptable engineering decision.

### 2.5 FIX-FUL-007 The visit read model

- **Delivers:** (a) the allowed actions, computed in one Fulfillment function from the state machines, the reschedule counts of the scheduling version and the assignee's status (so GAP-1 later changes one place): on technician appointment reads a list of words (`MARK_EN_ROUTE`, `MARK_ARRIVED`, `RESCHEDULE`, `CANCEL`, the words the technician app already reads), on the homeowner's `getAppointment` the object shape the homeowner app already reads; contract schemas named per audience so the two shapes never share a schema; (b) a technician single-appointment read (closes FIX-TECH-004 H4); (c) the request's current appointment id on the homeowner's `ServiceRequestResponse` (closes FIX-HO-009 H-1) and the homeowner request page reading it (no `&appointment=` in the address); (d) `ListMyAssignments` for the technician (active assignments with request area, trade and the homeowner's windows; offer-born and staff-assigned alike); (e) the contract, matrix rows and a Fulfillment specification amendment.
- **Does not:** decide cancellation reasons (OD-W4-10 stays: the homeowner cancel list is the server's provisional list); add an address, contact, ETA or location (OD-W4-05, 06, 09); build technician screens (FIX-TECH-020).

### 2.6 FIX-TECH-020 Technician: my jobs and setting the visit time

- **Delivers:** a "My jobs" list from `ListMyAssignments` (accepted and staff-assigned, unscheduled first), reachable from the header and from the accepted-offer page; a "Set the visit time" form on the job: the technician picks a 2-hour arrival window inside the homeowner's windows (the server's `scheduleAppointment`; the client lists the homeowner windows and computes nothing about lead time or overlap); the appointment page then shows the server's allowed actions (no change needed there once FIX-FUL-007 sends them); unit tests; an e2e of the screens against the **real** E2E composition, not a mocked origin.
- **Does not:** change accept or decline; add navigation, ETA or location; show an address.

### 2.7 FIX-FUL-008 GAP-1 and GAP-2

- **Delivers:** GAP-1: schedule, reschedule, cancel, en route and arrived refuse a non-`ACTIVE` assignee with the proof the brief route uses; the allowed actions of FIX-FUL-007 reflect it; the frozen visit appears in `ListOpenDispatchExceptions`. GAP-2: one audited staff transition `ASSIGNED`/`SCHEDULED -> MANUAL_DISPATCH` under `/manage/` (actor and reason; the assignment ended with its end reason exposed, so Service Execution's rule N can key on it; open offers withdrawn; a scheduled appointment cancelled by the system), after which `assignTechnician` resolves; the two `test.fails` pins become matrix rows; the Fulfillment specification amendment; the staff script entry.
- **Does not:** decide cancellation fees, no-show or unfulfilled rules (OD-W4-10 rest); build the Service Execution half (OD-SVC-003-01 rule N belongs to the Wave 5 plans).

### 2.8 FIX-FUL-009 Automatic matching in the worker

- **Delivers:** the cross-domain eligibility assembly moved out of `apps/api/src/composition/fulfillment.ts` into one composition module both deployables use (guard F8 widened to "assembled once, in this module"), the worker composing the real candidate pool, policy port and technician port, and `FULFILLMENT_MATCHING_WIRED` replaced by a per-environment switch (off by default; on for Staging at the lead's cue); the `MatchServiceRequest` and `DispatchRetry` jobs then run for real; staff commands stay as the fallback.
- **Does not:** change any matching value (OD-W4-02, 03, 14 decided); add notifications (Wave 7); switch anything on in production.
- **Lead ruling needed in its plan:** where the shared assembly lives. If it needs a new package boundary, that is an ADR; if it stays a composition-only module importable by both apps under the existing rules, a plan decision suffices.

### 2.9 FIX-VS-004 Part 2a: the local browser journey (before Staging)

Placed in FIX-VS-004's plan as a Part 2 addendum (the FIX-VS-003 precedent, `docs/implementation/FIX-VS-003-plan.md` section 6), not a new id.

- **What it must cover, in one serial spec** (`tests/e2e/src/specs/vs-004-book-match-dispatch.spec.ts`), with three browser contexts (homeowner app, technician app; staff steps as real API calls from the spec under a staff principal, as VS-003 Part 2a does) and the real E2E composition for Diagnosis, Supply, Trust & Risk, Home Intelligence and Fulfillment:
  1. Staff creates the trade and skill and gives the technician the skill through the new routes (no SQL); the technician saves availability on the Availability page.
  2. The homeowner submits a case; the media is processed (the real ai-worker in the stack if FIX-DIAG-009 makes FFmpeg available in CI; otherwise the one named stand-in is the control server's `PROCESSED` mark, as FIX-VS-002 Part 1); the reviewer concludes with a trade; the homeowner sees the result.
  3. Fail-closed first: no scheduling version, the booking offer is absent; then the fixture versions are activated through the real policy commands.
  4. The homeowner presses "Request a technician", ticks a window, sends; leaves and returns to the request from the result page.
  5. Matching (the worker job if FIX-FUL-009 is merged, else the staff calls); the technician sees the offer, accepts, finds the job in "My jobs", sets the visit time; the homeowner sees "scheduled" with the appointment card, reached without a hand-built address.
  6. The technician marks on the way and arrived from the buttons the server allowed; the homeowner sees each.
  7. The forced-failure leg: an unanswered offer expires (short fixture expiry in the local stack), the request reaches manual dispatch, staff assign, and the technician finds the staff-assigned job in "My jobs" and schedules it.
  8. If FIX-FUL-008 is merged: a suspended assignee's buttons disappear and the staff takeover resolves.
  9. One correlation id per hop read from the audit and outbox rows.
- **The "no mocked server on an exit journey" rule (propose, then the spec obeys it):** a source scan in `tests/e2e` fails if a `vs-*.spec.ts` file calls `page.route`, `route.fulfill` or mounts a stub route set against the API origin. Seeding is allowed only through the control server for inputs no route creates, each named in the spec header.
- **Proposed, not built: a provisional-read register in the contract suite.** Every client field read outside the generated types (today `booking_offer`, `allowed_actions` twice, `customer_disclosure`, the HO-009 appointment id) is listed in one register with its hand-off id and owning requirement. A contract test fails when (a) a client reads a raw field that is not in the register, or (b) a registered field's owning requirement is DONE while the OpenAPI response does not declare it. The progress report can then show open provisional reads. Belongs in the contract suite (`contracts/`, next to the generated-client checks) as its own catalog row (suggested FIX-API-007), owner approval with the round; not on the exit path.

## 3. Lane plan

Assumptions: four lanes at most; each requirement gets a Phase 1 plan, an independent review at its tier (half a day turnaround), the 50-minute battery and CI on the exact head; the Fulfillment rows share `contracts/api/openapi.yaml`, `apps/api/src/routes/fulfillment.ts` and the matrix, so their merges are serialized and the later ones resync (about an hour each).

| Day | Lane A (Diagnosis infra) | Lane B (Supply, then Fulfillment rules) | Lane C (Diagnosis result, then booking) | Lane D (visit read model, then technician screens) |
| --- | --- | --- | --- | --- |
| 1 | FIX-DIAG-009 plan, build | FIX-SUP-006 plan, build | FIX-DIAG-010 plan, build (trade port stubbed to Supply's `ListTrades`) | FIX-FUL-007 plan, build |
| 2 | build | review, merge | review, merge; FIX-FUL-006 plan | build, review |
| 3 | build, review | FIX-FUL-008 plan, build | FIX-FUL-006 build | merge; FIX-TECH-020 plan, build |
| 4 | fix round, merge; owner cue: R2 seal and Staging switch | FIX-FUL-008 review | FIX-FUL-006 review, merge | FIX-TECH-020 build, review |
| 5 | FIX-FUL-009 plan, build | FIX-FUL-008 merge | Part 2a spec build starts | FIX-TECH-020 merge |
| 6 | FIX-FUL-009 review, merge | (free) | Part 2a review, green in CI | (free) |
| 7 | Staging deploy and smoke; trades entered; policy versions authored and approved (Staff A and Staff B) | | | |
| 8 | **The exit run** (half a day), record, reconciliation | | | |

- **Critical path:** FIX-FUL-007 (2 days) -> FIX-TECH-020 (2 days) -> Part 2a (1.5 days) -> Staging preparation (1 day) -> run (0.5 day): about 7 days. FIX-DIAG-009 (4 days plus the owner's cue) and FIX-FUL-006 (behind FIX-DIAG-010) run within a day of it. If D-7 says matching must be automatic for the exit, FIX-FUL-009 joins the path at day 6.
- **Honest estimate:** 8 working days with four lanes, 9 with three, 10 to 12 with two; add up to 2 days if a HIGH review returns a major or FFmpeg on Railway needs a second deploy.
- **Owner-time needed:** the decision round (30 minutes), the R2 seal (10 minutes), the Staging switch yes, Staff B's approvals at day 7, the run.

## 4. Decisions needed

Each decision: the question in plain words, options, trade-offs, recommendation, what it blocks, and who decides. "Lead-adoptable" means the owner's standing rule of 2026-11-03 lets the lead adopt the recommended option and report it (sequencing, process, product mechanics); the owner is asked only where marked "owner" or "founder". Ordered by how much they unblock.

### D-1 Approve the new rows (owner; governance)
- **Question:** may we add the eight rows of section 2 to Wave 4 (catalog 233 to 241) and put them in the Wave 4 sequence before FIX-VS-004's Staging run, with Part 2a added to FIX-VS-004's plan?
- **Options:** (A) approve as proposed; (B) approve a subset (for example without FIX-FUL-008 and FIX-FUL-009, accepting staff-driven matching and leaving GAP-1/2 for Wave 5); (C) defer and close the wave by script (already declined on 2026-11-24).
- **Recommendation:** A. **Blocks:** everything formally (plans may be drafted meanwhile).

### D-2 Trades (two parts)
**D-2a Which trades does the pilot start with? (founder; OD-W2-03 is open)**
- **Why now:** nothing can be matched without at least one trade; a code typed on Staging is shown on screens the cofounder will read.
- **Options:** (A) name the pilot list now; the documents already point at heating and cooling (HVAC), plumbing and electrical (FD-06 and the counsel annex call them "the pilot trades ... the final list is the founder's"; the Texas licensing evidence file covers exactly these three); (B) start with one trade (simplest to test and to staff); (C) keep the list open and use a clearly labelled **interim test list** (for example `INTERIM_HVAC`) on Development and Staging only, in the round-16 pattern, replaced when you name the real list.
- **Trade-offs:** A is final and lets real onboarding follow; B narrows demand; C blocks nothing and commits to nothing, but the cofounder sees a test label.
- **Recommendation:** A if you are ready to name them; otherwise C. **Blocks:** the Staging data of FIX-SUP-006 and the run, not any build (builds use fixture codes).

**D-2b Where does a job's trade come from when the homeowner books? (lead-adoptable product mechanic)**
- **Options:** (A) the person who writes the result names the trade (FIX-DIAG-010); (B) the homeowner picks from the bookable trades on the booking screen; (C) the intake asks the trade first (needs per-trade intake, OD-W2-03).
- **Trade-offs:** A asks nothing of the homeowner and matches OD-W4-12 ("trades Diagnosis supports"); B needs no Diagnosis change but asks a homeowner to know whether a problem is "HVAC"; C is the long-term shape and much larger.
- **Recommendation:** A. **Blocks:** the FIX-DIAG-010 and FIX-FUL-006 plans.

### D-3 Switch diagnosis case processing on for Staging, without AI (owner cue)
- **Question:** may Staging check uploaded videos, extract still frames, and hand every case to a person, with no AI provider? "Processing" here means only that: a reviewer still writes every result, as the beta rule (OD-W2-05) and the no-policy rule (round 4) already require.
- **Options:** (A) yes, on Staging (and Development), no AI; (B) also flip the AI provider on Staging (needs the three versions registered, synthetic media only, OD-W2-09 terms; not needed for this exit); (C) no: then no case can reach a result on Staging and Option A of 2026-11-24 cannot be met.
- **Owner actions with A:** seal the R2 credentials on `fixora-ai-worker` (both environments); yes to the switch when FIX-DIAG-009 is deployed. No new vendor; storage cost of frames only.
- **Recommendation:** A. **Blocks:** FIX-DIAG-009's Staging half; the run.

### D-4 Which times may a homeowner pick? (founder value; operating hours)
- **Why:** the booking screen only offers times the server lists. Decided already: 1 to 14 days ahead, the technician's arrival window is 2 hours (OD-W4-04). Not decided: what blocks of a day are offered and between which hours.
- **Options:** (A) a morning and an afternoon block each day (hours named by you, for example 8 to 12 and 12 to 5, Houston time); (B) whole days (one block, your hours); (C) 2-hour slots (closest to a calendar, more taps, more refusals when a technician is busy).
- **Trade-offs:** A is the common home-services shape and gives the technician room to place a 2-hour window; B gives the most room but feels vague; C promises precision the pilot cannot staff.
- **Recommendation:** A, with your hours. Until you answer, a labelled fixture version on Staging carries test hours and nothing reaches real people. **Blocks:** the Staging data of FIX-FUL-006 and the run, not its build (the shape is policy data).

### D-5 Who maintains trades and skills, and how an active technician gets one (lead-adoptable)
- **Options:** (A) staff create trades and skills through audited `/manage/` commands run by the staff script now, the Management screen later (`FIX-MGMT-003`, Wave 8); an active technician's skills are changed only by a staff member independent of the technician's company, with a reason; (B) a seed migration from a governed list (needs D-2a final; every change is a release); (C) let contractor administrators edit skills after approval (sidesteps the review that D14 protects).
- **Recommendation:** A. **Blocks:** the FIX-SUP-006 plan.

### D-6 Build GAP-1 and GAP-2 now? (lead-adoptable sequencing; the rule is decided, round 17)
- **Options:** (A) now, in parallel, off the critical path (FIX-FUL-008); (B) after the exit, before Wave 5 work orders.
- **Trade-offs:** A unblocks Service Execution's takeover rule (rule N) and lets the forced-failure run use any path; B shortens nothing on the critical path.
- **Recommendation:** A.

### D-7 Automatic matching for the exit? (lead-adoptable; FIX-FUL-004 H-2 names the lead)
- **Options:** (A) wire it (FIX-FUL-009) and run the exit with automatic matching, staff commands as fallback; (B) keep staff-driven matching and record the gap.
- **Trade-offs:** A meets the exit gate's words ("automated matching") and lets the cofounder test without someone at Fixora pressing buttons; it adds one HIGH review touching two deployables. B is a day shorter.
- **Recommendation:** A.

### D-8 Who sets the visit time? (already decided: no question)
OD-W4-04 A (round 12): the homeowner gives windows; the assigned technician picks the 2-hour arrival window inside them. FIX-TECH-020 builds exactly that.

### D-9 May one result be booked more than once? (lead-adoptable product mechanic)
- **Options:** (A) no new rule; the booking screen shows the homeowner's existing requests for this result and lets them open one or ask again; (B) one open request per result (a second is refused while one is open); the run then needs a case per request (three reviews).
- **Recommendation:** A (no invented limit; the homeowner can find their request again).

### D-10 Evidence for "two simultaneous accepts" (owner; R-6 unchanged)
- **Options:** (A) one technician pressing twice on Staging, plus the server proof (Part 1 test 3) and the browser race on the local stack (`tech-003-accept-decline.spec.ts`); (B) onboard a second technician on Staging and author a narrower fixture with two open offers.
- **Recommendation:** A, recorded as a gap.

### D-11 What a technician may see of the customer (founder with counsel; OD-W4-09, not blocking)
The technician currently sees no address, name or phone. Fine for synthetic tests; a real visit needs it. Recommendation stands (A: area at offer, address and contact after acceptance); asked with the counsel package, not in this round.

### D-12 The "no mocked server on an exit journey" rule and the provisional-read register (owner; engineering governance)
- **Options:** (A) adopt the rule for every `vs-*` browser spec now (Part 2a obeys it) and add the register as a later contract-suite row; (B) rule only; (C) neither.
- **Recommendation:** A.

| Decision | Who | Blocks |
| --- | --- | --- |
| D-1 | owner | all rows (formally) |
| D-2a | founder | Staging data, the run |
| D-2b | lead | FIX-DIAG-010, FIX-FUL-006 plans |
| D-3 | owner cue | FIX-DIAG-009 Staging half, the run |
| D-4 | founder | FIX-FUL-006 Staging data, the run |
| D-5 | lead | FIX-SUP-006 plan |
| D-6 | lead | FIX-FUL-008 start |
| D-7 | lead | FIX-FUL-009 start |
| D-9 | lead | FIX-FUL-006 plan |
| D-10 | owner | the run record |
| D-11 | founder, counsel | nothing on this path |
| D-12 | owner | Part 2a scope |

## 5. What this changes in existing documents

**Made in this branch (only these):**
1. `docs/runbooks/dispatch-staging-run.md`: an "Owner decision 2026-11-24: Option A" note at the top of the Readiness appendix.
2. `docs/implementation/FIX-VS-004-plan.md` section 8: the corresponding line.
3. This plan and the draft requirement files under `docs/execution/wave-4/exit-readiness/`.

**Why the drafts are not yet in `docs/requirements/wave-4/`:** `scripts/progress-metrics.mjs --check` reports `NOT_IN_CATALOG` for a requirement file with no catalog row (verified on this branch with a scratch file). Earlier packages added a new row's draft together with its catalog row, in the commit that records the founder's round (round 19, commit `899a2daa`: FIX-ENG-006, FIX-HOME-008, FIX-HOME-009, FIX-ID-008). The drafts move there in that commit.

**After the owner's answers (not made here):**
- Catalog (`.md` and `.yaml`): eight new Wave 4 rows (FIX-DIAG-009, FIX-DIAG-010 unless D-2b is B, FIX-SUP-006, FIX-FUL-006 to 009, FIX-TECH-020); FIX-VS-004's dependencies gain them; totals 233 to 241 (Wave 4: 14 to 22).
- `docs/execution/wave-4/execution-sequence.md`: rows 15 to 22 before FIX-VS-004's Part 2, the lanes of section 3, an entry note for Part 2a.
- `docs/execution/wave-4/founder-decisions-needed.md`: D-2a (OD-W2-03 cross-reference), D-4 (a new OD-W4-17 offered-window shape), D-10 outcome, the lead-adopted D-2b, D-5, D-6, D-7, D-9.
- `docs/implementation/FIX-VS-004-plan.md`: a section 9 "Part 2 addendum" with Part 2a (section 2.9 above) written before its build; section 8 items 4 and 5 updated to D-7 and D-10.
- `docs/runbooks/dispatch-staging-run.md`: phases 3 to 9 rewritten for the screens (the orchestrator routes the held case itself: phase 3 step 3 goes; the reviewer names the trade; phase 4 is the screen only; phase 5 drops the staff matching calls if D-7 is A; phase 7 is the "Set the visit time" form; phase 8 the buttons; phase 9's F is found in "My jobs"); B8 uses the staff trade commands, not SQL; R-14's availability row corrected; the "option B" columns removed.
- `docs/runbooks/diagnosis-slice.md` and `diagnosis-review.md`: by FIX-DIAG-009.
- `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`: the new rows and the revised exit date, at the round.
- Specification amendments (lead-delegated, each with its requirement): Diagnosis (route-only processing, the trade on a result), Supply (trade and skill commands, staff skill change after review, the technician's own availability), Fulfillment (booking offer, allowed actions, the request's appointment, the technician's assignments, GAP-1, GAP-2).

## 6. Draft requirement files

In `docs/execution/wave-4/exit-readiness/`, status DRAFT, in the format of the Wave 4 requirement files: `FIX-DIAG-009.md`, `FIX-DIAG-010.md`, `FIX-SUP-006.md`, `FIX-FUL-006.md`, `FIX-FUL-007.md`, `FIX-TECH-020.md`, `FIX-FUL-008.md`, `FIX-FUL-009.md`.

## 7. Checks run on this branch

`pnpm install --frozen-lockfile --offline` (ok), `pnpm format:check` (ok), `node scripts/engineering-control/check-planning-docs.mjs` (ok, 134 files), `pnpm run workspace:test` (1395 passed, 1 skipped, 0 failed), `node scripts/progress-metrics.mjs --check`: `PROGRESS_REPORT_STALE` (expected) and `PROGRESS_STATUS_MISMATCH` (FIX-SVC-003 in progress on `main` but not in the report). Both are identical on `main` at `ba444a0e` without this branch; `docs/progress/` follows the owner's answers and is not touched here.

## 8. What could not be verified

- Anything live on Staging (no call was made): whether the pilot geography and the company's zones cover 77406 and 77407, the technician's availability, and the live variables.
- Service Execution's cancellation rule N "decided 2026-11-24": `main` at `ba444a0e` still records OD-SVC-003-01 as open with N as the lead's recommendation (`docs/execution/wave-5/founder-decisions-needed.md:196-206`); the decision record was not found.
- Whether FFmpeg is available on the CI runners and in Railway's builder image, and the memory a 60-second clip needs within 512 MB: FIX-DIAG-009's plan measures both.
- Whether the round-16 interim safety policy was ever activated on Staging (the runbook says no policy is active; if one is, a case whose check allows meets the route-only mode's fail-safe path).

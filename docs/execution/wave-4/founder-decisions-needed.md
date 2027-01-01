# FIXORA
# Founder Decisions Needed for Wave 4

**Status:** Drafted 2026-11-09. The owner approved the sequence and outline by merging pull request #291 on 2026-11-09. **Founder round 11 (2026-11-10) decided OD-W4-13 and OD-W4-01 and approved the early start of lane A (section 4). Round 12 (2026-11-10, section 5) decided OD-W4-02, 03, 04, 11 and 12 and the new OD-W4-14.** OD-W4-05 to 10 remain open, each with its fail-closed placeholder. **OD-W4-15 and OD-W4-16 were raised by the FIX-TECH-006 plan (2026-11-15) and are open, each with its fail-closed placeholder.** **Founder round 20 (2026-11-24, section 6) added eight rows for the exit through the real screens, decided the pilot trade list (OD-W2-03, read by OD-W4-12) and the new OD-W4-17 (the homeowner's booking blocks), and sent OD-W4-09 to counsel with the next package.**
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number is the founder's; each decision has options, a recommendation and a fail-closed placeholder.

## 1. What the founder must decide to open Wave 4 (needs-owner summary)

**Blocked opening Wave 4 (two decisions; both decided, see section 4):**

1. **Approve the sequence and outline (approved 2026-11-09, pull request #291)** (`execution-sequence.md`, `outline.md`): 14 rows, the order, the lanes, the entry gates. Governance: execution sequences need the founder.
2. **OD-W4-13**, the catalog corrections and specification amendments (owner). Decided 2026-11-10, round 11: option A.

**Blocks a later step, not the start:**

3. **OD-W4-01**, the interim dispatch fallback. Decided 2026-11-10, round 11: option A. Needed before FIX-FUL-005 (sequence 05) and for FIX-VS-004's exit evidence. Recommendation A (audited script) for the alpha, B (pull FIX-OPSW-006 forward) before real homeowners book.

**Everything else (OD-W4-05 to 10 remain open after round 12) blocks no build.** Each has a fail-closed placeholder; the value is needed before the matching, booking or location behaviour is switched on for real people, and nothing is switched on until the founder answers. Suggested rounds: (i) OD-W4-01, 13 and the sequence now; (ii) OD-W4-02, 03, 04, 11, 12 before FIX-FUL-002 is planned (product mechanics, auto-adoptable under the owner's standing rule where the recommendation is clear); (iii) OD-W4-05 to 10 before the invited beta, with counsel for 05, 08, 10 (the counsel brief could add these as items).

Also open from earlier waves and relevant here: OD-W3-12 closed by W3-C3 (applied); OD-W2-03 trades (read by OD-W4-12); OD-W2-06 (no figures; read by OD-W4-08); the pilot ZIPs 77406 and 77407 (decided); FD-09 suspension thresholds and FD-11 and FD-12 (Commerce) stay out of Wave 4.

## 2. Register

### OD-W4-01 Interim dispatch fallback before the Operations app exists (founder (sequence; precedent OD-W2-05 and OD-W3-11))

**Decided 2026-11-10 (founder, round 11): option A, an audited script for the alpha.** Every manual dispatch runs through a reviewed, logged script under a named staff actor. Pulling FIX-OPSW-006 forward before real homeowners book returns to the owner later as its own sequencing decision. The options and recommendation below stay as the record.

- **Question.** The exit gate asks for a manual Operations fallback, but the dispatch exception workbench is FIX-OPSW-006 and the Operations domain is Wave 8. What does a person use to resolve a request that automation could not match?
- **Blocks.** FIX-FUL-005 (the fallback test), FIX-VS-004 (its forced-failure run), and any real request.
- **Options.** (A) An audited script or API client run by a named engineer that calls the Fulfillment commands (`ListOpenDispatchExceptions`, manual dispatch) and nothing else. (B) Pull FIX-OPSW-006 forward into Wave 4: a real tool, moves a Wave 8 row, needs staff MFA and the Operations app shell, which exist since Wave 2 (FIX-OPSW-001). (C) Delay real requests until Wave 8: safest scope, much later.
- **Recommendation.** A for the internal alpha; B before any invited homeowner books a real job, as OD-W2-05 settled the same shape for AI review. Under A the script goes through the same commands and eligibility checks (invariant 6), never the tables. A catalog and sequence change if B is chosen, so the owner decides. The turnaround target for resolving a dispatch exception is the founder's number and is not proposed here.
- **Placeholder until decided (fails closed).** Requests that fail automation wait in `MANUAL_DISPATCH`; nobody is silently assigned.

### OD-W4-02 Offer rules: expiry, simultaneity, retries, declines (founder)

**Decided 2026-11-10 (founder, round 12): option A.** One technician at a time, serially; an offer expires after 2 hours; 3 candidates are tried, then the request goes to manual dispatch. These numbers live in a versioned policy (ADR-0010), never as constants. The options and recommendation below stay as the record.

- **Question.** How long does an offer stay open, is it sent to one technician at a time or several, how many times and how far down the candidate list does the system try before it escalates, and what happens after a decline?
- **Blocks.** FIX-FUL-002, 004 (values), FIX-TECH-002, 003 (display).
- **Options.** (A) One technician at a time, in order; the next only after decline or expiry. (B) A small batch at once, first to accept wins (invariant 3 already protects this). (C) Broadcast to all eligible. The expiry length, the batch size and the retry count are numbers the founder gives; none is proposed.
- **Recommendation.** A for a six-community pilot where few technicians exist: it is the simplest to explain and to audit. The numbers are the founder's; the build stores them as a versioned policy (ADR-0010), not constants.
- **Placeholder until decided (fails closed).** No active matching policy, so no offer is created and the request goes to manual dispatch.

### OD-W4-03 Ordering rule among eligible candidates (founder)

**Decided 2026-11-10 (founder, round 12): option A.** Soonest availability first, ties broken by least-recently-offered rotation. Ordering never overrides a block (invariant 4). The options and recommendation below stay as the record.

- **Question.** After hard eligibility, how are eligible technicians ordered? Day-4 architecture section 20 lists factors (availability, route, quality, equipment experience, customer preference, expected duration, economics) and says Day 1 is rules or deterministic scoring, but names no rule or weight.
- **Blocks.** FIX-FUL-002.
- **Options.** (A) A single plain rule the founder names (for example from the listed factors), no weights. (B) A weighted score from a founder-approved table. (C) No ordering: the person running dispatch chooses among eligible candidates.
- **Recommendation.** A or C at pilot scale; B needs data Fixora does not have yet. Ranking can never override a block (invariant 4) under any option.
- **Placeholder until decided (fails closed).** Without a rule, candidates are not ordered by the system and the request goes to manual dispatch with the eligible list attached.

### OD-W4-04 Appointment model, lead time, overlap and reschedule allowance (founder)

**Decided 2026-11-10 (founder, round 12): option A.** The homeowner gives availability windows; an appointment is a 2-hour arrival window; booking is 1 to 14 days ahead (lead interpretation: the window start is at least 24 hours and at most 14 x 24 hours after submission); two reschedules per side, then a person; no overlapping appointments per technician. The options and recommendation below stay as the record.

- **Question.** Is an appointment an exact time or an arrival window, how are windows sized, how far ahead can a homeowner book, can a technician hold overlapping appointments, who proposes the time, and how often may it be rescheduled?
- **Blocks.** FIX-FUL-002, 003 (inputs), FIX-HO-008, FIX-HO-009, FIX-TECH-004.
- **Options.** (A) The homeowner gives availability windows and the technician accepts a job knowing them; the appointment is an arrival window the founder sizes. (B) The technician proposes a time after accepting. (C) Exact slots from a calendar. No numbers are proposed.
- **Recommendation.** A, because it needs no extra round-trip and matches the homeowner journey (availability and preferences before the request). Overlap: no overlapping appointments per technician unless the founder says otherwise. Reschedule and lead-time limits are the founder's numbers.
- **Placeholder until decided (fails closed).** The model and limits are server-validated data; with none set, an appointment cannot be scheduled and the request goes to a person.

### OD-W4-05 Technician location: capture, consent and retention (founder with counsel)

**2026-11-29 (founder, round 31): decided, option A for the alpha** (`docs/01-business/founder-decisions/founder-round-31.md`), for OD-W4-05 and OD-W4-06 together: "option A for both, for the alpha. No location is captured and no ETA is shown; en route and arrival are taps. To be decided again before the invited beta." **Ask again:** before the invited beta. Until then the placeholder below is the decided behaviour for the alpha (recorded 2026-11-30 in FIX-TECH-018 and its plan).

- **Question.** Does Wave 4 capture technician location at all, with what consent, in what form, and for how long is it kept? FD-14 covers raw media and consents but does not name location; the architecture says location is purpose-limited and retained only as long as justified.
- **Blocks.** FIX-FUL-001 (retention class), FIX-FUL-002, 004, FIX-TECH-005, FIX-HO-010.
- **Options.** (A) No location in Wave 4: en route and arrival are explicit taps; ETA is OD-W4-06. (B) Location shared only while en route, with in-app consent, deleted on arrival or after a founder-set period. (C) Continuous location while on shift (heavier consent and retention; likely a native-client question).
- **Recommendation.** A for the internal alpha, with B designed behind a flag for the invited beta once counsel and FD-14 have named the retention. No duration is proposed.
- **Placeholder until decided (fails closed).** The `UpdateOperationalLocation` command refuses; the table exists with a placeholder retention class and nothing is written.

### OD-W4-06 ETA source (founder (spend))

**2026-11-29 (founder, round 31): decided, option A for the alpha** (`docs/01-business/founder-decisions/founder-round-31.md`), for OD-W4-05 and OD-W4-06 together: "option A for both, for the alpha. No location is captured and no ETA is shown; en route and arrival are taps. To be decided again before the invited beta." **Ask again:** before the invited beta. Until then the placeholder below is the decided behaviour for the alpha (recorded 2026-11-30 in FIX-TECH-018 and its plan).

- **Question.** Where does an ETA come from: technician-entered, a straight-line estimate from known positions, or a routing provider? A routing provider is a new vendor, a data processor and a cost.
- **Blocks.** FIX-FUL-004 (`RecalculateETA`), FIX-HO-010.
- **Options.** (A) No ETA; show the appointment window and the en-route and arrived states only. (B) The technician enters an arrival estimate when marking en route. (C) A routing provider behind an adapter (new vendor and spend, owner decides; no vendor chosen here).
- **Recommendation.** A, then B. Decide C only after the pilot shows ETA is worth a vendor.
- **Placeholder until decided (fails closed).** No ETA is shown.

### OD-W4-07 How a technician learns of an offer before Engagement exists (founder (sequence; possible spend))

- **Question.** Engagement (email, SMS, push) is Wave 7. Until then, how does a technician find out they have an offer?
- **Blocks.** FIX-TECH-002 and the real-world usefulness of every offer.
- **Options.** (A) In-app only: the technician has the app open and it polls or streams. (B) A person at Fixora phones or messages the technician for each offer (manual). (C) Pull a minimal SMS or push slice forward: a provider, a spend and a catalog change.
- **Recommendation.** A with B as the human backstop for the alpha. C is a founder and owner decision with spend and consent implications and is not recommended before Wave 7 without a pilot reason.
- **Placeholder until decided (fails closed).** In-app only.

### OD-W4-08 What booking commits the homeowner to before Commerce (founder with counsel)

- **Question.** Wave 2 decided the homeowner sees no estimate figures (OD-W2-06). Booking arrives before payment (Wave 6). What does the homeowner agree to when they book, what does the screen promise, and what terms apply?
- **Blocks.** FIX-HO-008, FIX-FUL-001 (no price columns).
- **Options.** (A) Booking is a request with no price, no payment and no charge, with plain wording that a technician will confirm scope and price on site; terms wording by counsel. (B) A card hold at booking: needs Commerce and the merchant-of-record decision (FD-11), so it cannot be offered in Wave 4. (C) Do not release booking to real homeowners until Wave 6.
- **Recommendation.** A for the internal alpha. Release to real homeowners is gated on counsel-approved wording (the Wave 2 safety-text pattern).
- **Placeholder until decided (fails closed).** Booking wording is server data, shown 'not for release' until approved; no price or payment text exists.

### OD-W4-09 What a technician may see of the customer, and when (founder (privacy))

- **Question.** Specification section 18 says address exposure follows assignment and access rules without stating them. What does an offer show, and what is revealed on acceptance?
- **Blocks.** FIX-FUL-002, 005, FIX-TECH-002 to 004, 006, FIX-HO-009.
- **Options.** (A) Area only (community or ZIP, trade, problem summary) at offer; full address, name and contact after acceptance and until completion. (B) Full address at offer. (C) Area only until the technician is en route.
- **Recommendation.** A: it matches the specification's own assignment rule and limits exposure to people who decline. The period access lasts after completion is the founder's and counsel's.
- **Placeholder until decided (fails closed).** Technician DTOs carry area-level fields only until the policy says otherwise.
- **Founder round 20 (2026-11-24): goes to counsel with the next package; does not block the Wave 4 exit.** On synthetic test data the technician sees area only.
- **Note, 2026-12-28 (still open, with counsel).** Recommendation A is built and off: the address of the job, from the acceptance until the work is completed, for the active technician of the live assignment only. A switch turns it on in Development and Staging, on made-up homes; Production refuses it until the answer is recorded. Name and phone are not told, because Fixora holds neither. How long a technician may look back after the completion is not chosen: today not at all. **Added to the question for counsel:** (1) when the address ends for a visit that was never started and never ended; (2) whether the technician may hand the address to an outside maps provider by opening the maps link. Plan: `docs/implementation/customer-disclosure-plan.md`.

### OD-W4-10 Cancellation, no-show and unfulfilled requests (founder with counsel)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Cancelling before the technician is on the way stays free. After that staff-assisted cancellation is wanted; engineering reads this as staff cancelling for the customer. Not built. There must be a path for suspension, no-shows, emergencies and safety incidents. **Still open:** who may cancel then, what it costs, and the paths themselves. Conflicts C-2 to C-4 of the record.

**Decided in part 2026-11-16 (founder, round 17): the suspended-but-assigned halves (FIX-VS-004 GAP-1 and GAP-2) and decline reasons.** GAP-1: every technician progress route (schedule, reschedule, cancel, en-route, arrived) refuses a non-ACTIVE assignee with the proof the diagnostic-brief route already uses; the frozen visit surfaces to a person through the OD-W5-02 exception path. GAP-2: one audited staff transition from ASSIGNED or SCHEDULED to MANUAL_DISPATCH (actor and reason recorded; the assignment and open offers withdrawn), after which the proven person-resolves path (`assignTechnician`) takes over; a Marketplace Fulfillment specification amendment with wording closed at the consuming plan. The two `test.fails` pins in the FIX-VS-004 suite become matrix rows when built (built by FIX-FUL-008, `docs/implementation/FIX-FUL-008-plan.md`; its open items are OD-FUL-008-01 and 02). Decline reasons stay absent for the pilot (FIX-TECH-003 hand-off H-1): a decline carries no reason until matching data needs one. Cancellation, no-show and unfulfilled-request rules remain open with counsel.

**Built 2026-12-26 (G-FUL-002-1, `docs/implementation/G-FUL-002-1-plan.md`; it takes effect when its pull request merges). Recommended option, confirmed by the part-owner on 2026-12-28: once the technician is on the way, only staff can cancel.** The homeowner's cancellation of the whole request is refused once the technician is on the way, during the work and after it, as the cancellation of the visit already was. Before that it is free, as the owner answered on 2026-12-26. Until now the API allowed it at any time, so work that was done could no longer be charged. Staff end the visit with `endVisitUnderWay` (OD-FUL-008-01). **Open before the beta:** a working support contact (RG-20) and the staff screens. **Still open, with counsel:** what a cancellation costs after that moment, and no-shows.

**Built 2026-12-28 (G-FUL-002-1, Q7a, `docs/implementation/G-FUL-002-1-close-before-work-plan.md`; it takes effect when its pull request merges). Recommended option taken under the part-owner's standing instruction; the owner may overrule it.** Staff may close a job before its work starts: when the homeowner asked them to, or when they could not reach the homeowner. Each try is recorded, the reason comes from a fixed list, the homeowner is told, and nothing is charged. **Open for the owners: how many tries, and how many hours after the first one.** No number is decided and none is in the code; until a version is approved, "could not reach" closes nothing.

**Extended 2027-01-01 (G-FUL-002-1, `docs/implementation/G-FUL-002-1-cancel-after-ended-visit-plan.md`; it takes effect when its pull request merges).** Area: cancelling a request after its visit was ended. The rule of G-FUL-002-1 now also covers it; no new decision. **Open for the owners, area: ending a request after started work.** Who may end it once the visit was ended, and what is owed for the work that was done. Today only a next technician's work leads to an end, and when the homeowner's times have run out there is none.

**Decided in part 2026-12-26 (a part-owner, answer 5 of the owner record of that day): a homeowner cancels free until the technician is on the way.** The server already refuses the cancellation of a visit from "on the way" on, and nothing is charged; the screen now says so (G-HO-009-1, `docs/implementation/G-HO-009-1-plan.md`). **Still open, with counsel:** what a cancellation costs from "on the way" on. (Who may cancel then was confirmed on 2026-12-28: only staff.) Two facts, as they were on 2026-12-26, for that answer: (1) the API lets the requester cancel the whole request after the technician set out, and after the work, while the visit keeps its state; no screen offers it, and the branch `req/request-cancel-after-setting-out` refuses it from "on the way" on; (2) no screen lets a homeowner end the whole job before that point either, only a visit.

- **Question.** Who may cancel a request or appointment and until when, what is recorded when a technician or homeowner does not show, when a request is declared unfulfilled, and what follows? Fees are Commerce (Wave 6); penalties and suspension thresholds are FD-09.
- **Blocks.** FIX-FUL-002, 003, 004, FIX-HO-008, 009, FIX-TECH-003, 004; ambiguity A-1.
- **Options.** (A) Wave 4 records cancellations, no-shows and unfulfilled outcomes with a closed reason list and applies no fee and no penalty. (B) Apply consequences now (needs FD-09 thresholds and Commerce, which do not exist).
- **Recommendation.** A: record everything, decide consequences later with real data.
- **Placeholder until decided (fails closed).** No consequence is applied; reasons are recorded.
- **Suspended-but-assigned (queued from FIX-FUL-004 H-9; the founder's rule is still open).** What a technician who is suspended or blocked may still do on a request they are already assigned to (the flag follows the assignment; no automatic reassignment). **Interim added by FIX-TECH-006 Part A (fix round, M1):** the technician diagnostic brief is a privacy read and refuses any technician whose Supply row is not `ACTIVE` (a `SUSPENDED` or removed technician meets the same `FULFILLMENT_ACTOR_NOT_PERMITTED` 403 as every non-assignee, byte for byte). Other technician routes are unchanged (they still admit a `SUSPENDED` row). The founder's rule may widen the brief's refusal; until then it fails closed.

### OD-W4-11 Where a technician's availability is set (founder (product mechanic; Wave 3 gap G-3))

**Decided 2026-11-10 (lead-adopted under the owner's standing auto-adopt rule, round 12; the founder may overrule): option A.** The technician sets their own availability in FIX-TECH-004. The options and recommendation below stay as the record.

- **Question.** `SetAvailability` is a Supply command. No Wave 3 screen sets it. Where is it set?
- **Blocks.** FIX-TECH-004, FIX-CON-008, candidate generation.
- **Options.** (A) The technician sets their own in FIX-TECH-004. (B) The contractor administrator sets it for their technicians (an amendment to FIX-CON-008, which is read-only today). (C) Both.
- **Recommendation.** A, as the Wave 3 outline proposed.
- **Placeholder until decided (fails closed).** With no availability set nobody is available and the request goes to manual dispatch.

### OD-W4-12 Bookable trades and urgency in the pilot (founder)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). "Emergencies" is read as an emergency during a job. Only standard urgency is booked, as before (C-15).

**Decided 2026-11-10 (lead-adopted under the owner's standing auto-adopt rule, round 12; the founder may overrule): option A.** Bookable trades are those Diagnosis supports and for which licensed technicians exist; standard urgency only. The options and recommendation below stay as the record.

- **Question.** Which trades and problem types can be booked, and are same-day or emergency requests bookable? OD-W2-03 decides what Diagnosis covers; booking may be narrower. Safety escalations show emergency instructions and never reach booking.
- **Blocks.** FIX-HO-008, FIX-FUL-002.
- **Options.** (A) Book exactly the trades Diagnosis supports and licensed technicians exist for, standard (non-emergency) only. (B) Narrower. (C) Allow same-day or urgent with a faster fallback.
- **Recommendation.** A, with urgent handling decided after the pilot has data.
- **Placeholder until decided (fails closed).** Anything outside the supported list is refused.
- **The list it reads (founder round 20, 2026-11-24).** OD-W2-03's pilot trades are decided: HVAC, plumbing and electrical, the real pilot list. Supply holds them as data created by staff (FIX-SUP-006, codes `HVAC`, `PLUMBING`, `ELECTRICAL`); the scheduling version's `bookableTradeCodes` names those of them that are bookable in a region.

### OD-W4-13 Catalog corrections W4-C1 to W4-C4 and the Fulfillment specification amendments (owner (catalog change; precedent W3-C2 to W3-C5))

**Decided 2026-11-10 (founder, round 11): option A, approve as proposed.** Wave 4 formally opens. The corrections and amendments are applied (section 4). The options and recommendation below stay as the record.

- **Question.** Approve the outline's section 8 corrections and section 9 amendments, including recording the OD-W4-01 path as the exit evidence.
- **Blocks.** Opening Wave 4.
- **Options.** (A) Approve as proposed. (B) Amend. (C) Reject and keep the catalog as it is.
- **Recommendation.** A. The corrections only repair dependency columns and record specification gaps; none changes scope.
- **Placeholder until decided (fails closed).** Catalog stays as it is; drafts carry the real dependencies regardless.

### OD-W4-14 Maximum age of an eligibility finding at booking or offer time (founder; raised by the FIX-FUL-002 plan)

**Decided 2026-11-10 (founder, round 12): 5 minutes.** The maximum age is a versioned policy value, not a constant. The Supply-side `evaluatedAt` is stamped at compute time by the composition-root adapter, so a finding cannot claim to be fresher than it is.

- **Question.** How old may an eligibility finding be when an offer is created before it must be recomputed?
- **Blocks.** FIX-FUL-002 (offer creation).
- **Placeholder until decided (fails closed).** A finding with no stated age is refused and recomputed.

### OD-W4-15 Whether an assigned technician may see the homeowner's captured media, and under which consent (founder with counsel; raised by the FIX-TECH-006 plan)

**Decided 2026-11-16 (founder, round 17): option A.** A new, separate consent asked at booking ("share my photos and recordings with the technician assigned to my request"), declinable without losing the booking; the technician sees media only while the assignment is live. Counsel confirms the wording before the flip. At the flip: the release condition checks the consent, the technician CSP gains the signed-link origin in `img-src`/`media-src`, and a real-device pass runs. Until the wording and the flip, the fail-closed placeholder stands (`media.state = "NOT_RELEASED"`).

- **Question.** The homeowner's photos, video and audio were captured under the `media_capture` and `audio_narration` consents, written for capture and analysis (FIX-DIAG-004). Does either consent, or a new one, cover showing that media to the technician assigned to the request, and for how long? FD-14 covers one-year retention of raw media, not onward viewing.
- **Blocks.** Switching on media in the technician brief (FIX-TECH-006 Part A builds and tests the short-lived link path; Part B shows what the server releases). Nothing else.
- **Options.** (A) A new, separate consent asked at booking ("share my photos and recordings with the technician assigned to my request") that the homeowner may decline without losing the booking; the technician then sees media only while the assignment is live. (B) Treat the existing capture consents as covering the assigned technician, with counsel-approved wording at capture. (C) Never show raw media to a technician: the brief carries the governed words only.
- **Recommendation.** A: it asks for what is actually shared, at the moment it is shared, and a refusal costs the homeowner nothing. Counsel confirms the wording.
- **Placeholder until decided (fails closed).** The brief returns `media.state = "NOT_RELEASED"` and no link is ever minted (`technicianMediaReleased` is off). Flipping it is the decision's consequence, together with a consent check in the release condition; it is not a redesign. Revisit at release time: the stop check and a future media read run in separate transactions, so a response of `state: READY` with `media: NOT_RELEASED` is a possible transient pairing (a stop committing between the two reads); the media read rechecks the stop and fails closed, so nothing leaks.

### OD-W4-16 Which property facts an assigned technician may see (founder (privacy); raised by the FIX-TECH-006 plan)

**Decided 2026-11-16 (founder, round 17): option A.** A governed allowlist keyed as (subject, attribute) pairs, starting from today's minimal set; the founder names each added attribute; never provenance, actors or dispute detail. The allowlist stays empty until the founder names attributes, so today's fail-closed behaviour is unchanged; the DISPUTED-fact handling is decided with the first added attribute.

- **Question.** The requirement says the brief shows "the property context they are allowed to see". Which attributes of the Digital Twin are that context (for example equipment category, model, serial, age, last service, system type)? Which are never shown (for example anything about the household or the person)?
- **Blocks.** Any fact, beyond the equipment's category, model and serial and the system categories, appearing in the technician brief.
- **Options.** (A) A short allowlist of equipment and system facts a technician needs to arrive prepared, set as governed configuration, reviewed with OD-W4-09. The allowlist is keyed as (subject, attribute) PAIRS (for example `equipment` + `serial`), never by attribute name alone, so a name that exists on both a property and an equipment subject cannot expose both by accident. (B) The whole current twin without provenance. (C) Equipment identity only, no further facts.
- **Recommendation.** A, starting from C and adding attributes the founder names; never provenance, actors or dispute detail.
- **Placeholder until decided (fails closed).** The allowlist is empty: the brief shows the case's equipment (category, model, serial), the categories of the property's systems and the area, and no other fact. Adding an attribute is a configuration value (`technicianFactAllowlist`), not a redesign. When the allowlist is filled, also decide how a `DISPUTED` fact is treated: today `isCurrentStatus` lets a `DISPUTED` fact through with its `status` field (moot while the allowlist is empty; the register's own rule is never to show dispute detail).

### OD-W4-17 The blocks a homeowner picks when booking (founder; raised by the exit-readiness plan, D-4)

**Decided 2026-11-24 (founder, round 20): the shape is a morning and an afternoon block per day; the starting values are 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday (the option's example, accepted unchanged).** The technician then places the exact 120-minute arrival window inside the chosen block (OD-W4-04). The values are policy data in the versioned `fulfillment.scheduling` policy, scoped so they can differ per region, never a code constant. The lead confirms the exact hours and days with the owner before real homeowners book. **Confirmed by the owner on 2026-11-24 ("hours ok"): 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday, for the whole pilot area.** The blocks are in the local time of the property's service region; the zone is held on the market (`home.markets.time_zone`), and how the booking offer reads it is settled in the FIX-FUL-006 plan.

- **Question.** The booking screen offers only times the server lists. OD-W4-04 decided the lead (1 to 14 days) and the arrival window (120 minutes) but not which blocks of a day are offered or between which hours.
- **Blocks.** FIX-FUL-006 (the booking offer's windows) on Staging; not its build.
- **Options.** (A) A morning and an afternoon block per day, hours named by the founder (for example 8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday). (B) Whole days. (C) 2-hour slots.
- **Recommendation.** A.
- **Placeholder until decided (fails closed).** With no active `fulfillment.booking-blocks` version (FIX-FUL-006: a policy of its own, as round 20 allows, "policy or configuration values ... so they can differ per region"), no booking offer is made and every booking is refused.
- **Where the values live (FIX-FUL-006, 2026-11-24).** `fulfillment.scheduling` is frozen from its first merge (ADR-0010 PE-17), so the blocks are a policy of their own, `fulfillment.booking-blocks` (the two blocks' hours in minutes after local midnight and the weekdays offered), versioned and scoped by geography like every policy. With no active version no offer is made and every booking is refused. The zone is the property's region's market zone, read through Fulfillment's `RegionTimeZonePort`. The starting values are entered as a labelled fixture version on Staging (`docs/runbooks/dispatch-staging-run.md` phase 2).

### OD-FUL-006-01 A booking block whose boundary falls in a daylight-saving hour (lead item; raised by the FIX-FUL-006 plan)

**Not blocking; fails closed.** A block boundary in a wall-clock hour that is skipped (spring forward) or repeated (fall back) on a date names no single instant. Such a block is neither offered nor accepted on that date. The starting values (8 am, 12 pm, 5 pm) never meet it; only a version with boundaries between 1 am and 3 am could. No decision is needed unless such hours are ever proposed.

### OD-FUL-007-01 How a homeowner is offered a replacement time (lead item, product mechanic; founder only if option B; raised by the FIX-FUL-007 plan)

**Open (fails closed).**

- **Question.** The homeowner's reschedule command takes an exact arrival window the homeowner proposes (FIX-FUL-002), and the homeowner's screen offers only the windows the server lists (FIX-HO-009 H-3). Round 20 (OD-W4-17) decided that a homeowner picks morning or afternoon blocks and the technician places the 120-minute arrival window. Which times may the server offer a homeowner who wants to move a visit?
- **Blocks.** The homeowner's reschedule on the tracking screen (it is never offered); not the exit journey (book, match, schedule, en route, arrived), and not cancelling.
- **Options.** (A) The homeowner's reschedule becomes a request for new blocks (the OD-W4-17 shape, offered from the active scheduling version), and the technician places the new arrival window: a command change, owned by FIX-FUL-006 or FIX-FUL-008. (B) The server offers exact arrival windows derived from the technician's declared availability on a grain the founder names (a value). (C) No homeowner reschedule: the homeowner cancels and books again.
- **Recommendation.** A (one model for booking and rebooking, no new value). Round 20's blocks decision covers booking only; option A needs a command change, owned by FIX-FUL-006 or a later row.
- **FIX-FUL-006 (2026-11-24):** not built there. Option A needs a homeowner command that replaces the request's windows with blocks the booking offer lists and returns the visit to the technician for placement (an appointment transition, a count, an event), on the appointment state machine FIX-FUL-008 is changing; handed off (FIX-FUL-006 plan H-2). The booking offer's computation is reusable for the replacement blocks.
- **Placeholder until decided (fails closed).** `allowed_actions.reschedule.windows` on the homeowner's appointment is always empty, so the screen shows no reschedule; the command is unchanged and the technician's reschedule is offered as the server allows.
### OD-FUL-008-01 A staff takeover while the technician is on the way or has arrived (founder, with OD-W4-10; raised by the FIX-FUL-008 plan, D-5; restated by its review, M2)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Nobody and no work order may be left stranded, so "keep refusing" (option A) cannot be the last word. The direction chooses no option; engineering proposes B, a person first records how the visit ended. The placeholder below stands until that is built. Conflict C-4 of the record.

**Open (fails closed). A founder item:** the refusal narrows round 17's "from `ASSIGNED`/`SCHEDULED`", and the answer depends on OD-W4-10 (no-show and cancellation).

**Engineering reading of 2026-12-28 (G-FUL-002-1 step 1; recommended option taken under the part-owner's standing instruction; the owner may overrule it).** Statement 4 of the direction asks for a path, and step 1 builds the smallest one. The takeover keeps refusing a visit under way. A second staff command, `endVisitUnderWay`, ends such a visit while the work has not started, and gives the request back to a person; it also closes a job whose "stop" staff already confirmed. It uses the reasons of round 34 item 4 only, records no no-show, and charges nothing. **Still open here:** how a visit ends after the work started, and everything OD-W4-10 asks about no-shows and costs.

**Engineering reading of 2026-12-28 (G-FUL-002-1 step 3; recommended option taken under the part-owner's standing instruction; the owner may overrule it).** The same command also ends a visit after the work started, once the person confirms that they know it. **The hold on the homeowner's card is then kept**: it is not freed and not charged, and a case asks a person to look at the job and its payment (statement 3 of the direction). The bank lets the hold lapse after about 7 days; Fixora has no rule for that moment (G-COM-006-1). **Still open for the owners:** whether such a hold is ever released automatically; how authorized work that stopped unfinished is paid; and the no-shows and costs of OD-W4-10.

- **Question.** Round 17 decided the staff takeover from `ASSIGNED` or `SCHEDULED`. A `SCHEDULED` request can hold a visit that is already `EN_ROUTE` or `ARRIVED`, and the appointment machine has no cancel move from those states (FIX-FUL-003 D-5). What happens to a takeover then?
- **What happens today, plainly.** A technician suspended after marking en route leaves the request **stuck**: the technician cannot mark arrived (GAP-1), the takeover refuses `VISIT_UNDER_WAY`, no `markNoShow` command exists and the en-route visit has no cancel move. The request is listed for a person (`ListOpenDispatchExceptions`), but **no operation resolves it**.
- **Since G-FUL-002-1 (2026-12-26)** the homeowner's cancellation by API is refused in that state too. It was the one call that could end such a request; no screen offered it. Since 2026-12-28 staff end the visit with `endVisitUnderWay`, so the paragraph above describes the time before.
- **Blocks.** Resolving any request whose visit is under way when its technician must be replaced; nothing on the exit journey.
- **Options.** (A) Keep refusing until OD-W4-10 decides how a visit under way ends (a no-show command), then take over. (B) A person first records the visit's outcome (a no-show command, which does not exist yet), then takes over. (C) Allow the takeover and leave the visit to be closed by Wave 5.
- **Recommendation.** A, deciding the no-show command under OD-W4-10.
- **Placeholder until decided (fails closed).** `TakeOverServiceRequest` answers `409 FULFILLMENT_PRECONDITION_NOT_MET` (`VISIT_UNDER_WAY`) and writes nothing.

### OD-FUL-008-02 The staff takeover joins the 15-minute recent sign-in list (founder ratification; raised by the FIX-FUL-008 plan, D-4)

**Not blocking. The stricter rule applies until the founder says otherwise.** ADR-0014 decision 2 says the routes that need a sign-in within 15 minutes are the founder's list. The FIX-FUL-008 requirement (approved in round 20) says the takeover "needs a dispatch staff permission and a recent sign-in", so `takeOverServiceRequest` is declared a power action (the FIX-RISK-012 and FIX-SUP-006 precedent: the requirement declares, the founder sees the list grown).

- **Question.** Keep the takeover on the 15-minute list?
- **Options.** (A) Keep it (it ends a technician's assignment and cancels a homeowner's visit). (B) Staff rules only (two factors, an 8-hour session), like `assignTechnician`.
- **Recommendation.** A.
- **Placeholder until decided (fails closed).** The takeover refuses a sign-in older than 15 minutes (`AUTH_RECENT_SIGN_IN_REQUIRED`).

### OD-FUL-008-03 A deactivated assignee's request never reaches a person (lead item; raised by the FIX-FUL-008 review, M1)

**Open (gap recorded; nothing invented).** `deactivateTechnician` moves a technician `ACTIVE|SUSPENDED -> INACTIVE` and publishes no event; the canonical event catalog names no technician-deactivated event. Fulfillment flags an assigned request only from the suspension and eligibility-block consumers. A deactivated assignee is refused on every visit route (it is no longer a working row), but the request is **not** listed in `ListOpenDispatchExceptions`, so round 17's "the frozen visit surfaces to a person" does not hold for deactivation.

- **Question.** Add the event in a follow-up requirement?
- **Options.** (A) A follow-up requirement adds `TECHNICIAN_DEACTIVATED` to the catalog, publishes it from Supply through the outbox and consumes it in Fulfillment exactly as the suspension is consumed (idempotent, its own exception reason). (B) Fulfillment's exception list reads Supply's status at query time (a cross-domain read on a polled list).
- **Recommendation.** A (lead item; a catalog addition is a specification amendment, not a founder value).
- **Placeholder until decided.** Staff learn of a deactivated assignee out of band; the takeover then resolves the request as for a suspension.
- **Built 2026-12-28 (G-FUL-002-1 step 1; engineering, under the part-owner's standing instruction).** The visibility half of option B: a list of its own, `listVisitsForStaff`, reads Supply's status when staff open it, so a deactivated technician's live job is shown with the step to take. `ListOpenDispatchExceptions` is unchanged. Option A, the event, stays open: nothing alerts anybody by itself.

### OD-FUL-RET-01 (founder with counsel) Retention of Fulfillment records (requests, availability windows, offers, candidates, decisions, assignments, dispatch attempts, appointments and reschedules, ETA records and technician operational positions): how long each is kept and what an account deletion does to them

**Open (fails closed). Registered 2026-11-29 by session A's ruling, raised by G-FUL-DEL-1:** eleven Fulfillment tables shipped since Wave 4 with no retention class (migrations 0041, 0042 and 0047); only the idempotency keys had one (`fulfillment-aggregate-operation`, FD-14 statement 8).

- **Question.** How long is each Fulfillment record kept (the service request, the homeowner's availability windows, match candidates, job offers, fulfillment decisions, assignments, dispatch attempts, appointments and their reschedules, and the ETA records and technician positions once anything writes them), and what does an account deletion (ADR-0017) do to each?
- **Why it is open.** FD-14 names no period for these records. OD-W5-11 (founder round 17) keeps the Service Execution work-order records, which follow an assignment, under a deferred class until counsel names a period; the Fulfillment records they come from had no class at all.
- **Blocks.** Real customers, through G-FUL-DEL-1 (its erasure half) and FIX-PROD-005's erasure test; not the build.
- **Options.** No option carries a period; the periods are counsel's and the founder's. (A) Decide the Fulfillment periods in the same counsel package as OD-W5-11, so a request and its work order are treated alike. (B) Decide them separately, record by record.
- **Recommendation.** A (FD-14 follow-up F-4).
- **Placeholder until decided (fails closed).** Deferred class, never purged, reported held in a deletion run: each table is registered under a deferred retention class owned by `@fixora/domain-marketplace-fulfillment` and blocked by OD-FUL-RET-01; the ETA records and the technician positions are also blocked by OD-W4-06 and OD-W4-05 (option A for the alpha, founder round 31: nothing is written to them). Account erasure stays switched off for real people.
- **Added 2026-12-28 (engineering).** `fulfillment.fulfillment_decisions` can now hold, with a technician's id, the reason that they belong to the household of a job (`OWN_HOUSEHOLD`, `TECHNICIAN_OWN_HOUSEHOLD`). It is part of what stays after an account deletion until this row is decided. Its class is `CONFIDENTIAL` since the follow-up of the same day; that changes no right and no retention rule.
- **See also.** FD-14, OD-W5-11 (`docs/execution/wave-5/founder-decisions-needed.md`), OD-W4-05, OD-W4-06, G-FUL-DEL-1.

### OD-SUP-006-01 Three Supply staff mutations join the 15-minute recent sign-in list (founder ratification; raised by the FIX-SUP-006 plan, D-4)

**Not blocking. The stricter rule applies until the founder says otherwise.** ADR-0014 decision 2 says the routes that need a sign-in within 15 minutes are "the founder's list" (OD-HO-001-04 item 6: assigning roles, reinstating users, approving or activating policies, legal holds; round 8 added three; FIX-RISK-012 added the eligibility-block override). The exit-readiness plan approved in round 20 asks of FIX-SUP-006's staff commands a "recent second factor", and the lead asked that the post-review skill change be a power action. FIX-SUP-006 therefore declares `createTrade`, `createSkill` and `reviseTechnicianSkills` as power actions (the FIX-RISK-012 precedent: the requirement declares, the founder sees the list grown).

- **Question.** Keep these three on the 15-minute list?
- **Options.** (A) Keep all three (a skill revision changes who can be matched to a home; reference data is rare and shapes matching). (B) Keep only `reviseTechnicianSkills`; the two creates need the staff rules only (two factors, an 8-hour session), like `createContractor`. (C) Remove all three.
- **Recommendation.** A.
- **Placeholder until decided (fails closed).** All three refuse a sign-in older than 15 minutes (`AUTH_RECENT_SIGN_IN_REQUIRED`); the staff member signs in again.

### G-SUP-006-1 A mistyped trade or skill code cannot be corrected (lead item; raised by the FIX-SUP-006 review, m5)

**Not a founder decision; recorded so it is not forgotten.** Trades and skills have no update and no delete by design (a renamed trade is a new code, and matching, zones and skills point at the rows). A code typed wrong on Staging or Production therefore stays and is shown in the contractor's trade options. **Now:** the staff-script and run-sheet runbooks say to read `listTradesWithSkills` first, use `--dry-run`, and type `HVAC`, `PLUMBING`, `ELECTRICAL` (and the `_SERVICE` skills) exactly. **Remedy:** a retire flag (hidden from new choices, kept for history) with the Wave 8 trade screen, FIX-MGMT-003.

### G-FUL-002-2 Independence in manual dispatch (lead item, engineering)

**Not a founder decision.** Area: manual dispatch. Closed by the pull request that adds this entry, once it is merged: `AssignTechnician` and `ListTechniciansForRequest` apply the company part of the rule of G-FUL-002-1.

### G-FUL-002-3 Independence in staff dispatch, completed (lead item, engineering)

**Not a founder decision.** Area: manual dispatch and takeover. Closed by the pull request that adds this entry, once it is merged: `AssignTechnician` and `TakeOverServiceRequest` apply the whole rule of G-FUL-002-1, also for the people behind an approved manual action.

### G-FUL-002-4 Independence in staff dispatch, the reach of the rule (lead item, engineering)

**Open; not a founder decision.** Area: takeover. Not part of G-FUL-002-3. The detail is with the engineering lead.

### G-TECH-020-1 Technician times are shown in UTC only (lead item, contract; raised by the FIX-TECH-020 plan, D-11)

**Closed 2026-11-24 by FIX-TECH-020 (lead ruling after its review).** The job list items and the technician's own appointment read now state `time_zone` (the region's market zone, read from Home Intelligence through a declared Fulfillment port composed in the API), and the technician app shows those screens in that zone, named; the schedule list rows, the availability editor and the technician-side reschedule entry still read UTC with the label (FIX-TECH-004 H1 for those, owner: the Fulfillment contract owners). The original record follows. No technician-facing response (the job list, the appointment, the availability) carried a time zone; the market's IANA zone exists only on the homeowner's property geography and on `checkServiceability`, a homeowner permission keyed by today's ZIP mapping. The exit plan (section 6) assigned "local time beside UTC" to FIX-TECH-020 if small; it is not small, because it needs a server field. **Now:** every technician time is shown in UTC with the label and typed times are read as UTC (FIX-TECH-004 H1). **Remedy:** a `time_zone` on `TechnicianAssignmentListItem` and `TechnicianAppointmentResponse`, resolved from the request's market by Fulfillment through its declared port; the technician app's `lib/time.ts` is then the one place to change.

### G-TECH-020-2 The technician is not told the arrival-window length (lead item, contract; raised by the FIX-TECH-020 plan, D-6)

**Closed 2026-11-24 by FIX-TECH-020 (lead ruling after its review).** The job list items now state `arrival_window_minutes` (the applying version's value, asked as the schedule command asks; null when that version refuses the job); the visit-time form offers one start and computes the end from it. The original record follows. Not a founder decision (the length is decided: OD-W4-04, held as the scheduling version's `arrivalWindowMinutes`). No response a technician could read stated the length, so the visit-time form asks for both ends and the server refuses a wrong length (`FULFILLMENT_APPOINTMENT_WINDOW_INVALID`, reason `LENGTH`, shown as such). The client does not copy the value (it is a per-version policy value). **Remedy:** `arrival_window_minutes` on the job list item (from the active version, read as the visit allowance reads it), so the form offers a start and computes the end; owned by FIX-FUL-008 or the lead.

## 3. Ambiguities in the sources the founder may wish to clarify

- A-1: who cancels a service request and who publishes `SERVICE_REQUEST_CANCELLED` (consumed by Fulfillment, produced by no specification).
- A-2: how a `JobOffer` becomes `WITHDRAWN` and a request `UNFULFILLED` (states without a command).
- Whether the catalog's single FIX-FUL-002 should be split (W4-C4).
- Whether FIX-TECH-006 (diagnostic brief) belongs in Wave 4 or with Service Execution in Wave 5; the catalog says Wave 4 and the draft follows it.
- Whether the Phase F domains Engagement and Intelligence are expected to be exercised in Wave 4; the catalog has no Wave 4 row for them, so the plan treats them as not built.

## 4. Founder round 11 (2026-11-10)

Asked by the lead in one batch through the interview, answered by the founder the same day (the recommended options throughout):

- **Early start of lane A approved.** The Fulfillment lane (FIX-FUL-001, 003, 002, 004, 005) starts now, before FIX-VS-003 is DONE, because the last Wave 3 rows are blocked on counsel. Entry gate 1's early-start provision is exercised; the lane does not use FIX-VS-003.
- **OD-W4-13, option A: approved as proposed.** W4-C1 is applied: the 14 Wave 4 catalog rows carry their real dependencies (outline section 2) in `master-requirements-catalog.md` and `.yaml`. W4-C2 is recorded as dated amendment notes in the Marketplace Fulfillment specification (list queries, request cancellation, `ELIGIBILITY_BLOCK_CLEARED`) and the Technician App Specification (availability entry, OD-W4-11); the wording that closes each is written when FIX-FUL-002 and FIX-TECH-004 are planned. W4-C3 is adopted: the OD-W4-01 path is recorded as the "manual Operations fallback" exit evidence and FIX-OPSW-006 is not pulled forward. W4-C4 stays optional: FIX-FUL-002 is split only if its plan shows it too large. The 14 drafts move from DRAFT to READY for planning.
- **OD-W4-01, option A: an audited script for the alpha.** See the entry above.

Still open: OD-W4-02 to 12 (each fails closed; none blocks a build). Suggested next rounds are those of section 1: OD-W4-02, 03, 04, 11, 12 before FIX-FUL-002 is planned.

## 5. Founder round 12 (2026-11-10)

Asked by the lead in one question round before FIX-FUL-002 was planned for build; the founder took the recommended option throughout. Items marked "lead-adopted" follow the owner's standing auto-adopt rule and the founder may overrule them.

- **OD-W4-02, option A.** One technician at a time, serially; offer expiry 2 hours; 3 candidates tried, then manual dispatch. The numbers live in a versioned policy (ADR-0010), never in constants.
- **OD-W4-03, option A.** Soonest-availability-first ordering, ties by least-recently-offered rotation; ordering never overrides a block.
- **OD-W4-04, option A.** Homeowner availability windows; the appointment is a 2-hour arrival window; booking 1 to 14 days ahead (lead interpretation: window start at least 24 hours and at most 14 x 24 hours after submission); two reschedules per side, then a person; no overlapping appointments per technician.
- **OD-W4-11, option A (lead-adopted).** The technician sets their own availability in FIX-TECH-004.
- **OD-W4-12, option A (lead-adopted).** Bookable trades are those Diagnosis supports and for which licensed technicians exist; standard urgency only.
- **OD-W4-14 (new, raised by the FIX-FUL-002 plan): decided 5 minutes** as the maximum age of an eligibility finding, a versioned policy value; the Supply-side `evaluatedAt` is stamped at compute time by the composition-root adapter.

Still open: OD-W4-05 to 10 (each fails closed; none blocks a build).

## 6. Founder round 20 (2026-11-24)

Asked by the lead in one round on `docs/execution/wave-4/exit-readiness-plan.md`, after the owner chose earlier the same day to close Wave 4 through the real screens (Option A). The owner took the recommended option throughout. Record: `docs/01-business/founder-decisions/founder-round-20.md`.

- **D-1, approved.** Eight Wave 4 rows added (catalog 233 to 241, Wave 4 from 14 to 22): FIX-DIAG-009, FIX-DIAG-010, FIX-SUP-006, FIX-FUL-006, FIX-FUL-007, FIX-TECH-020, FIX-FUL-008, FIX-FUL-009; and FIX-VS-004 Part 2a, the local two-browser journey with no mocked server, before the Staging run.
- **D-2a, the pilot trades: HVAC, plumbing and electrical** (decides OD-W2-03's trade list; recorded in `docs/execution/wave-2/founder-decisions-needed.md`). The real pilot list, for Staging and later Production. Per-trade licence, credential and insurance requirements stay with counsel (OD-W3-02, OD-W3-03 unchanged).
- **D-3, diagnosis processing on Staging without AI.** Videos are checked and prepared, a staff reviewer writes every result, the AI provider stays off, Production unchanged; the owner seals the storage keys on `fixora-ai-worker` at the lead's cue. The owner's cue for FIX-DIAG-009's Staging activation, given effect when it merges.
- **D-4, OD-W4-17 decided** (entry above).
- **D-10.** "Two simultaneous accepts" on Staging is one technician pressing twice; the two-technician race is proven by the existing tests. A known limit of the run.
- **Lead-adopted** under the owner's standing delegation of 2026-11-03 (not founder decisions; the founder may overrule): D-2b (the reviewer names the bookable trade with the result), D-5 (staff maintain trades and skills through the audited script now, a screen in Wave 8; an active technician's skill changes only through an independent staff member with a recorded reason; the technician manages their own availability), D-6 (GAP-1 and GAP-2 built now as FIX-FUL-008, exposing why an assignment ended for Service Execution's rule N), D-7 (automatic matching wired for the exit as FIX-FUL-009), D-9 (no per-result booking limit; the homeowner sees existing requests), D-12 (no mocked server on exit-journey browser specs, with a small source scan in Part 2a; the provisional-read register stays a proposal).
- **No question needed.** D-8: the technician sets the visit time (OD-W4-04 A).
- **To counsel.** D-11, OD-W4-09 (what a technician sees of the customer), with the next package; not an exit blocker.

Still open: OD-W4-05 to 08 and OD-W4-10 (other than round 17's parts), each failing closed; OD-W4-09 with counsel.

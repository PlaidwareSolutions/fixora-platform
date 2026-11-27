# FIXORA
# Founder Decisions Needed for Wave 5

**Status:** Decided. Founder round 17 (2026-11-16) decided OD-W5-01 to OD-W5-16, every one on the recommended option (`docs/01-business/founder-decisions/founder-round-17.md`); the wave is open. The options and recommendations stay below as the record. Every value still marked the founder's (windows, periods, lists, thresholds) remains undecided and its fail-closed placeholder stands until the founder names it.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number is the founder's; each decision has options, a recommendation and a fail-closed placeholder.

## 1. What the founder must decide to open Wave 5 (needs-owner summary)

**Blocked opening Wave 5 (two decisions):**

1. **Approve the sequence and outline** (`execution-sequence.md`, `outline.md`): 23 rows, the order, the lanes, the entry gates. Governance: execution sequences need the founder.
2. **OD-W5-01**, the catalog corrections W5-C1 to W5-C8 and the specification amendments (owner).

**Blocks a later step, not the start:**

3. **OD-W5-03**, what needs technician confirmation and customer approval, and **OD-W5-08**, the completion evidence conditions: needed before FIX-SVC-002 is planned for build, because the commands validate against them.
4. **OD-W5-02**, the interim fallback for service exceptions: needed before FIX-SVC-005 (sequence 05) and for FIX-VS-005 and FIX-VS-006's forced-failure evidence.
5. **OD-SVC-003-01**, cancelling a work order outside the rejected-scope path: **decided 2026-11-24, option N** (no general cancel; a superseded work order is closed only after Fulfillment has ended its assignment through the GAP-2 takeover, and only before `IN_PROGRESS`). Built by FIX-SVC-002.
6. **OD-SVC-002-01** (how many evidence files a work order may hold), **OD-SVC-002-02** (the closed list of service outcome codes) and **OD-SVC-002-03** (whether staff may record the outcome and close a work order on the homeowner's behalf), raised by the FIX-SVC-002 plan: block no build; each fails closed (section 2).
7. **OD-SVC-004-01** (whether a work order cancelled after a rejected scope change is announced by a new catalog event that ends its Fulfillment assignment), raised by the FIX-SVC-004 plan: blocks no build; fails closed (section 2).
8. **OD-SVC-005-01** (whether the creator of a service request who is also the work order's assigned technician may decide its scope change), raised by the FIX-SVC-005 plan: blocks no build; fails closed (refused, section 2).
9. **OD-HO-011-01** (whether household members may read the technician-written scope words; FIX-SVC-002 H-7), raised by the FIX-HO-011 plan: nothing in code gates members; release-gated by process (the FIX-HO-011 pull request does not merge until the owner answers, section 2).

**Everything else (OD-W5-04 to 07 and 09 to 16) blocks no build.** Each has a fail-closed placeholder; the value is needed before the behaviour is switched on for real people, and nothing is switched on until the founder answers. Suggested rounds: (i) OD-W5-01 and the sequence; (ii) OD-W5-02, 03, 05, 06, 08 before FIX-SVC-002 is planned (product mechanics, auto-adoptable under the owner's standing rule where the recommendation is clear); (iii) OD-W5-04, 07, 09 to 11, 14 before the invited beta, with counsel for 04, 09, 11 and 14.

Carried from earlier waves and relevant here (references only, section 3): the suspended-but-assigned rule (OD-W4-10, FIX-VS-004 GAP-1 and GAP-2), OD-W4-05 and 06 (location and ETA), OD-W4-07 (offer notification), OD-W4-08 (booking terms), OD-W4-09 (address exposure and the after-completion period), OD-W4-15 and 16 (brief media and facts), hand-off H-7 (the arrived card), the assignment-end hand-off, the `PAYMENT_PENDING` manual confirmation, FD-14 follow-up F-4 (retention of work-order evidence and device data), OD-W2-06 (no estimate figures), FD-09 (suspension thresholds) and FD-11 and FD-12 (Commerce).

## 2. Register

### OD-W5-01 Catalog corrections W5-C1 to W5-C8 and the specification amendments (owner (catalog change; precedent OD-W4-13, W3-C2 to W3-C5))

**Decided 2026-11-16 (founder, round 17): option A. Corrections W5-C1 to W5-C5 applied to the catalog the same day; W5-C6 recorded (the payment-adjustment half is Wave 6 evidence, FIX-VS-007); the specification amendments land as dated notes with wording closed at planning (W5-C7); the FIX-SVC-002 split (W5-C8) stays optional for its plan.**

- **Question.** May the 23 Wave 5 catalog rows carry the real dependencies of outline section 2, may the exit-gate payment half be evidenced in Wave 6 (W5-C6), and may the Service Execution and Fulfillment specifications be amended at planning (outline section 9)?
- **Blocks.** Opening the wave (entry gate 3).
- **Options.** (A) Approve W5-C1 to W5-C8 as proposed; the amendments are recorded as dated notes with wording closed at planning. (B) Approve the dependency corrections (W5-C1 to W5-C5) only and decide W5-C6 to W5-C8 with OD-W5-04. (C) Keep the catalog as it is and treat the outline as advisory.
- **Recommendation.** A, as OD-W4-13 settled the same shape. W5-C8 (a split of FIX-SVC-002) stays optional: split only if the plan shows it too large.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; no specification is amended.

### OD-W5-02 Interim fallback for service exceptions before the Operations app exists (founder (sequence; precedent OD-W2-05, OD-W3-11, OD-W4-01))

**Decided 2026-11-16 (founder, round 17): option A for the internal alpha, option B before invited users. The audited script or API client, run by a named engineer, calls only the Service Execution commands; a minimal Operations action surface is pulled forward before any invited homeowner has real work performed. The turnaround target stays the founder's.**

- **Question.** Specification sections 17 and 20 say a person resolves disputes, conflicts and automation failures and an `OpsCase` is linked, but the Operations domain is Wave 8. What does a person use to resolve a work order that automation cannot move: a scope change nobody answers, a stale approval conflict, completion refused for evidence, a suspended technician mid-job?
- **Blocks.** FIX-SVC-005 (the fallback test), FIX-VS-005 and FIX-VS-006 (the forced-failure run), and any real work order.
- **Options.** (A) An audited script or API client run by a named engineer that calls the Service Execution commands and nothing else, as OD-W4-01 option A did for dispatch. (B) Pull a minimal Operations action surface forward (a catalog and sequence change; moves a Wave 8 row, needs staff MFA and the Operations shell that exists since Wave 2). (C) Delay real work orders until Wave 8.
- **Recommendation.** A for the internal alpha; B before any invited homeowner has real work performed. Under A the script goes through the same commands and invariants, never the tables (specification section 20). The turnaround target for resolving an exception is the founder's number and is not proposed here.
- **Placeholder until decided (fails closed).** A work order that fails automation waits in its current state with a recorded reason; nobody force-closes or force-advances it.
- **Note 2026-11-25 (FIX-SVC-005; what option A has and what option B must carry).** Option A is built and proved over HTTP (`apps/api/src/service-matrix.integration.test.ts`, "the OD-W5-02 fallback"): the named engineer runs only the Service Execution commands through the staff routes, and finds every work order whose scope change is pending through the one staff list added for OD-W5-06 option A (`GET /api/v1/manage/pending-scope-changes`: keyset pages, each row marked decidable today or frozen; no time limit or reminder). Not built, because it belongs to the Operations surface of option B (due before any invited homeowner has real work performed) and no decision assigns it to Wave 5: a staff read of the consumers' needs-person records (the audit rows `work-order.creation-needs-person` and `work-order.visit-not-reached`) and of the exhausted consumer deliveries (`platform.job_failures`); a staff list of work orders frozen because their assignment ended or their technician is not `ACTIVE`; a list of completions refused for unconfigured conditions (a refusal writes nothing today, so only the technician sees it). Also missing until option B: any record of a completion refused because no completion policy version is active (`POLICY_UNRESOLVED` leaves no decision and no audit row; a policy deny is recorded by Trust & Risk), and anything that prompts a person to look at all: nothing notifies the named engineer of a new pending change, frozen work order or needs-person record, so the engineer polls the list and the records (since G-TECH-009-1 also `GET /api/v1/manage/unconfirmed-rejection-paths`, the recorded rejection paths awaiting confirmation; steps in `docs/runbooks/staff-script.md`, "Rejection paths awaiting a person"; a work order frozen in `CUSTOMER_REJECTED` with no recorded path is on neither list and belongs to the frozen-work-order list above). Until option B exists these are read by the named engineer from the records directly, never edited (specification section 20).

### OD-W5-03 What needs technician confirmation and customer approval (founder (policy; with counsel for wording))

**Decided 2026-11-16 (founder, round 17): option A. Every change to a confirmed scope requires the homeowner's approval; technician confirmation is always required before work; nothing is auto-approved. Counsel confirms wording at release.**

- **Question.** The roadmap invariant says technician confirmation remains required "according to approved policy" and invariant 3 says extra work "requiring approval" needs customer approval. Which changes to a confirmed scope require approval, and is there any case where technician confirmation alone is enough? "Autonomous scope approval" is deliberately deferred (Technician App Specification section 23).
- **Blocks.** FIX-SVC-002 (validation), FIX-SVC-003, FIX-TECH-008, FIX-TECH-009, FIX-HO-012.
- **Options.** (A) Every change to a confirmed scope requires the homeowner's approval; technician confirmation is always required before work. (B) A founder-named rule distinguishes changes that need approval from those that do not (any threshold is the founder's; none is proposed here). (C) Defer: nothing proceeds without a person.
- **Recommendation.** A for the pilot; it needs no threshold and matches invariant 3 as written. B only with data and counsel. The policy kind and shape are named at planning (ADR-0010); its values are the founder's.
- **Placeholder until decided (fails closed).** No active policy means technician confirmation is required, every scope change requires approval, and nothing is auto-approved.

### OD-W5-04 Scope, price and payment adjustments before Commerce (founder with counsel; links W5-C6)

**Decided 2026-11-16 (founder, round 17): option A. No amount, price or payment field exists in Wave 5; a scope version records the work authorized and the approval event is the fact Commerce consumes in Wave 6. Release to real homeowners stays gated on counsel-approved wording.**

**Amended in part 2026-11-23 (founder, round 18, OD-W6-04 option A).** The no-figures rule is lifted only for technician-confirmed prices: the technician enters the price in the confirmed job scope and the homeowner approves that exact price, built in Wave 6 by FIX-SVC-006 (`docs/01-business/founder-decisions/founder-round-18.md`). It is never lifted for the AI estimate (OD-W2-06 stands). Wave 5's own rows still carry no amount.

- **Question.** The Phase G exit gate says scope changes are "tied to payment adjustments", but Commerce is Wave 6, Wave 2 decided the homeowner sees no estimate figures (OD-W2-06), and booking commits the homeowner to nothing (OD-W4-08). Does a scope version or scope change carry any amount in Wave 5, and what does the homeowner agree to when approving?
- **Blocks.** FIX-SVC-001 (columns), FIX-SVC-002, FIX-HO-011, FIX-HO-012, FIX-VS-006's exit evidence.
- **Options.** (A) No amount, price or payment field: a scope version records the work authorized; the approval event is the fact Commerce consumes in Wave 6, and the payment-adjustment half is evidenced by FIX-VS-007. (B) A founder-entered amount on a scope change, shown to the homeowner: needs Commerce rules, terms and counsel wording, so it cannot be offered in Wave 5. (C) Do not release scope-change approval to real homeowners until Wave 6.
- **Recommendation.** A for the internal alpha; release to real homeowners is gated on counsel-approved wording (the Wave 2 safety-text pattern). No figure is proposed.
- **Placeholder until decided (fails closed).** No price or payment column or text exists; approval wording is server data shown "not for release" until approved.

### OD-W5-05 Who may approve a scope change, and how strongly (founder (privacy and money-adjacent identity))

**Decided 2026-11-16 (founder, round 17): option A. Only the homeowner who created the service request may approve or reject, with a recent sign-in under ADR-0014's defaults; every other actor receives the non-participant refusal.**

- **Question.** Households have an owner and members. Who may approve or reject a scope change and sign off? What sign-in strength is required (ADR-0014 recent sign-in; the window is the ADR's, not proposed here)? May a member approve on the owner's behalf?
- **Blocks.** FIX-SVC-002, FIX-SVC-005, FIX-HO-012.
- **Options.** (A) Only the homeowner who created the service request, with recent sign-in. (B) Any household owner. (C) Any household member.
- **Recommendation.** A for the pilot; it is the narrowest and needs no household rule. Approval and sign-off "require strong actor identity, versioning and audit" (specification section 18).
- **Placeholder until decided (fails closed).** Only the request's creator may approve, with recent sign-in under ADR-0014's defaults; every other actor is refused with the same answer as a non-participant.

### OD-W5-06 Approval timing, rejection outcome, cancellation and concurrent changes (founder with counsel for cancellation)

**Decided 2026-11-16 (founder, round 17): option A. No expiry and no automatic outcome: a pending change stays pending and surfaces to a person; the outcome after rejection is recorded by the technician and confirmed by a person; one pending change per work order. Revisited with pilot data.**

- **Question.** How long may a scope change wait for an answer, when does the `StaleScopeChangeReminder` fire and to whom, and what ends an unanswered change? After rejection does work resume on the last approved scope or is the work order cancelled (specification section 5 allows both)? Who may cancel a work order and until when? May a second scope change be requested while one is pending? Fees and penalties are Commerce (Wave 6) and FD-09.
- **Blocks.** FIX-SVC-002, FIX-SVC-003, FIX-SVC-004 (the reminder job), FIX-TECH-009, FIX-HO-012.
- **Options.** (A) No expiry and no automatic outcome: a pending change stays pending, surfaces to a person, and the choice after rejection is recorded by the technician and confirmed by a person. (B) A founder-set validity window and reminder schedule with an automatic fall-back (numbers are the founder's; none proposed). (C) Rejection always cancels.
- **Recommendation.** A for the alpha; B once there is pilot data. One pending change per work order at a time under every option.
- **Placeholder until decided (fails closed).** No expiry and no reminder is assumed; the changed work remains unauthorized; a second request while one is pending is refused; no automatic cancel or resume; no fee or consequence is applied and reasons are recorded.

### OD-W5-07 How the homeowner learns a scope change or completion needs them before Engagement exists (founder (sequence; possible spend; precedent OD-W4-07))

**Decided 2026-11-16 (founder, round 17): option A with B as the human backstop. In-app only, with a person at Fixora contacting the homeowner when needed, as OD-W4-07 decided for offers.**

- **Question.** Engagement (email, SMS, push) is Wave 7. Until then how does a homeowner learn a technician has requested a scope change, or that work is complete and awaits sign-off, and how does the technician learn the decision?
- **Blocks.** FIX-HO-012 and the real-world usefulness of every approval.
- **Options.** (A) In-app only: the open app polls or streams (FIX-API-006). (B) A person at Fixora contacts the homeowner (manual backstop). (C) Pull a minimal SMS or push slice forward: a provider, a spend and a catalog change.
- **Recommendation.** A with B as the human backstop for the alpha, as OD-W4-07. C is a founder and owner decision with spend and consent implications and is not recommended before Wave 7 without a pilot reason.
- **Placeholder until decided (fails closed).** In-app only.

### OD-W5-08 Completion evidence and checklist conditions (founder; engineering proposes the shape)

**Decided 2026-11-16 (founder, round 17): option B at pilot scale. One founder-approved list for all bookable trades, held as versioned governed configuration (ADR-0010), never constants; per-trade lists (option A) when trades diverge. A waiver is a recorded manual action by a person, never the technician. The list's content arrives through the governed configuration before completion is switched on.**

- **Question.** Invariant 5 says completion requires "configured evidence/checklist conditions". What is required per trade or service type: how many before and after items, which kinds (photo, video, note), which checklist items, parts recorded or an explicit "none"? Who may waive a condition?
- **Blocks.** FIX-SVC-002, FIX-SVC-005, FIX-TECH-010, FIX-TECH-012.
- **Options.** (A) A short founder-approved list per bookable trade, held as versioned governed configuration (ADR-0010), never constants. (B) One list for all trades. (C) The person running the fallback decides each case.
- **Recommendation.** B at pilot scale, A when trades diverge. Any waiver is a recorded manual action by a person, never the technician.
- **Placeholder until decided (fails closed).** With no configuration, `CompleteWork` is refused with a stable code and the work order reaches a person; completion is never allowed by default.

### OD-W5-09 Customer sign-off, review window and closure before the Wave 7 screen (founder with counsel; sequence)

**Decided 2026-11-16 (founder, round 17): option C with A's server side. Technician completion is the alpha's end state and the work order stays COMPLETED; sign-off, outcome and closure are built and tested server-side only, and a person may record sign-off solely at the homeowner's explicit instruction through an audited path. No review window or auto-close is set; the reminder job does not run.**

- **Question.** `RecordCustomerSignoff`, `RecordServiceOutcome` and `CloseWorkOrder` are Wave 5 commands but the homeowner completion screen (FIX-HO-014) is Wave 7 and payment status is Wave 6. Who records sign-off in the meantime? What is the review window after completion ("policy-driven", business plan section 8.10), what closes a work order that nobody signs off, and who records the service outcome?
- **Blocks.** FIX-SVC-002, FIX-SVC-004 (the `CustomerSignoffReminder` job), FIX-VS-005's end state.
- **Options.** (A) Sign-off is built server-side only in Wave 5; the work order stays `COMPLETED` until the Wave 7 screen ships, and a person may record it only at the homeowner's explicit instruction under an audited path. (B) Pull FIX-HO-014 forward (a catalog and sequence change). (C) Technician completion is the end state for the alpha; sign-off and closure wait for Wave 7.
- **Recommendation.** C for the alpha with A's server side built and tested; B is a sequencing decision for the owner. Window length and any auto-close are the founder's and counsel's; no number is proposed.
- **Placeholder until decided (fails closed).** The work order stays `COMPLETED`; no automatic sign-off, no automatic close; the reminder job does not run.

### OD-W5-10 What the homeowner sees during and after the visit (founder (product mechanic); carried from FIX-HO-010 hand-off H-7)

**Decided 2026-11-16 (founder, round 17): option A. The homeowner sees a plain-words work status derived only from server-confirmed WorkOrder states, and the arrived card stays until work starts (closing hand-off H-7). Evidence shown to the homeowner remains a separate privacy decision.**

- **Question.** After the technician starts work and the request leaves `ASSIGNED` or `SCHEDULED`, the homeowner's appointment panel disappears and the arrived card is lost (FIX-HO-009 gating, fail-closed). What does the homeowner see while work is in progress and after completion: a status line, the arrived card kept for a period, the scope, the evidence?
- **Blocks.** FIX-HO-011 (the service page), and a later change to the FIX-HO-009 and FIX-HO-010 gating.
- **Options.** (A) A plain-words work status (visit started, work in progress, scope awaiting you, completed) derived only from server-confirmed `WorkOrder` states, the arrived card kept until work starts. (B) Keep the Wave 4 behaviour and show scope only. (C) A fuller timeline including evidence.
- **Recommendation.** A. Evidence shown to the homeowner is a separate privacy decision and not part of this one.
- **Placeholder until decided (fails closed).** The Wave 4 gating stands: nothing new is shown on the appointment panel.

### OD-W5-11 Assignment end, technician access and retention after completion (founder with counsel; carried from the assignment-end hand-off, OD-W4-09 and FD-14 F-4)

**Decided 2026-11-16 (founder, round 17): option A. The assignment ends at technician completion and technician access to customer data ends with it; work-order records are retained under a deferred retention class until the founder and counsel name a period.**

- **Question.** Completion does not end an assignment today; only a cancel does, so the technician's brief access follows the request state. Which command ends the assignment on completion, what may the technician still see afterwards (the OD-W4-09 after-completion period is undecided; the interim intent is none), how long are findings, scope versions, parts, evidence and outcome kept (FD-14 F-4: work-order evidence and data on devices), and what is the deletion path (ADR-0017)?
- **Blocks.** FIX-SVC-004 (a consumer or call that ends the assignment), FIX-SVC-002 (evidence classes), FIX-TECH-016 (device retention).
- **Options.** (A) The assignment ends at technician completion; technician access to customer data ends with it; work-order records are retained under a deferred retention class until a founder-and-counsel period is named. (B) The assignment ends at sign-off or closure instead. (C) A founder-named access period after completion.
- **Recommendation.** A, because it matches the recorded interim intent and keeps the decision reversible. No period is proposed.
- **Placeholder until decided (fails closed).** Records are retained and never purged automatically (retention class deferred); no technician access to customer data after completion; nothing is deleted by a job.

### OD-W5-12 Offline queue allowlist, conflict handling and data kept on the device (founder (privacy; engineering proposes))

**Decided 2026-11-16 (founder, round 17): option A. Only the specification's four operation types queue offline; conflicts on scope, payment, assignment, safety or eligibility always go to review and are never merged silently; local job data clears on sign-out and when the server says the assignment ended; the brief is never cached. The device retention window stays the founder's (FD-14 F-4).**

- **Question.** The Technician App Specification section 11 lists what may queue offline (draft finding updates, non-authoritative notes, evidence metadata, completion checklist progress) and what needs live validation (scope confirmation, customer approval, arrival, completion). How long is queued or cached job data kept on a device after the job, and who decides when a conflict on scope, assignment, safety or eligibility is resolved?
- **Blocks.** FIX-TECH-016, FIX-TECH-017.
- **Options.** (A) Only the four spec-listed operation types queue; conflicts on scope, payment, assignment, safety or eligibility always go to review; local job data is cleared on sign-out and when the server says the assignment ended. (B) A founder-named retention window on the device after the job. (C) No offline queue in the alpha.
- **Recommendation.** A. The device retention window is the founder's (FD-14 F-4) and is not proposed; the brief stays out of every cache (Technician App Specification amendment of 2026-11-15).
- **Placeholder until decided (fails closed).** Nothing is queued beyond the four listed types; no window is assumed; conflicts are never merged silently.

### OD-W5-13 Credential alert lead times and channel (founder (product mechanic))

**Decided 2026-11-16 (founder, round 17): option A first. Alerts show only server-held states (expired, suspended, blocked), in the app; a lead-time warning follows when the founder names the number.**

- **Question.** FIX-TECH-014 shows credential alerts. How many days ahead of expiry should a technician be warned, and where, given Engagement is Wave 7?
- **Blocks.** FIX-TECH-014.
- **Options.** (A) Alert only on states the server already holds (expired, suspended, blocked), in the app. (B) A founder-named lead time for an upcoming-expiry warning, in the app. (C) Add a message channel (Wave 7).
- **Recommendation.** A first, then B with the founder's number.
- **Placeholder until decided (fails closed).** Alerts show only existing expired, suspended or blocked states; no lead-time warning appears.

### OD-W5-14 Incidents: what opens one, who may, and what follows (founder with counsel; FIX-RISK-007)

**Decided 2026-11-16 (founder, round 17): option A. Only staff open an incident, from a closed reason list the founder and counsel approve before use; nothing opens one automatically and no consequence, eligibility effect or notification follows. Reporting by technicians or homeowners is designed once counsel names the categories.**

- **Question.** `OpenIncident` exists in the Trust & Risk specification with no definition. What is an incident (for example a hazard found on site, an injury, property damage), who may open one (technician, homeowner, staff), what categories and severities exist, what is the relation to `SAFETY_ESCALATED` and to claims (Wave 6), and what follows?
- **Blocks.** FIX-RISK-007 and any incident entry point in a screen.
- **Options.** (A) Only staff open an incident, from a closed reason list the founder and counsel approve; no consequence is applied. (B) Technicians and homeowners may also report one through a named flow. (C) Defer to Wave 6 with claims.
- **Recommendation.** A, with B designed once counsel names the categories. No list, severity or time target is proposed.
- **Placeholder until decided (fails closed).** `OpenIncident` accepts only a staff actor; nothing opens one automatically; no consequence, eligibility effect or notification follows.

### OD-RISK-007-01 How long an incident record is kept, and what account erasure does to it (founder with counsel; raised by the FIX-RISK-007 plan, D-12)

- **Question.** `risk.incidents` keeps references to a work order and its service request, the approved reason code and its list version, the time it occurred and the staff member who opened it. How long is an incident kept, does an incident's existence extend the retention of the work order it names, and may a staff description of what happened (free text about people) ever be stored on it?
- **Why.** Trust & Risk invariant 5 preserves risk evidence "according to retention/legal policy"; no period exists for incidents, and FD-14 follow-up F-4 and OD-W6-14 cover other records.
- **Blocks.** Nothing to build or run: incidents are refused until a reason list is approved (OD-W5-14), and once one is, the placeholder keeps every row.
- **Options.** (A) Keep incidents as long as the work order they name (OD-W5-11 period, when set). (B) A founder and counsel-named period of their own. (C) Keep until a claim on the same work order is closed (FIX-RISK-009), then a named period.
- **Recommendation.** None on the period. No description field until counsel answers.
- **Placeholder until decided (fails closed).** The retention class `risk-incident` is deferred: every incident is kept, nothing is purged and the schema refuses DELETE; no free text is stored. Account erasure removes nothing from an incident, because it holds no personal content beyond the opener's internal user id, which erasure keeps anonymous like every audit row (FD-14 statements 2 and 3).

### OD-RISK-007-02 What follows an open incident: severity, closing and the link to a claim (founder; raised by the FIX-RISK-007 plan, D-4)

- **Question.** OD-W5-14 decided who opens an incident and from what, not what happens next. Is there a severity scale; who closes or resolves an incident and with which closed reasons; and does a claim (FIX-RISK-009, OD-W6-16) reference the incident it arose from?
- **Why.** The specification defines no incident state machine; every transition needs an explicit command (section 5).
- **Blocks.** Any incident transition, an incident queue or workbench (Wave 8), and the incident reference on a claim (FIX-RISK-009 may add it as an optional link without this answer).
- **Options.** (A) Incidents stay OPEN records with no lifecycle; claims and complaints carry the follow-up. (B) A short founder-approved lifecycle (for example OPEN, REVIEWED, CLOSED) with closed reasons, staff only. (C) Defer to Wave 8 with the workbench.
- **Recommendation.** A for the alpha, revisited with the workbench. No severity, state or reason list is proposed.
- **Placeholder until decided (fails closed).** The only status is `OPEN`; no command changes an incident and the table refuses every update; no severity is stored.

### OD-W5-15 Contractor job and performance report (founder (product mechanic; privacy))

**Decided 2026-11-16 (founder, round 17): option A. The contractor sees counts and statuses of its own organization's assignments and completed work only: no rates, scores, rankings, comparisons or amounts, and never another organization's data.**

- **Question.** FIX-CON-009 reports "completed/active performance". Which measures does the contractor see, at technician level or organization level, and may technicians be compared or ranked? The contractor app is a reporting surface only; Commerce remains financial truth.
- **Blocks.** FIX-CON-009.
- **Options.** (A) Counts and statuses of the organization's own assignments and completed work, no rates, scores, rankings or money. (B) A founder-approved measure list (each named). (C) Keep an empty-state screen until Wave 6.
- **Recommendation.** A. Any quality score or comparison is the founder's.
- **Placeholder until decided (fails closed).** Counts and statuses of own-organization assignments and completed work only; no rates, scores, rankings, comparisons or amounts; another organization's data is never reachable.

### OD-W5-16 Field telemetry and analytics retention (founder with counsel; carried from FD-14 F-4)

**Decided 2026-11-16 (founder, round 17): option A. Non-personal operational telemetry only (route, build, error code, correlation id, network state); no location, customer content or free text. Retention periods follow with FD-14 F-4.**

- **Question.** The Technician App Specification names analytics events (offer, en-route, finding, scope, evidence, sync) and observability data. How long are they kept and may any carry a job or customer identifier? Numeric performance targets "should be finalized with production telemetry".
- **Blocks.** FIX-TECH-019 (the telemetry part); nothing else.
- **Options.** (A) Non-personal operational telemetry only (route, build, error code, correlation id, network state); no location, no customer content, no free text. (B) A founder-named retention period for each class. (C) Defer field analytics.
- **Recommendation.** A now; B with FD-14 F-4. No period is proposed.
- **Placeholder until decided (fails closed).** Only the A fields are emitted; no period is assumed; no numeric SLO is set.

### OD-SVC-001-01 Work-order evidence file types and size (founder; raised by the FIX-SVC-001 plan; DECIDED 2026-11-23)

- **Question.** Which file types and what maximum size may a technician upload as work-order evidence (the before, after, scope-change and completion objects of Data Architecture section 16)?
- **Why.** `AttachCompletionEvidence` (FIX-SVC-002) and the evidence screen (FIX-TECH-010) need the limits before they issue a signed upload link. The homeowner media limits of OD-W2-02 and the credential limits of OD-SUP-002-01 cover other uploads, and OD-W5-08 decides which evidence completion requires, not what a file may be.
- **Blocks.** Issuing any work-order evidence upload link (FIX-SVC-002, FIX-TECH-010). Not FIX-SVC-001: its `service.completion_evidence` table stores only a positive size and a well-formed type, and no upload path exists.
- **Placeholder until decided (fails closed).** No upload link is issued: the upload command refuses with a stable code while the limits are unset, so no work-order evidence can be attached and completion that needs evidence reaches a person (OD-W5-08). No size or type is proposed here.
- **Decided 2026-11-23 (founder, adopting the lead's recommendation): photos only, 20 MB each.** A technician may upload JPEG, PNG and HEIC images (`image/jpeg`, `image/png`, `image/heic`) as work-order evidence, each at most 20 MB (20,971,520 bytes). No video and no PDF in Wave 5. Reasoning: evidence of work is a photo taken on a phone; 20 MB is the limit already decided for credential documents (OD-SUP-002-01), and video would add storage cost and review time nobody has asked for. The values are set per environment as configuration, never in code; with them unset the upload command still refuses. How many files a work order may hold is not decided here: FIX-SVC-002 plans it and asks if a number is needed. Revisit video when a real job shows photos are not enough.

### OD-SVC-003-01 Cancelling a work order outside the rejected-scope path (founder with counsel; raised by the FIX-SVC-003 plan; DECIDED 2026-11-24)

**Decided 2026-11-24 (founder): option N.** No general cancel. A superseded work order is closed (`CANCELLED`) only as a consequence of Fulfillment having already ended its assignment through the decided GAP-2 staff takeover edge (after which `assignTechnician` creates a new assignment), and only before `IN_PROGRESS` (from `CREATED` to `ARRIVED`). A work order in `IN_PROGRESS` or later stays as it is and reaches a person through the OD-W5-02 path. Built by FIX-SVC-002 (`supersedeWorkOrder`, run by `CreateWorkOrder` for the new assignment; specification amendment of 2026-11-24, `docs/implementation/FIX-SVC-002-plan.md` D-3). Fees and consequences stay Commerce (Wave 6) and FD-09.

- **Question.** Specification section 5 gives `CANCELLED` one entering edge: after the homeowner rejects a scope change (decided by OD-W5-06: the technician records the choice and a person confirms it). Who may cancel a work order from any other state, from which states and until when? And when a request is taken over and reassigned, is the superseded work order closed through `CANCELLED`? OD-W5-06 asked "who may cancel a work order and until when" and its option A did not answer it; outline A-2 and OD-W5-06 reserve the cancel rule to the founder, with counsel for cancellation.
- **Why it matters now: a decided path dead-ends.** Round 17 decided GAP-2 (a staff edge from `ASSIGNED`/`SCHEDULED` to `MANUAL_DISPATCH` that withdraws the assignment, after which `assignTechnician` creates a new assignment) and GAP-1 (a suspended assignee's frozen visit reaches a person, whose tool for it is that takeover). FIX-SVC-003 holds at most one open work order per service request, by rule and by a partial unique index, and refuses every cancel but the rejected-scope one. So the new assignment's work order is refused (`SERVICE_OPEN_WORK_ORDER_EXISTS`) while the first is open, and no operation lets a person close the first one: the decided takeover cannot complete until this is answered.
- **Blocks.** The FIX-SVC-002 and FIX-SVC-004 plans where they settle work-order creation (the `CreateWorkOrder` command and the `TECHNICIAN_ASSIGNED` consumer): it must be answered before they do. It does not block the FIX-SVC-003 merge.
- **Options.** Each of A, B and N adds a specification section 5 edge into `CANCELLED` (a dated amendment, W5-C7); none needs a new state.
  - **(A)** A person at Fixora (through the OD-W5-02 path) may cancel a work order from any state before `IN_PROGRESS` (`CREATED` to `ARRIVED`), with a recorded reason; a reassignment cancels the superseded work order the same way.
  - **(B)** As A, and also during work (`IN_PROGRESS`, `SCOPE_CHANGE_PENDING`, `CUSTOMER_APPROVED`), by a person with a recorded reason.
  - **(N)** Narrow: no general cancel. The superseded work order is closed (`CANCELLED`) only as a consequence of Fulfillment having already ended its assignment through the decided GAP-2 edge, and only before `IN_PROGRESS`.
- **Recommendation (lead).** N as the minimum that un-dead-ends the decided takeover without creating a general cancel; A if the founder wants a general pre-work cancel. B only after counsel has reviewed what a cancellation mid-work means for the homeowner. Fees and consequences stay Commerce (Wave 6) and FD-09; none is proposed.
- **Placeholder until decided (fails closed; superseded by the decision above).** No other cancel edge exists: the operation is refused with `SERVICE_INVALID_STATE_TRANSITION`; a second work order for the request is refused with `SERVICE_OPEN_WORK_ORDER_EXISTS` (non-retryable): the `TECHNICIAN_ASSIGNED` consumer records it for a person through the OD-W5-02 path and never loops on it or drops it silently; the old work order waits in its state and reaches a person.

### OD-SVC-003-02 Closing a work order whose assignment ended during the visit (owner; raised by the G-TECH-009-1 plan, F7 and F8; DECIDED 2026-11-25)

**Decided 2026-11-25 (owner, question round; `docs/01-business/founder-decisions/founder-round-21.md`): staff close it.** An audited staff action closes a work order whose assignment has ended, with a recorded reason, by a staff member independent of the job. Until an operations screen exists the named engineer finds these work orders through a staff list (the OD-W5-02 path). OD-SVC-003-01 is otherwise unchanged: no general cancel is added.

- **Question.** A homeowner can reject a scope change and then cancel the request while the visit is under way (`docs/implementation/G-TECH-009-1-rejection-paths-plan.md`, F8 (a)). The assignment ends, and the work order waits in `CUSTOMER_REJECTED` with no command that moves it: a `RESUME` path cannot be confirmed without a live assignment, and OD-SVC-003-01 gives a started work order no general cancel. How is such a work order closed?
- **Options.** (A) Staff close it through an audited action with a recorded reason. (B) Cancelling the request cancels its work order in the same step. (C) The homeowner cannot cancel once the technician has arrived.
- **Not decided.** Any fee or refund for a cancellation during a visit (Commerce, FD-09); the closed list of reasons and the retention of the record.
- **Until built (fails closed).** No command closes the work order; it stays in its state and is not on the unconfirmed-rejection-paths list when no path was recorded. Not built: the staff action, the list, and the specification amendment that adds the staff close as a trigger of the existing arrow `CUSTOMER_REJECTED -> CANCELLED` (no new arrow is needed; the amendment of 2026-11-27).
- **Built (2026-11-27, lead follow-up; branch `feat/staff-close-stuck-work-orders`, under review; `docs/implementation/OD-SVC-003-02-staff-close-plan.md`).** `CloseWorkOrderAfterAssignmentEnded` (`POST /api/v1/manage/work-orders/{workOrderId}/close-after-assignment-ended`, permission `work-order.ended-assignment.close`, `platform_admin` only, migration `0077`; staff session rules; not a power action, OD-HO-001-04 item 6 does not list it) closes a work order waiting in `CUSTOMER_REJECTED` once Fulfillment has ended its assignment, through the existing arrow `CUSTOMER_REJECTED -> CANCELLED` (no state or arrow added; the specification amendment of 2026-11-27 adds the trigger), unless a recorded `CANCEL` awaits confirmation (the confirmation closes it). The person must be a user independent of the job (not the work order's technician, not the request's creator, holding a technician row of any status at that contractor, read through Supply's affiliation test; the rest is OD-SVC-003-04). The reason is a code of a governed list that nothing configures yet (OD-SVC-003-03), so **every such close is refused today** (`SERVICE_CLOSE_REASONS_UNCONFIGURED`) and nothing is written. One audit row; no event (OD-SVC-004-01). The named engineer finds these work orders through `GET /api/v1/manage/ended-assignment-work-orders` (`listEndedAssignmentWorkOrders`, `work-order.staff-read`, audited; steps in `docs/runbooks/staff-script.md`, "Work orders stranded after their assignment ended"). Open: OD-SVC-003-03 to 05 below; no Operations screen (OD-W5-02 option B).

### OD-SVC-003-03 The reasons a person may record when closing a stranded work order, and how long the record is kept (founder; raised by the OD-SVC-003-02 build)

- **Question.** OD-SVC-003-02 says the staff close records a reason, and founder round 21 left "the closed list of reasons a staff member may record when closing a stuck work order, and how long the record is kept" undecided. Which reasons exist (codes and what each means), and how long is the audit record kept?
- **Why.** A free-text reason would hold whatever a person types about a homeowner or a technician with no retention or erasure answer (the FIX-RISK-007 D-1 precedent); a code list invented by engineering would be a founder value.
- **Blocks.** Closing any stranded work order in any environment. The command, the list and the route are built and proved with test codes.
- **Options.** (A) A short founder-approved list held as governed configuration, read through the existing port (`ServiceCloseReasonsPort`), the OD-SVC-002-02 pattern. (B) A declared policy with the list as its versioned value (the FIX-RISK-007 pattern), with two-person approval. (C) Free text with a stated retention and erasure rule (needs counsel). (D) A provisional closed list in code, marked provisional, as Marketplace Fulfillment does for request cancellations (`CANCEL_REASONS_PROVISIONAL`: `NO_LONGER_NEEDED`, `FOUND_ANOTHER_PROVIDER`, `SCHEDULING_CONFLICT`, `OTHER`): usable at once and reviewable in code, but an engineering-chosen vocabulary stands until replaced, and changing it later is a code change and a migration of what the audit rows mean.
- **Example codes (proposals for the owner only; none is adopted in code).** `HOMEOWNER_CANCELLED_DURING_VISIT` (the request was cancelled while the visit was under way), `ASSIGNMENT_TAKEN_OVER` (staff took the request over), `DUPLICATE_WORK_ORDER` (the work order should not exist), `OTHER` (with the person's note kept outside the audit row). Each is a proposal to be accepted, changed or rejected.
- **Recommendation (lead).** A for the alpha, B if the list must be approved by two people. No code and no period is proposed.
- **Placeholder until decided (fails closed).** No list is configured: `CloseWorkOrderAfterAssignmentEnded` refuses with `SERVICE_CLOSE_REASONS_UNCONFIGURED` (`details.ops_review` true) and writes nothing; the staff list states `reason_codes: null`. Audit rows stay under the platform's audit retention.

### OD-SVC-003-04 What "independent of the job" excludes beyond the facts Service Execution can read (owner; raised by the OD-SVC-003-02 build)

- **Question.** The close refuses the work order's own technician, a technician row Supply does not know, the request's creator, a request Fulfillment does not know, and anyone holding a technician row (any status) at the contractor of the work order's technician. Must it also refuse a member of that contractor's organization who holds no technician row (an owner or dispatcher), and anyone who handled the case before (for example the person who assigned the technician or took the request over)?
- **Why.** Service Execution has no port that states organization membership or who handled the case; adding one is a new cross-domain read.
- **Blocks.** Nothing: the route is held by `platform_admin` only, and a staff grant is named only when it is what allowed (ADR-0012 note of 2026-11-09).
- **Options.** (A) The facts checked today are enough for the alpha. (B) Add an Identity port read of organization membership and refuse members. (C) B and a refusal of the earlier handlers, read from the Fulfillment audit. (D) Also refuse the household owners and members of the property who did not create the request: they are not refused today (only the creator is), and they are parties to the job as the homeowner's household.
- **Recommendation (lead).** A for the internal alpha; B before invited users if contractor staff can ever hold a platform role.
- **Placeholder until decided.** The five refusals above; nothing else is checked.

### OD-SVC-003-05 Work orders stranded in any other state after their assignment ended (founder; raised by the OD-SVC-003-02 build)

- **Question.** A homeowner may cancel a `SCHEDULED` request during the visit without any rejection (G-TECH-009-1 F8 (a)), which ends the assignment while the work order is `IN_PROGRESS`, `SCOPE_CHANGE_PENDING` or `CUSTOMER_APPROVED`; and a work order can wait in `CUSTOMER_REJECTED` with a live assignment while its technician is not `ACTIVE`. None of these has an arrow into `CANCELLED` (OD-SVC-003-01 option N) and none is on any list. May the staff close extend to them, and which states?
- **Why.** Specification section 5 has no arrow from those states into `CANCELLED`; adding one is the general cancel OD-SVC-003-01 option N declined, so it is the founder's.
- **Blocks.** Nothing built; it is the remainder of the frozen-work-order list of the OD-W5-02 note (option B).
- **Options.** (A) Extend the staff close to the in-work states after an ended assignment (new arrows, a dated amendment). (B) Keep them as they are and list them only (visibility, no close). (C) Defer to the Operations surface of OD-W5-02 option B.
- **Recommendation (lead).** B now (a read only, no arrow), A only with counsel on what a mid-work cancellation means for the homeowner (OD-SVC-003-01 option B).
- **Placeholder until decided (fails closed).** The work order stays in its state; the named engineer reads it from the records; nothing closes it.

### OD-SVC-002-01 How many evidence files a work order may hold (founder; raised by the FIX-SVC-002 plan)

- **Question.** OD-SVC-001-01 decided what a work-order evidence file may be (JPEG, PNG or HEIC, at most 20 MB each) and left how many a work order may hold to the FIX-SVC-002 plan, asking whether a number is needed. Is there a maximum number of evidence photos per work order, in total or per kind (before, after, scope change, completion)?
- **Why.** Storage cost and review time grow with the count; OD-W5-08's completion list sets minimums, not maximums.
- **Blocks.** Nothing: no number is needed to build or to run the alpha.
- **Options.** (A) No maximum for the alpha; revisit with pilot data. (B) A founder-named total per work order. (C) A founder-named maximum per kind.
- **Recommendation (lead).** A: photos are capped in size and type already, and the alpha's volume is small. No number is proposed.
- **Placeholder until decided (fails closed).** No total is applied and none is invented. The one structural guard is that a work order holds at most one unconfirmed upload at a time: requesting a new link abandons the earlier unconfirmed one, so unused object slots cannot pile up (`docs/implementation/FIX-SVC-002-plan.md` D-17).

### OD-SVC-002-02 The service outcome codes a person may record (founder; raised by the FIX-SVC-002 plan)

- **Question.** `RecordServiceOutcome` stores an outcome code (FIX-SVC-001 left the code opaque, with no list seeded; outline A-9). OD-W5-09 lets a person record it only at the homeowner's explicit instruction. Which codes exist (for example resolved, partly resolved, not resolved, referred) and what does each mean to the homeowner and to Home Intelligence?
- **Why.** An outcome feeds the home record (invariant 6) and later Commerce and claims; a free code would be an invented vocabulary.
- **Blocks.** Recording an outcome (FIX-SVC-002 builds the command; it refuses until the list exists). It does not block closure: `CloseWorkOrder` needs the sign-off, not an outcome.
- **Options.** (A) A short founder-approved list held as governed configuration. (B) Defer outcomes to Wave 7 with the homeowner completion screen.
- **Recommendation (lead).** A when the first real job closes; until then nothing is lost because closure does not need it. No list is proposed.
- **Placeholder until decided (fails closed).** `RecordServiceOutcome` refuses with `SERVICE_OUTCOME_CODES_UNCONFIGURED` (`details.ops_review` true) and writes nothing.

### OD-SVC-002-03 May staff record the outcome and close a work order on the homeowner's behalf (founder; raised by the FIX-SVC-002 review)

- **Question.** OD-W5-09 lets a person record the homeowner's **sign-off** solely at the homeowner's explicit instruction, through an audited path, and keeps the work order `COMPLETED` as the alpha's end state; sign-off, outcome and closure are "built and tested server-side only". May a person at Fixora also record the **service outcome** and **close** the work order on the homeowner's behalf, and what must such a record cite (the homeowner's instruction, who gave it, how and when; anything else)?
- **Why.** An outcome feeds the home record (invariant 6) and closure ends the work record; doing either for the homeowner goes beyond the words of OD-W5-09.
- **Blocks.** A staff route for `RecordServiceOutcome` and `CloseWorkOrder`. Nothing else: both commands exist server-side; the sign-off path is built.
- **Options.** (A) Yes, at the homeowner's explicit instruction only, each record citing the instruction (who, how, when) as the sign-off does, a staff power action. (B) Sign-off only; outcome and closure wait for the homeowner's own screen (Wave 7). (C) Outcome yes, closure no.
- **Recommendation (lead).** B for the alpha: the decided end state is `COMPLETED`, and a sign-off already records the homeowner's acceptance; revisit with FIX-HO-014. A if the pilot needs closed records before Wave 7.
- **Placeholder until decided (fails closed).** No staff route records an outcome or closes a work order; the commands are reachable from no route.

### OD-SVC-004-01 What ends the assignment of a work order cancelled after a rejected scope change (founder; catalog change; raised by the FIX-SVC-004 plan)

- **Question.** OD-W5-06 option A lets a person confirm the technician's choice to stop after the homeowner rejected a scope change (`ConfirmRejectionPath`, CANCEL: the work order becomes `CANCELLED`). Service Execution specification section 9 names no event for a cancelled work order, so nothing is published and nothing ends the work order's Fulfillment assignment: the technician stays assigned to the request and keeps the brief. May the canonical catalog gain a cancellation fact (for example `WORK_ORDER_CANCELLED`) that Marketplace Fulfillment consumes to end the assignment with its own end reason, as it now does for `WORK_COMPLETED` (FIX-SVC-004 D-10)? Or does the person who confirmed the cancel end the assignment through the existing staff takeover or the homeowner's cancellation?
- **Why.** OD-W5-11 ends technician access at completion; a stopped job has no rule, and no event may be invented without the catalog (the FIX-FUL-004 D-3 ruling).
- **Blocks.** Nothing: the cancel path is a person's confirmed action, and that person can end the assignment with the tools that exist.
- **Options.** (A) Add the catalog fact and the Fulfillment consumer (a catalog change, an end reason, a migration). (B) No event: the person who confirms the cancel also runs the staff takeover (GAP-2) or asks the homeowner to cancel the request, by runbook. (C) Treat a cancelled work order as needing no assignment end until Wave 6.
- **Recommendation (lead).** B for the alpha (a confirmed cancel is rare and already a person's action), A before invited users so access ends by rule. No value is proposed.
- **Placeholder until decided (fails closed).** No event is published; the assignment stays live until a person ends it through an existing Fulfillment command; nothing is invented (`docs/implementation/FIX-SVC-004-plan.md` section 7).

### OD-SVC-005-01 May a request's creator who is also its assigned technician decide the scope change (founder; raised by the FIX-SVC-005 plan)

- **Question.** OD-W5-05 lets only the homeowner who created the service request approve or reject a scope change. A user can be both that homeowner and the technician assigned to the request (a technician booking work on their own home through the platform). May that person approve or reject the change to work they will do themselves, and may a person at Fixora (or another household owner) decide it for them instead?
- **Why.** Invariant 3 asks for the customer's approval of extra work; when the customer and the technician are one person the second party the approval stands for is missing. The same proof found that the technician's own user could confirm their own path after a rejection and record the homeowner's sign-off as staff; those are refused now (the engineering independence rule, plan D-11, the Fulfillment self-dispatch precedent), and this question is the homeowner half, which touches who the customer is.
- **Blocks.** Nothing: the case is rare in the alpha and is refused until answered.
- **Options.** (A) Refused: the decision needs someone other than the technician; nobody may decide for the creator (today's placeholder). (B) Allowed: the creator decides as any creator does, with the recent sign-in. (C) A person at Fixora records the decision at the creator's explicit instruction through an audited path (the OD-W5-09 sign-off pattern).
- **Recommendation (lead).** A for the alpha (fail closed, nothing invented); C if a real case appears. No value is proposed.
- **Placeholder until decided (fails closed).** `ApproveScopeChange` and `RejectScopeChange` refuse the creator who is the work order's technician (whatever that technician row's status) with the non-participant answer and write nothing. **Until the founder answers, such a pending change can be decided by nobody:** nobody may decide for the creator (OD-W5-05), the work order stays in `SCOPE_CHANGE_PENDING`, and no operation resolves it. The staff list shows it as `FROZEN_CREATOR_IS_TECHNICIAN` (OD-W5-06 option A) (`docs/implementation/FIX-SVC-005-plan.md` F-2). **2026-11-26, FIX-HO-012:** the approval-status read states `can_approve_scope_change` and `can_reject_scope_change` false for such a creator (the same step, `requireIndependentOf`), so the homeowner's change page offers that person no answer (`docs/implementation/FIX-HO-012-plan.md` D-2).

### G-TECH-007-1 No technician screen accepts a work order (lead item, sequence; raised by the FIX-TECH-007 plan, D-9)

**Closed 2026-11-25 by FIX-TECH-007 (lead ruling before review).** The findings read now states `can_accept_work_order` (computed by `AcceptWorkOrder`'s own steps), and the findings screen offers "Accept this job and start your review" exactly when it is true, with the same persisted idempotent intent as a finding save; after the server confirms, the form to record a finding appears. The original record follows. Not a founder decision. A work order is born `CREATED` (the `TECHNICIAN_ASSIGNED` consumer, or the staff `CreateWorkOrder` route) and only `AcceptWorkOrder` (`POST /technician/work-orders/{id}/accept`) moves it to `TECH_REVIEW`, where a finding may first be recorded. No technician screen calls it and no client requirement row names it, so a real technician cannot record a finding through the app until one does. **Now:** the findings screen offers the form only when the server says a finding may be recorded (`can_record_finding`), and otherwise says "Findings cannot be recorded on this job right now" without naming a state; the browser proof accepts the work order through the real route. **Remedy:** an accept entry on a technician screen, offered from a server statement of what may be done (the FIX-TECH-007 D-3 pattern); owner: the lead (FIX-TECH-008 is the next Service Execution screen).

### G-TECH-007-2 No server signal says a technician's assignment ended (lead item, contract; raised by the FIX-TECH-007 plan, section 1.2)

Not a founder decision (OD-W5-12 is decided, option A: local job data clears on sign-out and when the server says the assignment ended). Every technician refusal is the one neutral 403 (unknown, foreign, non-`ACTIVE`, ended: the same body, FIX-SVC-002 review m1), so the client cannot tell an ended assignment from a suspended record and does not guess. **Now:** the only job data the findings screen keeps on the device (an unresolved send of a finding: its key and exact body) is cleared at sign-out, when the server answers it, or by the person's "Forget it on this device"; each entry is bound to the signed-in person (another person's is deleted, never shown or sent), and the server's 30-day idempotency-key lifetime (FD-14 statement 8) is an ENGINEERING upper bound (the key is useless after it), not a device retention window, which OD-W5-12 leaves to the founder; the brief is never stored. **Remedy:** a technician read that states the assignment ended (for example on the job list), so the app can clear that job's data by rule; owner: the Fulfillment contract owners with FIX-TECH-016. **2026-11-25, FIX-TECH-008:** the scope screen keeps the same kind of data under the same rules (one unresolved send of a confirmation or a start of work, in its own store, owner-bound and cleared at every sign-out); the remedy covers it too. **2026-11-25, FIX-TECH-009:** so does the scope-change screen (one unresolved send of a change request or of the path after a rejection, in its own store `fixora.technician.scope-change-intents.v1`, under the same rules). **2026-11-25, FIX-TECH-011:** so does the parts screen (one unresolved send of a part, in its own store `fixora.technician.part-intents.v1`, under the same rules).

### G-TECH-009-1 Nothing surfaces a recorded rejection path to the person who must confirm it (lead item, operations surface; GATE before invited or real users and before FIX-VS-005; raised by the FIX-TECH-009 plan, F8)

**Gate (FIX-TECH-009 review M2, 2026-11-25).** This is not backlog: OD-W5-06 option A says a pending change surfaces to a person, and it does (`listPendingScopeChanges`); a recorded rejection path does not, so a work order can wait in `CUSTOMER_REJECTED` with nothing prompting anyone. It must be closed before any invited or real user and before FIX-VS-005 exercises the rejection path. The remedy below is lead-owned follow-up work; FIX-TECH-009 does not build it.

Not a founder decision (OD-W5-06 is decided, option A: "the outcome after rejection is recorded by the technician and confirmed by a person"). As built, the technician records the path (`RecordRejectionPathChoice`, now offered on `/jobs/:id/scope-change`) and a person confirms it through `POST /api/v1/manage/work-orders/{id}/rejection-path/confirm` (staff, an independent person, FIX-SVC-005 D-11); until then the work order waits in `CUSTOMER_REJECTED` and nothing changes. **No staff list shows work orders whose recorded path waits for that confirmation**: `listPendingScopeChanges` lists pending changes only, and `GetRejectionPath` reads one work order by its id, so a person finds the recorded path only if someone tells them the work order. **Now:** the technician's screen shows the recorded choice with "A person at Fixora has not confirmed it yet; until they do, nothing changes on this job" and points to the company or Fixora; it promises no confirmation and no time. **Remedy (lead-owned follow-up work):** a staff list of work orders in `CUSTOMER_REJECTED` with a recorded, unconfirmed path, following `listPendingScopeChanges` (keyset pages, liveness), built before the gate above (with the OD-W5-02 option B surface or earlier); owner: the lead (`docs/implementation/FIX-TECH-009-plan.md`, H-2).

**Built (2026-11-25, lead follow-up; branch `fix/service-rejection-paths-awaiting-confirmation`, under review; the gate is not closed until the lead decides it after review).** The staff list now exists: `GET /api/v1/manage/unconfirmed-rejection-paths` (`listUnconfirmedRejectionPaths`, query `ListUnconfirmedRejectionPaths`, permission `work-order.staff-read`, the staff session rules, not a power action), built as `listPendingScopeChanges`: every work order waiting in `CUSTOMER_REJECTED` whose recorded path no person has confirmed, oldest choice first, keyset pages, and per row the ids, the choice, its instant, the work order's version (for `expected_version` on the confirm route) and a liveness (`AWAITING_PERSON`, `FROZEN_ASSIGNMENT_ENDED` for a `RESUME` whose assignment ended, `UNKNOWN`). "Awaiting" is decided by the rule `ConfirmRejectionPath` itself calls. It is callable through the audited staff script with no script change (every `/manage/` read of the generated contract is). **Still open:** no Operations screen (OD-W5-02 option B, before invited users), so the list is reachable only through the staff route and the script, and nothing prompts a person to look (no reminder or time limit is decided); a `RESUME` whose assignment ended cannot be confirmed and no command changes the choice, so that work order stays in `CUSTOMER_REJECTED`, listed as frozen: an existing dead end made visible, from the decided OD-SVC-003-01 option N (no general cancel; supersession only before `IN_PROGRESS`) and the immutable choice (migration `0057`), reachable today because the homeowner may cancel a `SCHEDULED` request mid-visit, which ends the assignment (OD-W4-10 is relevant only to how an assignment ends); owner the lead, to put to the founder as a question. And a work order whose assignment ended (or whose technician stopped being `ACTIVE`) while it waited in `CUSTOMER_REJECTED` **before** a path was recorded is on no list at all: `RecordRejectionPathChoice` refuses the technician, and neither this list nor the pending list shows it. Both belong with the staff list of work orders frozen because their assignment ended (the OD-W5-02 note of 2026-11-25, option B). Staff steps: `docs/runbooks/staff-script.md`, "Rejection paths awaiting a person". Plan: `docs/implementation/G-TECH-009-1-rejection-paths-plan.md` (F7, F8, section 5).

### G-TECH-011-2 No record says that no parts were used (lead item, contract; raised by the FIX-TECH-011 plan, F6)

Not a founder decision. The requirement's primary flow asks to "record 'none' explicitly where the plan allows", and no command, field or state of Service Execution records that a job used no parts: `RecordInstalledPart` records a part, and nothing else exists. **Now:** the parts screen (`/jobs/:id/parts`) records nothing for "none"; when the server's parts read holds no part it says "No parts are recorded on this job", a statement of what Fixora holds, never a recorded fact that none were used. **Remedy (if a completion needs the fact):** a server statement owned by Service Execution (a command or a field of the technician completion), decided with FIX-TECH-012's checklist; owner: the lead (`docs/implementation/FIX-TECH-011-plan.md`, section 5).

### G-TECH-011-3 Planned parts are not recorded; only installed ones (lead item, contract; raised by the FIX-TECH-011 plan, F6)

Not a founder decision. The Technician App Specification section 5 says the screen covers parts "used/planned", but `InstalledPart` is an installed part only: `installed_at` is required and no status says a part is planned. **Now:** the parts screen records parts used (installed) only and says Fixora records the part as installed at the time it is recorded. **Remedy (if planned parts are wanted):** a Service Execution entity or status for a planned part, with its own command and its relation to the scope version and to Home Intelligence (outline A-7); owner: the lead.

### G-TECH-011-4 No read of work tasks, and no screen records one (lead item, sequence; raised by the FIX-TECH-011 plan, D-9)

Not a founder decision. The requirement names `RecordWorkTask` among its API contracts, but no read of a work order's tasks exists (the command alone lists them), and a part needs no task (FIX-SVC-002 D-10). **Now:** the parts screen records parts without a task and builds no task form. **Remedy:** a technician read of the work order's tasks (as FIX-TECH-011 D-3 did for parts) and a task screen, most likely with FIX-TECH-012's completion checklist; owner: the lead.

### G-TECH-011-5 No server bound or server stamp on a part's installed time (lead item, contract; raised by the FIX-TECH-011 review m1)

Not a founder decision. `RecordInstalledPart` takes `installed_at` from the client and checks only that it is a valid, finite instant: no bound against the future, none against the work order's creation or the start of work, and no server stamp beside it. The parts read orders the list by `installed_at` (then id), so a correction sent from a device whose clock is behind can be listed above the part it corrects; the "corrected" and "corrects" marks stay right because they come from `supersedes_installed_part_id`, not from the order. **Now:** the parts screen sends this device's clock at the tap and says so ("The installed time sent is this device's clock when you tap Record"); it claims no server time. No bound is invented here. **Remedy (lead-owned):** decide whether Service Execution bounds `installed_at` or stamps the record time (as `recorded_at` on a finding) and orders the list by it; owner: the lead (`docs/implementation/FIX-TECH-011-plan.md`, section 9).

### G-TECH-011-6 No bound on the parts of one work order; the parts read's options grow with the square of the list (lead item, engineering; raised by the FIX-TECH-011 review N6)

Not a founder decision, and no value is invented. Nothing limits how many parts one work order may hold; the parts read is not paged (as the sibling findings and evidence reads, and as the command, which loads every part), and `installedPartWriteOptions` runs the command's rule once per part over the whole list (quadratic in the number of parts). Harmless at the sizes a visit produces, but unbounded. **Remedy (lead-owned):** an engineering bound on parts per work order (with the command refusing past it) or a keyed lookup in the rule; owner: the lead.

### G-TECH-011-7 The technician reads hold their transaction open across the Supply and Fulfillment checks (lead follow-up, shared path; raised by the FIX-TECH-011 review N5)

Not a founder decision. `visibleWorkOrder` (every technician read of Service Execution, the parts read included) runs `technicianActorFor` (Marketplace Supply) and `requireLiveAssignment` (Marketplace Fulfillment) inside the read's transaction; FIX-TECH-011 inherits this and adds no call. Lesson 8 asks that no domain's read transaction be held across a call to another domain. **Remedy (lead-owned, shared path, not this lane):** run the two port checks before the read transaction opens, for every sibling read at once; owner: the lead.

### G-TECH-010-1 No read link for work-order evidence, so an attached photo cannot be seen again (lead item, privacy and contract; raised by the FIX-TECH-010 plan, F7)

Not a founder decision today, and no viewer is chosen here. `GetCompletionEvidence` returns metadata only and no command signs a read link for a work-order evidence object (FIX-SVC-002 review m3: who may view work-order evidence is undecided; OD-W5-10 keeps the homeowner's view a separate privacy decision). **Now:** the evidence screen (`/jobs/:id/evidence`) lists each photo's kind, type, size and attached time as the server holds them and says that Fixora does not show the photos themselves on this screen; no preview is drawn (the CSP allows no `blob:` image). **Remedy:** a decision on who may view work-order evidence (technician during the visit, staff, homeowner), then a short private read link issued by Service Execution for that viewer; owner: the lead, with the founder for the homeowner's view.

### G-TECH-010-2 The signed upload link is kept in the HTTP idempotency record of the upload request (lead follow-up, security; raised by the FIX-TECH-010 plan, F2; inherited from FIX-SVC-002 review m3 (b) and the FIX-HO-005 hand-off)

Not a founder decision. The upload request route stores its whole answer, signed link included, for the 30-day idempotency lifetime (FD-14 statement 8), as the Diagnosis and Supply upload routes do. The link expires within 900 seconds, so the stored copy is a dead credential after that, but it is still a credential at rest. **Now:** the technician client holds the link in memory only (never state shown on the page, a URL, a log, a report or device storage; proved by the FIX-TECH-010 browser and source checks). **Remedy (lead-owned, one change for the three upload routes):** leave the link out of the stored answer (a replay re-signs the same slot) or shorten the record's life for these routes.

### G-TECH-010-3 Whether a camera file input works under `Permissions-Policy: camera=()` on every target phone browser is not proved (lead item, verification; raised by the FIX-TECH-010 plan, D-4)

Not a founder decision. The evidence screen takes photos through `<input type="file" capture="environment">`, which hands the capture to the device's own camera, and calls no camera interface itself, so the app keeps `camera=()`. The desktop browser suite cannot open a phone camera. **Remedy:** a real-device check on the pilot's phones (iOS Safari and Android Chrome at least) during FIX-VS-005 or FIX-TECH-019; if a browser refuses the camera there, the remedy is `camera=(self)` on `/jobs/*/evidence` only (the FIX-HO-005 m-2 shape). Owner: the lead.

### G-TECH-010-4 The storage origin check of the contractor app (and any homeowner copy) accepts a wildcard, CSP punctuation and a path; the uploader exists in three copies (lead follow-up, security and engineering; raised by the FIX-TECH-010 review m5 and n1)

Not a founder decision. The FIX-TECH-010 review found that the `PUBLIC_STORAGE_ORIGIN` check copied from the contractor app passed `https://*.r2.dev` and `https://a;b` into `connect-src` unchanged and silently dropped a path. The technician app now refuses a host that is not plain (letters, digits, dots, hyphens, or the loopback forms) and any path, query, fragment or credentials (`apps/technician/src/lib/settings.ts`). **Still open:** the contractor app's copy (`apps/contractor/src/lib/settings.ts`) and the homeowner app's (`apps/homeowner/src/lib/settings.ts`) have the same weakness and belong to other lanes; and the direct uploader (`putObject`, `xhrTransport`) exists in three copies (homeowner, contractor, technician). **Remedy (lead-owned):** apply the same check to the two other apps, and move the check and the uploader to a shared package.

### G-TECH-012-1 Technician access stays open between the completion and the Fulfillment consumer (lead item, privacy and engineering; raised by the FIX-TECH-012 plan, F7)

Not a founder decision (OD-W5-11 is decided, option A: the assignment ends at technician completion and access to customer data ends with it). As built, `CompleteWork` publishes `WORK_COMPLETED` and Marketplace Fulfillment's consumer (`fulfillment.work-completed`, FIX-SVC-004 D-10) ends the assignment afterwards, so between the commit and the consumer's run (normally seconds; until a person resolves it if the consumer keeps failing) every technician read of the job (the Service Execution reads and the brief) still answers. **Now:** the completion screen shows no job data once the server confirmed the completion, and every other screen follows the server's reads. **Remedy (lead-owned):** either the technician reads refuse a work order that is `COMPLETED` (a Service Execution rule on the shared `visibleWorkOrder` path, touching every sibling read), or the lead accepts the window as the decided design; owner: the lead.

### G-TECH-012-2 The completion checklist holds evidence minimums only (lead item, contract; raised by the FIX-TECH-012 plan, F9)

Not a founder decision today. OD-W5-08 option B decided one governed list; FIX-SVC-002 D-14 encoded it as four evidence minimums (before, after, scope change, completion), which is all `CompleteWork` checks. "No parts were used" has no record (G-TECH-011-2) and work tasks have no read (G-TECH-011-4), so neither is a completion condition and the screen shows neither as one. **Now:** the checklist is the server's list of evidence minimums with the verified count of each kind. **Remedy:** if the founder's list (when it arrives) names checklist items, parts or tasks, the policy shape, `CompleteWork` and this screen change together; owner: the lead with the founder for the content.

### OD-HO-011-01 May household members read the technician-written scope words (owner, privacy; FIX-SVC-002 H-7, raised by the FIX-HO-011 plan)

**Decided 2026-11-25 (owner, question round): option A. Household members read what owners read: the technician-written scope words and the work status. The precondition of FIX-SVC-002 H-7 is met, and FIX-HO-011 merges as built. The price is a separate decision (OD-SVC-006-03, decided the same day: the request's creator only), and this screen shows no price.**

- **Question.** The homeowner reads of Service Execution (`getCurrentScope`, `getScopeHistory`, `listWorkOrdersForServiceRequest`, `getWorkOrder`) are granted by `work-order.read`, which migration `0056` gives to both household roles, owner and member; the reads are not narrowed to the request's creator (only approve and reject are, OD-W5-05). FIX-SVC-002 hand-off H-7 asked FIX-HO-011 to confirm with the owner that members may read the scope words before showing them. May a household member read the technician-written scope of a visit, or only the owners, or only the request's creator?
- **Blocks.** Release of the scope screen (`/service/:id/scope`) and the work-status card to real households with members. Not the build.
- **Options.** (A) Members read what owners read (as built on the server). (B) Owners only: the server narrows the reads (a permission change, migration and matrix update in Service Execution and Identity). (C) The request's creator only (the same narrowing as OD-W5-05).
- **Recommendation.** None: a household privacy choice (the same shape as OD-SVC-006-03, which asks it for the price).
- **Until decided (release-gated by process, not by code).** Nothing in the code gates members: the server serves them the words and the screen renders what the server serves (a client-side hiding would be no control, because the API serves the words anyway and authorization is server-side). FIX-HO-011 is the first screen that shows the scope words to a member, and FIX-SVC-002 H-7 made the owner's confirmation a precondition of that; so the FIX-HO-011 pull request does not merge, and the screen is not put before real households, until the owner answers. The lead puts the question to the owner and records the answer here.

### G-HO-011-1 No read names a request's current work order (lead item, contract; raised by the FIX-HO-011 plan, D-1)

Not a founder decision. The homeowner screens take the NEWEST work order of `listWorkOrdersForServiceRequest`, shown only while the request reads `ASSIGNED` or `SCHEDULED`. A superseded work order is cancelled inside `CreateWorkOrder` in the same transaction that creates its successor, so it is never the newest once superseded. **Residual window:** after a staff takeover and reassignment (the request back to `ASSIGNED`) and before the `TECHNICIAN_ASSIGNED` consumer has created the new work order, the old open work order is still the newest, so the homeowner briefly sees the previous technician's scope and status as current; if the consumer fails, until a person resolves it (OD-W5-02). **Remedy:** a homeowner read that states the request's current work order (for example `current_work_order_id` on the list, computed by the server from the live assignment), never a client rule; owner: the lead with the Service Execution contract owners.

### G-HO-011-2 No requirement shows the homeowner the technician-confirmed price (lead item, sequence; raised by the FIX-HO-011 plan, C-1)

Not a founder decision. The FIX-SVC-006 hand-off written into `FIX-HO-011.md` (show `price` of a scope version and, in the approval status, `base_price`, `proposed_price` and `price_change`, formatted from the M-7 object with the currency's exponent, ADR-0018 M-16; price wording not for release until counsel answers, OD-W6-12; member visibility open, OD-SVC-006-03) is not built by FIX-HO-011, a Wave 5 row that OD-W5-04 A keeps free of amounts. **Held here until assigned** to the requirement that shows the homeowner a price (FIX-HO-012's Wave 6 change or FIX-HO-013; the companion of G-TECH-008-1 in the Wave 6 register). **Now:** no homeowner screen reads, shows or sends an amount field. **Known limit (FIX-HO-011 review N3; OD-W5-04):** the scope words are free text, so a technician can type an amount into them and the homeowner sees it as the server's words; the client does not filter server text (a filter would be a rule that rewrites what Fixora holds). Whether the server should refuse amounts in the words is for the owner of the price rules. **2026-11-26, FIX-HO-012:** the scope-change page also reads, shows and sends no price (the same FIX-SVC-006 items on `FIX-HO-012.md` are held here, its plan C-1). `getCustomerApprovalStatus` still serves `base_price`, `proposed_price` and `price_change` to every household reader, where founder round 21 (OD-SVC-006-03, option C) allows the request's creator only; the server change (round 21, follow-up 2) is owed before any screen shows a price, and FIX-HO-012 does not build it.

### G-CON-009-1 The contractor job report counts live rows instead of reading a projection (lead item, engineering; raised by the FIX-CON-009 plan, D-2; adopted by the lead 2026-11-27)

Not a founder decision. The Contractor App Specification section 8 names "read projections" for the assignments and jobs a contractor sees. FIX-CON-009 counts live instead: Marketplace Supply names the company's technician rows, Marketplace Fulfillment counts their assignments and Service Execution their work orders, each in its own transaction on the decision pool, composed by `fixora-api`. No projection table or consumer exists. **Known limits:** the three reads are not one snapshot (the answer carries `as_of`, when the reads began); the Fulfillment count uses no index for ended rows (the partial technician index covers live rows only), acceptable at pilot volumes; both counts refuse a list of more than 1,000 technician rows (an engineering bound on the input, review m3, not a product value), so a company with more rows gets a failed report (500), never a truncated count. **Remedy if volumes require it:** a projection table fed by the owners' events, with its own migration and consumer; owner: the lead with the Fulfillment and Service Execution owners.

## 3. Carried from earlier waves (references only; each stays open in its own register)

- **The suspended-but-assigned rule (OD-W4-10; FIX-VS-004 GAP-1 and GAP-2; `docs/implementation/FIX-VS-004-plan.md` section 7).** GAP-1 (a suspended assignee may not progress the visit; the frozen visit surfaces to a person through the OD-W5-02 path) and GAP-2 (the audited staff takeover) were **decided in founder round 17** (`docs/01-business/founder-decisions/founder-round-17.md`) and built by FIX-FUL-008. On the Service Execution routes the refusal of a non-`ACTIVE` assignee is round 17's GAP-1 applied by FIX-SVC-002 D-13; FIX-SVC-005 proves it over HTTP on every technician route (`apps/api/src/service-matrix.integration.test.ts`). Still open under OD-W4-10: cancellation, no-show and unfulfilled requests (with counsel), and OD-FUL-008-01.
- **Location and ETA (OD-W4-05, OD-W4-06).** FIX-TECH-018 inherits whatever is decided; the default today is no location and no ETA.
- **Offer notification before Engagement (OD-W4-07), booking terms (OD-W4-08), address exposure and the after-completion access period (OD-W4-09), the brief's media (OD-W4-15) and facts (OD-W4-16).**
- **The assignment-end hand-off (completion does not end an assignment).** Recorded in the Marketplace Fulfillment specification amendment of 2026-11-15 and `docs/implementation/FIX-TECH-006-plan.md`; closed by FIX-SVC-004 with OD-W5-11 option A: Marketplace Fulfillment consumes `WORK_COMPLETED` and ends the assignment with the reason `WORK_COMPLETED` (`docs/implementation/FIX-SVC-004-plan.md` D-10). The cancelled-work-order case is OD-SVC-004-01.
- **Hand-off H-7 (the arrived card).** `docs/implementation/FIX-HO-010-plan.md`; closed with OD-W5-10. **Built 2026-11-25 by FIX-HO-011 (D-2):** the request never leaves `SCHEDULED` when work starts, so the card is now hidden from the current work order's state: shown until the server's state is past the start of work, kept whenever that read is missing or unknown.
- **The `PAYMENT_PENDING` manual confirmation (W3-C5, wave-3 founder decisions).** Until Commerce ships, FIX-SUP-002's activation gate reads a manual confirmation by a person with authority (actor, reason, time). Wave 5 does not touch it; it is listed so no Wave 5 plan assumes a Commerce answer exists.
- **FD-14 follow-up F-4** (retention of work-order evidence and device data), **OD-W2-06** (no estimate figures), **FD-09** (suspension thresholds), **FD-11 and FD-12** (Commerce): out of Wave 5.

## 4. Ambiguities in the sources the founder may wish to clarify

- A-1: who creates the work order and when, and how its states relate to Fulfillment's (outline A-1, G-8).
- A-2: states with no command: `CANCELLED`, withdrawal and expiry of a scope change, the exception states (outline A-2; OD-W5-06).
- Whether the single FIX-SVC-002 should be split (W5-C8).
- Whether the Phase G domains Commerce and Operations are expected to be exercised in Wave 5; the catalog has no Wave 5 row for them, so the plan treats them as not built and the roadmap's payment-adjustment half as Wave 6 evidence (W5-C6, OD-W5-04).
- Whether FIX-TECH-014, 015 and 018 belong in Wave 5; the catalog says so and the outline follows it (G-14).

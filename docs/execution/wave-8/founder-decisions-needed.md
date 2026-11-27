# FIXORA
# Founder Decisions Needed for Wave 8

**Status:** OPEN. Drafted 2026-11-27 with the Wave 8 outline and the proposed sequence. Nothing here is decided.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number, window, list, role holder and wording is the founder's or counsel's; each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such, "None" where it is the founder's, counsel's or a commercial choice), and a fail-closed placeholder that stands until it is decided.
**Kinds.** Each entry is marked with its kind. Under the owner's standing rule (2026-11-03), **sequencing, evidence, process and product-mechanics** questions are adopted by the lead at the recommended option and reported; **spend, vendors, legal, money thresholds, privacy and security-authority** questions are asked. Governance (approving a sequence or a catalog change) is the owner's.

## 1. What the founder must decide (needs-owner summary)

**Blocks opening the wave (FIX-OPS-001 and the lane heads):**

1. **OD-W8-01**, approve the sequence, the outline, the proposed exit gate and the catalog corrections W8-C1 to W8-C14 (owner; governance).
2. **OD-W8-02**, only if Wave 8 is to start before Wave 7 is complete: may group 1 run beside Waves 5 to 7 (owner; sequence, asked because it is part of approving the sequence; precedent OD-W7-02).

Nothing else blocks FIX-OPS-001. OD-W8-12 (retention) shapes its retention class and has a placeholder that lets it start.

**Blocks a later step, not the start:**

3. **OD-W8-03** (staff roles and scopes) before FIX-OPS-002 is planned for build and before the proposed FIX-ID-009; **OD-W8-04** (a second person for high-impact actions) before FIX-OPSW-011, 008 and 009.
4. **OD-W8-06** (what staff may see) before FIX-OPSW-004 and 003; **OD-W8-07** (internal notes) before FIX-OPSW-010 lets staff write notes; **OD-W8-08** (audit access) before the proposed FIX-PLAT-009 and FIX-OPSW-012, FIX-MGMT-013.
5. **OD-W8-05** (FD-15 and SLA targets) before FIX-OPSW-013 shows anything beyond a case's age.
6. **OD-W8-09** (market administration scope) before FIX-MGMT-002 adds any create or activate control; **OD-W8-11** before any waitlist count appears in Management.
7. **OD-W8-13** (owner actions: hostnames, Cloudflare Access, allow-lists) before any Staging browser run and before rule R-1 can be lifted.

**Blocks nothing at build (placeholders stand):** OD-W8-10 and OD-W8-12 (counsel); the product mechanics OD-W8-14 to 28, which the lead adopts at the recommended option and reports, OD-W8-14 confirmed in the round because FIX-OBS-003 left "what makes a failure operationally material for an OpsCase" with the owner.

### 1.1 The interview: twelve questions that open the wave, in order

Asked as one short round (the founder-decision interview format), each with the options and the engineering recommendation below:

1. **Approve the Wave 8 plan, its six new rows and moving campaigns and analytics to Wave 9?** (OD-W8-01) A: approve all; B: approve the dependency fixes and the six rows, keep FIX-MGMT-010 and 011 in Wave 8; C: keep the catalog as is. Unblocks every row.
2. **Start now beside Waves 5 to 7, or wait?** (OD-W8-02) A: start group 1 now inside the shared three-slot limit, earlier waves first; B: start only the staff sign-in work (FIX-SEC-005) and the Management screens over existing routes; C: wait for Wave 7.
3. **Who on the Fixora team gets which staff powers?** (OD-W8-03) A: keep one administrator role for the pilot; B: add an operations agent role (cases, queues, dispatch, reviews, no money, no policy, no role changes) beside the administrator; C: the full role set of ADR-0012 with market scope.
4. **Does a second person have to approve risky staff actions, and which ones?** (OD-W8-04) A: one person with a reason and a fresh sign-in; B: a second person for a list the founder names (for example money actions and account closure); C: a second person for every manual action.
5. **Support hours, who is on the escalation roster, and response targets (FD-15)?** (OD-W8-05) A: name them now; B: no targets in Wave 8, screens show how long each case has waited; C: name the roster now, targets later.
6. **What may staff see about a customer when they search or open a case?** (OD-W8-06) A: identifiers and the facts the case needs, with anything sensitive shown only on request and logged; B: full customer and home details for every staff member; C: identifiers only.
7. **Internal notes: may staff write free text about customers and technicians, and who reads it?** (OD-W8-07) A: free text, staff only, never shown to customers, kept until a retention period is named; B: a fixed list of note reasons only; C: no notes in Wave 8.
8. **Who may read the audit history?** (OD-W8-08) A: administrators only, and every read is itself logged; B: every staff member, logged; C: nobody through a screen in Wave 8.
9. **May the Management app create and open new markets in Wave 8?** (OD-W8-09) A: no, manage the existing pilot market only; B: create markets and regions but open them only on the founder's word; C: create and open from the app.
10. **May staff send messages to customers or technicians from the Operations app?** (OD-W8-10) A: no, a person phones as today; B: in-app notices only, from fixed templates; C: also email once counsel answers.
11. **Send counsel one short annex on operations records (retention of cases and notes, staff messaging, what staff may see)?** (OD-W8-12 with OD-W8-06, 07, 10) A: yes, engineering drafts it, the owner sends it; B: ask later.
12. **Confirm which automation failures open a case for a person.** (OD-W8-14) A: every failure that today ends in "a person must act", from the list in OD-W8-14; B: only dispatch, credential and notification failures first; C: the founder names a list.

Suggested later: OD-W8-11 (waitlist count display) with the Management screens; OD-W8-13 is a set of owner actions at the lead's cue, not a question. OD-W8-15 to 28 are product mechanics the lead adopts under the standing rule.

Carried from earlier registers and relevant here (references only, section 3): OD-W2-05, OD-W3-11, OD-W4-01, OD-W5-02, OD-W6-08, OD-W7-19 (the interim fallbacks Wave 8 replaces), OD-SVC-003-02 (the staff close), OD-OPSW-001-01 and -02, OD-OPSW-005-02 and -03 (b), OD-ID-005-02, HOME6-F2, G-SUP-006-1, OD-FUL-008-01, OD-0012-3, FIX-PLAT-006 P-10, FD-09, FD-14 F-4, FD-15.

## 2. Register

### (a) Founder and owner decisions

### OD-W8-01 Approve the package, the exit gate, catalog corrections W8-C1 to W8-C14 and the specification amendments (owner; governance; precedent OD-W7-01, OD-W6-01)

- **Question.** May the 30 Wave 8 rows carry the real dependencies of outline section 2; may the six new rows of W8-C3 to W8-C8 be added (FIX-SEC-005, FIX-PLAT-009, FIX-ID-009, FIX-SUP-007, FIX-RISK-014, FIX-SVC-007); may FIX-MGMT-010 and 011 move to Wave 9 (W8-C9, W8-C10); may the Wave 8 exit gate be read as outline section 1 proposes (W8-C13); and may the specifications be amended at planning (outline section 9)?
- **Why.** The catalog's column lists `-` for 24 rows (outline G-1); no row carries FIX-SEC-004 Part 4, without which no staff screen may be used with real data (G-2); the workbenches need server reads no row builds (G-3); two rows sit on Wave 9 domains (G-4).
- **Blocks.** Opening the wave (entry gates 1 and 3).
- **Options.** (A) Approve W8-C1 to W8-C14 as proposed: Wave 8 = 34, Wave 9 = 17, catalog = 248. (B) Approve W8-C1 to W8-C8 and W8-C11 to W8-C14; keep FIX-MGMT-010 and 011 in Wave 8 as the last rows, waiting for Wave 9 domains (Wave 8 = 36). (C) Keep the catalog and treat the outline as advisory: the workbenches would have to build domain code inside screens, and rule R-1 would have no owner.
- **Engineering recommendation.** A. B leaves two Wave 8 rows that cannot finish before Wave 9 and so holds the wave open.
- **Placeholder until decided (fails closed).** The catalog column is not edited; the sequence's real dependencies govern; the six proposed rows are unmet tokens, so the rows that depend on them cannot start; no specification is amended.

### OD-W8-02 Start timing: may Wave 8 begin beside Waves 5 to 7 (owner; sequence; asked with the sequence; precedent OD-W7-02)

- **Question.** Group 1 of outline section 5 (26 catalog rows and the six proposed rows) depends only on merged work. May it start once this round approves the package, while Waves 5 to 7 are running, or does Wave 8 wait for the Wave 7 exit gate?
- **Why.** "A later wave may start early only when its dependencies are satisfied and the architecture is stable" (progress report section 5). The staff screens replace the script that every Staging run of Waves 5 to 7 relies on, and the invited-user gates of OD-W5-02 option B and OD-W2-05 need them.
- **Blocks.** When FIX-OPS-001, FIX-MGMT-001, FIX-OPSW-006 and the proposed FIX-SEC-005 may start.
- **Options.** (A) Start group 1 now, inside the three-in-implementation limit shared with Waves 5 to 7, the earlier waves taking priority when both are ready. (B) Start only FIX-SEC-005 (if approved) and FIX-MGMT-001 to 005 now (they sit on existing routes), the rest after Wave 7. (C) Wait for the Wave 7 exit gate.
- **Engineering recommendation.** A: the lanes touch disjoint packages (`domains/operations`, `apps/operations`, `apps/management`); B if the founder wants the earlier waves' attention undivided. C delays the screens that invited users need.
- **Placeholder until decided (fails closed).** C: Wave 8 waits for the Wave 7 exit gate.

### OD-W8-03 Staff roles, scopes and who holds what (founder; security authority; ADR-0012 amendment; carried OD-0012-3)

- **Question.** Today one staff role exists, `platform_admin`, and it holds every staff permission (ADR-0012 R12; `platform/database/migrations/0007_identity-reference-data.sql`). ADR-0012 lists `ops_agent` and `market_admin` as "proposed default, Wave 8" and `ai_reviewer`, `finance_operator`, `risk_claims_operator` for their owning waves; "management; Founders/admin" is OD-0012-3. Which staff roles does Wave 8 seed, at which scope (platform or market), and which permissions does each hold? Who may assign roles?
- **Why.** Queue assignment grants nothing (invariant 5), so the role decides what a staff member can do. A `market` scope needs the R9 choice ("the route resolves the resource's market ... or a declared Customer & Identity port"), an ADR amendment. With one role every staff member can approve policy and assign roles.
- **Blocks.** FIX-OPS-002 (which permissions and holders), proposed FIX-ID-009, FIX-MGMT-012.
- **Options.** (A) `platform_admin` only for the pilot; every staff member is an administrator. (B) Add `ops_agent` (staff, platform scope for the pilot) holding the case, queue, dispatch, credential-review and reviewer reads and actions, but no money, policy, role or account-closure action; `platform_admin` keeps the rest. Market scope waits for a second market. (C) Seed the ADR-0012 set with market scope now (needs the R9 amendment and a market resolver on every staff route).
- **Engineering recommendation.** B: least privilege without the R9 work a single market does not need. Who holds each role is the founder's.
- **Placeholder until decided (fails closed).** A as today: no new role, every new Operations permission held by `platform_admin` only; nothing is granted to any other role.

### OD-W8-04 A second person for high-impact staff actions, including money (founder; security and money; carried from round 18 "whether a second person confirms a money action")

- **Question.** `ManualAction` runs `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED/FAILED/REJECTED` (specification section 5). Must the person who authorizes be different from the one who proposes, and for which kinds? Today PE-19 requires two people only for policy approval (ADR-0010), and the independence checks of Supply and Service Execution require a person independent of the company or job (FIX-SUP-006, OD-SVC-003-02).
- **Why.** Round 18 left "whether a second person confirms a money action" undecided; the Management App Specification says "Separation of duties can be introduced for selected changes".
- **Blocks.** FIX-OPSW-011 (which kinds need two people), FIX-OPSW-008, FIX-OPSW-009.
- **Options.** (A) One person, with a reason, a recent sign-in for power actions and the existing independence checks. (B) A second person authorizes the kinds the founder lists (for example any money action, account closure, an eligibility override); others are one person. (C) A second person for every manual action.
- **Engineering recommendation.** None on the list: it is a money and security authority choice. Engineering's view: B, with the list named by the founder; C slows every recovery and needs two staff on shift.
- **Placeholder until decided (fails closed).** Every manual action needs a second person who did not propose it; no money action can run at all (no Commerce route exists on `main`).

### OD-W8-05 FD-15 support hours, escalation roster, incident ownership, and response targets (founder values; FD-15 "Required before pilot", earliest Wave 8; carried OD-W2-05 turnaround target)

- **Question.** What are Fixora's support hours; who is on the escalation roster; who owns an incident; and what response or resolution target applies to each queue (the `SLA` entity, `SLAMonitor` job and `SLA_AT_RISK` event)?
- **Why.** FD-15 is OPEN with earliest wave 8 (progress report decision register). OD-W2-05 left the review turnaround "the founder's number"; FIX-OBS-003 left every "stuck" and backlog threshold with the owner. An SLA without a target is an invented threshold (Constitution section 13 rule 6).
- **Blocks.** FIX-OPSW-013 beyond showing age; FIX-OPS-004's `SLAMonitor` and `StaleCaseReminder`; routing outside support hours.
- **Options.** (A) Name hours, roster and targets now; they are entered as versioned configuration or policy, never constants. (B) No targets in Wave 8; screens show each case's age and the oldest per queue. (C) Name the roster and hours now, targets after the pilot's first weeks.
- **Engineering recommendation.** None on the values. Mechanism: whichever option, targets live in governed configuration (ADR-0010) so a value can be added without code.
- **Placeholder until decided (fails closed).** No SLA target exists; `SLAMonitor` computes nothing and publishes no `SLA_AT_RISK`; screens show age only; no reminder runs.

### OD-W8-06 What staff may see: search keys, customer and property context, evidence (founder; privacy; carried OD-ID-005-02)

- **Question.** When a staff member searches or opens a case, what may they see: names, addresses, contact details (once FIX-ID-008 holds them), property facts, diagnosis media and AI output, technician documents, household membership? May they search by name, address, email or phone, or by identifiers only? Is every view of sensitive detail recorded?
- **Why.** "Sensitive evidence displayed only when needed"; "Search results must honor authorization" (Operations App Specification section 17); "Internal notes, claims and customer context are least-privilege" (specification section 18). OD-ID-005-02 left a staff support view of households to "the wave that builds the operations screens, audited".
- **Blocks.** FIX-OPSW-004, FIX-OPSW-003; the household context of any workbench.
- **Options.** (A) By default identifiers, status and the facts the case needs; addresses, contact details and media shown on an explicit "reveal" that is audited; search by identifier and, for staff holding a named permission, by exact address or email. (B) Full detail for every staff member, every read audited. (C) Identifiers only; no free-text search.
- **Engineering recommendation.** A; counsel confirms with the FD-14 review (OD-W8-12 annex).
- **Placeholder until decided (fails closed).** C: search by exact identifier only; the timeline shows event kinds, times and identifiers, no personal detail; media only through the existing audited reviewer read.

### OD-W8-07 Internal notes (founder with counsel; privacy)

- **Question.** May staff write free-text `InternalNote`s about customers, technicians and jobs? Who may read them (the case's queue, all staff)? Are they ever shown to the person they are about, or included in a privacy export? How long are they kept?
- **Why.** Notes are personal data written by staff; a privacy export must "respect domain ownership and legal/retention constraints" (Constitution section 20 rule 9); "Audit payloads summarize change without copying unnecessary sensitive content" (specification section 15).
- **Blocks.** FIX-OPSW-010 writing notes; FIX-OPS-001's retention class for notes.
- **Options.** (A) Free text, staff only, never shown to customers, included in the person's privacy export as counsel advises, kept under a deferred retention class until a period is named. (B) A closed list of note reasons with no free text. (C) No notes in Wave 8.
- **Engineering recommendation.** A, with counsel's answer on export in the OD-W8-12 annex.
- **Placeholder until decided (fails closed).** B with an empty list: no note can be written; `AddInternalNote` refuses with a stable code.

### OD-W8-08 Audit history: who may read it and whether reading is recorded (founder; security; privacy)

- **Question.** `platform.audit_events` holds every privileged change across all domains and today has no read. Who may read it through FIX-OPSW-012 and FIX-MGMT-013: administrators only, the staff member's own actions, all staff? Is every audit read itself audited? Is free-text reason content shown?
- **Why.** Reading audit across domains exposes every domain's sensitive actions; reasons are free text marked RESTRICTED in places (`docs/implementation/FIX-RISK-012-plan.md`, D-13: "no free-text reason (RESTRICTED, left to the audit trail)").
- **Blocks.** Proposed FIX-PLAT-009; FIX-OPSW-012, FIX-MGMT-013.
- **Options.** (A) `platform_admin` only; every audit read writes its own audit row; reasons shown. (B) Every staff member reads audit of the records their role can act on; reads audited. (C) No screen; audit stays readable by engineering only.
- **Engineering recommendation.** A for the pilot.
- **Placeholder until decided (fails closed).** C: no audit read route exists.

### OD-W8-09 Market administration scope: manage the pilot market, or create and open new ones (founder; commercial, Constitution section 33 "initial launch markets/trades")

- **Question.** FIX-MGMT-002 can manage the market and region seeded by migration `0017` (rename, coverage lists, open, close). No command creates a market or a region or changes a market's status (`docs/implementation/home-market-after-coverage-change-plan.md`, F9). Should Wave 8 add create and activate commands so administrators can stand up new markets, and who may open one for bookings?
- **Why.** Which markets open is a commercial decision; any market-creating command must also apply the re-resolution rule of HMC-F2 (same plan, M8).
- **Blocks.** Any create or activate control in FIX-MGMT-002 (a Home Intelligence row would be needed).
- **Options.** (A) Wave 8 manages existing markets and regions only; creation waits for an expansion decision. (B) Add create commands (a new Home Intelligence row); a new market stays `INACTIVE` until the founder says open. (C) Create and open from the app.
- **Engineering recommendation.** A: the pilot is one cluster in one market (FD-01: six communities in the Richmond pocket, ZIPs 77406 and 77407, `docs/01-business/founder-decisions/FD-01-launch-corridor.md`); B when a second market is planned.
- **Placeholder until decided (fails closed).** A: no create or activate control; the screen shows the existing markets and regions.

### OD-W8-10 Staff messages to customers and technicians from Operations (founder with counsel; links OD-W7-03, OD-W7-12)

- **Question.** The Operations App Specification maps "Messages | Engagement | send via governed operations" and the payment and claim journeys end in "customer/technician communication". May staff send a message from a case in Wave 8, by which channel, with what content?
- **Why.** Engagement has no staff send command; email is switched off until counsel answers on consent and a provider is picked (OD-W7-03, OD-W7-15); content rules are counsel's (OD-W7-13).
- **Blocks.** Nothing if no; an Engagement row and counsel's wording if yes.
- **Options.** (A) No messages from Operations in Wave 8; a person phones as today, and the call is recorded as a note. (B) In-app notices from a fixed set of founder-approved templates through Engagement. (C) B plus email once OD-W7-12 is answered and email is switched on.
- **Engineering recommendation.** A for Wave 8; B as a later Engagement row.
- **Placeholder until decided (fails closed).** A: no send control exists in the Operations application.

### OD-W8-11 Waitlist demand in a Management screen (founder; privacy; carried HOME6-F2)

- **Question.** `GetWaitlistDemand` answers counts by ZIP and market with no user identifier. Must a count below a founder-named minimum be hidden before a Management screen shows it?
- **Why.** "whether waitlist demand counts need a minimum cell size before a Management screen shows them" (`docs/execution/wave-1/backlog.md`, follow-up HOME6-F2). A count of one in a small ZIP can point at a person.
- **Blocks.** Any waitlist count in FIX-MGMT-002 (and FIX-MGMT-011 if it stays).
- **Options.** (A) Hide counts below a founder-named minimum. (B) Show exact counts to administrators only, every read audited. (C) No demand view in Wave 8.
- **Engineering recommendation.** None on the number. A or C.
- **Placeholder until decided (fails closed).** C: no waitlist count is shown in Management.

### (b) Legal and counsel questions

### OD-W8-12 Retention and deletion of operations records (founder with counsel; FD-14 F-4; ADR-0017)

- **Question.** How long are cases, notes, manual actions, escalations and SLA records kept? What happens to them on account deletion, and when a claim or legal hold covers a related record? Are notes part of a privacy export?
- **Why.** FD-14 statement 8 covers outbox and dedupe markers only; ADR-0017 governs deletion with holds; Constitution section 33 lists retention durations as unresolved.
- **Blocks.** Nothing at build (deferred retention class); purging; any erasure pass for Operations.
- **Options.** (A) Deferred retention class for every `operations` table until a founder-and-counsel period is named; Operations joins the ADR-0017 participant contract; a short counsel annex (this entry with OD-W8-06, 07 and 10) drafted by engineering and sent by the owner. (B) Founder-named periods now (none proposed). (C) Keep everything until Wave 11.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** Records retained under a deferred class, never purged automatically; no Operations erasure pass is scheduled; no real person's data is held in `operations` while every account is a test account.

### (c) Owner actions (no new vendor; no new spend)

### OD-W8-13 Hostnames, Cloudflare Access and allow-lists for both staff applications (owner actions at the lead's cue; ADR-0015 follow-through; carried OD-OPSW-001-01 and -02)

- **Question.** ADR-0015 decided Cloudflare Access on the Fixora Cloudflare account, free tier, with the origin locked to Cloudflare, and that no hostname is bound before FIX-SEC-004 Part 4 and AC-14. Which hostnames do `operations-web` and `management-web` take on Development and Staging, which staff identities are on the Access policy, and does the owner confirm adding exactly those origins to `API_CORS_ALLOWED_ORIGINS` and to the identity provider's authorised domains?
- **Why.** Without them no staff screen runs on a deployed environment; today the staff script's sign-in uses a local console whose origin is added for one session only (`docs/runbooks/staff-script.md`, "Before a run").
- **Blocks.** Every Part 2 Staging run of Wave 8 and lifting rule R-1.
- **Options.** (A) Hosts on the same temporary zone as the other web roles, one origin per environment, no wildcard, no loopback outside Development, Access policy naming the staff by email. (B) Development only in Wave 8. (C) Defer hostnames to Wave 11.
- **Engineering recommendation.** A, at the lead's cue once FIX-SEC-005 is merged.
- **Placeholder until decided (fails closed).** No hostname is bound; the staff applications run locally only; rule R-1 stands.

### (d) Product mechanics the lead may auto-adopt (owner's standing rule; the lead reports what was adopted)

### OD-W8-14 Which automation failures open a case (product mechanics; confirmed in the round because FIX-OBS-003 left "operationally material" with the owner)

- **Question.** Which signals create or link an `OpsCase`, in which queue? Specification section 10 lists seven events; earlier waves route more to "a person" (outline H-16, A-2).
- **Why.** "Automation failure that requires human resolution creates or links an `OpsCase`" (specification section 20); FIX-OBS-003 recorded "what makes a failure operationally material for an OpsCase" as the owner's (`docs/implementation/FIX-OBS-003-plan.md`, line 15).
- **Blocks.** FIX-OPS-004 planned for build; FIX-VS-009's scenarios.
- **Options.** (A) Every signal that today ends in "a person must act": the seven events of section 10 as their producers exist, plus `SAFETY_ESCALATED`, `TECHNICIAN_SUSPENDED` (with open work) and `CREDENTIAL_EXPIRED`, plus the needs-person audit rows of Service Execution and Engagement once their owners publish an event for them; one case per subject and kind, deduplicated. (B) Only `MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED` and `NOTIFICATION_FAILED` first. (C) A founder-named list.
- **Engineering recommendation.** A. No threshold is involved: a case opens on the signal, never on a count.
- **Placeholder until decided (fails closed).** B: only the three events whose producers are merged open cases; every other signal stays where it is today (the lists and records the staff script reads).

### OD-W8-15 Queue model and routing (product mechanics; outline A-1, A-3)

- **Question.** Which queues exist; does `QueueRouting` assign a queue only or also a person; is the Diagnosis AI review queue an `OpsCase` or shown beside the Operations queues?
- **Options.** (A) One queue per case kind (dispatch, credential, service recovery, notification failure, safety, payment, complaint/claim as producers exist); routing assigns the queue only, a person takes or is assigned a case; the AI review queue stays Diagnosis's (`ListHumanReviewQueue`) and is shown as one tile on the home screen. (B) A single queue with filters. (C) Automatic assignment to a person by rule (needs FD-15 roster and hours).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** A without any automatic assignment.

### OD-W8-16 The minimal Operations surface before invited users (sequence; carried OD-W5-02 option B, OD-W4-01, OD-W6-08 option B, OD-W2-05)

- **Question.** OD-W5-02 decided "a minimal Operations action surface is pulled forward before any invited homeowner has real work performed"; OD-W4-01 left pulling FIX-OPSW-006 forward to a later sequencing decision; OD-W6-08 needs a payment screen before real money. Which Wave 8 screens make up that minimal surface, in what order?
- **Options.** (A) FIX-SEC-005, then FIX-OPSW-006 (dispatch), FIX-OPSW-007 (credentials), and FIX-OPSW-011 with FIX-SVC-007 (service exceptions and the staff close); FIX-OPSW-008 before real money (Wave 11). (B) The whole of lanes A and B before invited users. (C) Invited users on the staff script.
- **Engineering recommendation.** A (the sequence's order).
- **Placeholder until decided (fails closed).** No invited homeowner has real work performed until the screens of A are live (OD-W5-02 already says so).

### OD-W8-17 Manual-action kinds and mechanics (product mechanics; invariants 2, 3, 6; carried OD-SVC-003-02, OD-OPSW-005-03 (b))

- **Question.** Which manual actions exist, what does each call, and what happens on failure?
- **Options.** (A) A closed list of kinds, each mapped to exactly one existing owning-domain staff command through a declared port (ADR-0011); propose records the intent, the reason code and what will change; authorize checks the actor (and OD-W8-04); execute calls the command with an idempotency key; an ambiguous answer is `EXECUTING` until reconciled, never success (specification section 17); the first kinds are the dispatch takeover and assign, credential decisions, the eligibility override, the rejection-path confirm, the staff close (FIX-SVC-007) and, once built, the stranded-review hand-over (OD-OPSW-005-03 (b)). (B) Manual actions only record what a person did elsewhere (the script); no execute. (C) A generic command runner.
- **Engineering recommendation.** A. C would breach invariant 2.
- **Placeholder until decided (fails closed).** No kind exists; `ProposeManualAction` refuses every kind.

### OD-W8-18 Timeline mechanics (product mechanics; engineering; outline A-4)

- **Question.** Is `GetUnifiedTimeline` built from consumed events into an Operations projection (`TimelineProjection`), or read at query time from each domain's facade?
- **Options.** (A) A projection built from the registered events each domain already publishes, holding identifiers, kinds and times only, rebuilt from the outbox if lost; detail fetched from the owning domain on demand under OD-W8-06. (B) Query-time fan-out to every facade. (C) A mix: projection for ordering, fan-out for detail (A with detail reads).
- **Engineering recommendation.** C, which is A as written: no new technology, so no ADR (Constitution section 31); the projection never decides a command (invariant 4).
- **Placeholder until decided (fails closed).** No timeline; the case shows its own history only.

### OD-W8-19 Search mechanics (product mechanics; engineering; Initial Deployment Specification section 53)

- **Question.** How is `SearchOperationalEntities` built?
- **Options.** (A) PostgreSQL behind a `SearchService` port, as section 53 says, over identifiers and the keys OD-W8-06 allows, each domain answering its own lookup through its facade; no search engine. (B) A dedicated search engine (an ADR and a vendor). (C) No search; open records by identifier only.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** C.

### OD-W8-20 Realtime refresh (product mechanics; specification section 12)

- **Question.** How do queues refresh?
- **Options.** (A) SSE notices through `@fixora/platform-realtime` that say "something changed", followed by an authoritative refetch; a reconnect always refetches; no polling interval is invented. (B) Polling at an interval the plan names. (C) Manual refresh only.
- **Engineering recommendation.** A (FIX-OPSW-001 D7 already refused a timer as "an invented figure").
- **Placeholder until decided (fails closed).** C.

### OD-W8-21 Policy administration mechanics (product mechanics; ADR-0010; outline A-6)

- **Question.** How do FIX-MGMT-004 and 005 present policy authoring?
- **Options.** (A) Forms generated from each declared policy's own value schema, no free JSON; scope and effective period chosen from the server's lists; "simulation" is the server's validation (`ValidatePolicyVersion`) until a simulation command is specified; the PE-19 rule (the approver is not the author) shown and enforced by the server; in Development a sole administrator's self-approval needs a recorded reason (OD-0010-1). (B) Raw JSON editor with server validation. (C) Read-only screens; authoring stays on the script.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** C.

### OD-W8-22 Rollback of a governed change (product mechanics; carried FIX-RISK-002 H-11; outline A-7)

- **Question.** What does "rollback" mean for policy, markets, trades and roles?
- **Options.** (A) Rollback is a new governed change that restores the earlier values (for policy, a new version authored from the earlier one through the full lifecycle and PE-19); no history is edited and no new command is added. (B) A dedicated "reactivate the previous version" command (a Trust & Risk amendment and ADR-0010 note). (C) No rollback screen.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** C: the screens show history; restoring is done by authoring a change by hand.

### OD-W8-23 Trade and skill retirement (product mechanics; carried G-SUP-006-1, FIX-DIAG-010 H-3)

- **Question.** How is a mistyped or obsolete trade or skill code handled?
- **Options.** (A) A retire flag: retired codes are hidden from new choices and refused for new results (`listTradeCodes` answers active codes only), kept for history; no rename, no delete; retiring is a power action with a reason. (B) Delete unused codes. (C) No remedy.
- **Engineering recommendation.** A (the remedy the FIX-SUP-006 record names).
- **Placeholder until decided (fails closed).** C, as today.

### OD-W8-24 New staff power actions (process; ADR-0014 list; "Changing this list is otherwise the founder's", `apps/api/src/staff-routes.test.ts`)

- **Question.** Wave 8 adds staff commands (manual-action execute, the staff close, retirement, any role and market change). Which need a sign-in within 15 minutes?
- **Options.** (A) Every new command that changes another person's access, money, eligibility or a governed value is a power action, added to the list with the founder told, as FIX-RISK-012, FIX-SUP-006 and FIX-FUL-008 did. (B) Only those the founder names. (C) None.
- **Engineering recommendation.** A (fail closed: the stricter rule pending the owner's word).
- **Placeholder until decided (fails closed).** A.

### OD-W8-25 Staff notifications (product mechanics; Operations App Specification section 13)

- **Question.** Case assigned, SLA approaching, critical escalations: in-app only, or also email or SMS?
- **Options.** (A) In-app queue signals and badge counts only in Wave 8; no external channel. (B) Email to the roster (needs OD-W7-15's provider and OD-W8-05's roster). (C) None.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** A.

### OD-W8-26 Analytics and accessibility baseline for the staff applications (product mechanics; precedent OD-W7-21)

- **Question.** Which events do the staff applications emit, and which accessibility checks gate the build?
- **Options.** (A) The section 15 event names of each specification carrying identifiers and categories only, never case text, through the observability abstraction (FIX-OBS-002), no vendor; automated axe checks plus a recorded keyboard and screen-reader pass per screen; Chromium plus one other desktop browser. (B) A plus a founder-named retention. (C) Defer analytics.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** Only A's fields are emitted; nothing leaves the observability abstraction.

### OD-W8-27 The staff script after the screens (process)

- **Question.** When does each leg stop using `scripts/staff/staff-call.mjs`?
- **Options.** (A) A leg moves to its screen once the screen is live on Staging and has passed its part of FIX-VS-009; the script stays for Development and Staging proofs and for any leg without a screen, never gains a Production target, and its runbook says per leg which path is current. (B) Retire the script at the Wave 8 exit. (C) Keep it as the primary path.
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** A.

### OD-W8-28 Shared staff shell and the backend-for-frontend shape (engineering; ADR-0013 amendment option C)

- **Question.** Do the two staff applications share one access-gate and session layer, and where does the backend-for-frontend live?
- **Options.** (A) Extract the FIX-OPSW-001 gate, settings and draft store into a shared client package used by both apps; each app hosts its own backend-for-frontend inside its Next.js server (ADR-0013 option C "inside `apps/operations` with no new deployable", extended to `apps/management`), with the Constitution check the ADR amendment asks for. (B) Copy the gate into `apps/management`. (C) A shared backend-for-frontend deployable (a new service: an ADR).
- **Engineering recommendation.** A.
- **Placeholder until decided (fails closed).** B for FIX-MGMT-001's build; no deployable is added.

## 3. Carried from earlier waves (references only; each stays open or decided in its own register)

- **OD-W2-05** (case review: alpha script, FIX-OPSW-001 and 005 before the beta; turnaround target open): Wave 8 lifts R-1 through FIX-SEC-005; the target is OD-W8-05.
- **OD-W3-11** (credential review by audited script; W3-C4): FIX-OPSW-007 with FIX-SUP-007.
- **OD-W4-01** (dispatch by audited script; pulling FIX-OPSW-006 forward left to a later decision): OD-W8-16.
- **OD-W5-02** (option A now, option B before invited users) and its note of 2026-11-25: FIX-SVC-007, FIX-PLAT-009, FIX-OPSW-011, OD-W8-16.
- **OD-SVC-003-02** (staff close, decided round 21; reasons list and retention not decided): FIX-SVC-007; the reasons are OD-W8-17's list, named by the founder.
- **OD-W6-08** (script now, screen before real money; second person not decided): FIX-OPSW-008, OD-W8-04. **OD-W6-15** and **OD-W6-16** (complaints, claims; OPEN): FIX-OPSW-009.
- **OD-W7-19** (delivery-failure fallback, lead-adopted) and **FIX-ENG-004 H-6**: FIX-OPS-004 Part A.
- **OD-OPSW-001-01, -02** (hostnames, allow-lists; open): OD-W8-13. **OD-OPSW-005-02** (approved lists read; when counsel's lists exist) and **OD-OPSW-005-03 (b)** (stranded review hand-over; adopted, not built): OD-W8-17.
- **OD-ID-005-02** (staff support view of households): OD-W8-06.
- **HOME6-F2** (waitlist cell size): OD-W8-11. **HMC-F2** (market creation must re-resolve): OD-W8-09.
- **G-SUP-006-1** and **FIX-DIAG-010 H-3** (trade retirement): OD-W8-23, FIX-SUP-007.
- **FIX-RISK-002 H-11** (no rollback command): OD-W8-22.
- **OD-FUL-008-01** (a suspension flags a visit under way, which no operation resolves): carried; not decided here.
- **OD-0012-3** (management and founder roles) and ADR-0012 R9 (market scope): OD-W8-03.
- **FIX-PLAT-006 P-10** (catalog owner of FIX-MGMT-004 and 005): W8-C12.
- **FD-09** (quality suspension thresholds), **FD-14 F-4** (retention of other classes), **FD-15** (support roster): out of Wave 8's build except as OD-W8-05 and OD-W8-12 reference them.

## 4. Ambiguities in the sources the founder may wish to clarify

- Whether "quality management" (progress report, Wave 8 description) was meant for Wave 8; no row names it and FD-09 is OPEN (W8-C13).
- Whether campaigns and marketplace analytics were meant to ship before the Growth and Intelligence domains (W8-C9, W8-C10).
- Whether an AI review is an Operations case or stays a Diagnosis queue (OD-W8-15).
- Whether the Management console may create markets before an expansion decision (OD-W8-09).

# FIXORA
# Founder Decisions Needed for Wave 8

**Status:** DECIDED for the opening round. Drafted 2026-11-27 with the Wave 8 outline and the sequence; the owner answered OD-W8-01 to 08, 11, 12, 14 and 16 (with OD-0012-3 and the messaging part of OD-W8-10) in founder round 23 (2026-11-27), recorded in `docs/01-business/founder-decisions/founder-round-23.md`. The lead adopted OD-W8-15 and OD-W8-17 to 28 at the recommended option under the standing rule. OD-W8-09 and OD-W8-10 (beyond its counsel part) are deferred; OD-W8-13 is owner actions at the lead's cue. The values the round did not name (the money amount for a second person, the waitlist minimum count, the FD-15 values, every retention period) stay undecided and keep their fail-closed placeholders.
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Every number, window, list, role holder and wording is the founder's or counsel's; each decision has options with trade-offs, an engineering recommendation where engineering can responsibly give one (labelled as such, "None" where it is the founder's, counsel's or a commercial choice), and a fail-closed placeholder that stands until it is decided.
**Kinds.** Each entry is marked with its kind. Under the owner's standing rule (2026-11-03), **sequencing, evidence, process and product-mechanics** questions are adopted by the lead at the recommended option and reported; **spend, vendors, legal, money thresholds, privacy and security-authority** questions are asked. Governance (approving a sequence or a catalog change) is the owner's.

## 1. What the founder must decide (needs-owner summary)

> **Answered in founder round 23 (2026-11-27).** The summary and the interview below are kept as asked; each register entry in section 2 carries its **Decided** or **Adopted** line. Still open: the money amount (OD-W8-04), the waitlist minimum count (OD-W8-11), the FD-15 values (OD-W8-05), the retention periods (OD-W8-12, counsel), OD-W8-09 and OD-W8-10 (deferred), and the owner actions of OD-W8-13.

**Blocks opening the wave (FIX-OPS-001 and the lane heads):**

1. **OD-W8-01**, approve the sequence, the outline, the proposed exit gate and the catalog corrections W8-C1 to W8-C14 (owner; governance).
2. **OD-W8-02**, only if Wave 8 is to start before Wave 7 is complete: may group 1 run beside Waves 5 to 7 (owner; sequence, asked because it is part of approving the sequence; precedent OD-W7-02).

Nothing else blocks FIX-OPS-001. OD-W8-12 (retention) shapes its retention class and has a placeholder that lets it start.

**Blocks a later step, not the start:**

3. **OD-W8-03** (staff roles and scopes, with the carried OD-0012-3) before FIX-OPS-002 is planned for build, before the proposed FIX-ID-009 and before FIX-MGMT-001 admits any role other than `platform_admin`; **OD-W8-04** (a second person for high-impact actions) before FIX-OPSW-011, 008 and 009.
4. **OD-W8-06** (what staff may see) before FIX-OPSW-004 and 003 and before the proposed FIX-ID-009 lists users; **OD-W8-07** (internal notes) before FIX-OPSW-010 lets staff write notes; **OD-W8-08** (audit access) before the proposed FIX-PLAT-009 and FIX-OPSW-012, FIX-MGMT-013.
5. **OD-W8-05** (FD-15 and SLA targets) before FIX-OPSW-013 shows anything beyond a case's age.
6. **OD-W8-11** before any waitlist count appears in Management. **OD-W8-09** (market administration scope) is deferred (asked when a second market is planned); until then FIX-MGMT-002 has no create or activate control.
7. **OD-W8-13** (owner actions: hostnames, Cloudflare Access, allow-lists) before any Staging browser run and before rule R-1 can be lifted.

**Blocks nothing at build (placeholders stand):** OD-W8-12 (counsel; the annex is asked in the round); OD-W8-09 and OD-W8-10 (deferred, section 1.2); OD-W8-14, asked in the round because FIX-OBS-003 left "what makes a failure operationally material for an OpsCase" with the owner, but its placeholder lets FIX-OPS-004 build; the product mechanics OD-W8-15 and OD-W8-17 to 28, which the lead adopts at the recommended option and reports. OD-W8-16 is not auto-adoptable (OD-W4-01: pulling FIX-OPSW-006 forward "returns to the owner later as its own sequencing decision"); it is asked with OD-W8-02.

### 1.1 The interview: eight questions that open the wave, in order

Asked as one short round (the founder-decision interview format). Each question gives the options in plain words with what each costs, and marks the recommended option; where the choice is a money, security or privacy authority, the mark is engineering's view and the founder decides. Nothing is decided until the founder answers. **Answers, founder round 23 (2026-11-27):** 1 A, 2 A, 3 B, 4 B (the list: policy version approval and staff role changes; the money amount not named), 5 B, 6 A (waitlist sub-choice a; the minimum not named), 7 A, 8 A.

1. **Approve the Wave 8 plan?** (OD-W8-01: the order, the exit gate, the six new rows, the dependency fixes, the specification notes.)
   - **A (recommended): approve all, and move campaigns and analytics to Wave 9.** Wave 8 becomes 34 rows and can finish on its own. Cost: two Management screens arrive a wave later, but they have nothing to show until Wave 9 builds the data behind them anyway.
   - **B: approve, but keep campaigns and analytics in Wave 8.** Wave 8 becomes 36 rows. Cost: Wave 8 cannot close until Wave 9 builds the Growth and Intelligence parts, so it stays open.
   - **C: no change to the catalog.** Cost: the screens would have no server reads to call, and nobody would own the staff sign-in work that keeps the staff apps offline today (rule R-1).

2. **Start now, and which staff screens must exist before invited homeowners?** (OD-W8-02 with OD-W8-16.)
   - **A (recommended; you asked for maximum parallel work): start group 1 now inside the shared slot limit, with staff sign-in (FIX-SEC-005), dispatch (FIX-OPSW-006), credentials (FIX-OPSW-007) and service exceptions (FIX-OPSW-011) first, as the screens needed before invited users.** Cost: Wave 8 competes with Waves 5 to 7 for build slots and review time; the earlier waves keep priority when both are ready. The payment screen still waits for real money (Wave 11).
   - **B: start only staff sign-in and the Management screens now.** Cost: lower load on the earlier waves, but dispatch, credentials and service exceptions stay on the staff script longer, and invited users wait for them.
   - **C: wait for Wave 7 to finish.** Cost: nothing new to manage now, but the screens invited users need come last, and every Staging run keeps using the slow script.

3. **Who on the Fixora team gets which staff powers?** (OD-W8-03, with OD-W8-08 and the carried OD-0012-3.)
   - **A: one administrator role for everyone.** Simplest. Cost: every staff member can do everything, including approving policy, changing roles and reading the full audit history.
   - **B (recommended): add an operations-agent role (cases, queues, dispatch, credential reviews; no money, policy, role changes or account closure) beside the administrator, with the audit history readable by administrators only, every read logged.** Least privilege for a one-market pilot. Cost: one more role to assign and an amendment to ADR-0012 (it lists this role at market scope; B uses platform scope until a second market). No separate read-only "management" role yet (OD-0012-3), since its dashboards are proposed for Wave 9.
   - **C: the full role set of ADR-0012, by market, now.** Cost: the most separation, but a market check on every staff route, work a single market does not need yet.

4. **Must a second person approve risky staff actions?** (OD-W8-04.)
   - **A: one person, with a recorded reason and a fresh sign-in.** Fastest recovery. Cost: no second pair of eyes on closures, overrides or money.
   - **B (engineering's view; your call): a second person for a short list you name now (for example account closure, an eligibility override); for money, a second person above an amount you name before real money moves in Wave 11.** Cost: two staff needed for the listed actions; until you name the amount, money stays test money under the round 18 fallback.
   - **C: a second person for every manual action.** Cost: the safest, but every fix needs two people on shift and slows recovery.

5. **Support hours, escalation roster and response targets (FD-15)?** (OD-W8-05.)
   - **A: name hours, roster and targets now.** Screens can then warn when a case is at risk. Cost: needs your numbers today; they go into governed settings, never code.
   - **B (recommended): age only for now.** Screens show how long each case has waited and the oldest per queue; no "at risk" warning and no automatic reminder. Cost: no warning before a case is late; the FD-15 values are still due before the pilot.
   - **C: name the roster and hours now, targets after the first pilot weeks.** Cost: routing can respect hours, but there are still no warnings.

6. **What may staff see about a customer when they search or open a case?** (OD-W8-06, with OD-W8-11 as a sub-choice.)
   - **A (recommended): identifiers, status and the facts the case needs; addresses, contact details and photos shown only on an explicit "reveal" that is logged; search by identifier, and by exact address or email for staff holding a named permission.** Cost: one extra click for sensitive detail; counsel confirms in the annex (question 7).
   - **B: full customer and home details for every staff member, every read logged.** Cost: faster to work, but every staff member sees everything.
   - **C: identifiers only, no free-text search.** Cost: the most private, but staff must already know the record's identifier.
   - **Sub-choice, waitlist counts in Management (OD-W8-11):** (a, recommended) none shown until you name a minimum count below which a number is hidden; (b) exact counts for administrators only, logged; (c) hide counts below a minimum you name now. A count of one in a small ZIP can point at a person.

7. **Internal notes and the counsel annex.** (OD-W8-07 with OD-W8-12 and the messaging part of OD-W8-10.)
   - **A (recommended): staff may write free-text notes (staff only, never shown to customers), and engineering drafts one short counsel annex for you to send, covering how long cases and notes are kept, whether notes go into a privacy export, what staff may see, and staff messaging to customers.** Cost: notes are personal data written by staff; they are kept under a "deferred" retention class and never purged until counsel and you name a period.
   - **B: a fixed list of note reasons, no free text.** Cost: less personal data, but staff cannot record what actually happened.
   - **C: no notes in Wave 8.** Cost: staff keep context outside the system, which is worse for privacy and handover.

8. **Which automation failures open a case for a person?** (OD-W8-14.)
   - **A (recommended): every failure that today ends in "a person must act"** (the specification's seven events as their producers exist, plus safety escalations, a suspended technician with open work, an expired credential, and the needs-person records once their owners publish an event for them); one case per subject and kind, never a duplicate, and no count threshold. Cost: more cases to staff from day one.
   - **B: only dispatch, credential and notification failures first.** Cost: fewer cases, but the other failures stay on lists a person must remember to check.
   - **C: you name the list.** Cost: your time now; nothing builds beyond B until you do.

Not asked now: OD-W8-13 is a set of owner actions at the lead's cue, not a question; OD-W8-15 and OD-W8-17 to 28 are product mechanics the lead adopts at the recommended option and reports.

### 1.2 Deferred (registered, not in the opening round; placeholders unchanged)

- **OD-W8-09, market administration scope.** Asked when a second market is planned. Placeholder unchanged: FIX-MGMT-002 manages the existing pilot market and regions only; no create or activate control.
- **OD-W8-10, staff messages to customers and technicians.** Not asked now; its counsel part travels in the OD-W8-12 annex (question 7). Placeholder unchanged: no send control in the Operations application; a person phones as today.

Carried from earlier registers and relevant here (references only, section 3): OD-W2-05, OD-W3-11, OD-W4-01, OD-W5-02, OD-W6-08, OD-W7-19 (the interim fallbacks Wave 8 replaces), OD-SVC-003-02 (the staff close), OD-OPSW-001-01 and -02, OD-OPSW-005-02 and -03 (b), OD-ID-005-02, HOME6-F2, G-SUP-006-1, OD-FUL-008-01, OD-0012-3, FIX-PLAT-006 P-10, FD-09, FD-14 F-4, FD-15.

## 2. Register

### (a) Founder and owner decisions

### OD-W8-01 Approve the package, the exit gate, catalog corrections W8-C1 to W8-C14 and the specification amendments (owner; governance; precedent OD-W7-01, OD-W6-01)

- **Decided, founder round 23 (2026-11-27): A.** All of W8-C1 to W8-C14 approved, including the six new rows (FIX-SEC-005, FIX-PLAT-009, FIX-ID-009, FIX-SUP-007, FIX-RISK-014, FIX-SVC-007; W8-C3 takes the new-row form, Part 4 of FIX-SEC-004 moving to FIX-SEC-005); FIX-MGMT-010 and 011 move to Wave 9. Wave 8 = 34, Wave 9 = 17, catalog = 248. The catalog edit (W8-C1 to W8-C12) lands with the six new rows' requirement files in `docs/requirements/wave-8/`; FIX-MGMT-010 and 011 move to `docs/requirements/wave-9/`. **Later change, founder round 24 (2026-11-27, PR #473):** FIX-MGMT-009 moves from Wave 9 to Wave 10 (W10-C4), so Wave 9 = 16 and the catalog 249 once both packages merge.

- **Question.** May the 30 Wave 8 rows carry the real dependencies of outline section 2; may the six new rows of W8-C3 to W8-C8 be added (FIX-SEC-005, FIX-PLAT-009, FIX-ID-009, FIX-SUP-007, FIX-RISK-014, FIX-SVC-007); may FIX-MGMT-010 and 011 move to Wave 9 (W8-C9, W8-C10); may the Wave 8 exit gate be read as outline section 1 proposes (W8-C13); and may the specifications be amended at planning (outline section 9)?
- **Why.** The catalog's column lists `-` for 25 rows (outline G-1); FIX-SEC-004 Part 4 (with AC-11, AC-12, AC-14), without which no staff screen may be used with real data, is still written into FIX-SEC-004's requirement while the row is DONE for Parts 1 and 3 only (G-2, W8-C3 proposes moving it to FIX-SEC-005 or reopening it under FIX-SEC-004); the workbenches need server reads no row builds (G-3); two rows sit on Wave 9 domains (G-4).
- **Blocks.** Opening the wave (entry gates 1 and 3).
- **Options.** (A) Approve W8-C1 to W8-C14 as proposed: Wave 8 = 34, Wave 9 = 17, catalog = 248. (B) Approve W8-C1 to W8-C8 and W8-C11 to W8-C14; keep FIX-MGMT-010 and 011 in Wave 8 as the last rows, waiting for Wave 9 domains (Wave 8 = 36). (C) Keep the catalog and treat the outline as advisory: the workbenches would have to build domain code inside screens, and rule R-1 would have no owner.
- **Engineering recommendation.** A. B leaves two Wave 8 rows that cannot finish before Wave 9 and so holds the wave open.
- **Placeholder (superseded by the decision).** Until the catalog pull request merges, the catalog column is not edited and the sequence's real dependencies govern; the six approved rows are written as requirement files before any row that depends on them starts.

### OD-W8-02 Start timing: may Wave 8 begin beside Waves 5 to 7 (owner; sequence; asked with the sequence; precedent OD-W7-02)

- **Decided, founder round 23 (2026-11-27): A.** Group 1 starts now inside the shared slot limit the lead sessions run, shared with Waves 5 to 7; the earlier waves keep priority when both are ready. Order of the first screens: OD-W8-16.

- **Question.** Group 1 of outline section 5: 26 rows need nothing from Waves 5-7 or 9, counting FIX-OPS-004 Part A only and assuming the six proposed rows are approved (about 12 of them wait for a proposed row that is not built; the staff-close kind of FIX-OPS-002 and FIX-OPSW-011 waits for the Wave 5 follow-up of OD-SVC-003-02). May it start once this round approves the package, while Waves 5 to 7 are running, or does Wave 8 wait for the Wave 7 exit gate?
- **Why.** "A later wave may start early only when its dependencies are satisfied and the architecture is stable" (progress report section 5). The staff screens replace the script that every Staging run of Waves 5 to 7 relies on, and the invited-user gates of OD-W5-02 option B and OD-W2-05 need them.
- **Blocks.** When FIX-OPS-001, FIX-MGMT-001, the first part of FIX-OPSW-006 (its case link waits for FIX-OPS-002) and the proposed FIX-SEC-005 may start. Asked together with OD-W8-16 (which screens come before invited users).
- **Options.** (A) Start group 1 now, inside the shared slot limit the lead sessions run, shared with Waves 5 to 7, the earlier waves taking priority when both are ready. (B) Start only FIX-SEC-005 (if approved) and FIX-MGMT-001 to 005 now (they sit on existing routes), the rest after Wave 7. (C) Wait for the Wave 7 exit gate.
- **Engineering recommendation.** A: the lanes touch disjoint packages (`domains/operations`, `apps/operations`, `apps/management`); B if the founder wants the earlier waves' attention undivided. C delays the screens that invited users need.
- **Placeholder (superseded by the decision).** None: group 1 may start.

### OD-W8-16 The minimal Operations surface before invited users (owner; sequence; ASKED with OD-W8-02, not auto-adoptable because OD-W4-01 returns the FIX-OPSW-006 pull-forward to the owner as its own sequencing decision; carried OD-W5-02 option B, OD-W4-01, OD-W6-08 option B, OD-W2-05)

- **Decided, founder round 23 (2026-11-27): A.** FIX-SEC-005, then FIX-OPSW-006 (dispatch), FIX-OPSW-007 (credentials) and FIX-OPSW-011 with FIX-SVC-007 (service exceptions) come first, as the screens needed before invited users; FIX-OPSW-008 before real money (Wave 11). This answers the OD-W4-01 pull-forward.

- **Question.** OD-W5-02 decided "a minimal Operations action surface is pulled forward before any invited homeowner has real work performed"; OD-W4-01 left pulling FIX-OPSW-006 forward to a later sequencing decision; OD-W6-08 needs a payment screen before real money. Which Wave 8 screens make up that minimal surface, in what order?
- **Options.** (A) FIX-SEC-005, then FIX-OPSW-006 (dispatch), FIX-OPSW-007 (credentials), and FIX-OPSW-011 with FIX-SVC-007 (service exceptions; the staff close as a kind once its Wave 5 follow-up merges); FIX-OPSW-008 before real money (Wave 11). (B) The whole of lanes A and B before invited users. (C) Invited users on the staff script.
- **Engineering recommendation.** A (the sequence's order). Not auto-adopted: OD-W4-01 returns the FIX-OPSW-006 pull-forward to the owner as its own sequencing decision, so this is asked with OD-W8-02.
- **Rule that stands.** No invited homeowner has real work performed until the screens of A are live (OD-W5-02 already says so).

### OD-W8-03 Staff roles, scopes and who holds what (founder; security authority; ADR-0012 amendment; carried OD-0012-3)

- **Decided, founder round 23 (2026-11-27): B.** `ops_agent` is added beside `platform_admin`, holding cases, queues, dispatch and credential reviews; no money, policy, role-change or account-closure action. Platform scope until a second market, amending ADR-0012 (line 102, `ops_agent` "staff, market"), with FIX-ID-009. Audit history: administrators only, every read logged (OD-W8-08 A). **OD-0012-3 answered: not now**; no `management` role is seeded and FIX-MGMT-001's gate admits `platform_admin`. Who holds each role is the owner's when staff are added.

- **Question.** Today one staff role exists, `platform_admin`, and it holds every staff permission (ADR-0012 R12; `platform/database/migrations/0007_identity-reference-data.sql`). ADR-0012 lists `ops_agent` and `market_admin` as "proposed default, Wave 8" and `ai_reviewer`, `finance_operator`, `risk_claims_operator` for their owning waves; "management; Founders/admin" is OD-0012-3. Which staff roles does Wave 8 seed, at which scope (platform or market), and which permissions does each hold? Who may assign roles?
- **Why.** Queue assignment grants nothing (invariant 5), so the role decides what a staff member can do. A `market` scope needs the R9 choice ("the route resolves the resource's market ... or a declared Customer & Identity port"), an ADR amendment. With one role every staff member can approve policy and assign roles.
- **Blocks.** FIX-OPS-002 (which permissions and holders), proposed FIX-ID-009, FIX-MGMT-012.
- **Options.** (A) `platform_admin` only for the pilot; every staff member is an administrator. (B) Add `ops_agent` holding the case, queue, dispatch, credential-review and reviewer reads and actions, but no money, policy, role or account-closure action; `platform_admin` keeps the rest, and the audit history is readable by administrators only (OD-W8-08). B seeds `ops_agent` at **platform** scope, which **amends ADR-0012** (its role table, line 102, has `ops_agent` as "staff, market"; an amendment, not a note). Market scope waits for a second market. (C) Seed the ADR-0012 set with market scope now (needs the R9 amendment and a market resolver on every staff route).
- **Carried gate: OD-0012-3.** ADR-0012 (line 144) leaves open whether "management" (founders) is a role distinct from `platform_admin`, with the default "a distinct read-mostly `management` role, so dashboards carry no admin write authority", and records that it **blocks FIX-MGMT-001**. It is asked with this question. Placeholder: no `management` role is seeded and FIX-MGMT-001's gate admits `platform_admin` only.
- **Engineering recommendation.** B: least privilege without the R9 work a single market does not need. On OD-0012-3, no separate `management` role in Wave 8 (the read-mostly dashboards it is for are FIX-MGMT-011, proposed for Wave 9). Who holds each role is the founder's.
- **Until FIX-ID-009 seeds `ops_agent` with the ADR-0012 amendment:** every new Operations permission is held by `platform_admin` only and nothing is granted to any other role.

### OD-W8-04 A second person for high-impact staff actions, including money (founder; security and money; carried from the Wave 6 register, OD-W6-06 and OD-W6-08)

- **Decided, founder round 23 (2026-11-27): B, with the founder's list.** A second person, different from the proposer, authorizes **policy version approval** and **staff role changes**. Not on the list: **account closure** and an **eligibility override** are one person with a recorded reason and a fresh sign-in. **Money:** a second person above an amount the owner names before real money moves (Wave 11); until then test money only (round 18 fallback). **The amount is not decided.** Until it is named, money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule; no second-person requirement for money is assumed.

- **Question.** `ManualAction` runs `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED/FAILED/REJECTED` (specification section 5). Must the person who authorizes be different from the one who proposes, and for which kinds? For money, is the second person required for every money action or only above an amount, and what is that amount? Today PE-19 requires two people only for policy approval (ADR-0010), and the independence checks of Supply and Service Execution require a person independent of the company or job (FIX-SUP-006, OD-SVC-003-02).
- **Why.** The Wave 6 register leaves it open: "Whether a second person must approve above an amount is the founder's number; none is proposed" (`docs/execution/wave-6/founder-decisions-needed.md`, OD-W6-06, line 103) and "Whether a second person must confirm a money action is the founder's choice" (OD-W6-08, line 123); round 18 decided the script-now, screen-before-real-money fallback and not this. The Management App Specification says "Separation of duties can be introduced for selected changes".
- **Blocks.** FIX-OPSW-011 (which kinds need two people), FIX-OPSW-008, FIX-OPSW-009.
- **Options.** (A) One person, with a reason, a recent sign-in for power actions and the existing independence checks. (B) A second person authorizes the kinds the founder lists now (for example account closure, an eligibility override); others are one person; for money, the amount above which a second person is needed is named by the founder before real money moves (Wave 11), and until then every money action is test money under the round 18 fallback. (C) A second person for every manual action.
- **Engineering recommendation.** None on the list or the amount: it is a money and security authority choice. Engineering's view: B; C slows every recovery and needs two staff on shift.
- **What the server enforces.** Policy version approval and staff role changes need a second person who did not propose them; account closure and an eligibility override are one person with a recorded reason and a fresh sign-in; any other manual-action kind is one person with a reason unless the founder adds it to the list. **Money:** money actions follow OD-W6-08 (round 18: a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); a second person for money applies above the owner's amount, which is not yet named; the placeholder is unchanged from OD-W6-08 and Wave 8 adds no money rule. No money action runs on real money.

### OD-W8-05 FD-15 support hours, escalation roster, incident ownership, and response targets (founder values; FD-15 "Required before pilot", earliest Wave 8; carried OD-W2-05 turnaround target)

**Founder direction 2026-12-28** (`docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). Safety, disputes and financial exceptions must reach a person. It names no hours, people or targets, so the FD-15 values stay open (C-19).

- **Decided, founder round 23 (2026-11-27): B, age only for now.** No at-risk warning, no automatic reminder. **The FD-15 values are not decided** and are still due before the pilot.

- **Question.** What are Fixora's support hours; who is on the escalation roster; who owns an incident; and what response or resolution target applies to each queue (the `SLA` entity, `SLAMonitor` job and `SLA_AT_RISK` event)?
- **Why.** FD-15 is OPEN with earliest wave 8 (progress report decision register). OD-W2-05 left the review turnaround "the founder's number"; FIX-OBS-003 left every "stuck" and backlog threshold with the owner. An SLA without a target is an invented threshold (Constitution section 13 rule 6).
- **Blocks.** FIX-OPSW-013 beyond showing age; FIX-OPS-004's `SLAMonitor` and `StaleCaseReminder`; routing outside support hours.
- **Options.** (A) Name hours, roster and targets now; they are entered as versioned configuration or policy, never constants. (B) No targets in Wave 8; screens show each case's age and the oldest per queue. (C) Name the roster and hours now, targets after the pilot's first weeks.
- **Engineering recommendation.** None on the values. For Wave 8, B ("age only for now"), which needs no value; the FD-15 values are still due before the pilot. Mechanism: whichever option, targets live in governed configuration (ADR-0010) so a value can be added without code.
- **Placeholder (stands; matches the decision until the FD-15 values are named).** No SLA target exists; `SLAMonitor` computes nothing and publishes no `SLA_AT_RISK`; screens show age only; no reminder runs.

### OD-W8-06 What staff may see: search keys, customer and property context, evidence (founder; privacy; carried OD-ID-005-02)

- **Decided, founder round 23 (2026-11-27): A.** Identifiers, status and case facts by default; address, contact details and photos only on an explicit logged reveal; search by identifier, and by exact address or email for staff holding a named permission. Counsel confirms in the annex (OD-W8-12).

- **Question.** When a staff member searches or opens a case, what may they see: names, addresses, contact details (once FIX-ID-008 holds them), property facts, diagnosis media and AI output, technician documents, household membership? May they search by name, address, email or phone, or by identifiers only? Is every view of sensitive detail recorded?
- **Why.** "Sensitive evidence displayed only when needed"; "Search results must honor authorization" (Operations App Specification section 17); "Internal notes, claims and customer context are least-privilege" (specification section 18). OD-ID-005-02 left a staff support view of households to "the wave that builds the operations screens, audited".
- **Blocks.** FIX-OPSW-004, FIX-OPSW-003; the household context of any workbench.
- **Options.** (A) By default identifiers, status and the facts the case needs; addresses, contact details and media shown on an explicit "reveal" that is audited; search by identifier and, for staff holding a named permission, by exact address or email. (B) Full detail for every staff member, every read audited. (C) Identifiers only; no free-text search.
- **Engineering recommendation.** A; counsel confirms with the FD-14 review (OD-W8-12 annex).
- **Placeholder (superseded by the decision).** A as decided; until the named search permission is declared and held, search is by exact identifier only.

### OD-W8-07 Internal notes (founder with counsel; privacy)

- **Decided, founder round 23 (2026-11-27): A.** Free-text notes, staff only, never shown to customers, under a deferred retention class (never purged until counsel and the owner name a period). Whether notes go into a privacy export is a counsel question in the OD-W8-12 annex; until counsel answers, no export is changed and the question stays open in the plan. **The retention period is not decided.**

- **Question.** May staff write free-text `InternalNote`s about customers, technicians and jobs? Who may read them (the case's queue, all staff)? Are they ever shown to the person they are about, or included in a privacy export? How long are they kept?
- **Why.** Notes are personal data written by staff; a privacy export must "respect domain ownership and legal/retention constraints" (Constitution section 20 rule 9); "Audit payloads summarize change without copying unnecessary sensitive content" (specification section 15).
- **Blocks.** FIX-OPSW-010 writing notes; FIX-OPS-001's retention class for notes.
- **Options.** (A) Free text, staff only, never shown to customers, included in the person's privacy export as counsel advises, kept under a deferred retention class until a period is named. (B) A closed list of note reasons with no free text. (C) No notes in Wave 8.
- **Engineering recommendation.** A, with counsel's answer on export in the OD-W8-12 annex.
- **Placeholder (superseded by the decision).** A: free-text notes, staff only, deferred retention class; the privacy-export question waits for counsel.

### OD-W8-08 Audit history: who may read it and whether reading is recorded (founder; security; privacy)

- **Decided, founder round 23 (2026-11-27), with OD-W8-03: A.** `platform_admin` only; every audit read writes its own audit row.

- **Question.** `platform.audit_events` holds every privileged change across all domains and today has no read. Who may read it through FIX-OPSW-012 and FIX-MGMT-013: administrators only, the staff member's own actions, all staff? Is every audit read itself audited? Is free-text reason content shown?
- **Why.** Reading audit across domains exposes every domain's sensitive actions; reasons are free text marked RESTRICTED in places (`docs/implementation/FIX-RISK-012-plan.md`, D-13: "no free-text reason (RESTRICTED, left to the audit trail)").
- **Blocks.** Proposed FIX-PLAT-009; FIX-OPSW-012, FIX-MGMT-013.
- **Options.** (A) `platform_admin` only; every audit read writes its own audit row; reasons shown. (B) Every staff member reads audit of the records their role can act on; reads audited. (C) No screen; audit stays readable by engineering only.
- **Engineering recommendation.** A for the pilot.
- **Placeholder (superseded by the decision).** A; until FIX-PLAT-009 merges no audit read route exists.

### OD-W8-09 Market administration scope: manage the pilot market, or create and open new ones (founder; commercial, Constitution section 33 "initial launch markets/trades"; DEFERRED: not in the opening round, asked when a second market is planned)

- **Deferred, not asked in founder round 23 (2026-11-27).** The placeholder stands.

- **Question.** FIX-MGMT-002 can manage the market and region seeded by migration `0017` (rename, coverage lists, open, close). No command creates a market or a region or changes a market's status (`docs/implementation/home-market-after-coverage-change-plan.md`, F9). Should Wave 8 add create and activate commands so administrators can stand up new markets, and who may open one for bookings?
- **Why.** Which markets open is a commercial decision; any market-creating command must also apply the re-resolution rule of HMC-F2 (same plan, M8).
- **Blocks.** Any create or activate control in FIX-MGMT-002 (a Home Intelligence row would be needed).
- **Options.** (A) Wave 8 manages existing markets and regions only; creation waits for an expansion decision. (B) Add create commands (a new Home Intelligence row); a new market stays `INACTIVE` until the founder says open. (C) Create and open from the app.
- **Engineering recommendation.** A: the pilot is one cluster in one market (FD-01: six communities in the Richmond pocket, ZIPs 77406 and 77407, `docs/01-business/founder-decisions/FD-01-launch-corridor.md`); B when a second market is planned.
- **Placeholder until decided (fails closed).** A: no create or activate control; the screen shows the existing markets and regions.

### OD-W8-10 Staff messages to customers and technicians from Operations (founder with counsel; links OD-W7-03, OD-W7-12; DEFERRED: not in the opening round; the messaging question goes to counsel in the OD-W8-12 annex so the answer is ready when this is asked)

- **Deferred, not asked in founder round 23 (2026-11-27),** except its counsel part, which travels in the OD-W8-12 annex (OD-W8-07 answer). The placeholder stands.

- **Question.** The Operations App Specification maps "Messages | Engagement | send via governed operations" and the payment and claim journeys end in "customer/technician communication". May staff send a message from a case in Wave 8, by which channel, with what content?
- **Why.** Engagement has no staff send command; email is switched off until counsel answers on consent and a provider is picked (OD-W7-03, OD-W7-15); content rules are counsel's (OD-W7-13).
- **Blocks.** Nothing if no; an Engagement row and counsel's wording if yes.
- **Options.** (A) No messages from Operations in Wave 8; a person phones as today, and the call is recorded as a note. (B) In-app notices from a fixed set of founder-approved templates through Engagement. (C) B plus email once OD-W7-12 is answered and email is switched on.
- **Engineering recommendation.** A for Wave 8; B as a later Engagement row.
- **Placeholder until decided (fails closed).** A: no send control exists in the Operations application.

### OD-W8-11 Waitlist demand in a Management screen (founder; privacy; carried HOME6-F2)

- **Decided, founder round 23 (2026-11-27): option A (the interview's sub-choice a).** No waitlist count is shown in Management until the owner names a minimum count below which a number is hidden. **The minimum is not decided.**

- **Question.** `GetWaitlistDemand` answers counts by ZIP and market with no user identifier. Must a count below a founder-named minimum be hidden before a Management screen shows it?
- **Why.** "whether waitlist demand counts need a minimum cell size before a Management screen shows them" (`docs/execution/wave-1/backlog.md`, follow-up HOME6-F2). A count of one in a small ZIP can point at a person.
- **Blocks.** Any waitlist count in FIX-MGMT-002 (and FIX-MGMT-011 if it stays).
- **Options.** (A) Hide counts below a founder-named minimum. (B) Show exact counts to administrators only, every read audited. (C) No demand view in Wave 8.
- **Engineering recommendation.** None on the number. A or C.
- **Placeholder (stands until the minimum is named).** No waitlist count is shown in Management.

### (b) Legal and counsel questions

### OD-W8-12 Retention and deletion of operations records (founder with counsel; FD-14 F-4; ADR-0017)

- **Decided, founder round 23 (2026-11-27), with OD-W8-07: A.** Deferred retention class for every `operations` table; Operations joins the ADR-0017 participant contract; engineering drafts one short counsel annex (case and note retention, notes in a privacy export, staff visibility, staff messaging to customers) for the owner to send. **No period is decided**; counsel's answers remain open.

- **Question.** How long are cases, notes, manual actions, escalations and SLA records kept? What happens to them on account deletion, and when a claim or legal hold covers a related record? Are notes part of a privacy export?
- **Why.** FD-14 statement 8 covers outbox and dedupe markers only; ADR-0017 governs deletion with holds; Constitution section 33 lists retention durations as unresolved.
- **Blocks.** Nothing at build (deferred retention class); purging; any erasure pass for Operations.
- **Options.** (A) Deferred retention class for every `operations` table until a founder-and-counsel period is named; Operations joins the ADR-0017 participant contract; a short counsel annex (this entry with OD-W8-06, 07 and 10) drafted by engineering and sent by the owner. (B) Founder-named periods now (none proposed). (C) Keep everything until Wave 11.
- **Engineering recommendation.** A.
- **Placeholder (stands until counsel and the owner name a period).** Records retained under a deferred class, never purged automatically; no Operations erasure pass is scheduled; no real person's data is held in `operations` while every account is a test account.

### (c) Owner actions (no new vendor; no new spend)

### OD-W8-13 Hostnames, Cloudflare Access and allow-lists for both staff applications (owner actions at the lead's cue; ADR-0015 follow-through; carried OD-OPSW-001-01 and -02)

- **Owner actions at the lead's cue** (not asked in founder round 23 (2026-11-27)), once FIX-SEC-005 is merged. The placeholder stands until they are done.
- **Decided by the owner, 2026-12-02 (decision card in the Management lane's thread): A.** Hosts for `operations-web` and `management-web` on Development and Staging, on the same temporary zone as the other web roles, one origin per environment, behind Cloudflare Access with a policy naming the staff by email. The hostnames themselves, the Access policy's emails and the owner's steps (FIX-SEC-005 plan section 7) are still to be done; the placeholder stands until they are, and FIX-SEC-005 Part 3 binds the hosts. The sign-out on sleep and redeploy (G-SEC-005-3) is not decided here.

- **Question.** ADR-0015 decided Cloudflare Access on the Fixora Cloudflare account, free tier, with the origin locked to Cloudflare, and that no hostname is bound before FIX-SEC-004 Part 4 and AC-14. Which hostnames do `operations-web` and `management-web` take on Development and Staging, which staff identities are on the Access policy, and does the owner confirm adding exactly those origins to `API_CORS_ALLOWED_ORIGINS` and to the identity provider's authorised domains?
- **Why.** Without them no staff screen runs on a deployed environment; today the staff script's sign-in uses a local console whose origin is added for one session only (`docs/runbooks/staff-script.md`, "Before a run").
- **Blocks.** Every Part 2 Staging run of Wave 8 and lifting rule R-1.
- **Options.** (A) Hosts on the same temporary zone as the other web roles, one origin per environment, no wildcard, no loopback outside Development, Access policy naming the staff by email. (B) Development only in Wave 8. (C) Defer hostnames to Wave 11.
- **Engineering recommendation.** A, at the lead's cue once FIX-SEC-005 is merged.
- **Placeholder until decided (fails closed).** No hostname is bound; the staff applications run locally only; rule R-1 stands.

### (d) Product mechanics the lead may auto-adopt (owner's standing rule; the lead reports what was adopted)

### OD-W8-14 Which automation failures open a case (product mechanics; confirmed in the round because FIX-OBS-003 left "operationally material" with the owner)

- **Decided, founder round 23 (2026-11-27): A.** Every failure that today ends in "a person must act" opens a case: the seven events of section 10 as their producers exist, `SAFETY_ESCALATED`, `TECHNICIAN_SUSPENDED` with open work, `CREDENTIAL_EXPIRED`, and the needs-person records once their owners publish an event; one case per subject and kind, no duplicates, no count threshold.

- **Question.** Which signals create or link an `OpsCase`, in which queue? Specification section 10 lists seven events; earlier waves route more to "a person" (outline H-16, A-2).
- **Why.** "Automation failure that requires human resolution creates or links an `OpsCase`" (specification section 20); FIX-OBS-003 recorded "what makes a failure operationally material for an OpsCase" as the owner's (`docs/implementation/FIX-OBS-003-plan.md`, line 15).
- **Blocks.** No build: FIX-OPS-004 builds the placeholder's consumers and adds the others the answer names; FIX-VS-009's scenarios follow the answer. Asked in the round (not auto-adopted) because "operationally material" is the owner's.
- **Options.** (A) Every signal that today ends in "a person must act": the seven events of section 10 as their producers exist, plus `SAFETY_ESCALATED`, `TECHNICIAN_SUSPENDED` (with open work) and `CREDENTIAL_EXPIRED`, plus the needs-person audit rows of Service Execution and Engagement once their owners publish an event for them; one case per subject and kind, deduplicated. (B) Only `MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED` and `NOTIFICATION_FAILED` first. (C) A founder-named list.
- **Engineering recommendation.** A. No threshold is involved: a case opens on the signal, never on a count.
- **Placeholder (superseded by the decision).** A: FIX-OPS-004 consumes every named signal whose producer is merged; a needs-person record opens a case once its owner publishes an event for it, and until then stays where it is today.

### OD-W8-15 Queue model and routing (product mechanics; outline A-1, A-3)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Which queues exist; does `QueueRouting` assign a queue only or also a person; is the Diagnosis AI review queue an `OpsCase` or shown beside the Operations queues?
- **Options.** (A) One queue per case kind (dispatch, credential, service recovery, notification failure, safety, payment, complaint/claim as producers exist); routing assigns the queue only, a person takes or is assigned a case; the AI review queue stays Diagnosis's (`ListHumanReviewQueue`) and is shown as one tile on the home screen. (B) A single queue with filters. (C) Automatic assignment to a person by rule (needs FD-15 roster and hours).
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** A without any automatic assignment.

### OD-W8-17 Manual-action kinds and mechanics (product mechanics; invariants 2, 3, 6; carried OD-SVC-003-02, OD-OPSW-005-03 (b))

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Which manual actions exist, what does each call, and what happens on failure?
- **Options.** (A) A closed list of kinds, each mapped to exactly one existing owning-domain staff command through a declared port (ADR-0011); propose records the intent, the reason code and what will change; authorize checks the actor (and OD-W8-04); execute calls the command with an idempotency key; an ambiguous answer is `EXECUTING` until reconciled, never success (specification section 17); the first kinds are the dispatch takeover and assign, credential decisions, the eligibility override, the rejection-path confirm and, once built, the staff close (the Wave 5 follow-up of OD-SVC-003-02; no fee or refund consequence, round 21) and the stranded-review hand-over (OD-OPSW-005-03 (b)). The closed list of close reasons is the founder's (round 21, "Not decided here"), asked by whichever of the follow-up and FIX-OPS-002 builds the close first. (B) Manual actions only record what a person did elsewhere (the script); no execute. (C) A generic command runner.
- **Engineering recommendation.** A. C would breach invariant 2.
- **Placeholder (superseded by the adoption; kept for the record).** No kind exists; `ProposeManualAction` refuses every kind.

### OD-W8-18 Timeline mechanics (product mechanics; engineering; outline A-4)

- **Adopted by the lead at the recommended option (C (A as written))** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Is `GetUnifiedTimeline` built from consumed events into an Operations projection (`TimelineProjection`), or read at query time from each domain's facade?
- **Options.** (A) A projection built from the registered events each domain already publishes, holding identifiers, kinds and times only, rebuilt from the outbox if lost; detail fetched from the owning domain on demand under OD-W8-06. (B) Query-time fan-out to every facade. (C) A mix: projection for ordering, fan-out for detail (A with detail reads).
- **Engineering recommendation.** C, which is A as written: no new technology, so no ADR (Constitution section 31); the projection never decides a command (invariant 4).
- **Placeholder (superseded by the adoption; kept for the record).** No timeline; the case shows its own history only.

### OD-W8-19 Search mechanics (product mechanics; engineering; Initial Deployment Specification section 53)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** How is `SearchOperationalEntities` built?
- **Options.** (A) PostgreSQL behind a `SearchService` port, as section 53 says, over identifiers and the keys OD-W8-06 allows, each domain answering its own lookup through its facade; no search engine. (B) A dedicated search engine (an ADR and a vendor). (C) No search; open records by identifier only.
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** C.

### OD-W8-20 Realtime refresh (product mechanics; specification section 12)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** How do queues refresh?
- **Options.** (A) SSE notices through `@fixora/platform-realtime` that say "something changed", followed by an authoritative refetch; a reconnect always refetches; no polling interval is invented. (B) Polling at an interval the plan names. (C) Manual refresh only.
- **One exception, 2026-12-26 (the lead).** The staff home reads its queue counts again about every 60 seconds while it is in view, so that a new incident is seen (`docs/implementation/G-OPS-004-10-plan.md` D-7). The interval is an engineering figure, not a response time. Every other staff screen stays without a timer.
- **Engineering recommendation.** A (FIX-OPSW-001 D7 already refused a timer as "an invented figure").
- **Placeholder (superseded by the adoption; kept for the record).** C.
- **Follow-up, not blocking, no owner question now (2026-12-25, review of #863).** A server notice for payment reads would let the payment's page read again by itself after "Check with the provider". Until then the page says to press Refresh.

### OD-W8-21 Policy administration mechanics (product mechanics; ADR-0010; outline A-6)

- **Adopted by the lead at the recommended option (A, including the preview route in FIX-RISK-014)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** How do FIX-MGMT-004 and 005 present policy authoring?
- **Options.** (A) Forms generated from each declared policy's own value schema, no free JSON; scope and effective period chosen from the server's lists; "simulation" is the existing `previewPolicy` query (`domains/trust-risk/src/application/queries/preview-policy.ts`; FIX-RISK-002 D10; ADR-0010 PE-22, and the Management App Specification's "simulation is a PE-22 preview"), the evaluation without persistence, given a staff route and permission by FIX-RISK-014 as FIX-RISK-002 hand-off H-12 requires, beside the server's validation (`ValidatePolicyVersion`); the PE-19 rule (the approver is not the author) shown and enforced by the server; in Development a sole administrator's self-approval needs a recorded reason (OD-0010-1). (B) Raw JSON editor with server validation. (C) Read-only screens; authoring stays on the script.
- **Engineering recommendation.** A, including the preview route in FIX-RISK-014. If the preview is not adopted, the record says so and simulation is validation only.
- **Placeholder (superseded by the adoption; kept for the record).** C; no preview route.

### OD-W8-22 Rollback of a governed change (product mechanics; carried FIX-RISK-002 H-11; outline A-7)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** What does "rollback" mean for policy, markets, trades and roles?
- **Options.** (A) Rollback is a new governed change that restores the earlier values (for policy, a new version authored from the earlier one through the full lifecycle and PE-19); no history is edited and no new command is added. (B) A dedicated "reactivate the previous version" command (a Trust & Risk amendment and ADR-0010 note). (C) No rollback screen.
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** C: the screens show history; restoring is done by authoring a change by hand.
- **Built (FIX-MGMT-014, `docs/implementation/FIX-MGMT-014-plan.md`, D-5 to D-7).** Policy: "Start a new draft from <version>" fills the draft form with that version's values and scope; it is sent as a new draft (`createPolicyVersion`) and goes through validation, approval and activation. Coverage: the list a replace took away is offered back as a new replace (gap G-MGMT-014-1: no read returns an older list). Roles: revoke. No command was added and no history is edited.

### OD-W8-23 Trade and skill retirement (product mechanics; carried G-SUP-006-1, FIX-DIAG-010 H-3)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** How is a mistyped or obsolete trade or skill code handled?
- **Options.** (A) A retire flag: retired codes are hidden from new choices and refused for new results (`listTradeCodes` answers active codes only), kept for history; no rename, no delete; retiring is a power action with a reason. (B) Delete unused codes. (C) No remedy.
- **Engineering recommendation.** A (the remedy the FIX-SUP-006 record names).
- **Placeholder (superseded by the adoption; kept for the record).** C, as today.

### OD-W8-24 New staff power actions (process; ADR-0014 list; "Changing this list is otherwise the founder's", `apps/api/src/staff-routes.test.ts`)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Wave 8 adds staff commands (manual-action execute, trade and skill retirement, eligibility-block create in FIX-RISK-014, any role and market change). Which need a sign-in within 15 minutes? (The staff close is the Wave 5 follow-up's command; that follow-up applies the same standing rule.)
- **Options.** (A) Every new command that changes another person's access, money, eligibility or a governed value is a power action, added to the list with the founder told, as FIX-RISK-012, FIX-SUP-006 and FIX-FUL-008 did. (B) Only those the founder names. (C) None.
- **Engineering recommendation.** A (fail closed: the stricter rule pending the owner's word).
- **Placeholder (superseded by the adoption; kept for the record).** A.

### OD-W8-25 Staff notifications (product mechanics; Operations App Specification section 13)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Case assigned, SLA approaching, critical escalations: in-app only, or also email or SMS?
- **Options.** (A) In-app queue signals and badge counts only in Wave 8; no external channel. (B) Email to the roster (needs OD-W7-15's provider and OD-W8-05's roster). (C) None.
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** A.

### OD-W8-26 Analytics and accessibility baseline for the staff applications (product mechanics; precedent OD-W7-21)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Which events do the staff applications emit, and which accessibility checks gate the build?
- **Options.** (A) The section 15 event names of each specification carrying identifiers and categories only, never case text, through the observability abstraction (FIX-OBS-002), no vendor; automated axe checks plus a recorded keyboard and screen-reader pass per screen; Chromium plus one other desktop browser. (B) A plus a founder-named retention. (C) Defer analytics.
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** Only A's fields are emitted; nothing leaves the observability abstraction.

### OD-W8-27 The staff script after the screens (process)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** When does each leg stop using `scripts/staff/staff-call.mjs`?
- **Options.** (A) A leg moves to its screen once the screen is live on Staging and has passed its part of FIX-VS-009; the script stays for Development and Staging proofs and for any leg without a screen, never gains a Production target, and its runbook says per leg which path is current. (B) Retire the script at the Wave 8 exit. (C) Keep it as the primary path.
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** A.

### OD-W8-28 Shared staff shell and the backend-for-frontend shape (engineering; ADR-0013 amendment option C)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03), reported in founder round 23 (2026-11-27).

- **Question.** Do the two staff applications share one access-gate and session layer, and where does the backend-for-frontend live?
- **Options.** (A) Extract the FIX-OPSW-001 gate, settings and draft store into a shared client package used by both apps; each app hosts its own backend-for-frontend inside its Next.js server (ADR-0013 option C "inside `apps/operations` with no new deployable", extended to `apps/management`), with the Constitution check the ADR amendment asks for. (B) Copy the gate into `apps/management`. (C) A shared backend-for-frontend deployable (a new service: an ADR).
- **Engineering recommendation.** A.
- **Placeholder (superseded by the adoption; kept for the record).** B for FIX-MGMT-001's build; no deployable is added.

### (e) Engineering gaps raised by requirement plans

### G-SEC-005-1 The staff session layer's provider calls are unverified against a live project (lead; raised by the FIX-SEC-005 plan, 2026-11-28)

- **Question.** The backend-for-frontend's server adapter (`platform/auth-stytch`, FIX-SEC-005 D10) calls the identity provider's backend API: the login-only email send, the code check, the session check without a duration, revocation, the user read and the authenticator calls. Their field names, the answer to an unknown address, the error types of a project without the authenticator setting, and whether a session check without a duration leaves the session's expiry alone are taken from the vendor's public reference. Do they hold on the real project?
- **Why.** No live project variables exist on `operations-web` (OD-W8-13 and the sealed variables of the FIX-SEC-005 plan section 7).
- **Blocks.** Lifting rule R-1 (the AC-14 live proof of FIX-SEC-005 Part 3 checks each call). Not the build.
- **Options.** (A) Check them in the AC-14 live proof and fix the adapter there. (B) Check them earlier against the Development project from an engineer's machine (needs the owner's variables locally).
- **Engineering recommendation.** A. A wrong guess fails closed (a person cannot sign in or pass the second factor), never open.
- **Placeholder until decided (fails closed).** A: R-1 stands; nothing is live.

### G-SEC-005-2 The staff session store is one process's memory (lead; raised by the FIX-SEC-005 plan, 2026-11-28)

- **Question.** The backend-for-frontend keeps each staff session in the memory of the application's Next.js process (FIX-SEC-005 D4). A restart signs every staff member out; a second replica would split the sessions between replicas. When the service runs more than one replica, does the store move to the existing Redis?
- **Why.** The FIX-SEC-004 plan (section 6.1 item 2) proposed memory for one replica; both staff services run one replica today.
- **Blocks.** Nothing today; any change that adds a replica to `operations-web` or `management-web`.
- **Options.** (A) Memory, one replica, a restart signs staff out. (B) Redis under the existing namespace scheme, a TTL no longer than the staff session limit, the provider authoritative, recorded in the change that adds the replica.
- **Engineering recommendation.** A now; B with the change that adds a replica.
- **Placeholder until decided (fails closed).** A.

### G-SEC-005-3 The staff web services sleep and redeploy, which signs staff out (owner input for FIX-SEC-005 Part 3; raised by the FIX-SEC-005 review, 2026-11-28)

- **Question.** Both Railway manifests set `sleepApplication: true` on `operations-web` (and `management-web`) and redeploy them on every merge that touches `platform/` or `packages/`. With the in-memory session store (G-SEC-005-2) every staff member is signed out after each idle sleep and after most merges. Before the live proof, does the owner turn sleep off for the two staff web services, or does the store move to Redis?
- **Why.** FIX-SEC-005 D4 keeps sessions in process memory; a sleeping or redeployed process forgets them.
- **Blocks.** Nothing at build; the usability of the staff applications once live (FIX-SEC-005 Part 3).
- **Options.** (A) Keep sleep on and accept sign-outs. (B) Turn sleep off for `operations-web` and `management-web` (spend; the owner's). (C) Move the store to Redis under the existing namespace scheme, a TTL no longer than the staff session limit, the provider authoritative (G-SEC-005-2 option B; engineering work, no new spend).
- **Engineering recommendation.** None on spend (B is the owner's); C is the engineering alternative.
- **Placeholder until decided (fails closed).** A: no manifest change; a staff member signs in again after a sleep or a redeploy.

### G-SEC-005-4 No rate limit on the staff email-code send (lead; raised by the FIX-SEC-005 re-review, 2026-11-28)

- **Question.** `POST /session/email-code` of the staff backend-for-frontend has no rate limit of its own. Unknown-address sends only push out each other (re-review F1), but a burst of sends to addresses the provider knows can evict real pending sign-ins from the bounded store, and each such send makes the provider email a code. Where is the send limited, and at what rate?
- **Why.** The application adds no limit (FIX-SEC-005 D4 bounds only the store); the provider applies its own per-address limits; Cloudflare Access (ADR-0015) keeps everyone but the named staff away once the host is bound.
- **Blocks.** Nothing at build; lifting rule R-1 should have the answer.
- **Options.** (A) Rely on Cloudflare Access in front of the host and the provider's own limits. (B) An edge rate limit on the path at Cloudflare (owner configuration). (C) An application limit in the layer using the platform rate limiter (engineering work).
- **Engineering recommendation.** A once the host is behind Access, with B or C if the live proof shows a need. No rate value is proposed here: a value is the owner's or set from evidence.
- **Placeholder until decided (fails closed).** A: no limit beyond Access and the provider's; R-1 stands until the host is behind Access.

### G-SEC-005-10 Access stops the certificate check of a staff host (owner; raised by the Staging run of 2026-12-29)

- **Status: OPEN.** Met on Staging on 2026-12-29 and passed by hand. It is expected again at every renewal, first from about 2027-02-27.
- **Question.** May the Access application leave one path public, `/.well-known/acme-challenge/*`, on the staff hosts, so that Railway can renew their certificates by itself?
- **Why.** With the proxy on, Access answers the certificate authority's check and Railway's certificate fails. ADR-0015 allows named staff only, so an open path is the owner's to approve.
- **Blocks.** Nothing today.
- **Options.** (A) A public path override for that path only, tested on one Staging host first. (B) A dated manual step at each renewal: proxy off, retry, proxy on, gate checked again. Comparison, steps and test: `docs/runbooks/staff-edge-access.md`, "The certificate of a staff host".
- **Engineering recommendation.** A, if the test proves it; B if it does not.
- **Placeholder until decided (fails closed).** B: no path is open.

### G-MGMT-001-1 No permission key means "may use Management" (engineering gap; raised by the FIX-MGMT-001 plan, 2026-11-28; OD-W8-03, OD-0012-3)

- **Question.** The Management gate admits a person whose effective permissions hold an entry key (ADR-0012 R19: navigation from permissions, never role names). No Management key exists. Should one be seeded?
- **Why.** OD-0012-3 was answered "not now" and the gate admits `platform_admin` only. FIX-MGMT-001 uses `policy-version.read`, which only `platform_admin` holds (migration 0020) and which OD-W8-03 B keeps from `ops_agent` (no policy action); a contract test in `apps/management` fails if the seed widens it.
- **Blocks.** Nothing now. A role other than `platform_admin` entering Management (a later answer to OD-0012-3).
- **Options.** (A) As built: `policy-version.read`. (B) A `management.access` key seeded to `platform_admin` with FIX-ID-009's staff roles (a migration), then a one-line change in `apps/management/src/lib/access.ts`.
- **Engineering recommendation.** A until OD-0012-3 is asked again; B with that answer.
- **Placeholder until decided (fails closed).** A: only `platform_admin` is admitted.

### G-MGMT-001-2 The Management shell is a copy of the Operations shell (engineering gap; raised by the FIX-MGMT-001 plan, 2026-11-28; OD-W8-28)

- **Question.** OD-W8-28 A (adopted) extracts the FIX-OPSW-001 gate, settings and draft store into one shared package. FIX-MGMT-001 carries a copy as the interim state under A, because the extraction is FIX-SEC-005's primary flow step 2, built in parallel, and rewrites `apps/operations`.
- **Blocks.** Nothing. FIX-SEC-005 folds both copies into the shared package; the differences are listed in `docs/implementation/FIX-MGMT-001-plan.md` section 3.2.
- **Placeholder until done.** Two copies, each tested.

### G-MGMT-001-3 One desktop browser in the staff browser suites (engineering gap; raised by the FIX-MGMT-001 plan, 2026-11-28; OD-W8-26)

- **Question.** OD-W8-26 A asks for Chromium plus one other desktop browser. The staff suites run Chromium only: the CI job installs Chromium, and a second browser adds Actions minutes and an install step.
- **Blocks.** FIX-MGMT-015 and FIX-OPSW-015 (the baselines that gate it).
- **Options.** (A) A second Playwright project (WebKit or Firefox) in both staff suites, installed in CI, at the baseline rows. (B) Earlier, with each screen row.
- **Engineering recommendation.** A.
- **Placeholder until decided.** Chromium only.

### G-RISK-014-1 The policy preview cannot simulate a draft version (lead item; raised by the FIX-RISK-014 plan; links OD-W8-21, FIX-MGMT-005)

- **Gap.** `previewPolicy` (OD-W8-21 A, the staff route `previewPolicy` of FIX-RISK-014) evaluates the version in force for a subject path; it never evaluates the values of a DRAFT or VALIDATED version. FIX-MGMT-005's "simulate" therefore shows what the current policy answers, beside `ValidatePolicyVersion`'s check of the draft.
- **What would close it.** A query that evaluates a named unactivated version's values without persistence: a specification amendment (section 8) and a requirement. Nothing is built for it.
- **Placeholder.** The preview answers for the version in force only.

### G-SVC-007-1 to G-SVC-007-3 (raised by `docs/implementation/FIX-SVC-007-plan.md` and its review)

- **G-SVC-007-1 (lead; engineering, canonical event registry; raised by `docs/implementation/FIX-SVC-007-plan.md`, D-11).** OD-W8-14 A opens a case for the Service Execution needs-person records "once their owning domains publish an event for them", and FIX-OPS-004 must not read another schema. FIX-SVC-007 builds the records (`service.needs_person_records`, `service.refused_completions`) and their staff lists, but no event for either is in the canonical registry (`docs/05-platform/canonical-event-registry.yaml`, `contracts/events/registry.json`), and a lane may not invent one. **Needed:** the event name(s) and payloads (ids and closed codes only) registered, then Service Execution appends them through the outbox in the transaction that writes each record. **Placeholder:** no event; the records are read through `listNeedsPersonRecords` and `listRefusedCompletions` (the OD-W8-14 placeholder: "until then stays where it is today"). Blocks the FIX-OPS-004 consumers of these two sources only.
- **G-SVC-007-2 (lead; engineering, abuse; raised by the FIX-SVC-007 review).** `CompleteWork` has no rate limit (no route binds a rate-limit bucket yet, FIX-SEC-002), and while no completion policy version is active every completion is refused and recorded in `service.refused_completions`, one row per new `Idempotency-Key`. **Risk:** the work order's own ACTIVE technician on a live assignment can add rows without bound by sending new keys; the table is append only and never purged (OD-W8-12), and the staff list grows with it. **Needed:** a rate-limit bucket on the technician routes (FIX-SEC-002's mechanism, with a rule the lead sets as a technical setting), or a cap per work order and basis. **Placeholder:** none; the risk stands, bounded by the small number of technicians.
- **G-SVC-007-3 (lead; engineering, staff read; raised by the FIX-SVC-007 review).** No staff route states a service request's assignment (the Fulfillment `/manage/service-requests/{requestId}/...` routes are candidates and commands; `getServiceRequest` is the household's), and the needs-person list does not answer it (FIX-SVC-002 D-19). **Needed:** a Fulfillment staff read of a request's assignments, for the creation records. **Placeholder:** the named engineer reads `service.needs_person_records.assignment_id` read only (OD-W5-02 option A).

### G-OPS-001-1 No row owns the Operations account-erasure participant or its privacy-export section (lead; raised by the FIX-OPS-001 plan, 2026-11-28; OD-W8-12 A, OD-W8-07 A)

- **Question.** OD-W8-12 A says Operations joins the ADR-0017 participant contract, and OD-W8-07 leaves whether notes go into a privacy export to counsel. No Wave 8 row builds an Operations consumer of `USER_DELETION_DUE` or an Operations section of the privacy export: FIX-OPS-004 consumes failure signals only. Which row builds them, and how are notes handled, whose free text may name a person that no erasure by user id can find?
- **Why.** FIX-OPS-001 creates `operations` tables keyed by user ids (staff who acted, the subject of a case or a manual action by reference) and every table refuses DELETE (FIX-OPS-001 D-12). Without a participant, an activated erasure would leave those rows; Engagement's precedent is FIX-ENG-004's participant (`docs/runbooks/account-erasure.md`).
- **Blocks.** Activating account erasure for real users (the runbook now says so); nothing in the Wave 8 build.
- **Options.** (A) FIX-OPS-004 Part A gains the participant (the `USER_DELETION_DUE` consumer, a tombstone and an expand migration relaxing exactly the guards it needs), and the export section once counsel answers OD-W8-07. (B) A new Wave 8 or Wave 11 row for both. (C) Defer to Wave 11 with every account a test account until then.
- **Engineering recommendation.** A for the participant; the export section waits for counsel's OD-W8-07 answer.
- **Placeholder until decided (fails closed).** Nothing in `operations` is erased or exported; account erasure is not activated for real users before the participant exists (the OD-W8-12 placeholder already holds that no real person's data is in `operations` while every account is a test account).
- **Decided in part, founder round 31 (2026-11-29): the reporting half is built** (`docs/implementation/FIX-OPS-001-erasure-report-plan.md`): the consumer `operations.erasure-held-report` of `ACCOUNT_ERASURE_REQUESTED` writes one `account-erasure.held` audit row per account intent and generation naming every `operations` table held under its class; nothing is erased. **The erasure half stays open and blocks real customers** (relaxing the guards under ADR-0017, the rule for notes naming a person, the privacy-export section after OD-W8-07); the placeholder above stands for it.

## 3. Carried from earlier waves (references only; each stays open or decided in its own register)

- **OD-W2-05** (case review: alpha script, FIX-OPSW-001 and 005 before the beta; turnaround target open): Wave 8 lifts R-1 through FIX-SEC-005; the target is OD-W8-05.
- **OD-W3-11** (credential review by audited script; W3-C4): FIX-OPSW-007 with FIX-SUP-007.
- **OD-W4-01** (dispatch by audited script; pulling FIX-OPSW-006 forward left to a later decision): OD-W8-16.
- **OD-W5-02** (option A now, option B before invited users) and its note of 2026-11-25: the frozen-work-order list with the Wave 5 follow-up of OD-SVC-003-02; FIX-SVC-007 (needs-person read, refused completions); FIX-PLAT-009 (`job_failures`); FIX-OPSW-011; OD-W8-16.
- **OD-SVC-003-02** (staff close, decided round 21; no fee or refund consequence decided; reasons list and retention not decided): the close, its list of frozen work orders and the `CANCELLED`-edge amendment are a Wave 5 follow-up already queued with the Waves 5 and 6 lead (round 21 "What follows" item 3; owner item 6, 2026-11-26), not a Wave 8 row; Wave 8 offers the close as a manual-action kind (OD-W8-17). The reasons list goes to the founder from whichever builds the close first.
- **OD-W6-08** (script now, screen before real money; second person not decided): FIX-OPSW-008, OD-W8-04. **OD-W6-15** and **OD-W6-16** (complaints, claims; OPEN): FIX-OPSW-009.
- **OD-W7-19** (delivery-failure fallback, lead-adopted) and **FIX-ENG-004 H-6**: FIX-OPS-004 Part A.
- **OD-OPSW-001-01, -02** (hostnames, allow-lists; open): OD-W8-13. **OD-OPSW-005-02** (approved lists read; when counsel's lists exist) and **OD-OPSW-005-03 (b)** (stranded review hand-over; adopted, not built): OD-W8-17.
- **OD-ID-005-02** (staff support view of households): OD-W8-06.
- **HOME6-F2** (waitlist cell size): OD-W8-11. **HMC-F2** (market creation must re-resolve): OD-W8-09.
- **G-SUP-006-1** and **FIX-DIAG-010 H-3** (trade retirement): OD-W8-23, FIX-SUP-007.
- **FIX-RISK-002 H-11** (no rollback command): OD-W8-22.
- **OD-FUL-008-01** (a suspension flags a visit under way, which no operation resolves): carried; not decided here.
- **OD-0012-3** (management and founder roles; ADR-0012 line 144, "blocks FIX-MGMT-001") and ADR-0012 R9 (market scope): asked with OD-W8-03; a gate on FIX-MGMT-001 admitting any role beyond `platform_admin`.
- **FIX-PLAT-006 P-10** (catalog owner of FIX-MGMT-004 and 005): W8-C12.
- **FD-09** (quality suspension thresholds), **FD-14 F-4** (retention of other classes), **FD-15** (support roster): out of Wave 8's build except as OD-W8-05 and OD-W8-12 reference them.

## 4. Ambiguities in the sources the founder may wish to clarify

- Whether "quality management" (progress report, Wave 8 description) was meant for Wave 8; no row names it and FD-09 is OPEN (W8-C13).
- Whether campaigns and marketplace analytics were meant to ship before the Growth and Intelligence domains (W8-C9, W8-C10).
- Whether an AI review is an Operations case or stays a Diagnosis queue (OD-W8-15).
- Whether the Management console may create markets before an expansion decision (OD-W8-09, deferred).

## 5. Raised at planning: FIX-PLAT-009 (staff reads of audit events and job failures)

Registered by `docs/implementation/FIX-PLAT-009-plan.md` (section 4). Neither changes a decision above.

### OD-PLAT-009-01 Free-text reasons and change summaries in the audit read (founder; privacy; links OD-W8-06, OD-W8-08, OD-W8-12)

**2026-11-29 (founder, round 31): decided, option A** (`docs/01-business/founder-decisions/founder-round-31.md`).

**2026-12-01: built by FIX-MGMT-013** (`docs/implementation/FIX-MGMT-013-plan.md`, D-4): `revealAuditEvent`, permission `audit-event.reveal` (`platform_admin` only), each reveal audited without the text; a reason and a recent sign-in (OD-MGMT-013-01, section 20).

- **Question.** May a `platform_admin` see an audit row's free-text reason and its before and after summaries through the audit read, and if so, only on an explicit reveal that is itself logged?
- **Why.** OD-W8-08's option A text says "reasons shown", while OD-W8-06 A, decided in the same round, shows addresses, contact details and photos only on an explicit logged reveal; reasons are free text written by staff and marked RESTRICTED in places (`docs/implementation/FIX-RISK-012-plan.md`, D-13), and summaries are shaped by each writer, so either can hold personal detail. No decision says how a reveal of them works.
- **Blocks.** Any display of reasons or summaries in FIX-OPSW-012 and FIX-MGMT-013.
- **Options.** (A) A per-row reveal route (`audit-event.reveal`, `platform_admin` only, each reveal audited) returning the reason and summaries. (B) Reasons shown in the list, summaries never. (C) Neither, ever, through the staff read.
- **Engineering recommendation.** A, with counsel's view in the OD-W8-12 annex.
- **Placeholder until decided (fails closed).** Neither is ever selected by the read; each row states only `reason_recorded`, `before_recorded` and `after_recorded`.

### G-PLAT-009-1 Identifiers that are codes, not uuids (engineering)

- **Gap.** The reads return an identifier only when it is a uuid. The retention expiry job's `job_id` (a registry entry id such as `resolved-job-failure`), queue-assigned job ids and the resource id `risk-findings` of `risk_queue` are therefore returned as null and named in `withheld`.
- **Remedy.** A closed, tested list of code-shaped identifiers (the retention registry ids, the risk queue ids) that may be shown. No privacy decision is needed for registry codes.
- **Placeholder.** Withheld.

### G-PLAT-EVT-REDELIVER-1 A published event is never redelivered to a consumer that failed it (engineering; owner: platform (outbox/worker); raised by the FIX-RISK-009 withdrawal review, 2026-11-29; blocks live payouts)

- **Gap.** Once an event is published, nothing delivers it again to a consumer that failed it. The redispatch sweep treats a consumer as owed an event only when that consumer reads the event's version, has no marker and has **no open `platform.job_failures` record** for it (`apps/worker/src/redispatch.ts:164-170`, reading `READ_OPEN_JOB_FAILURE_KEYS_SQL`, `platform/outbox/src/dispatch-sql.ts:70-71`); a row nobody is owed is settled at once (`redispatch.ts:175-177,196-199`), and a row older than the cutoff is recorded `EVENT_REDISPATCH_EXPIRED` and settled (`redispatch.ts:178,183-199`). The sweep reads only rows not yet settled (`dispatch-sql.ts:65`). An open record exists whenever the worker refused the version (`EVENT_CONTRACT_VIOLATION`, `apps/worker/src/consumers.ts:307-312`) or the consumer exhausted its retries (`onExhausted` and `recordExhausted`, `consumers.ts:172-181,329-354`). Resolving the record only changes its status (`RESOLVE_JOB_FAILURE_SQL`, `dispatch-sql.ts:31-32`), and `retryParked` acts only on a row the dispatcher never published (`RETRY_PARKED_SQL`, `dispatch-sql.ts:20-21`: `published_at IS NULL`). Clearing `redispatch_settled_at` alone would not help while the record is open: the next sweep would find nobody owed and settle the row again. So any published event that a consumer refused, exhausted or that passed the cutoff is never applied by that consumer, by any supported path. Exception, by accident and not supported: while another consumer of the same event is still owed it, the row is not settled, and if the record is resolved in that window the sweep counts this consumer as owed again and republishes the event to it (`apps/worker/src/redispatch.ts:164-179,215-223`); once every other consumer has applied it (or the row passed the cutoff), the sweep never reads the row again. (Qualified 2026-11-29 in the G-COM-DEL-1 review, m-2.)
- **Consequence for the claim withdrawal (FIX-RISK-009).** A withdrawal's or a close's `CLAIM_CLOSED` whose `commerce.claim-closed` delivery exhausts its retries, or reaches a worker that does not read its version, leaves that claim's payout hold in place, with no supported replay. The same holds for a `CLAIM_OPENED` that fails (then a hold is never placed).
- **Mitigation today.** No payout reads a hold yet: `openClaimHoldsOf` and `loadClaimHold` of Commerce's consumed-fact repository have no production caller (`domains/commerce/src/infrastructure/repositories/consumed-fact-repository.ts:162,175`, declared in `domain/aggregates/model.ts:741-742`; searched across `domains`, `apps` and `platform`, tests excluded). The withdrawal ships the consumer first (Part A) and the producer later (Part B, `docs/runbooks/claim-withdrawal.md`), so the version case does not arise if the runbook is followed.
- **Remedy (owed work).** An operator command that, for ONE event id and ONE named consumer, resolves that consumer's failure record and re-delivers the stored envelope to that consumer only (under `consumeOnce`, so an applied event stays applied), audited with the operator, the event id and the consumer, and not through the sweep. Its builder changes the pinning test `redispatch.integration.test.ts` ("G-PLAT-EVT-REDELIVER-1 (today's behaviour) ...").
- **Blocks.** Live payouts (any payout that reads a claim hold), and every other consumer whose missed effect matters.
- **Built (2026-12-01, `docs/implementation/G-PLAT-EVT-REDELIVER-1-plan.md`, lead-adopted D-1 to D-10; HIGH review pending).** The remedy is delivered as an audited operator command: `POST /api/v1/manage/event-redeliveries` (`requestEventRedelivery`; permission `event.redeliver`, platform_admin only, a staff power action; idempotent) records a request for ONE event id and ONE consumer name in `platform.event_redeliveries` after checking that the outbox row exists, is published, is inside the consumer marker window less one hour and has no pending request for that consumer, with an audit row `event.redelivery.request` naming the operator, the event, the consumer and the reason. The worker's scheduled job `event-redelivery` delivers the stored envelope to that consumer only, in the worker process, through the router's `consumeOnce` path (never the sweep, never Redis), and writes the outcome: `DELIVERED` or `ALREADY_APPLIED` (both resolve the consumer's failure record; an open `event-redispatch` expiry record is resolved once every reader of the version has applied the event), `FAILED` with the consumer's code (its record reopened), or `REFUSED` (`EVENT_REDELIVERY_CONSUMER_UNKNOWN`, `EVENT_CONTRACT_VIOLATION`, `EVENT_REDELIVERY_EXPIRED`, `EVENT_REDELIVERY_EVENT_NOT_FOUND`). `GET /api/v1/manage/event-redeliveries/{redeliveryId}` (`getEventRedelivery`, `job-failure.read`, audited `event.redelivery.read`) reads the outcome. The sweep is unchanged; the pinning test now names the command as the supported path. Runbook: `docs/runbooks/event-redelivery.md`. **Remaining gap:** an event published at or before the 30-day marker window less one hour ago cannot be redelivered safely by this command (an earlier application could no longer be recognised, and the delivered outbox row itself expires 30 days after delivery); a person decides those case by case. The retention period of the request records is not decided (class `event-redelivery-request`, deferred; nothing is purged).

### G-PLAT-EVT-ROUTER-1 A refused event's record stays open after the event is redelivered (engineering; owner: platform (outbox/worker); raised by the review of #760, 2026-12-24)

- **Gap.** A worker that does not know an event, or its version, records `job_type` `event-router` with the event id (`envelopeOf`, `apps/worker/src/consumers.ts`). A later delivery resolves only the record of the consumer (`resolveFailure`, `event-consumer:<consumer>`). The `event-router` record stays `open`, and no command closes it.
- **Consequence.** The list of open failures shows a problem that is already repaired. No event is lost by it. A person may repeat the repair, which is safe (`ALREADY_APPLIED`).
- **Now.** `docs/runbooks/event-redelivery.md` step 1b says so.
- **Remedy (owed work).** Resolve the `event-router` record of an event once every registered reader of its version has applied it, as the `event-redispatch` record is resolved today.
- **Blocks.** Nothing.

## 6. Raised at planning: FIX-SUP-007 (reviewer reads and trade and skill retirement)

### OD-SUP-007-01 What the reviewer's evidence read shows beside the document (owner; privacy; raised by the FIX-SUP-007 plan, D-5)

**2026-11-29 (founder, round 31): decided, option A** (`docs/01-business/founder-decisions/founder-round-31.md`). Built on branch `req/OD-SUP-007-01-reviewer-typed-detail` (`docs/implementation/OD-SUP-007-01-plan.md`).

**Not blocking; the read fails closed.** `GetCredentialEvidence` gives a staff reviewer the restricted credential view (kind, opaque code, status, expiry, decision reason code) and short-lived links to the documents. Every Supply read so far withholds the typed licence number, issuing authority, jurisdiction, carrier and policy number (FIX-SUP-002, FIX-CON-005, FIX-TECH-014). A reviewer checking a licence against the board's search (`docs/01-business/founder-decisions/texas-trade-licensing-evidence-2026-11.md`) needs the number, which today they read in the document itself.

- **Question.** May the reviewer's read also show the typed licence or policy detail beside the document?
- **Options.** (A) Yes, in the reviewer's read only, audited as the read is. (B) No; the reviewer reads it in the document.
- **Engineering recommendation.** A (the reviewer already sees the document that carries the same facts; the typed value lets them compare what the company typed with the document).
- **Placeholder until decided (fails closed).** B: not shown.

### OD-SUP-007-02 Booking a published result whose trade was later retired (product mechanics; the lead may adopt; raised by the FIX-SUP-007 plan, D-7)

- **Question.** A homeowner holds a published result naming a trade staff later retire. May it still be booked and matched?
- **Options.** (A) Yes: retirement is "kept for history" and the result is immutable; only new results are refused. (B) No: refuse booking and matching for a retired trade.
- **Engineering recommendation.** A.
- **Placeholder (as built).** A: `techniciansForTrade` is unchanged.

## 7. Raised at planning: FIX-OPSW-007 (credential review workbench, Part 1)

### G-OPSW-007-1 No list of Supply decision reason codes (owner list, lead mechanics; raised by `docs/implementation/FIX-OPSW-007-plan.md`, D-7; links OD-W3-02)

**Decided 2026-12-01 (owner, round 34): option A with provisional lists the owner may edit** (`docs/01-business/founder-decisions/founder-round-34.md`, item 4).

**Carried out 2026-12-01** by the round 34 reason-list pull request: Supply (`CREDENTIAL_REJECTION_REASONS`, `PAYMENT_READINESS_REASONS`, `TECHNICIAN_REJECTION_REASONS`, `TECHNICIAN_SUSPENSION_REASONS`) refuses any other code with `SUPPLY_REQUEST_INVALID`; deactivation, skill revision and retiring a trade or skill keep the pattern check only (no list was named). The credential screens offer the lists, tied to the server's by a contract test.

- **Question.** Rejecting a credential, confirming payment readiness, rejecting a technician and suspending one each take a `reason_code`. Supply accepts any opaque upper-case code (`readReasonCode`); no list is defined anywhere. Which codes may staff use for each decision?
- **Why.** A free code is recorded with every decision and audited; without a list two reviewers can record the same cause under different codes, and a mistyped code cannot be corrected.
- **Blocks.** Nothing at build. Consistent reporting on decisions before invited technicians.
- **Options.** (A) A governed list per decision (configuration, not code), read by the screen and checked by the server. (B) As built: typed, pattern-checked.
- **Engineering recommendation.** A, with the list named by the owner.
- **Placeholder (as built, fails closed to the server's check).** B: the reviewer types the code; the screen checks the pattern only and says no list is approved.

### G-OPSW-007-2 No staff read lists active or suspended technicians, or states a background check outside the queue (lead; raised by the FIX-OPSW-007 plan, F8)

**Narrowed 2026-12-24 (FIX-OPSW-007 Part 2):** the company page lists the technicians of one company, also active and suspended ones. A list across companies, and the background check outside the queue, are still missing.

- **Gap.** `listTechnicianActivationReview` lists `IDENTITY_PENDING` to `APPROVED` only, and no staff read lists `ACTIVE` or `SUSPENDED` technicians across companies; `background_check_recorded` is only on the queue's items. Suspending an active technician, or clearing an active technician's block, needs the technician's identifier.
- **What would close it.** The search of FIX-OPSW-004 (OD-W8-19), or a Supply staff read of one technician's review facts.
- **Placeholder.** The workbench opens by identifier (a deep link or the queue's "Open a technician" field); the background check is shown only as the server's answer to a record.

### G-OPSW-007-3 Legs of the staff script not on the credential screen in Part 1 (lead; raised by the FIX-OPSW-007 plan, D-9, section 4; OD-W8-27 A)

- **Gap.** The onboarding legs "Create the company" (`createContractor`) and "Invite its first administrator" (`inviteToOrganization`, a one-time link) are company administration, not credential review, and the staff block creation (`createEligibilityBlock`, FIX-RISK-014) is not in FIX-OPSW-007's flow. None is on the screen.
- **Placeholder.** The audited staff script stays their path (OD-W8-27 A: the script stays for every leg without a live screen); which requirement builds them is the lead's.
- **Closed on the screen by FIX-OPSW-007 Part 2 (2026-12-24, on stubs).** All three legs, and a reviewed technician's skills, are on the credential screens. The script stays the current path until those are live on Staging (OD-W8-27 A).

### G-OPSW-007-4 Staff cannot look up a company by name, or list a company's invitations (lead; raised by the FIX-OPSW-007 plan, section 10.3)

- **Gap.** `createContractor` accepts the same name twice, and no staff read finds a company by its name. Example: a staff member creates "Ali's Plumbing", the browser reloads before the answer is seen, and they create it again. Now there are two. In the same way no staff read lists the invitations of a company, so a lost link cannot be found again after a reload.
- **What would close it.** A staff search of companies by name, and a list of a company's open invitations (Supply and Identity; no founder value).
- **Placeholder (as built).** The form warns that a company may already exist. A repeat on the same open page is safe, because it keeps its key. An invitation that cannot be found stays open until it expires.

### G-OPSW-007-5 A staff member who belongs to a company can read its evidence and start its verification (lead, Supply; LOW; raised by the review of FIX-OPSW-007 Part 2)

- **Gap.** The requirement says the reviewer is never a member of the technician's company. The server refuses such a person when they decide (`SUPPLY_SELF_APPROVAL_REFUSED`), but not when they read the evidence (`getCredentialEvidence`) or start the verification (`startCredentialVerification`). Example: a staff member who also works for Ali's Plumbing can open its insurance papers, but cannot approve them.
- **Why LOW.** Every decision is refused, and every evidence read is audited.
- **What would close it.** The server refuses both for a member of the company, with the check the decisions use. Recommended, before real use.
- **Placeholder (until this change).** Both were allowed.
- **Closed 2026-12-25.** The server refuses both with the check the decisions use, before any audit row or link (`docs/implementation/FIX-OPSW-007-plan.md`, section 11).

### G-OPSW-007-6 Inviting a company's administrator needs no recent sign-in (lead, Identity; raised by the security review of FIX-OPSW-007 Part 2; ADR-0014, OD-W8-24)

- **Gap.** `inviteToOrganization` can give a person the `contractor_admin` role, and it does not ask for a sign-in within the last 15 minutes, as other sensitive staff actions do. The new screen makes it easier to reach. Example: somebody finds a staff member's open session and invites themselves to a company.
- **What would close it.** The server asks staff for the recent sign-in on this action. Recommended, before real use. The same route also serves a company's own administrator, so the change decides what applies to them.
- **Placeholder (until this change).** The permission and the staff sign-in rules, without the 15 minutes.
- **Closed 2026-12-25.** Inviting a `contractor_admin` needs a sign-in within 15 minutes, for staff and for a company's own administrator (ADR-0014 note of that date). Giving the role to an existing member is G-OPSW-007-8, closed the same day.

### G-OPSW-007-7 `ops_agent` cannot open the company page (lead, Identity seed; raised by the security review of FIX-OPSW-007 Part 2; OD-W8-03)

- **Closed for the screen (2026-12-25, FIX-OPSW-007 plan section 10.5; a lead decision, no role changed).** When only the company's own record is refused for the missing key, the page shows the rest and says that the account may not see that record.
- **Gap (as found).** The company page reads the company with `contractor.read`. Migration 0102 does not give that key to `ops_agent`, and no later one does. The server should therefore refuse the page to that role; this was read in the code, not tried.
- **Still a part-owner's to choose.** Whether an operations agent should also read the company's record; if so, a migration that adds the key.

### G-OPSW-007-8 Making a member a company administrator needs no recent sign-in (lead, Identity; raised by the build of G-OPSW-007-6, 2026-12-25)

Since 2026-12-25 inviting a `contractor_admin` needs a sign-in within 15 minutes (ADR-0014 note of that date). `changeOrganizationMemberRoles` can still give that role to somebody who is already a member, from an older session, so the rule can be walked around in two steps: invite a technician, then change the role. Staff meet their second factor there, a company's own administrator does not. **Placeholder:** none; the gap stays as it was before. **Adopted 2026-12-25 (recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer) and built the same day in its own pull request:** the same rule for every change that names `contractor_admin` (second ADR-0014 note of that date). In the contractor app the person signs in again on the same screen and confirms the same change. Owner: the lead.

## 8. Raised at planning: FIX-ID-009 (staff administration reads and the Wave 8 staff roles)

### OD-ID-009-01 Whether an operations agent may look a person up (owner; privacy; raised by the FIX-ID-009 plan, 2026-11-28)

**Decided, founder round 33: option C**, with an addition. `ops_agent` holds `user.read` and `user.contact.reveal`, not `user.find-by-email` and not `role-assignment.read`; and four staff reads, nothing that overrides, decides or writes: `technician.read`, `technician.eligibility.read`, `risk.eligibility-block.read`, `risk.manual-override.read`. With founder round 32's `credential.review.read` it holds 14 keys; with FIX-OPS-002's eight case and queue keys (OD-W8-03 B; lead ruling on where the link is seeded, session A, 2026-11-30, adopted under the owner's standing rule of 2026-11-30; the owner may reopen) it holds 22. Built by FIX-ID-009 (`0102`; `docs/implementation/FIX-ID-009-plan.md` section 6.8).

- **Question.** FIX-ID-009 seeds `ops_agent` with the dispatch and credential-review keys (OD-W8-03 option B) and adds staff reads of users (`user.read`), an exact email lookup (`user.find-by-email`, OD-W8-06's named permission) and a logged reveal of contact addresses (`user.contact.reveal`). May an operations agent hold any of them while working a case: (A) none, `platform_admin` only; (B) `user.read` only (identifiers, status and assignments), no email lookup and no reveal; (C) `user.read` and the logged reveal, no email lookup; (D) all three?
- **Why.** OD-W8-03 lists what `ops_agent` holds (cases, queues, dispatch, credential reviews) and does not name user administration; OD-W8-06 lets staff "holding a named permission" search by exact email and reveal contact details on a logged act, without naming who holds it.
- **Blocks.** FIX-OPSW-003 (search) and FIX-OPSW-004 (timeline) showing person context to an operations agent; nothing in FIX-ID-009.
- **Options.** A, B, C or D above.
- **Engineering recommendation.** None on who sees personal data; engineering's view is B or C, with every read audited as built.
- **Placeholder (fail closed, as built).** A: the three keys are held by `platform_admin` only.
- **Answered in part, founder round 32 (FIX-SUP-007 hand-off H-1).** `ops_agent` holds `credential.review.read` (the credential review queue read of `0091`) and not `diagnostic.review.read`: an operations agent sees credential work only. Linked by FIX-ID-009's `0102`. Letting the Operations app admit an `ops_agent` without `diagnostic.review.read` is session C's change. The rest of OD-ID-009-01 was decided in founder round 33 (above).

### OD-ID-009-02 Owner awareness: what one administrator can still do alone, the reveal's limits, and two accounts held by one person (owner; privacy and governance; raised by the FIX-ID-009 review, 2026-11-28)

**Decided, founder round 33.** Point 1: option A, one person (as built) for suspending, reinstating or closing an account that holds a staff role. Point 2: the reveal requires a reason, kept in the audit row only and never in a log line, error, event or metric, and a sign-in within 15 minutes (a power action, the same rule and error as the others), for every holder of `user.contact.reveal`; no rate limit. Point 3: option B, a periodic owner review of the staff accounts (`docs/runbooks/staff-script.md`, "Owner review of staff accounts"); the interval is OD-ID-009-03. Built by FIX-ID-009 (plan section 6.8).

- **Question.** The FIX-ID-009 review found three points the founder's answers do not address. Does the owner want any of them changed?
  1. **Suspend, reinstate and close of an administrator** are one-person actions (a reason and a sign-in within 15 minutes). Suspending or closing an administrator removes their effective access, and reinstating restores it, without a second person. OD-W8-04 lists only closure (one person) and staff role changes (two people); suspension and reinstatement are not on the list.
  2. **The reveal** of a person's contact details is logged (one audit row per reveal), but it asks for no reason, needs no sign-in beyond the staff session and has no rate limit. OD-W8-06 asks only that it be logged.
  3. **Two accounts controlled by one person** defeat the second-person rule; software cannot tell them apart.
- **Why.** Each is a gap between a decided rule and what a determined administrator could do; none is a defect against a decision.
- **Blocks.** Nothing in FIX-ID-009; possibly FIX-MGMT-012 (what the access screen offers) and the staff onboarding procedure.
- **Options.** For 1: (A) keep one person; (B) a second person for suspending, reinstating or closing an account that holds a staff role. For 2: (A) keep as built; (B) add a reason; (C) add a recent sign-in; (D) add a rate limit (a value the owner names). For 3: (A) accept, with the owner's onboarding control of who receives staff accounts; (B) a periodic owner review of staff accounts.
- **Engineering recommendation.** None: each is a governance or privacy choice.
- **Placeholder (fail closed, as built).** As built: 1 is one person with a reason and a fresh sign-in; 2 is logged only; 3 is not enforced in software.

### G-ID-009-1 A staff role change needs two administrators (engineering gap; raised by the FIX-ID-009 plan, 2026-11-28)

**Kept as built: owner told, no objection (founder round 33).**

- **What.** Under OD-W8-04 option B a staff role change is applied only by a second person, who is not its proposer (lead ruling of 2026-11-28 on the FIX-ID-009 review, M-1). What each change needs:
  - **An assignment** needs a proposer and a different approver, and the approver may not be the person who receives the role. Two administrators can give a role to a third person; giving a role to one of two administrators needs a third administrator to approve it (the other one proposes).
  - **A revocation** needs two people: a proposer and a different approver, and the person losing the role may approve it. With two administrators A and B, A proposes revoking B and B approves; A proposing to revoke A needs B to approve.
  - **Never the last decider** (review round m-A): a revocation that would leave no `ACTIVE` holder of `role-change.decide` is refused (`IDENTITY_LAST_ROLE_CHANGE_DECIDER`), and two approvals that revoke each other's grants serialise, so the second is refused; the environment always keeps one administrator who can approve.
  - An environment with one active `platform_admin` (a fresh Development) can therefore apply no staff role change through the API; Staging has two administrators already.
- **Placeholder (as built).** The owner-approved bootstrap that creates an environment's first administrator (`docs/runbooks/staff-script.md` step 1) is unchanged and is the owner's; no single-person exception exists in any environment (unlike PE-19's Development exception, OD-0010-1, which the founder did not extend to role changes).

### G-ID-009-2 The staff script would keep an unsalted hash of a reveal's reason or a lookup's email address (engineering; owner the lead; raised by the FIX-ID-009 round 33 review, 2026-11-30)

- **Gap.** `scripts/staff/staff-call.mjs` writes, for every call, the SHA-256 of the request body to the operator's local record, unsalted. The bodies of `revealUserContactDetails` (a free-text reason, founder round 33) and `findUsersByEmail` (an email address) could be recovered from such a hash. Today the script refuses both operations (non-idempotent POSTs; its own test names them closed), so nothing is hashed yet; the gap is what opening the script to them would create.
- **Remedy.** Before the script is ever opened to these two operations, write `body_sha256` as `null` for them, or use a keyed HMAC instead of a plain hash.
- **Placeholder (as built).** Not fixed in FIX-ID-009; the script stays closed to both (`scripts/staff/staff-call.test.mjs`, adopted under the owner's standing rule of 2026-11-30; the owner may reopen). As built the reveal has no caller: no Operations or Management screen calls it.
- **Correction, 2026-12-29.** The last sentence is out of date. Management's page of one account now calls the reveal (`RevealForm`, FIX-MGMT-012), with a reason and a recent sign-in. No Operations screen does. The gap itself is unchanged: the staff script stays closed to both operations.

### G-ID-009-3 A staff-kind role reaches six non-staff Supply routes without a staff session (engineering, security; owner: lead; resolve before any real operations-agent account is created; raised by the FIX-ID-009 review, 2026-11-30)

- **Gap.** A principal whose access to a route comes from a staff-kind role must hold a staff session (a second factor and the eight-hour limit). Today `ops_agent`, a staff-kind role, reaches six Supply technician routes with a normal session, because those routes are not staff routes: `listTechnicians`, `getTechnician`, `getTechnicianSkills`, `getTechnicianAvailability`, `getTechnicianServiceZones` and `getTechnicianEligibility` (not under `/manage`, not in `apps/api/src/pins/staff-routes.txt`; their keys `technician.read` and `technician.eligibility.read` are also held by `contractor_admin`). `platform_admin` has the same reach today. The responses carry no contact field (checked in the generated contract for `listTechnicians`, `getTechnician` and `getTechnicianEligibility`). `getEligibilityBlocks` and `getOverrideHistory` are staff routes and are unaffected.
- **Facts.** No `ops_agent` account exists in any environment: no migration inserts any role assignment (`INSERT INTO identity.role_assignments` appears in none of `platform/database/migrations/`), and no file under `scripts/` or `deploy/` names `ops_agent`, so nothing in the repository creates one; that no person has created one by hand in Development or Staging is the lead's statement, not shown from the repository.
- **Remedy.** Remedy options (not built in FIX-ID-009): staff-route twins of those six reads under `/manage` for the Operations workbench; or a server rule that refuses a grant held through a staff-kind role on a non-staff route unless the caller holds a staff session.
- **Blocks.** Creating any real `ops_agent` account in any environment.
- **Placeholder (as built).** Not fixed in FIX-ID-009.

**Resolved 2026-12-01 (lead; the gap was already closed on `main` when it was registered, now proved and pinned).** The second remedy option, a server rule that refuses a grant held through a staff-kind role unless the caller holds a staff session, has been in force since FIX-SEC-004 hand-off H-S1 (ADR-0014 note of 2026-11-09): the Customer & Identity `Authorizer` names the grant that allowed (`allowedBy`), and on an organization-typed key such as `technician.read` or `technician.eligibility.read` a platform-scope `ops_agent` or `platform_admin` grant is named as a staff grant (`organizationDecision`, R17 (b); the company's own partner grant is named first); the API pipeline wraps every authoriser in `enforceStaffGrantStrength` (`apps/api/src/http/pipeline.ts`), which refuses such an allow with `AUTH_MULTI_FACTOR_REQUIRED` or `AUTH_SESSION_TOO_OLD` unless the session shows two factor kinds and is under eight hours old, on any route, staff route or not. The FIX-ID-009 review read the staff rule from the route list (`/manage`, `staff-routes.txt`) and missed the grant rule. Evidence: `apps/api/src/staff-grant-supply-reads.integration.test.ts` (real pipeline, migrated seeds, real authoriser): for `ops_agent` and `platform_admin`, each of the six reads, in two companies, answers 401 `AUTH_MULTI_FACTOR_REQUIRED` on a one-factor session, 401 `AUTH_SESSION_TOO_OLD` on a session over eight hours old (and on a 29-day partner-style session), and 200 on a staff session; a company administrator keeps reading its own technicians on a one-factor 29-day session; an operations agent who also administers company A reads A as its administrator and is refused in company B without the staff session; and, from the seeds, a principal holding only `ops_agent` (or only `platform_admin`) is allowed nothing on a weak session on any key the role holds, while every allow on a staff session names a staff grant, so a later non-staff route on a staff-held key is covered without a change. A real operations agent also keeps the homeowner role every registration assigns (OD-ID-002-03); on a key that role holds too (no resource type, for example `property.list`) the agent is allowed through the homeowner grant on an ordinary session, as any homeowner is, by design (H-S1: a staff member's own capability never counts as staff authority), and gains nothing by holding the staff role. Breaking the rule by hand (`requireStaffGrantStrength` made a no-op) fails five of the file's seven tests. No staff-route twins were added: none is needed for the rule, and the Operations workbench keeps calling the existing reads. Creating a real `ops_agent` account is no longer blocked by this gap (it still needs the owner-approved staff process, `docs/runbooks/staff-script.md`). The entry is kept as the record.

### G-ID-009-4 Staff have no way to reach a homeowner about a request (engineering, with owner and counsel wording; raised 2026-12-29)

- **Gap.** A request that waits for a person may need the homeowner's answer. No app collects a contact address, no phone number is held (OD-W7-03), and the dispatch page names no person.
- **Remedy, step 1 (planned).** A fixed question on the homeowner's own request page, asked by staff and answered there: `docs/implementation/G-ID-009-4-ask-the-customer-plan.md`. Recommended option taken under the part-owner's standing instruction, 2026-12-29.
- **Remedy, step 2 (registered only, not planned).** A logged reveal of the email address for one request, under OD-W8-06, once an address is collected and verified. It needs a homeowner screen that says why an address is asked for, a verifier (OD-ID-008-01), an answer on removing an address (G-ID-008-2), counsel's words for the privacy notice, and a rule for the mailbox staff write from.
- **Not taken.** A connected or masked call: it needs phone numbers, a vendor and a new decision on OD-W7-03.
- **Needs.** Owner: the wording of the question. Counsel: OD-W7-12 (the notice). Link: OD-W7-15.
- **Open, G-ID-009-4-P2-1 (engineering).** Staff are not told when nobody can answer the question, because the person who made the request no longer has the home. The plan says what it needs ("Part 2, as built").
- **Placeholder (fails closed).** No contact detail is shown on a request, and staff record a try only when one was made.

### G-ID-009-6 The staff email lookup (engineering; Identity; raised 2026-12-31)

- **Area.** Which stored addresses `FindUsersByEmail` reads.
- **State.** Closed by the change that adds this entry: verified addresses only, in Management and in the Operations search, which share the query. No verifier is composed yet (OD-ID-008-01), so until then the lookup by email answers nobody.

### OD-ID-009-03 How often the owner reviews the staff accounts (owner value; raised by founder round 33, OD-ID-009-02 point 3)

- **Question.** At what interval does the owner read the staff account and role-assignment list (`docs/runbooks/staff-script.md`, "Owner review of staff accounts")?
- **Why.** Founder round 33 chose a periodic owner review (OD-ID-009-02 point 3, option B) without naming the interval.
- **Blocks.** Nothing in the build; the review's schedule.
- **Options.** An interval the owner names.
- **Engineering recommendation.** None: the interval is the owner's value.
- **Placeholder (fail closed).** No interval is set; the runbook step says the interval is set by the owner and not yet named and nothing schedules it.

## 9. Raised at planning: FIX-OPS-002 (Operations command and query layer, Part 1)

Raised by `docs/implementation/FIX-OPS-002-plan.md` (2026-11-30).

### OD-OPS-002-01 The closed list of escalation reasons (owner; product wording and codes; raised by the FIX-OPS-002 plan, D-13)

**Decided 2026-12-01 (owner, round 34): option B, a provisional list the owner may edit** (`docs/01-business/founder-decisions/founder-round-34.md`, item 4).

**Carried out 2026-12-01** by the round 34 Operations follow-up: `ESCALATION_REASONS` (`domains/operations/src/domain/value-objects/catalogue.ts`) holds the seven codes, composed by the bootstrap and the harnesses; any other code is still refused `OPERATIONS_ESCALATION_REASON_UNKNOWN`. Resolving an escalated case still needs a current assignment (FIX-OPS-003 D-4, `OPERATIONS_CASE_NOT_TAKEN`).

- **Question.** When a staff member escalates an Operations case, which reasons may they record? `operations.ops_escalations.reason_code` is a closed code with no list (FIX-OPS-001 D-6).
- **Why.** A list of reason codes is the founder's, as the staff-close reasons were (founder round 21, "Not decided here"; OD-SVC-003-03 round 25). An escalation reason is shown to staff and recorded in the audit history.
- **Blocks.** `EscalateOpsCase` (built, refusing every reason); FIX-OPSW-010's escalate control.
- **Options.** (A) The founder names a short list now (for example one code per kind of help needed). (B) A provisional list the founder confirms later, as round 25 did for the close reasons. (C) No escalation in the pilot; staff reassign instead.
- **Engineering recommendation.** None on the codes (the founder's list). Mechanism: the list is passed to the command by the composition (as Service Execution's close reasons), so naming it is a one-line change with no migration.
- **Placeholder until decided (fails closed).** No escalation reason exists: every escalation is refused with `OPERATIONS_ESCALATION_REASON_UNKNOWN` and writes nothing.

### G-OPS-002-1 The manual-action half of FIX-OPS-002 waits for FIX-OPS-003 (lead; raised by the FIX-OPS-002 plan, D-1)

- **Gap.** FIX-OPS-002 depends on FIX-OPS-003 (the `ManualAction` machine, where `REJECTED` may be reached from, and the OD-W8-04 second-person check), which has no branch. Part 1 builds the case and queue commands and reads; `ProposeManualAction`, `AuthorizeManualAction`, `ExecuteManualAction`, the closed kinds of OD-W8-17 and one declared port per kind are Part 2, after FIX-OPS-003 merges.
- **Blocks.** FIX-OPSW-011 (manual-action screen); the manual-action acceptance criteria of FIX-OPS-002.
- **Placeholder (fails closed).** No manual action can be proposed; `GetManualActionHistory` answers an empty list.
- **Closed by FIX-OPS-002 Part 2 (2026-12-01).** The three commands, three kinds with their ports, the routes and the keys are built (plan Part 2, D-19 to D-28); the remaining kinds are G-OPS-002-4.

### G-OPS-002-2 The case moves are interim until FIX-OPS-003 (lead; raised by the FIX-OPS-002 plan, D-4)

- **Gap.** The case commands need moves that the section 5 drawing leaves implicit (from where `ESCALATED` is reached; resolving a case that is not waiting). Part 1 uses the drawn arrows and a small interim set recorded in the dated specification amendment of 2026-11-30; FIX-OPS-003 confirms or replaces them when it reads the drawing.
- **Placeholder (fails closed).** Only the moves of the amendment; no command moves a case to `IN_PROGRESS` or a waiting state.
- **For FIX-OPS-003 to decide (HIGH review of the Part 1 build, 2026-11-30).** (a) A case nobody took can reach `RESOLVED` through `OPEN -> ESCALATED -> RESOLVED`, although resolve refuses `OPEN`; it cannot happen today because every escalation is refused (OD-OPS-002-01), and FIX-OPS-003 decides whether resolving an escalated case needs a current assignment. (b) Resolve and close never end the current assignment, so a `CLOSED` case keeps one; FIX-OPS-003 decides whether closing (or resolving) ends it.

- **Addressed by FIX-OPS-003 (plan D-2 to D-5; closes when that branch merges).** The machine replaces the interim moves; (a) is refused (`OPERATIONS_CASE_NOT_TAKEN`: resolving needs a current assignment); (b) is kept as built (the drawing does not speak of assignments; the last holder stays recorded and gains nothing).

### G-OPS-002-3 An assignee is not checked to be staff (lead; raised by the FIX-OPS-002 plan, D-8)

- **Gap.** `AssignOpsCase` records any user id as the assignee: Customer & Identity has no read another domain may use to ask whether a person holds a staff key. Invariant 5 holds (an assignment grants nothing; every command authorizes its own caller), but a case can be assigned to someone who cannot act on it.
- **Options.** (A) The staff screen picks the assignee from FIX-ID-009's staff read, and a later row adds a Customer & Identity facade read the command checks. (B) Leave as is.
- **Engineering recommendation.** A.
- **Placeholder.** As built: no check; the assignee gains nothing.

## 10. Raised at planning: FIX-OPS-003 (Operations state machines and invariants)

Raised by `docs/implementation/FIX-OPS-003-plan.md` (2026-11-30). No founder, legal or commercial value is registered: the money amount stays under OD-W8-04 and the kinds under OD-W8-17.

### G-OPS-003-1 The reading of the `\-> ESCALATED` branch (lead; ratification; raised by the FIX-OPS-003 plan, D-2)

- **Gap.** In specification section 5 the branch's backslash sits under `RESOLVED`, so a column reading gives `RESOLVED -> ESCALATED`. The plan does not adopt it (escalation asks for help with open work) and the dated amendment of 2026-11-30 reads the branch as escalation from `OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL` and `WAITING_CUSTOMER`, as FIX-OPS-002's interim moves did.
- **Options.** (A) Ratify the amendment's reading. (B) The literal reading (a resolved case can be escalated; reopening would then be implied, which is FIX-OPS-004's).
- **Engineering recommendation.** A.
- **Placeholder (as built).** A: never from `RESOLVED`, `CLOSED` or `ESCALATED`.
- **Lead-ratified 2026-11-30: option A** (the reading as built, matching FIX-OPS-002's interim moves); reversible by a dated amendment. Not an owner decision.
- **Also lead-ratified 2026-11-30 (FIX-OPS-003 plan D-8, under OD-W8-04):** while the money amount slot is empty, a money kind is refused at authorization for every authorizer; no second-person rule for money is applied. Reversible by a dated amendment. Not an owner decision; the amount stays the owner's under OD-W8-04.

### G-OPS-003-2 No arrow or column for a person declining a proposal (lead; product mechanics; raised by the FIX-OPS-003 plan, D-6)

- **Gap.** The drawing reaches `REJECTED` only from `EXECUTING` (the owning domain refused). A staff member who declines a proposal has no arrow, and `operations.manual_actions` has no column naming who declined.
- **Options.** (A) With the manual-action screen (FIX-OPSW-011) or FIX-OPS-002 Part 2: `PROPOSED -> REJECTED` (and perhaps `AUTHORIZED -> REJECTED`) by a dated amendment, with an expand migration for the person and time. (B) No decline: an unwanted proposal stays `PROPOSED`.
- **Engineering recommendation.** A, when the screen that offers it is built.
- **Placeholder (as built, fails closed).** B: a proposal nobody authorizes stays `PROPOSED`; nothing runs without an authorization.

### G-OPS-003-3 No reconciliation arrow for an action whose answer is unknown (lead; raised by the FIX-OPS-003 plan, D-9)

- **Gap.** An execution answer that is not exactly known (a timeout, a lost reply, an answer to another call) leaves the action `EXECUTING` and flags it for a person (section 17). Asking the owning domain again by the action's operation id, and what a person does with an action that stays unresolved, are not built.
- **What would close it.** FIX-OPS-002 Part 2 (the port contract: `REFUSED` and `FAILED` mean nothing was committed; a repeat call with the same idempotency key answers the first result) and FIX-OPS-004 (a job that re-asks and opens a case).
- **Placeholder (fails closed).** The action stays `EXECUTING`, never `SUCCEEDED`, `FAILED` or `REJECTED` on a guess.

## 11. Raised at planning: FIX-OPSW-006 (dispatch exception workbench, Part 1)

### G-OPSW-006-1 No list of escalation and takeover reason codes (owner list, lead mechanics; raised by `docs/implementation/FIX-OPSW-006-plan.md`, D-6; links G-OPSW-007-1)

**Decided 2026-12-01 (owner, round 34): option A with provisional lists the owner may edit** (`docs/01-business/founder-decisions/founder-round-34.md`, item 4).

**Carried out 2026-12-01** by the round 34 reason-list pull request: Fulfillment (`STAFF_DISPATCH_ESCALATION_REASONS` for a person's `escalateManualDispatch`, `STAFF_TAKEOVER_REASONS` for `takeOverServiceRequest`) refuses any other code with `FULFILLMENT_REQUEST_INVALID`; the matching job's own escalation codes are system codes and keep the pattern check. The dispatch screens offer the lists (`apps/operations/src/lib/reason-codes.ts`), tied to the server's by a contract test.

- **Question.** `escalateManualDispatch` and `takeOverServiceRequest` each take a `reason_code`. Fulfillment accepts any opaque upper-case code (`isCode`, `^[A-Z][A-Z0-9_]{0,63}$`); no list is defined anywhere (the runbook names one example for the takeover). Which codes may staff use for each?
- **Why.** The code is recorded with the decision and audited; without a list two dispatchers can record the same cause under different codes.
- **Blocks.** Nothing at build. Consistent reporting on dispatch decisions before invited users.
- **Options.** (A) A governed list per command (configuration, not code), read by the screen and checked by the server. (B) As built: typed, pattern-checked.
- **Engineering recommendation.** A, with the list named by the owner.
- **Placeholder (as built, fails closed to the server's check).** B: the dispatcher types the code; the screen checks the pattern only and says no list is approved.

### G-OPSW-006-2 No staff read of one service request; the exception list is the only source of state and version (lead; raised by the FIX-OPSW-006 plan, F1, F2)

- **Closed 2026-12-24** by FIX-OPSW-006 Part 3a: `getDispatchRequest` reads one request in any state (the fields of a list entry), the workbench takes state and version from it only, and `/ops/dispatch` opens a request by its identifier. The text below is the record of the gap.

- **Gap.** No staff route reads one service request. `listOpenDispatchExceptions` returns a capped page of requests (the server's cap, 50 today) with no paging, and never lists `MATCHING`, an `OFFERING` request with a live offer, or an `ASSIGNED` or `SCHEDULED` request whose technician is still available. A request the list does not show has no state or version on the screen, so no action is offered for it (for example a takeover a person decides on while the technician is still active, or a request past the first 50). After a command on the screen, the request state and version the command returned stand in only while the list cannot show the request (`MATCHING`, or `OFFERING` with a live offer); any later successful read that lists the request, or that does not list a `MANUAL_DISPATCH` answer (a state the list holds unless it is full, the server capping it), drops it, and the takeover is never offered from such an answer (it needs the listed version), so after an assignment the screen shows the result and no takeover (plan D-3, D-8, section 9.7).
- **What would close it.** A Fulfillment staff read of one request (state, version, live assignment), or paging on the list; a server change, recorded in Fulfillment.
- **Placeholder.** The screen says the request is not listed and offers nothing; the staff script stays its path (OD-W8-27 A).

### G-OPSW-006-3 No staff read of a request's assignment, offers or visits (lead; raised by the FIX-OPSW-006 plan, F6)

- **Gap.** No staff route states who is assigned to a request, its open offer or whether a visit is under way, so the screen cannot say before a takeover whom it affects or that it will be refused.
- **Placeholder.** The takeover's statement says it is refused while a visit is under way; the server's `VISIT_UNDER_WAY` refusal is shown with the runbook's instruction (OD-FUL-008-01 is the founder item for that case).

### G-OPSW-006-4 No read finds an Operations case by its subject (lead; raised by the FIX-OPSW-006 plan, Part 2, P2-F2)

- **Gap.** No staff route answers "the working case about this service request". The dispatch workbench therefore cannot show an existing case when it opens; it learns one only from the duplicate refusal of `createOpsCase`.
- **What would close it.** An Operations staff read of the working cases of a subject (a contract change of the Operations domain).
- **Placeholder (as built).** One command, "Open or find the case": it opens the case or shows the one the server's duplicate refusal names. Nothing is looked up before the person asks.

### G-OPSW-006-6 An operations agent cannot open the dispatch workbench (lead for the screen, part-owner for the role; raised by the security review of FIX-OPSW-006 Part 3a, 2026-12-25)

- **Closed for the workbench by option A (2026-12-25, FIX-OPSW-006 plan section 13; a lead decision, no role changed).** The other Operations screens were read against the seeds. What an operations agent holds covers every read of the credential queue and the technician's workbench, the queues, the case workspace and its staff picker. The screens for AI review, service exceptions, claims, complaints, incidents and payments, and the audit section of a case, are not shown to an agent at all: their keys were not given to the role, so nothing there closes half way. The search needs only the key an agent holds for cases, and the server leaves out each kind of result the person may not read. One screen closed in the same way: the company page of FIX-OPSW-007 Part 2 (`/ops/credentials/companies/:id`, pull request #829) needs `getContractor` (`contractor.read`, migration `0032`), which the role lacks, although links on the credential screens lead an agent to it. It is closed the same way under G-OPSW-007-7 (pull request #842).
- **Gap (as found).** The role `ops_agent` holds the four dispatch keys (migration `0102`; OD-W8-03 B gives it dispatch), but not `work-order.staff-read`, which only `platform_admin` holds (`0056`). The workbench needs three reads and shows nothing when one is refused (plan D-3); its third read, `listWorkOrdersForServiceRequestAsStaff`, asks for that key. Example: an agent opens a request from the list of open problems and sees a refusal instead of the request, although the server would let them assign it. This was so since Part 1. Confirmed by reading the migrations, the route and the read; `dispatch-api.test.ts` proves that one refused read fails the workbench.
- **Options.** (A) The screen shows what the account may read: when only the work orders are refused for the missing key, the rest is shown and that section says the account cannot see them. Any other failed read still fails the workbench whole. (B) Give `ops_agent` the key `work-order.staff-read`: a change of a role, so it needs a part-owner's yes and a migration, and the key opens more staff reads than this list.
- **Engineering recommendation.** A. It changes no authority, and the server still refuses what it must, for example a takeover while a visit is under way.
- **As built.** A. "May not see" is never shown as "none exists", and the takeover says that a visit under way cannot be seen. Option B stays a part-owner's to choose.

### OD-OPSW-006-01 May FIX-OPSW-006 be DONE before its live proof (part-owner; raised by the FIX-OPSW-006 plan, section 12.7)

**2026-12-25 (a part-owner, by the instruction to go ahead with the recommended option): decided, reading 1 (option A)** (`docs/01-business/founder-decisions/owner-decision-2026-12-25-staff-screens-done-before-staging.md`). DONE once fully built and tested in the repository; no real staff data before FIX-SEC-005's Staging proof. FIX-OPSW-007 is read in the same way.

- **Question.** All four acceptance boxes of FIX-OPSW-006 ask for a proof on the stubbed API, and that proof exists. Two things are still open: (1) the row's dependency line has `live: FIX-SEC-005`, whose proof on Staging is not done; (2) step 5 of the flow says to record an action as a `ManualAction`, and a takeover done directly on the workbench writes none (G-OPSW-006-5; it is audited). May the row be DONE now?
- **Reading 1: yes.** The Wave 8 sequence treats a `live:` entry as a condition for staff using real data, not for building. FIX-MGMT-001 has the same entry and is DONE on stubs; its live proof belongs to FIX-SEC-005. G-OPSW-006-5 was decided A: with a case linked, the takeover is done in the case and is a `ManualAction`.
- **Reading 2: no.** This row's own plan (sections 11.7 and 11.8) keeps it IN PROGRESS until the live proof, and says the owner decides about step 5 before DONE.
- **Engineering recommendation.** Reading 1, with rule R-1 unchanged: the "not for real data" notice stays, no staff member uses real data in the screen, and the staff script stays the current path until FIX-SEC-005's live proof is recorded.
- **Placeholder until the decision.** Reading 2: the row stayed IN PROGRESS.

### G-OPSW-006-5 A dispatch action done on the workbench is not a manual action of the case (decided; raised by the FIX-OPSW-006 plan, Part 2, P2-F3, and its review)

- **Decided 2026-12-02: A, under the owner's standing rule** (the recommended option on every decision that is not Production, spend, an owner-only value or irreversible). While a case is linked on the workbench, the workbench's own takeover is withdrawn and the screen points to the case, where the takeover is a `DISPATCH_TAKEOVER` manual action (duty `STANDARD`: one person, a reason, a recent sign-in at execution). The takeover and the case's record then agree.
- **Gap.** The requirement's step 5 says to "record the action as a `ManualAction`". The takeover is a manual-action kind, but the workbench's direct takeover (the FIX-FUL-008 power action) writes none. Start matching, generate, offer, escalate and assign are not manual-action kinds. Fulfillment audits every one of these commands either way.
- **Options.** (A) With a case linked, the takeover is done in the case only. (B) The direct takeover stays beside a linked case and step 5 is narrowed to the link. (C) The workbench never takes over; always through a case.
- **What stays open.** Without a linked case the direct takeover is still offered: no read finds a case by its subject (G-OPSW-006-4), and a request must be recoverable without one (the staff script's leg). The other dispatch actions need their own kinds: a row for manual actions with recorded input, dispatch assign among them, is proposed as FIX-OPS-006 in pull request #645.
- **As built.** `DispatchWorkbenchBody` drops the takeover from what it offers while `caseLink` is set and says where it is done; Refresh forgets the link and asks the server again.

## 12. Raised at planning: FIX-OPS-004 (Operations canonical events and consumers, Part A1)

Raised by `docs/implementation/FIX-OPS-004-plan.md` (2026-11-30). No founder, legal or commercial value is registered or named.

### G-OPS-004-1 When a repeat signal links and when a new case opens (lead; product mechanics; raised by the FIX-OPS-004 plan, D-5; the FIX-OPS-001 hand-off)

- **Gap.** OD-W8-14 A says one case per subject and kind; the FIX-OPS-002 note left linking and reopening to FIX-OPS-004.
- **Options.** (A) A signal links to the working case of the kind about the subject (any state but `RESOLVED` and `CLOSED`); once that case is `RESOLVED` or `CLOSED` a new case opens; nothing is reopened; a partial unique key holds at most one working case. (B) Reopen a `RESOLVED` case (`RESOLVED -> OPEN`: a new arrow into the initial state, an event the catalog lacks, and the last holder's assignment to settle). (C) Link to a resolved case without a move.
- **Engineering recommendation.** A.
- **Order.** The decision reads the cases as they are when the signal is handled, never the signal's `occurred_at` (delivery order is not guaranteed): a signal older than a case's resolution, delivered after it, opens a new case; a redelivered signal already recorded is skipped.
- **As built: A, adopted under the owner's standing rule of 2026-11-30; the owner may reopen.** `CreateOpsCase` follows the same rule.

### G-OPS-004-2 Four Operations events stay pending; no event for a link (lead; raised by the FIX-OPS-004 plan, D-8)

- **Gap.** `MANUAL_ACTION_PROPOSED`, `MANUAL_ACTION_EXECUTED` and `MANUAL_ACTION_FAILED` have no command that publishes them (FIX-OPS-002 Part 2, G-OPS-002-1); `SLA_AT_RISK` has nothing to publish while no SLA target exists (OD-W8-05 B). A signal linked to a case publishes nothing: the catalog has no event for it.
- **What would close it.** FIX-OPS-002 Part 2 registers the three manual-action events with the commands that write them; the row that records the FD-15 values registers `SLA_AT_RISK`. An event for a link needs the catalog (not proposed).
- **Placeholder (as built).** The four stay `pending` in `contracts/events/registry.json`; the link is recorded on the case (`operations.ops_case_signals`) and audited.
- **Narrowed 2026-12-02 (FIX-OPS-004 Part C, plan section 11.7).** The three manual-action events are registered and written by the proposal and the recorded finish of the execution. `SLA_AT_RISK` and the link event remain as above.

### G-OPS-004-3 A suspended technician's open work reaches no case (lead; raised by the FIX-OPS-004 plan, D-4; FIX-SUP-004 H-4)

- **Gap.** OD-W8-14 A names `TECHNICIAN_SUSPENDED` "with open work". The event carries no open-work fact and Operations reads no other schema; Fulfillment records the flagged assigned request as a decision row (`FlagAssignedTechnicianUnavailable`) and publishes no event.
- **Options.** (A) Fulfillment publishes a catalog event for an assigned request whose technician became unavailable (for example `MANUAL_DISPATCH_REQUIRED`, which the intake already turns into a `DISPATCH` case), in a Fulfillment row. (B) Operations opens a case for every suspension, open work or not.
- **Engineering recommendation.** A (the owner's needs-person rule: a record becomes a case when its owner publishes an event).
- **Placeholder (fails closed to today's behaviour).** `TECHNICIAN_SUSPENDED` is not consumed by Operations; the Fulfillment decision row stays the record.

### G-OPS-004-4 `HUMAN_REVIEW_REQUESTED` opens no case (lead; ratification; raised by the FIX-OPS-004 plan, D-3)

- **Gap.** OD-W8-14 A reads "the seven events of section 10", which include `HUMAN_REVIEW_REQUESTED`; OD-W8-15 A keeps the AI review queue Diagnosis's (`ListHumanReviewQueue`), shown as one tile, and the requirement names OD-W8-15 as the decision.
- **Options.** (A) No case: the review is already a person's work in Diagnosis's queue. (B) A case per review (two queues for one piece of work).
- **Engineering recommendation.** A (the OD-W8-15 recommendation).
- **As built: A (no case). Open but ruled: lead ruling, session A, 2026-11-30, reading OD-W8-15 A as the specific rule for AI review (it governs its own subject over the general OD-W8-14 A); adopted under the owner's standing rule of 2026-11-30 and reported to the owner the same day; the owner may reopen, at the cost of one expand migration, one case kind and queue, and one system-actor entry.** Two decided answers meet here: OD-W8-14 A (every "a person must act" failure opens a case) and OD-W8-15 A (the AI review queue stays Diagnosis's, one tile); a second queue for the same review would let the two drift.

### G-OPS-004-5 FIX-OPS-004 Part A2: the timeline and the job schedule (lead; raised by the FIX-OPS-004 plan, D-1)

- **Gap.** Part A1 does not build `TimelineProjection` or `GetUnifiedTimeline` (OD-W8-18 C: a projection table fed by consumers of the registered events each domain publishes, a query and a staff route), and does not schedule `SLAMonitor` or `StaleCaseReminder` in `fixora-worker`.
- **What would close it.** Part A2 of FIX-OPS-004 (a second pull request); FIX-OPSW-004 waits for it.
- **Placeholder.** The case shows its own history and the signals it received; no timeline exists; the SLA runs exist and are not scheduled.
- **FIX-OPS-005 (2026-12-01).** FIX-OPS-005 proves every Operations route, consumer and job on `main`; the Part A2 consumers and route join that battery in Part A2's own pull request (the matrix inventory fails on a fifteenth route until it has a row), as the requirement says of Part B.
- **Part A2 (2026-12-01): the timeline half closed.** `operations.timeline_entries`, its consumers in `fixora-worker`, `GetUnifiedTimeline` and the staff route `getOpsCaseTimeline` are built (FIX-OPS-004 plan section 10); FIX-OPSW-004 can read it once that pull request merges. The job-schedule half (`SLAMonitor`, `StaleCaseReminder`) stays open under FD-15.

## 13. Raised at planning: FIX-MGMT-002 (market and service-region management)

### G-MGMT-002-1 No geography command records a reason (lead; raised by `docs/implementation/FIX-MGMT-002-plan.md`, D-12; specification section 17)

- **Gap.** The Management specification asks for "change confirmation and reason for destructive/high-impact actions". None of the six geography commands (`UpdateMarket`, `RenameServiceRegion`, `UpdateServiceRegionCoverage`, `OpenServiceRegion`, `CloseServiceRegion`, `RenameCommunity`) accepts a reason; each is audited with before and after summaries and the actor.
- **What would close it.** A Home Intelligence row adds an optional (or required) closed reason to the commands and their audit rows; FIX-MGMT-014 (one confirmation pattern) is the natural place to decide it for every Management command.
- **Placeholder (as built).** The screen states what the change does and asks for confirmation; it asks for no reason, because one that is not recorded would mislead.

## 14. Raised at planning: FIX-OPS-002 Part 2 (manual actions and their ports)

Raised by `docs/implementation/FIX-OPS-002-plan.md` (Part 2, 2026-12-01). No founder, legal or commercial value is registered or named. G-OPS-004-2 is unchanged: the three manual-action events stay pending (the requirement publishes no event; FIX-OPS-004 attaches them). G-OPS-003-3 is narrowed: the port contract is built (a repeat of the same operation id is answered without a second effect; only a refusal raised before anything committed is `REJECTED`); the re-ask job and what a person does with an unresolved action remain. Two paths leave an action `EXECUTING` for that person: an unresolved answer (logged at error level and counted `unresolved`), and a claim that committed but whose call never ran (the request deadline fired, or the process stopped, between the commit and the after-commit step). The second is not logged; it is found only by reading actions `EXECUTING` for longer than the port timeout, which the re-ask job or a staff list must do. A replay of the execute answers the stored `202` and never calls again, by design (a second call could change an owning record the action already recorded as refused).

### G-OPS-002-4 The manual-action kinds that need more than the record and the reason (lead; product mechanics; raised by the FIX-OPS-002 Part 2 plan, D-21)

**Decided 2026-12-02: option A** under the owner's standing rule (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-ops-002-4-manual-action-input.md`); built as the new row FIX-OPS-006, before FIX-VS-009.

- **Gap.** OD-W8-17 A lists the dispatch assign (it names a technician), the credential decisions (a decision body) and the eligibility override (its scope and reason text) among the first kinds. `operations.manual_actions` records the kind, the record, the reason and the steps only, so a proposal cannot fix what those commands also need, and an authorizer could not see it.
- **Options.** (A) An expand migration adding a recorded-input column (a closed, kind-specific JSON shape validated by the kind's declaration, shown as "what will change" at authorization, FIX-OPS-001 D-8), then one row per kind with its port. (B) Those actions stay on their owning routes and the staff script (no manual action).
- **Engineering recommendation.** A, in a later Wave 8 row once the manual-action screen (FIX-OPSW-011) shows what will change.
- **Placeholder (as built, fails closed).** Three kinds exist (the takeover, the rejection-path confirm, the stranded work-order close); every other kind is refused `OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN`. The stranded-review hand-over (OD-OPSW-005-03 (b)) still waits for Diagnosis's command.
- **Built by FIX-OPS-006 (2026-12-02).** The recorded-input column and three kinds: the dispatch assign and the credential verify and reject (plan `docs/implementation/FIX-OPS-006-plan.md`). The eligibility override and the stranded-review hand-over stay refused; the notice re-send is G-OPS-006-1.

### G-OPS-005-1 "Refused and audited": a refusal is logged, not audited (lead; requirement wording; raised by the FIX-OPS-005 plan, D-6)

- **Gap.** FIX-OPS-005 step 2 says each invariant refusal is "refused and audited", and specification section 15 lists "policy-driven blocks". The platform rule since FIX-PLAT-005 (and FIX-ID-005 G13, FIX-SVC-005 D-7) is that an audit row records a change; a refusal changes nothing and writes none.
- **Options.** (A) As built: a refusal writes no audit row and is recorded in the request log with its stable code (no body text); the battery asserts both. (B) An audit row per refused privileged command (a platform change across every domain, not an Operations one).
- **Engineering recommendation.** A, the house rule; B would be a platform requirement of its own.
- **Placeholder (as built).** A. Recorded as a deviation from the requirement's wording for the owner.

### G-OPS-002-5 Whether `ops_agent` holds the manual-action keys (lead; authority; raised by the FIX-OPS-002 Part 2 plan, D-25)

**Decided 2026-12-01 (owner, round 34): option B** (`docs/01-business/founder-decisions/founder-round-34.md`). `ops_agent` holds propose, authorize and execute; execute still needs the kind's owning key and a recent sign-in.

**Carried out 2026-12-01** by the round 34 Operations follow-up: a Customer & Identity migration (`identity-ops-agent-manual-action-permissions`) links the three keys to `ops_agent`; the seed pins, the authorization matrix and the FIX-OPS-005 Operations matrix hold it (an agent without a recent sign-in is still refused the execute, 401 `AUTH_RECENT_SIGN_IN_REQUIRED`).

- **Gap.** OD-W8-03 B gives `ops_agent` "cases, queues, dispatch, credential reviews; no money, policy, role-change or account-closure action". The three manual-action keys are none of these by name, and the second-person duties apply to none of the three kinds.
- **Options.** (A) `ops_agent` holds propose and authorize; execute stays `platform_admin` until the owner confirms. (B) `ops_agent` holds all three (the execute still needs the kind's owning key and a recent sign-in). (C) `platform_admin` only.
- **Engineering recommendation.** B, since each kind's owning key already bounds what an agent can run; asked with the next owner batch because it widens a role's authority.
- **Placeholder (as built, fails closed).** C: `platform_admin` only (migration `identity-operations-manual-action-permissions`).

## 15. Raised at planning: FIX-MGMT-003 (trade and skill configuration)

### G-MGMT-003-1 Creating a trade or skill records no reason, and no retirement reason list exists (lead; raised by `docs/implementation/FIX-MGMT-003-plan.md`, D-7; specification section 17)

- **Gap.** `createTrade` and `createSkill` accept no reason; each is audited with the actor. `retireTrade` and `retireSkill` take a `reason_code` that the server checks only against the code pattern (`^[A-Z][A-Z0-9_]{0,63}$`): no closed list of retirement reasons is approved.
- **What would close it.** A closed reason list for retirement (and, if wanted, a reason on create) decided with FIX-MGMT-014 (one confirmation pattern for every Management command), then a Marketplace Supply row enforcing it.
- **Placeholder (as built).** Create states the exact code and asks for confirmation, with no reason. Retire asks for a typed reason code, checked against the pattern on the screen and again by the server, and shown back in the confirmation; no list is offered.

## 16. Raised at planning: FIX-MGMT-004 (policy version management)

### G-MGMT-004-1 Creating a policy version records no reason (lead; raised by `docs/implementation/FIX-MGMT-004-plan.md`, D-9; specification section 17)

- **Gap.** `createPolicyVersion` accepts no reason; the version is audited with its author. The later transitions (approve, activate, retire) take a reason; creating a draft does not.
- **What would close it.** A reason on create, decided with G-MGMT-002-1 and G-MGMT-003-1 in FIX-MGMT-014 (one confirmation pattern), then a Trust & Risk row.
- **Placeholder (as built).** The screen states exactly what the draft holds and that it decides nothing until validated, approved by a second person and activated; it asks for no reason.

## 17. Raised at planning: FIX-MGMT-005 (policy validate, approve, activate, retire)

### G-MGMT-005-1 The simulation's context is typed as JSON (lead; raised by `docs/implementation/FIX-MGMT-005-plan.md`, D-7; OD-W8-21)

- **Gap.** `previewPolicy` needs a context matching the policy's context schema, and no route serves that schema (`listPolicies` carries the parameter kinds only). The simulation therefore takes the context as a JSON object, which the server checks against the schema (`POLICY_CONTEXT_INVALID` names the violation); nothing is recorded.
- **What would close it.** An additive context-schema field on `listPolicies` (Trust & Risk) and context fields generated from it, as FIX-MGMT-004 did for values.
- **Placeholder (as built).** The JSON object, checked locally for shape and by the server for content.

## 18. Raised at planning: FIX-OPSW-002 (queue dashboard)

### G-OPSW-002-1 A queue page shows at most 100 cases, with no cursor (lead; raised by `docs/implementation/FIX-OPSW-002-plan.md`, D-4)

- **Gap.** `listOpsQueueCases` answers at most 100 cases for the filters, with `has_more`, and no cursor. A queue holding more than 100 open cases for a filter cannot be paged through on the screen.
- **What would close it.** A keyset cursor on `listOpsQueueCases` (`opened_at, id`, both orders), an additive Operations change, once a queue first exceeds 100 open cases.
- **Placeholder (as built).** The page asks for 100 and says "Showing the first N cases. Narrow the filters to see others." when the server reports more; the server-side filters (state, assignee, order) are the way to narrow. No count is invented: the home's per-queue count is the server's own.

## 19. Raised at planning: FIX-MGMT-012 (access and role administration)

### G-MGMT-012-1 The waiting staff role changes are read one page at a time, first page only (lead; raised by `docs/implementation/FIX-MGMT-012-plan.md`, D-5)

- **Gap.** The accounts page shows the first page of proposed staff role changes (`listRoleChangeRequests`, 50 a page); a further page is not read. Day-1 staff numbers do not reach it.
- **What would close it.** A "show more" on the waiting changes, as the account list has.
- **Placeholder (as built).** The first 50 waiting changes, oldest identifier first.

## 20. Raised at planning: FIX-MGMT-013 (audit and change history)

### OD-MGMT-013-01 The audit reveal is a power action with a reason (process; ADR-0014 list; raised by `docs/implementation/FIX-MGMT-013-plan.md`, D-5)

- **Adopted by the lead at the recommended option (A)** under the owner's standing rule (2026-11-03, restated 2026-12-01); reported to the founder.
- **Question.** Founder round 31 (OD-PLAT-009-01 A) says a `platform_admin` reveals one audit row's reason and summaries and that every reveal is itself audited. Does the reveal also need a reason and a sign-in within 15 minutes?
- **Options.** (A) Yes, as the founder set for the contact reveal in round 33 (OD-ID-009-02 point 2): a reason kept in the reveal's audit row only, and a power action. (B) A reason only. (C) Neither.
- **Engineering recommendation.** A (fail closed: the same rule as the other reveal of personal detail).
- **As built.** A: `revealAuditEvent` takes `{ reason }` (`PLATFORM_RECORD_REASON_REQUIRED`) and is in `POWER_ACTIONS` (`apps/api/src/staff-routes.test.ts`).

## 21. Raised at planning: FIX-MGMT-014 (rollback and confirmation UX)

### G-MGMT-014-1 No read returns an earlier ZIP coverage list (lead; raised by `docs/implementation/FIX-MGMT-014-plan.md`, D-6)

- **Gap.** OD-W8-22 A asks that coverage be rolled back by re-applying an earlier list. `updateServiceRegionCoverage` answers only the new list, and its audit row's summaries record counts, not codes, so no read returns a list from before the current one.
- **Placeholder (as built).** The Management markets screen keeps the list a replace took away for the rest of the visit, in memory as drafts are, and offers it back as an ordinary replace. After a reload an earlier list is typed by hand.
- **What would close it.** A Home Intelligence read of a region's coverage versions (or codes in the coverage audit summaries), then a Management row.
- **Also decided in FIX-MGMT-014 (D-4).** G-MGMT-002-1, G-MGMT-003-1 and G-MGMT-004-1 stay open: the shared confirmation now says on every screen that those commands record no reason, and no reason field is offered that would be discarded.

## 22. Raised at planning: FIX-OPSW-010 (case workspace)

### G-OPSW-010-1 Start, wait and resume cannot be recorded on a case (lead; raised by `docs/implementation/FIX-OPSW-010-plan.md`, D-3)

- **Gap.** The case machine has the rows `ASSIGNED -> IN_PROGRESS` (start), `IN_PROGRESS -> WAITING_EXTERNAL` and `-> WAITING_CUSTOMER` (wait) and `WAITING_* -> IN_PROGRESS` (resume), but no application command and no route serves them. The requirement's business objective names "mark waiting"; its API list does not include an operation for it.
- **What would close it.** An additive Operations server row: StartCaseWork, AwaitCase (external or customer) and ResumeCaseWork commands and routes, each with the version and a key, under the existing case keys or new ones the plan of that row decides; the workspace then offers them as it offers the others.
- **Placeholder (as built).** Not offered. The workspace shows the state the server answered and says, in the states those moves would apply to, that they cannot be recorded yet. A case still resolves from ASSIGNED, IN_PROGRESS, ESCALATED and both WAITING states.

## 23. Raised at planning: FIX-OPSW-011 (authorized manual actions)

### G-OPSW-011-1 The rejection-path confirm has no closed reason list (owner; raised by `docs/implementation/FIX-OPSW-011-plan.md`, D-2)

- **Gap.** A proposal needs a reason code (OD-W8-17 A), and the screens offer only a governed list (founder round 34 item 4). `REJECTION_PATH_CONFIRM` (Service Execution `confirmRejectionPath`) takes no reason and no list exists for it, so no code can be offered without inventing one.
- **Options.** (A) The owner adopts a provisional list for the confirm, as round 34 did for the other staff reasons, in Operations' `MANUAL_ACTION_REASONS`. (B) The proposal of this kind takes a fixed code the owner names.
- **Engineering recommendation.** A.
- **Placeholder (as built).** The kind is not offered on the workspace (fail closed). The staff script runbook stays the path until then.

### G-OPSW-011-2 The service-exception lists are not on a screen yet (lead; raised by the same plan, section 1)

- **Gap.** The hand-offs carried into FIX-OPSW-011 ask that the needs-person records, refused completions, unconfirmed rejection paths, work orders whose assignment ended and job failures be shown with a prompt to look. Their staff reads exist (FIX-SVC-007, FIX-PLAT-009, the OD-SVC-003-02 follow-up).
- **Placeholder.** Part 2 of FIX-OPSW-011, a read-only Operations page, in its own pull request; the requirement is not DONE until it merges.
- **Closed by FIX-OPSW-011 Part 2 (2026-12-01).** `/ops/exceptions` shows the five lists read only, each with its own key (`work-order.staff-read`, `job-failure.read`), and the Operations home prompts a holder to look (plan section 7).

## 24. Raised at planning: FIX-OPSW-003 (unified operational search)

### G-OPSW-003-1 Exact-address search has no lookup and no named permission (owner; raised by `docs/implementation/FIX-OPSW-003-plan.md`, D-2)

- **Gap.** OD-W8-06 A allows search by exact address for staff holding a named permission. No domain answers an exact-address lookup (Home Intelligence has no staff property read) and no such permission is seeded.
- **Options.** (A) A Home Intelligence staff lookup by exact normalised address behind a new key the owner names, held by `platform_admin` only, joined to the search port. (B) Keep identifier and email search only.
- **Engineering recommendation.** A, when a support flow needs it.
- **Placeholder (as built).** An address is refused `OPERATIONS_SEARCH_KEY_REFUSED` (`unsupported`).

### G-OPSW-003-2 Service requests and properties are not search kinds (lead; raised by the same plan, D-4)

- **Gap.** No staff read of a service request or a property by identifier exists, so the search cannot ask their owners (OD-W8-19 A: each domain answers through its facade).
- **What would close it.** A staff read by identifier in Marketplace Fulfillment and Home Intelligence, joined to the search port in `apps/api/src/routes/index.ts`.
- **Placeholder (as built).** Those identifiers find nothing; a work order's result opens its request's dispatch workbench.

### G-OPSW-003-3 The search has no key of its own (lead; raised by the same plan, D-1)

- **Gap.** The search route is gated on `ops-case.read` rather than a search key, so every holder of case read may search (each kind still needs its own read key).
- **Engineering recommendation.** Keep it until a role should search without reading cases; then seed `ops-search.read`.
- **Placeholder (as built).** `ops-case.read`.

## 25. Raised at planning: FIX-OPSW-004 (customer/property/service timeline)

### G-OPSW-004-1 No read answers one timeline entry's detail (lead; raised by `docs/implementation/FIX-OPSW-004-plan.md`, F3)

- **Gap.** The requirement's primary flow asks for an entry's detail on request from the owning domain's existing staff read. The owning domains' staff reads are by record, not by event, and every entry's subject is the case's own subject, which the workspace already shows.
- **What would close it.** A staff read of one event's detail in each owning domain, under OD-W8-06 A (anything personal only on an explicit logged reveal).
- **Placeholder (as built).** Each entry shows its kind, version, producing domain, time and identifiers only.

## 26. Raised at planning: FIX-OPSW-012 (audit history UX)

### G-OPSW-012-1 An audit row's reason is not revealed in Operations (lead; raised by `docs/implementation/FIX-OPSW-012-plan.md`, D-7)

- **Gap.** The requirement's primary flow lists "reason where allowed". The audit list never carries a reason or a summary (OD-PLAT-009-01 A); the per-row reveal is a power action whose screen is Management's `/manage/audit` (FIX-MGMT-013), out of this requirement's scope.
- **Options.** (A) Keep one reveal screen in Management and link to it from the case's trail once the two apps share a session (FIX-SEC-005). (B) Add the reveal to the Operations trail as well.
- **Engineering recommendation.** A.
- **Placeholder (as built).** Each row says whether a reason and the states before and after are recorded, never their text.

### G-OPSW-012-2 A case's audit trail is crowded by its own view records (lead; raised by the review of FIX-OPSW-012)

- **Gap.** Every read of a case writes `operations.case.viewed` under `ops_case`, and the workspace reads the case on open, on return to the tab and after each command. The first page of a busy case's trail can be mostly views; the audit read filters by one exact action only.
- **What would close it.** A filter on `listAuditEvents` that leaves an action out (or selects by prefix), a Platform row with its own plan; the trail then offers "changes only".
- **Placeholder (as built).** The hint says the trail includes each time staff opened the case; older pages are read on request.

## 28. Raised at planning: FIX-OPS-006 (manual actions with recorded input)

Raised by `docs/implementation/FIX-OPS-006-plan.md` (2026-12-02). No founder, legal or commercial value is invented: the one list reused below is the owner's own.

### G-OPS-006-1 A failed notice cannot be sent again by a person (owner; raised by the FIX-OPS-006 plan, D-5)

- **Gap.** The requirement names a notice re-send among the new kinds. Engagement has no staff command that re-sends a notice, and OD-W7-19 A decided that after `FAILED_FINAL` nothing moves or resends it.
- **Options.** (A) Keep OD-W7-19 A: a notification-failure case is resolved by a person without a manual action (the note and the resolution record what was done outside the platform). (B) Reverse OD-W7-19 A for staff: a new Engagement command and state edge, then a kind for it.
- **Engineering recommendation.** A.
- **Placeholder (as built).** A. No kind exists for a notice; a proposal of one is refused `OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN`.

### G-OPS-006-2 The case workspace does not read a technician's credentials (lead; raised by the same plan, D-8)

- **Gap.** A credential case is about a technician or a contractor. The credential kinds need the credential's identifier and its version, and the case workspace has no read of them.
- **What would close it.** A staff read of a technician's credentials in the case workspace (or a link from the credential workbench that opens the proposal with both values).
- **Placeholder (as built).** The person types the credential's identifier and version. The technician's or company's page shows both under "Reference and version" at the credential, with a copy button, and the case links to that page. The server checks the shape, and Supply refuses a credential that does not exist or changed.

### G-OPS-006-3 The reason of an assign and of a verify (owner; raised by the same plan, D-3, D-4)

- **Gap.** A proposal needs a reason code (OD-W8-17 A) and the screens offer only an approved list (founder round 34 item 4). Fulfillment's assign and Supply's verify take no reason, so no list exists for either.
- **Options.** (A) The owner names a list for each. (B) The assign reuses Fulfillment's approved dispatch escalation list (`STAFF_DISPATCH_ESCALATION_REASONS`: the reasons a person is asked to dispatch); the verify waits for the owner's list.
- **Engineering recommendation.** B until the owner names lists.
- **Placeholder (as built).** B. The assign's proposal is checked against the dispatch escalation list at the server and offered from it on the screen. The verify takes any well-formed code through the API (as the rejection-path confirm does, G-OPSW-011-1) and is not offered on the screen.

### G-OPS-006-4 An owning domain's own-company rule sees the executor only (lead; raised by the FIX-OPS-006 review, finding 3)

- **Closed for the two dispatch actions (2026-12-29, G-FUL-002-2 and G-FUL-002-3).** Fulfillment is told who proposed and who authorized an assign or a takeover, and asks its rule about them too.
- **Closed for the other four (2026-12-29).** Service Execution (the confirmed rejection path, the staff close) and Supply (the two credential decisions) are told the same and ask their own rule about each of the three people. What follows is the record from before.
- **Gap.** Supply refuses a credential decision by a person of the credential's own company. A manual action sends the executor as the actor, so the rule holds for the executor (tested). The proposer and the authorizer are not checked: a person the rule bars may propose and authorize, and a colleague who holds the owning key executes.
- **Why it is bounded.** The executor holds the kind's owning key, confirms the full target and the recorded input, and is the accountable actor in the owning domain's audit; the action's own audit names the proposer and the authorizer.
- **What would close it.** A read port per owning domain that answers whether a person may decide on the record, asked at authorization for the proposer and the authorizer.
- **Placeholder (as built).** The executor only.

### G-OPS-006-5 An assign or a takeover is likelier than the other kinds to stay `EXECUTING` (lead; raised by the same review, finding 5; extended 2026-12-29)

- **Gap.** Fulfillment's assign reads Supply and the policy source, and each can answer "unavailable" (retryable). The port reads that as an unknown answer and the action stays `EXECUTING` with nothing committed; no command reconciles it (G-OPS-003-3), and the screen does not offer the kind again on that case meanwhile.
- **The takeover too (G-FUL-002-3).** It now reads who has a tie to the job. A fact that cannot be read is the same retryable answer, so the action stays `EXECUTING` with nothing committed. And reads that are slow but succeed can take longer than the port's time limit (10 seconds): the action then stays `EXECUTING` although the owning command may still commit. Whoever settles such an action looks at the request first.
- **The confirmed path and the staff close too (2026-12-30, G-OPS-006-4).** Service Execution asks about the homes and the companies of the proposer, the authorizer and the executor. A tie that cannot be read is the same retryable answer, so the action stays `EXECUTING` with nothing committed. The two credential decisions do not: Supply answers `SUPPLY_DECIDER_SCOPE_UNKNOWN`, a refusal (403, not retryable), so the action is `REJECTED` and somebody proposes it again later.
- **Placeholder (as built).** As every unknown answer: the action stays `EXECUTING` for a person. The direct assign on the dispatch workbench remains available.

## 27. Raised at planning: FIX-OPSW-013 (SLA-at-risk visibility)

### G-OPSW-013-1 No at-risk status exists to show (owner; raised by `docs/implementation/FIX-OPSW-013-plan.md`, D-4)

- **Gap.** OD-W8-05 was decided B (age only): no FD-15 target is named, `GetSLAStatus` answers an age and no status, and `SLAMonitor` is not scheduled. The requirement's second flow step ("the server's at-risk status") has nothing to show.
- **What would close it.** The owner names the targets (OD-W8-05); the Operations domain then answers the status in `GetSLAStatus` and the queue reads, and the screens show what the server says.
- **Placeholder (as built).** Age only, from the server's measure; no mark, band, colour or goal anywhere.

### G-OPSW-013-2 The queue screens word ages against the browser's clock (engineering; raised by the FIX-OPSW-013 review, item 5)

- **Gap.** `ListOpsQueues` and `listOpsQueueCases` answer the opened time and no server-measured age, so the queue screens (FIX-OPSW-002, `ageOf`) word the age from the browser's clock. The case's own section (FIX-OPSW-013) uses the server's `age_seconds`. A browser with a wrong clock shows a queue age that differs from the case's.
- **What would close it.** The Operations queue reads answer `age_seconds` with `measured_at` (a contract change of the Operations domain), and the queue screens show that.
- **Placeholder (as built).** Unchanged queue screens: the age there is display wording only, carries no mark and decides nothing.

## 30. Raised at planning: FIX-OPS-004 Part B (the Commerce and claims signals)

### G-OPS-004-6 Payment and payout timeline entries start at Part B (lead; raised by `docs/implementation/FIX-OPS-004-plan.md`, D-24)

- **Gap.** Part B makes a payment and a payout case subjects, so the timeline projects Commerce events for them from the day it merges. Events the projection recorded before carry `WORK_ORDER` entries only; their `PAYMENT` and `PAYOUT` entries appear only after a rebuild of the projection from the outbox.
- **What would close it.** A rebuild of `operations.timeline_entries` from the outbox (the projection is rebuildable by design, OD-W8-18 C), run once if any payment event predates the merge on an environment staff use. No real money has moved (OD-W6-08), so none is needed today.
- **Placeholder (as built).** A payment case's timeline shows the payment events recorded after Part B merged; the work order's entries are unchanged.
- **Also recorded (adopted under the owner's standing rule; the owner may reopen).** D-21: a failed payout opens its own case about the payout, not its payment; a claim opens its own case about the claim, not its work order. D-22: the queue is named "Payments" on the Operations screen. FIX-OPS-004 stays IN PROGRESS after Part B: G-OPS-004-2's three manual-action events are this row's (FIX-OPS-002's record hands them back) and are built as Part C after FIX-OPS-006 (plan section 11.6). G-OPS-004-5's job-schedule half (FD-15) does not hold the row.

### G-OPS-004-7 Two Diagnosis events never reached the case timeline (engineering; found by two reviewers, 2026-12-24)

- **Gap.** "Submitted" and "photo uploaded" (`DIAGNOSTIC_CASE_SUBMITTED`, `MEDIA_UPLOADED`) went to the AI worker's queue alone, so staff never saw them on a case. The sweep also sent them to the AI worker again and again, and filed a failure record after about 28 days.
- **Remedy (built, `docs/implementation/G-OPS-004-7-plan.md`; HIGH review pending).** Both workers get each event on a queue of their own. Each half is finished and sent again alone. The AI worker records when its half is finished, so a lost AI job comes back and a finished one is not run again.
- **At deployment.** Entries of about the last 28 days appear by themselves. Older ones need a rebuild of the projection, as in G-OPS-004-6; none is planned.
- **Limits.** While AI processing is off, its half still files a failure record after about 28 days. If the AI worker stops between a provider's answer and saving the result, the next try pays for one more answer. No provider is switched on today.
- **No owner decision is needed.**

### G-OPS-004-8 A recorded complaint reached no queue (engineering; found while the staff screens were redesigned, 2026-12-26)

- **Gap.** `COMPLAINT_OPENED` was read by the case timeline only. A claim opened a case; a complaint did not, although OD-W8-15 A names the complaint/claim queue.
- **Remedy (built, `docs/implementation/G-OPS-004-8-plan.md`; HIGH review pending).** Each complaint opens one case in the `COMPLAINT_CLAIM` queue. The case holds the complaint's id and nothing else about it. No message is sent and nothing follows for the technician, the contractor or a payout, so the OD-W6-15 placeholder stands.
- **Recommended option taken under the part-owner's standing instruction;** the owner may reopen.
- **Older complaints** get no case by themselves (plan section 4).

### G-OPS-004-9 A recorded incident reached no person (founder; safety; links OD-RISK-007-02, OD-W5-14, FD-15)

- **Decided 2026-12-26 (a part-owner): a case, yes.** The queue was not named; option A, the engineering recommendation, is used. An injury or safety incident alerts staff on the staff screens and opens a case (record `docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`, answer 2).
- **Gap.** Staff record an incident, for example an injury during a job. Nobody was told and no queue showed it.
- **Remedy (built, `docs/implementation/G-OPS-004-9-plan.md`; HIGH review pending).** Each incident opens one case in the existing `SAFETY` queue. The case holds the incident's id and nothing else about it. It sets no severity, no response time and no consequence.
- **The options were.** (A) A case in the existing `SAFETY` queue. (B) A case in a queue of its own. (C) No case: an incident stays a record.
- **On the screens the answer is met** (`docs/implementation/G-OPS-004-10-plan.md`; HIGH review pending): an open incident case comes before all others in its queue, says "Urgent: incident", and is named at the top of the staff home until somebody takes it. Treating every incident as urgent is engineering's reading.
- **Away from the screens it is not:** nobody is paged (G-OPS-004-10).
- **Older incidents** get no case by themselves (plan section 4).

### G-OPS-004-10 Nobody is paged for an incident (founder; safety; possible spend; links OD-W8-05, OD-W11-09, FD-15)

- **Gap.** The answer of 2026-12-26 asks for staff to be alerted right away. The staff screens now put an open incident first (`docs/implementation/G-OPS-004-10-plan.md`), but they only reach a person who looks at them. No email, text message or on-call page for staff is approved or built.
- **An open home page shows it within about a minute.** The worker opens the case, and live notices do not cross from the worker to the API (G-OPSW-014-1), so the home reads its queues again about every 60 seconds while it is in view. A page in a hidden tab, and a computer nobody looks at, show nothing.
- **Needed from the owner.** Who is told, at which hours and by which channel. A paid paging service is a cost. A severity scale is OD-RISK-007-02.
- **Until then.** During any real job, a named person has to check the staff home, and whoever records an incident has to tell that person directly.

## 31. Raised at planning: FIX-OPSW-009 (complaint/claim workbench, Part 1: claims; Part 2: complaints and incidents)

### G-OPSW-009-1 No approved claim outcome list (owner list; raised by `docs/implementation/FIX-OPSW-009-plan.md`, F4, D-7)

- **Gap.** A claim is decided with an outcome code of the active `trust-risk.claim-outcomes` version. No version is approved (OD-W6-16 is on its placeholder), so the server refuses every decision with `CLAIM_OUTCOMES_NOT_APPROVED`, and no claim can pass `DECISION` outside a fixture.
- **What would close it.** The owner approves the claim outcome list (codes only) and it is activated through the policy workflow. The workbench then needs no change; a later change may read the list and offer it as a pick list.
- **Placeholder (as built).** The outcome is typed as an upper-case code and checked against the contract's pattern; the server's refusal is shown in plain words.

### G-OPSW-009-2 No read states a payout's hold per claim (lead; raised by the same plan, F6, D-6)

- **Gap.** The payout hold is Commerce's, from `CLAIM_OPENED` (FIX-COM-004). No staff read tells the claim workbench whether, or which, payout is held for its work order.
- **What would close it.** A Commerce staff read of a work order's payout and its holds, shown on the claim workbench (FIX-OPSW-008 is the natural owner of the screen).
- **Placeholder (as built).** While the claim is not `CLOSED` the screen states the current rule (any open claim holds the payout) without a figure, and that it moves no money.

## 32. Raised at planning: FIX-OPSW-008 (payment/payout exception workbench)

Plan: `docs/implementation/FIX-OPSW-008-plan.md`. No founder, legal or commercial value is registered or named.

### G-OPSW-008-1 No staff read lists the open reconciliation items (lead; Commerce; plan S-1)

- **Gap.** An item is readable only on its own payment, and `RECONCILIATION_EXCEPTION_CREATED` opens no Operations case. An unknown outcome or a dispute is therefore on no list.
- **What would close it.** A Commerce staff read of the items by status, oldest first, naming the payment and the payout. No migration.
- **Placeholder.** The screen lists the payment cases only and says that open items are not listed. The requirement is not complete without the list.
- **Built 2026-12-24** in #761, and used by the screens in #757. Closed when both merge.

### G-OPSW-008-2 No staff read answers a payment's payouts (lead; Commerce; plan S-2; links G-OPSW-009-2)

- **Gap.** A payout is reached only from a failed payout's case or by its identifier, so one waiting to be evaluated or released cannot be found.
- **What would close it.** The payouts on the staff payment view (identifier, state, version, amount, time).
- **Placeholder.** "Open by identifier".
- **Built 2026-12-24** in #761, and used by the screens in #757. Closed when both merge.

### G-OPSW-008-3 The provider's recorded answer is not shown before a person confirms it (lead; Commerce; plan S-3; links G-COM-004-5)

- **Gap.** After a `READ`, no field says whether the provider's answer was success, a decline or still unknown, except for a payout the provider never reported on. A person would confirm an answer they cannot see.
- **What would close it.** The recorded answer on each provider call of the staff payment and payout views.
- **Placeholder (fails closed).** Confirm is not offered for those calls.
- **Built 2026-12-24** in #761, and used by the screens in #757. Closed when both merge.

### G-OPSW-008-4 A money action on the workbench is not a manual action of a case (lead; plan D-3; links G-OPSW-006-5, OD-W8-17)

- **Gap.** The requirement's step 3 calls every money action a manual action. No Commerce kind is declared, a kind cannot record an amount, and a reconciliation item has no case.
- **Options.** (A) The workbench calls Commerce's staff commands, which already require the sign-in within 15 minutes and a reason and write the audit record. (B) Commerce kinds are declared first, with an amount in the recorded input and a closed list of money reasons.
- **Recommendation.** A.
- **Placeholder.** No money action is sent until this is answered.
- **Answered 2026-12-24: A,** by a part-owner (`docs/01-business/founder-decisions/owner-decision-2026-12-24-staff-money-actions.md`). Closed.

### G-OPSW-008-5 No limit on the provider requests of one payment (lead; Commerce; review of #761)

- **Gap.** The staff view reads the recorded answer of each request of a payment one after another, and nothing bounds their number.
- **What would close it.** A limit, before any screen shows many payments at once.
- **Placeholder.** None needed now: each screen opens one payment.

### G-OPSW-008-6 A refund on the record does not name the request that made it (lead; Commerce; review of #757)

- **Gap.** `getPaymentAsStaff` answers each refund and provider request with identifiers the server made. The browser knows only its own `Idempotency-Key`. So after a lost answer no read can tell a person's refund from another one of the same amount.
- **What would close it.** The staff read names, for the person who asked, which refund their request made, for example by a client reference recorded with the refund.
- **What remains.** Only the browser tab that sent the refund knows of it before the server has recorded it. After a sign-out, in a tab that never held the request, or for another staff member, nothing shows it. So in that short window two refunds can be asked for, each a request of its own, and both can be made. The server still refuses more than was charged in total. Once the first is recorded, the page lists it and a new refund's confirmation names it.
- **Signing out.** It drops the kept request. The page warns beside the request itself; the sign-out button, which every staff screen shares, does not ask.
- **To decide before live keys** (also on the paid-pilot readiness checklist, Z-57). Is that window acceptable with real money, or must the server hold one refund of a payment at a time, or show a refund as asked for before it is recorded? It does not block test money.
- **Placeholder (as built).** The screen offers only the same request again; the server's answer to it settles the matter.

### G-OPSW-008-7 No staff button starts a payout again (lead; Commerce and Operations; raised by the join of #834 and #811)

- **Gap.** `StartPayoutAgain` (G-COM-005-9, C and D) is a server command without a button. For a payout that Stripe refused or that Fixora withheld, the payout's page says that nothing on it moves the payout and sends staff to the commerce lead. That stays true.
- **What would close it.** The rule of the command in one function that also answers without a person, as `mayRepeat` does; `way_out` with the value `START_NEW` from it; the button with its confirmation, its kept request (D-15) and its refusals in words.
- **Placeholder (as built).** `way_out` is null for such a payout. It is the next staff button; no owner question.
- **The same for reading a stuck payout.** Staff can read and confirm such a payout through `ReconcilePayout` (#823), and the page offers no button for it either.
- **Built 2026-12-25** (plan of FIX-OPSW-008, section 4d), with a field of its own, `stuck_step`, because a published list of values must not grow. Closed when that pull request merges.

### G-OPSW-008-8 The payment read does not say what an open item is about (lead; Commerce; raised by the screen for lost records)

- **Gap.** An item about a homeowner's lost customer record looks like any other item with an unknown outcome in `getPaymentAsStaff`. The page takes it for one when nothing was ever asked about the payment. A record lost on a payment that has an older request gets no buttons.
- **What would close it.** The item says what it is about, as the list already names the company of an onboarding item.
- **Placeholder (as built).** The rule above. When it is wrong the server refuses in words (`NOT_RECOVERABLE`), and nothing changes.
- **Built 2026-12-25** (plan of FIX-OPSW-008, section 4d): each item says what it is `about`, and the guess is gone. Closed when that pull request merges.

### G-OPSW-008-9 After 23 hours an answered or untaken record request has no way out (lead; Commerce; raised by the screen for lost records)

- **Gap.** `LOOK` can answer `ANSWERED` or `NOT_TAKEN`. Only `REPEAT` or `CONFIRM` then stores the answer or ends the request. `REPEAT` is refused after 23 hours, also when it would send nothing, and `CONFIRM` needs a `provider_created_at` that these two answers do not carry. The item cannot be closed either (`INTENT_OPEN`).
- **What would close it.** `CONFIRM` without a time when the request already has its answer, or no window check for such a repeat.
- **Placeholder, until 2026-12-25.** The page said that it was too late and sent staff to the commerce lead.
- **Built 2026-12-25.** The server confirms such an answer without a time, and closing the item ends a request that was not taken, once it can no longer be sent again. The page offers both (plan of FIX-OPSW-008, L-9). Closed when that pull request merges.

## 29. Raised at planning: FIX-OPSW-014 (realtime queue refresh)

Plan: `docs/implementation/FIX-OPSW-014-plan.md`. OD-W8-20 A is adopted (notices, then an authoritative read; no polling interval). Nothing here is a founder, legal or commercial value.

### G-OPSW-014-1 Notices do not cross processes (lead; plan D-4)

- **Gap.** The notifier is process-local (FIX-API-006 D7). A case the worker's intake opens or links, or a command another API replica served, sends no notice to this process's streams.
- **What would close it.** The Redis fan-out behind the same port, with the API's Redis connection, in its own change.
- **Weighs less for incidents since 2026-12-26.** The worker opens every incident case, so its notice does not reach an open home page. The staff home therefore reads its queues again about every 60 seconds (G-OPS-004-10); the queue page and the case do not.
- **Placeholder (as built).** Such a change is seen at the next `sync` (every reconnect, at the latest when the stream's lifetime ends), on Refresh, on focus and on `online`.

### G-OPSW-014-2 Live refresh is off until an environment sets its three stream values (owner; plan D-2)

- **Gap.** The two stream routes are mounted only where the API process has `API_SSE_HEARTBEAT_MS`, `API_SSE_MAX_LIFETIME_MS` and `API_SSE_MAX_STREAMS`. No environment sets them, and none is set by this change.
- **What the owner sets, per environment.** The heartbeat (at least 1000 ms, below the idle timeout of the edge in front of the API and of the Operations application); the stream lifetime (at least 10000 ms, longer than the heartbeat; the longest a change made in another process stays unseen on an untouched screen, G-OPSW-014-1); the most open streams per API process (at least 1; one per open queue or case screen).
- **Placeholder (as built).** Without them the routes do not exist, the application's server answers "no stream", and the screens work as before, by Refresh, focus and reconnection.

### G-OPSW-014-3 The stream is unproven through a deployed edge (lead; plan D-11)

- **Gap.** The pass-through of the application's server is proven on loopback only.
- **What would close it.** In the first environment that sets the three values: one `changed` event seen in the browser before the stream ends.

### G-OPSW-014-4 A dormant environment is asked once per screen opening (lead)

- **Placeholder (as built).** One request per opening of a queue or case screen, answered 204. A public setting would remove it and add a fourth value to set.

### G-OPSW-014-5 One cap for all staff (lead)

- **Gap.** `API_SSE_MAX_STREAMS` is per API process and shared; there is no cap per person.
- **Placeholder (as built).** A stream refused for capacity shows "Live refresh is not connected"; the screen works by Refresh.

### G-OPSW-009-3 Complaints and incidents are listed only by work order (lead; raised by `docs/implementation/FIX-OPSW-009-plan.md` Part 2, F7, D-13)

- **Gap.** `listComplaints` and `listIncidents` take only a work order (FIX-RISK-007 D-9, FIX-RISK-008 D-12). No read lists the open complaints or incidents across work orders, so staff find a complaint through its Operations case (the `COMPLAINT_CLAIM` queue links it) or by knowing its work order.
- **What would close it.** A Trust & Risk staff read of complaints by status (as `listClaims` has), then a status selector on `/ops/complaints`.
- **Placeholder (as built).** The lists read nothing until a work order identifier is typed; a complaint case in the Operations queue links straight to its workbench.

### G-OPSW-009-4 No approved complaint category or incident reason list (owner lists; OD-W6-15, OD-W5-14; raised by the same plan, F8, D-14)

- **Gap.** A complaint is opened with a category of the active `trust-risk.complaint-categories` version and an incident with a reason of the active `trust-risk.incident-reasons` version. Until the owner approves them the server refuses every open (`COMPLAINT_CATEGORIES_NOT_APPROVED`, `INCIDENT_REASONS_NOT_APPROVED`).
- **What would close it.** The owner approves both lists (codes only) and they are activated through the policy workflow. The screens need no change; a later change may read a list and offer it as a pick list.
- **Placeholder (as built).** Codes are typed and checked against the contract's pattern; the server's refusal is shown in plain words and what was typed is kept.
- **Owner decision 2026-12-02.** Working lists approved for Development and Staging only (`docs/01-business/founder-decisions/owner-decision-2026-12-02-working-risk-lists.md`; commands in `docs/runbooks/risk-working-lists.md`). Open until the versions are active; Production waits for counsel.

# Founder Round 23: Wave 8 Opened; an Operations-Agent Role; a Second Person for a Named List; Age Only; Reveal on Request; Staff Notes; Every "A Person Must Act" Failure Opens a Case

| Record | |
| --- | --- |
| Date | 2026-11-27 (US Central) |
| Decided by | The owner (founder decision interview, round 23, held in chat as question rounds; eight answers) |
| Related | The Wave 8 planning package on PR #447, branch `docs/wave-8-opening` (not yet on `main`): `docs/execution/wave-8/outline.md`, `execution-sequence.md` and `founder-decisions-needed.md` (OD-W8-01 to OD-W8-28), and the 30 drafts in `docs/requirements/wave-8/`, each cited here as "on PR #447"; ADR-0012 (staff roles; OD-0012-3); FD-15 (open); FD-14; round 18 (OD-W6-06, OD-W6-08); round 21 (OD-SVC-003-02) |

The owner answered the Wave 8 round in chat on 2026-11-27. Round 22 is taken by the record on open PR #470, so this is round 23. The round opens Wave 8. Every value the register marks as the founder's or counsel's (the money amount for a second person, the waitlist minimum count, the FD-15 hours, roster and targets, every retention period, wording for real people) remains undecided; each answer below fixes the rule, not the numbers, and each undecided value keeps its fail-closed placeholder.

## Wave 8 is open

- **OD-W8-01, approved in full (option A)**: the order, the lane split, the entry gates, the proposed exit gate and corrections W8-C1 to W8-C14 of the outline on PR #447, including all six new rows: **FIX-SEC-005** (staff session backend-for-frontend and edge access for both staff applications; FIX-SEC-004 Part 4 with AC-11, AC-12 and AC-14 moves into it), **FIX-PLAT-009** (staff reads of audit events and job failures), **FIX-ID-009** (staff administration reads and the Wave 8 staff roles), **FIX-SUP-007** (reviewer reads and trade and skill retirement), **FIX-RISK-014** (staff routes for eligibility blocks, override history, policy version lists and the policy preview) and **FIX-SVC-007** (staff reads of needs-person records and refused completions). Campaigns and analytics (**FIX-MGMT-010**, **FIX-MGMT-011**) move to Wave 9 (W8-C9, W8-C10). Wave 8 holds **34 rows**, Wave 9 17, the catalog 248. The specification amendments (W8-C14) land as dated notes with wording closed at planning.
- **OD-W8-02 with OD-W8-16, group 1 may start now (option A)**, inside the shared slot limit the lead sessions run, shared with Waves 5 to 7; the earlier waves keep priority when both are ready. **Staff sign-in (FIX-SEC-005), dispatch (FIX-OPSW-006), credentials (FIX-OPSW-007) and service exceptions (FIX-OPSW-011, with FIX-SVC-007) come first**, as the minimal Operations surface needed before invited users (OD-W5-02 option B; this answers the FIX-OPSW-006 pull-forward OD-W4-01 left to the owner). The payment screen (FIX-OPSW-008) still waits for real money (Wave 11).

## The founder's answers

- **OD-W8-03 with OD-W8-08 and OD-0012-3, staff roles: option B.** An **operations-agent role** (`ops_agent`) is added beside `platform_admin`: it holds cases, queues, dispatch and credential reviews, and **no money, policy, role-change or account-closure action**. It is seeded at **platform scope until a second market**, which amends ADR-0012 (its role table, near line 102, lists `ops_agent` as "staff, market"); the amendment lands with FIX-ID-009. **Audit history is readable by administrators only, and every read is itself logged** (OD-W8-08 option A). **No separate read-only `management` role yet** (OD-0012-3 answered: not now); FIX-MGMT-001's gate admits `platform_admin`. Who holds each role is the owner's when staff are added.
- **OD-W8-04, a second person: option B, for a list the founder named.** A second person, different from the proposer, must approve **policy version approval** and **staff role changes**. **Not on the list:** account closure and an eligibility override are one person, with a recorded reason and a fresh sign-in. **Money:** a second person is required above an amount the owner names before real money moves (Wave 11); until then money is test money only (round 18 fallback). The amount is not decided. Until the amount is named, money actions follow OD-W6-08 as decided in round 18 (a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); no second-person requirement for money is assumed, and this record does not change OD-W6-08.
- **OD-W8-05 (FD-15), support targets: option B, age only for now.** Screens show how long each case has waited and the oldest per queue; no "at risk" warning and no automatic reminder. The FD-15 values (support hours, escalation roster, incident ownership, response targets) are still due before the pilot.
- **OD-W8-06 with OD-W8-11, what staff may see: option A.** By default identifiers, status and the facts the case needs; **addresses, contact details and photos only on an explicit reveal that is logged**; search by identifier, and by **exact address or email for staff holding a named permission**. **Waitlist counts (OD-W8-11, sub-choice a): none shown in Management until the owner names a minimum count** below which a number is hidden. The minimum is not decided.
- **OD-W8-07 with OD-W8-12 and the messaging part of OD-W8-10, internal notes: option A.** Staff may write **free-text notes, staff only, never shown to customers**, kept under a **deferred retention class** (never purged until counsel and the owner name a period). Engineering drafts **one short counsel annex** for the owner to send, covering how long cases and notes are kept, whether notes go into a privacy export, what staff may see, and staff messaging to customers.
- **OD-W8-14, which failures open a case: option A.** Every failure that today ends in "a person must act" opens a case: the specification's seven consumed events as their producers exist, safety escalations (`SAFETY_ESCALATED`), a suspended technician with open work (`TECHNICIAN_SUSPENDED`), an expired credential (`CREDENTIAL_EXPIRED`), and the needs-person records once their owning domains publish an event for them. **One case per subject and kind, no duplicates, no count threshold.**

## Lead-adopted under the founder's standing delegation (2026-11-03), not founder decisions

The recommended option of each, as the register on PR #447 states it:

- **OD-W8-15 (queues and routing): A.** One queue per case kind as producers exist; routing assigns a queue only, a person takes or is assigned a case; the AI review queue stays Diagnosis's and is one tile on the home screen.
- **OD-W8-17 (manual-action kinds): A.** A closed list of kinds, each mapped to exactly one owning-domain staff command through a declared port; propose, authorize (under OD-W8-04 above), execute with an idempotency key; an ambiguous answer stays `EXECUTING` until reconciled, never success. The closed list of close reasons for the staff close stays the founder's (round 21).
- **OD-W8-18 (timeline): C, which is A as written.** A projection of identifiers, kinds and times from registered events, rebuilt from the outbox if lost; detail fetched from the owning domain on demand under OD-W8-06.
- **OD-W8-19 (search): A.** PostgreSQL behind a `SearchService` port over the keys OD-W8-06 allows; no search engine.
- **OD-W8-20 (realtime): A.** "Something changed" notices over SSE, then an authoritative refetch; no polling interval.
- **OD-W8-21 (policy administration): A.** Forms generated from each policy's value schema; simulation is the existing `previewPolicy` behind a staff route in FIX-RISK-014; PE-19 shown and enforced by the server.
- **OD-W8-22 (rollback): A.** Rollback is a new governed change restoring earlier values; no history edited, no new command.
- **OD-W8-23 (trade and skill retirement): A.** A retire flag; retired codes hidden from new choices, kept for history; retiring is a power action with a reason.
- **OD-W8-24 (new power actions): A.** Every new command that changes another person's access, money, eligibility or a governed value is a power action (sign-in within 15 minutes), the founder told.
- **OD-W8-25 (staff notifications): A.** In-app queue signals and badge counts only; no external channel.
- **OD-W8-26 (analytics and accessibility): A.** Section 15 events with identifiers and categories only, through the observability abstraction, no vendor; automated axe checks plus a recorded keyboard and screen-reader pass per screen; Chromium plus one other desktop browser.
- **OD-W8-27 (the staff script): A.** A leg moves to its screen once the screen is live on Staging and has passed its part of FIX-VS-009; the script stays for the rest and never gains a Production target.
- **OD-W8-28 (shared staff shell): A.** The FIX-OPSW-001 gate, settings and draft store extracted into a shared client package; each app hosts its own backend-for-frontend inside its Next.js server (ADR-0013 option C); no new deployable.

**OD-W8-13** (hostnames, Cloudflare Access and allow-lists for both staff applications) is a set of owner actions at the lead's cue, once FIX-SEC-005 is merged; it is not a question.

**Deferred, not asked:** OD-W8-09 (market administration scope: no create or activate control until a second market is planned) and OD-W8-10 beyond its counsel part (no send control in the Operations application; a person phones as today). Their placeholders stand.

## What follows (engineering, no further decision)

1. The Wave 8 package on PR #447 records these answers: the register marks each question decided or adopted, the sequence becomes approved with the OD-W8-01 and OD-W8-02 gates lifted, and the drafts' gate lines follow the answers.
2. The catalog change (W8-C1 to W8-C12: the real dependencies, the six new rows, the two rows moved to Wave 9) and the new rows' requirement files, as a governance pull request.
3. The ADR-0012 amendment seeding `ops_agent` at platform scope, with FIX-ID-009.
4. The counsel annex (case and note retention, notes in a privacy export, staff visibility, staff messaging to customers), drafted by engineering for the owner to send.
5. The first starts inside the shared slot limit: FIX-SEC-005 and FIX-OPS-001, then FIX-OPSW-006's workbench, FIX-RISK-014 and FIX-SUP-007 as slots free, Waves 5 to 7 keeping priority.

## Not decided

- **The money amount** above which a second person must approve a money action. Named by the owner before real money moves (Wave 11). Until the amount is named, money actions follow OD-W6-08 as decided in round 18 (a named engineer uses the audited staff script, test money only, with a sign-in within 15 minutes, a reason and an audit record); no second-person requirement for money is assumed, and this record does not change OD-W6-08.
- **The waitlist minimum count** below which a demand number is hidden. Until it is named, no waitlist count is shown in Management.
- **The FD-15 values**: support hours, escalation roster, incident ownership and response targets. Due before the pilot; until then screens show age only, `SLAMonitor` computes nothing and no reminder runs.
- **The retention period of cases and notes** (and of manual actions, escalations and SLA records). Counsel and the owner name it; until then every Operations table is under a deferred class and nothing is purged.
- **OD-W8-09**, market administration scope (deferred until a second market is planned).
- Carried, not reopened here: the closed list of reasons for the staff close (round 21), who holds each staff role, every counsel answer of the annex, and any wording for real people.

## What this round does not settle

No Wave 8 requirement has started. Approval does not approve any draft's body, name any number, period, roster or role holder, choose a vendor, lift rule R-1 (that waits for FIX-SEC-005 and its live proof) or bind a hostname. Each requirement needs its plan.

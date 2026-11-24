# Founder Round 17: Wave 5 Opened; the Suspended-but-Assigned Rule; Brief Media and Facts

| Record | |
| --- | --- |
| Date | 2026-11-16 |
| Decided by | The owner (founder decision interview, round 17; six question sets, every answer the recommended option) |
| Related | PR #363 (the Wave 5 planning package, merged by the owner 2026-11-16), OD-W5-01 to OD-W5-16, OD-W4-10 (in part), OD-W4-15, OD-W4-16, FIX-TECH-003 hand-off H-1, FIX-VS-004 GAP-1 and GAP-2, FIX-HO-010 hand-off H-7 |

The owner merged the Wave 5 planning package (#363) earlier the same day and then held round 17. The round opens Wave 5 and clears the carried Wave 4 items that were queued for it. Every value the register marks as the founder's (windows, periods, lists, thresholds, wording) remains undecided; each decision below fixes the rule, not the numbers, and counsel-linked wording still gates release to real people.

## Wave 5 is open

- **The sequence and outline are approved as proposed**: the 23 rows, their order, the lane split and the entry gates (`docs/execution/wave-5/execution-sequence.md`, now APPROVED). The 23 drafts in `docs/requirements/wave-5/` move to READY. No early start of lane A was requested or approved: FIX-SVC-001 starts after FIX-VS-004 is DONE (entry gate 1), so the run order is FIX-VS-002 Part 2, FIX-VS-003 Part 2b, FIX-VS-004 Part 2, then lane A.
- **OD-W5-01, option A**: corrections W5-C1 to W5-C5 applied to the catalog (`.md` and `.yaml`) the same day; W5-C6 recorded (the exit gate's payment-adjustment half is Wave 6 evidence through FIX-VS-007); the specification amendments (W5-C7) land as dated notes with wording closed at planning; the FIX-SVC-002 split (W5-C8) stays optional for its plan.

## The Wave 5 register (OD-W5-02 to 16, all on the recommended option)

Each decision is recorded in place in `docs/execution/wave-5/founder-decisions-needed.md`; the one-line forms:

- **02** Exception fallback: the audited script by a named engineer for the internal alpha (only the Service Execution commands); a minimal Operations action surface pulled forward before invited users have real work performed.
- **03** Every change to a confirmed scope needs the homeowner's approval; technician confirmation always required.
- **04** No amount, price or payment field in Wave 5; the approval event is the fact Commerce consumes.
- **05** Only the request's creator approves, with recent sign-in (ADR-0014 defaults).
- **06** No expiry, no automatic outcome; one pending change per work order; a person confirms the path after rejection.
- **07** In-app only, with a person at Fixora as the human backstop (the OD-W4-07 shape).
- **08** One completion-evidence list for all trades at pilot scale, as versioned governed configuration; waivers are a recorded manual action by a person.
- **09** Technician completion is the alpha's end state; sign-off, outcome and closure are server-side only, recordable by a person solely at the homeowner's explicit instruction; no window or auto-close invented.
- **10** A plain-words work status from server-confirmed `WorkOrder` states; the arrived card stays until work starts (closes FIX-HO-010 hand-off H-7); homeowner-visible evidence stays a separate privacy decision.
- **11** The assignment and the technician's access to customer data end at technician completion; records kept under a deferred retention class.
- **12** Only the specification's four offline operation types queue; conflicts always reviewed; device data clears at sign-out and assignment end; the brief is never cached.
- **13** Credential alerts show only server-held states (expired, suspended, blocked), in the app.
- **14** Only staff open an incident, from a closed reason list the founder and counsel approve before use; no automatic consequence.
- **15** The contractor report shows counts and statuses of its own organization's work only.
- **16** Non-personal operational telemetry only; retention periods follow with FD-14 F-4.

## The suspended-but-assigned rule (OD-W4-10 in part; FIX-VS-004 GAP-1 and GAP-2)

- **GAP-1 — a suspended assignee may not progress the visit.** Every technician progress route (schedule, reschedule, cancel, en-route, arrived) refuses a non-`ACTIVE` assignee with the proof the diagnostic-brief route already uses; the frozen visit surfaces to a person through the OD-W5-02 exception path.
- **GAP-2 — staff takeover is one audited edge.** A new staff transition from `ASSIGNED`/`SCHEDULED` to `MANUAL_DISPATCH` (actor and reason recorded; the assignment and open offers withdrawn), after which the already-proven person-resolves path (`assignTechnician`) completes the takeover. A Marketplace Fulfillment specification amendment, wording closed at the consuming plan.
- The two `test.fails` pins in the FIX-VS-004 suite flip to matrix rows when these are built. The rest of OD-W4-10 (cancellation, no-show, unfulfilled requests) stays open with counsel.

## Brief media and facts (OD-W4-15 and OD-W4-16, both option A)

- **OD-W4-15**: a new, separate consent asked at booking ("share my photos and recordings with the technician assigned to my request"), declinable without losing the booking; media visible only while the assignment is live; counsel confirms the wording before the flip. At the flip: the consent check joins the release condition, the technician CSP gains the signed-link origin, and a real-device pass runs. Until then `media.state = "NOT_RELEASED"` stands.
- **OD-W4-16**: a governed allowlist keyed as (subject, attribute) pairs, starting from today's minimal set; the founder names each addition; never provenance, actors or dispute detail. The allowlist stays empty today, so behaviour is unchanged until the founder names attributes.

## Decline reasons (FIX-TECH-003 hand-off H-1)

Declines stay reason-free for the pilot; the question returns when matching quality needs the data. No contract or domain change now.

## The remaining queue stays fail-closed

OD-W4-05 and 06 (location and ETA), OD-W4-08 (booking terms), OD-W4-09 (customer visibility and the after-completion period), the export-content confirmation, the invite-consent text (H-E), OD-HOME-007-01 and the privileged-closure confirmation all keep their working fail-closed placeholders and resolve with the counsel package's returns.

## Same-day owner actions (context, not decisions)

- The Staging `STYTCH_ENV` sealed value was corrected to the Stytch tier value `test`; the fixora-api Staging deploy succeeded at 18:25 UTC (config validation passed, migration ledger 0052 current, health green), ending the blocker open since 2026-11-14 and putting the diagnostic-brief route and migration 0052 on Staging.
- The Anthropic finishing set completed: the `fixora-staging` and `fixora-development` API keys re-created inside the Fixora Test (US) workspace (the first pair sat in the Default workspace, outside the workspace's $50 limit and US-only inference geography) and sealed into `DIAGNOSIS_ANTHROPIC_API_KEY` on both environments' fixora-ai-worker services; the organization and workspace $50 monthly limits and US-only inference geography verified; the Default-workspace pair, the legacy mhub key and the personal-organization key disabled. Watch item: the new keys expire 2026-12-16 (the console's one-month default) and must be extended before then.

## Addendum 2026-11-23 (owner)

The owner approved the early start of lane A, FIX-SVC-001 onward, before FIX-VS-004 Part 2. FIX-VS-005 still cannot start before FIX-VS-004 is DONE (entry gate 1 of `docs/execution/wave-5/execution-sequence.md`). This changes only the start of lane A: the sequence, the other entry gates and every decision above stand.

## Addendum 2026-11-24 (founder): OD-SVC-003-01, option N

The founder decided OD-SVC-003-01 (raised by the FIX-SVC-003 plan after round 17; `docs/execution/wave-5/founder-decisions-needed.md`) on the lead's recommendation, option N. There is no general cancel of a work order. A superseded work order is closed (`CANCELLED`) only as a consequence of Fulfillment having already ended its assignment through the GAP-2 staff takeover decided above (after which `assignTechnician` creates a new assignment), and only before `IN_PROGRESS`. A work order in `IN_PROGRESS` or later is never closed this way and reaches a person through the OD-W5-02 path. This un-dead-ends the decided takeover without creating a general cancel; options A and B stay available for a later round with counsel. The specification edge is the dated amendment of 2026-11-24 in `docs/04-domains/06-service-execution.md` (FIX-SVC-002). This changes no other decision above.

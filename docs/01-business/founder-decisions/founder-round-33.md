# Founder Round 33: The Operations Agent's Reads, the Contact Reveal, Staff Account Actions, a Standing Rule and the Pause

| Record | |
| --- | --- |
| Date | 2026-11-30 (UTC) |
| Decided by | The owner (two question rounds and two instructions in chat with the Waves 5 and 6 lead) |
| Related | `docs/execution/wave-8/founder-decisions-needed.md` (OD-ID-009-01, OD-ID-009-02, OD-ID-009-03, G-ID-009-1, G-ID-009-2, G-ID-009-3); `docs/implementation/FIX-ID-009-plan.md` (section 6.8); `docs/01-business/founder-decisions/founder-round-32.md`; `docs/execution/handover/2026-12-01-session-handover.md` |

The owner answered in chat on 2026-11-30, after trying to merge pull request #506 (FIX-ID-009) and finding it out of date.

## The owner's answers

- **OD-ID-009-01, whether an operations agent may look a person up: option C.** The `ops_agent` role holds `user.read` (identifiers, status and role assignments) and `user.contact.reveal` (the logged reveal of contact addresses). It does not hold `user.find-by-email`. Engineering gave no recommendation on this question; the choice is the owner's.
- **OD-ID-009-02, point 1, suspending, reinstating or closing an account that holds a staff role: keep one person.** As built: a reason and a sign-in within 15 minutes; each act audited. A second person stays required only for staff role changes and policy approval (OD-W8-04).
- **OD-ID-009-02, point 2, the contact reveal: a reason and a recent sign-in.** Every reveal requires a typed reason, kept in the audit row only, and a sign-in within 15 minutes, for every holder of the permission, the platform administrator included. No rate limit.
- **OD-ID-009-02, point 3, two accounts controlled by one person: a periodic owner review** of the staff account list, in addition to the owner's control of who receives a staff account. The interval is not named here (OD-ID-009-03 stays open; nothing is scheduled).
- **G-ID-009-1** (a staff role change always needs two administrators; an environment with one administrator changes staff roles only through the owner-run bootstrap): the owner was told and raised no objection.
- **The credential workbench's reads for the operations agent: all four.** `technician.read`, `technician.eligibility.read`, `risk.eligibility-block.read` and `risk.manual-override.read`. Reads only: overriding a block stays a platform-administrator power action.

## A standing rule (the owner's words)

"Whenever you have recommended options for any decision, use those and proceed automatically."

How engineering applies it (the lead's reading, which the owner may correct): where engineering has a recommended option it is adopted, built on and reported, and recorded as "adopted under the owner's standing rule of 2026-11-30; the owner may reopen". It does not cover a value only the owner or counsel can name (lists, wording, periods, amounts, intervals), a question on which engineering gives no recommendation, an irreversible or outward-facing action, or the merging of governance, ADR and spend pull requests.

Adopted under it on 2026-11-30, each open to the owner:

- The eight Operations case and queue permissions go to `ops_agent` (carrying out OD-W8-03 B, which names cases and queues for the role), which makes 22 permissions in all.
- An operations agent may take over a service request: it is authorized by `dispatch.assign`, which the role holds, behind a recent sign-in.
- A diagnosis sent for human review opens no Operations case: OD-W8-15 A (the AI review queue stays Diagnosis's) is read as the specific rule over OD-W8-14 A (every "a person must act" failure opens a case); G-OPS-004-4 stays registered. Opening the case later costs one migration, one case kind and queue, and one system-actor entry.
- No notes queue and no checklist-progress queue in the technician app for the alpha (G-TECH-016-1, G-TECH-016-2).

## Registered by engineering, not decided here

- **G-ID-009-3:** a staff-kind role reaches six Supply technician read routes with an ordinary session, outside the staff session rules. To be closed before any real operations-agent account is created.
- **G-ID-009-2:** the local staff script records an unsalted hash of each call body; to be fixed before the script is opened to the contact reveal. The reveal has no caller yet.

## The pause

On 2026-11-30 the owner asked for all development in the running sessions to pause at a graceful point and to move to another Claude tool, with enough written down for that tool to continue. The pause point is the merge and reconciliation of train 3. The hand-over is `docs/execution/handover/2026-12-01-session-handover.md`.

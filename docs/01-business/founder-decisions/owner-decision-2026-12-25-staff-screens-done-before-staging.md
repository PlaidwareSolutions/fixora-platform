# Owner Decision 2026-12-25: Staff Screens May Be DONE Before Their Staging Proof

| Record | |
| --- | --- |
| Date | 2026-12-25 |
| Decided by | A part-owner of Fixora |
| How reached | The part-owner told the engineering lead to go ahead with the recommended option of the open questions. This record follows from that instruction; no option was picked on a card of its own |
| Related | OD-OPSW-006-01 (`docs/execution/wave-8/founder-decisions-needed.md`); rule R-1 (`apps/operations/README.md`); OD-W8-27 A |

## Decision

**OD-OPSW-006-01, reading 1 (option A), the recommended one.** FIX-OPSW-006, the dispatch screens for staff, may be DONE once it is fully built and tested in the repository. Staff still get no real data in it until the Staging proof of FIX-SEC-005 is recorded.

## Options considered

- **A.** DONE on the proof in the repository; real data only after the Staging proof. Chosen.
- **B.** The requirement stays IN PROGRESS until the Staging proof.

## Consequences (engineering reading)

- **FIX-OPSW-007 is read in the same way.** The credential screens have the same `live: FIX-SEC-005` entry and the same rule R-1.
- **DONE still needs every acceptance box proven by a test.** This decision ticks none.
- **Rule R-1 is unchanged.** The notice "do not use this with real data" stays on the screens (amended 2026-12-26: on the sign-in page and under "About this app" only, `owner-decision-2026-12-26-placeholder-wording.md`), and the staff script stays the current path for every leg (OD-W8-27 A).
- **Still to do before staff use the screens:** the live proof of FIX-SEC-005, the screens' part of FIX-VS-009 on Staging, and one recorded screen-reader pass per screen (OD-W8-26 A).

## Counsel status

None needed.

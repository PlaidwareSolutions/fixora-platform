# Owner Decision 2026-12-24: What a Marketing Reminder Led To Is Recorded as Facts

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | One question card with three options. The recommended option was chosen |
| Related | OD-W9-10 and G-VS-011-1 (`docs/execution/wave-9/founder-decisions-needed.md`, `docs/implementation/FIX-VS-011-plan.md`); G-GROW-004-9 |

## Decision

**OD-W9-10, option A: just record the facts.** Fixora saves that a reminder was sent, and that the same household later asked for service or had a job completed. It does not claim that the reminder caused it. A time limit can be added later.

## Options considered

1. Record the facts only. Chosen.
2. Count a job as a success within a set number of days. Not chosen; no number was named.
3. Do not track it yet. Not chosen.

## Consequences (engineering reading)

- This answers the owner's part of G-VS-011-1: the events are a later service request and a completed job, the match is the household, and there is no window.
- **Nothing is built by this record.** The built command marks a recipient `CONVERTED`, which is a claim. Recording a fact without that claim needs a change to Growth, planned with FIX-VS-011.
- No screen or report may call these facts conversions or results of the campaign.
- Attribution within a window (option B of OD-W9-10) and a comparison group (option C) stay undecided.
- This does not switch marketing on for real people. That still waits for its own decisions and counsel's answers.

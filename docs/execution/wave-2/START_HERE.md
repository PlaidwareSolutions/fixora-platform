# FIXORA WAVE 2 - START HERE

**Draft. Wave 2 code starts only after the entry gates of `docs/execution/wave-2/execution-sequence.md` hold (lane A excepted, below):** the Wave 1 exit gate met (FIX-VS-001 merged) and this sequence approved. The owner approved one early start on 2026-11-03: lane A, FIX-DIAG-001 and FIX-DIAG-003, alongside Wave 1. Wave 1 merges come first, and this lane pauses first if usage limits bite. No other early start is approved; the sequence lists the rest for the owner's later decisions.

Lane A starts with **FIX-DIAG-001 - Diagnosis & AI: schema, aggregate and repository foundation**, alone first. It owns the `diagnosis` migration layout the rest use. Next: FIX-DIAG-003, then FIX-DIAG-002.

Use:
- `docs/requirements/wave-2/FIX-DIAG-001.md` and `docs/prompts/wave-2/FIX-DIAG-001_CLAUDE_PROMPT.md`
- then `docs/requirements/wave-2/FIX-DIAG-003.md` and its prompt

Do not give Claude the entire Wave 2 as one coding prompt. Complete, review and merge each requirement, then advance using `execution-sequence.md` and `backlog.md`. FIX-DIAG-004 is delivered as four separate pull requests (parts A to D). Part C waits for the AI vendor decision (OD-W2-01). The questions only the founder or counsel can answer are in `founder-decisions-needed.md`. FIX-EVT-003B (lost-job redispatch) is delivered before the first invited users; FIX-OPSW-001 and FIX-OPSW-005 before the invited beta.

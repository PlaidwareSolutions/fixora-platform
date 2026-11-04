# FIXORA WAVE 2 - START HERE

**The plan merges to `main` on the founder's decision of 2026-11-04; open decisions stay as named placeholders. Wave 2 code starts only after the entry gates of `docs/execution/wave-2/execution-sequence.md` hold (lane A excepted, below):** the Wave 1 exit gate met (FIX-VS-001 merged) and this sequence approved. The owner approved one early start on 2026-11-03: lane A, FIX-DIAG-001 and FIX-DIAG-003, alongside Wave 1. Wave 1 merges come first, and this lane pauses first if usage limits bite. No other early start is approved; the sequence lists the rest for the owner's later decisions.

Lane A starts with **FIX-DIAG-001 - Diagnosis & AI: schema, aggregate and repository foundation**, alone first. It owns the `diagnosis` migration layout the rest use. Next: FIX-DIAG-003, then FIX-DIAG-002.

Use:
- `docs/requirements/wave-2/FIX-DIAG-001.md` and `docs/prompts/wave-2/FIX-DIAG-001_CLAUDE_PROMPT.md`
- then `docs/requirements/wave-2/FIX-DIAG-003.md` and its prompt

Do not give Claude the entire Wave 2 as one coding prompt. Complete, review and merge each requirement, then advance using `execution-sequence.md` and `backlog.md`. FIX-DIAG-004 is now Part A of four catalog rows, each its own pull request: FIX-DIAG-004 (events), FIX-DIAG-006 (media jobs), FIX-DIAG-007 (AI provider, waits for OD-W2-01) and FIX-DIAG-008 (retention and deletion, waits for OD-W2-11). The questions only the founder or counsel can answer are in `founder-decisions-needed.md`. FIX-EVT-003B (lost-job redispatch) and FIX-HO-021 (password sign-up, email verification, reset and passkeys) are delivered before the first invited users; FIX-OPSW-001 and FIX-OPSW-005 before the invited beta.

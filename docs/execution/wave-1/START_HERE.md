# FIXORA WAVE 1 - START HERE

Wave 1 code starts only after the entry gates of `docs/execution/wave-1/execution-sequence.md` hold: the readiness proof (PR #145) green and merged, ADR-0010 to ADR-0012 accepted (PR #147), and this sequence approved and merged (PR #146).

Then start with **FIX-ID-001 - Customer & Identity: schema, aggregate and repository foundation**, alone. It owns the migration layout and the system-actor registry the other requirements use. Once it merges, **FIX-DATA-007 - Retention registry and scheduled expiry job** and the first requirements of lanes B and C may run.

Use:
- `docs/requirements/wave-1/FIX-ID-001.md` and `docs/prompts/wave-1/FIX-ID-001_CLAUDE_PROMPT.md`
- then `docs/requirements/wave-1/FIX-DATA-007.md` and `docs/prompts/wave-1/FIX-DATA-007_CLAUDE_PROMPT.md`

Do not give Claude the entire Wave 1 as one coding prompt. Complete, review and merge each requirement, then advance using `docs/execution/wave-1/execution-sequence.md` and `docs/execution/wave-1/backlog.md`. FIX-HO-001 waits for the identity provider founder round (OD-HO-001-04).

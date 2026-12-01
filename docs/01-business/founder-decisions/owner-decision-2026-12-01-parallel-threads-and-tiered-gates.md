# Owner Decision 2026-12-01: Parallel Threads, Tiered Gates and CI as the Gate

| Record | |
| --- | --- |
| Date | 2026-12-01 (UTC) |
| Decided by | The owner, in the project chat of the Claude project that replaced the four VS Code sessions |
| How reached | Engineering delivered a delivery plan ("faster parallel delivery plan", 2026-12-01) after measuring two weeks of CI. The owner chose "Start all four now" on its first decision, then gave a standing instruction: "Merge all the mergeable PRs yourselves and proceed. Go ahead with the recommended options as defaults when you have any questions or decisions and proceed." The plan's recommended process changes are adopted under that instruction |
| Related | `docs/00-governance/claude-led-engineering-operating-model.md` section 13; `docs/execution/handover/2026-12-01-session-handover.md` sections 7 and 9; `docs/implementation/ci-run-time-2026-11.md` |

## Evidence behind it (GitHub Actions, 2026-11-17 to 2026-12-01)

- 505 CI runs for 170 merged pull requests (about three per merge); 146 cancelled (29%), including 77 of 155 runs on `main`, each of which skipped the deployment of its commit; 86 failed (17%).
- A full run took about 22 minutes: browser suites 21 minutes on one Playwright worker, integration suites 15 minutes.
- Each lane also ran the full local battery (about 60 minutes of integration suites locally) and again on the train head, on one shared machine.

## Decision

1. **Parallel threads replace parallel sessions.** Work runs as threads of one Claude project, started and coordinated by the project's coordinator, at most five build threads at a time, split by code ownership (one owner per client application and per domain package at a time). The coordinator reserves migration numbers and system-actor registry versions, merges one pull request at a time, confirms each deployment, and batches owner questions once a day.
2. **CI is the integration and browser gate.** A thread runs the affected lint, typecheck and unit checks locally; integration and browser suites run in CI. The full local battery is no longer required per requirement. `main` always runs the full CI; pull requests may run affected suites only, falling back to the full run whenever the scope is in doubt.
3. **Review depth follows risk** (operating model section 13.3): HIGH keeps the independent reviewer, fix rounds and break-by-hand; STANDARD has one independent pass; LIGHT (copy, tests only, documentation, behavior-preserving refactors) is self-reviewed.
4. **Merge trains only when branches must land together** (a shared migration, a stacked dependency). Otherwise each pull request merges on its own after its CI, and the next merge waits for `main`'s CI on the previous one.
5. **A requirement merges whole.** Later work becomes a new row rather than a "Part N" that keeps the row IN PROGRESS. Rows already split keep their parts.
6. **The progress report's narrative is refreshed once a day** by the coordinator (the default named in the 2026-11-29 decision, now adopted); the completing pull request still sets DONE and runs `node scripts/reconcile.mjs --sync --pr <N>`.
7. **Engineering merges routine pull requests, including governance records of decisions the owner gave**, under the owner's standing instruction above.

## Not changed

Production, spend, ADR acceptance on new architecture, owner-only values (fail-closed placeholders stay), irreversible or outward-facing actions, force-pushing or rewriting pushed branches, and skipping or disabling tests to make CI green.

## Counsel status

Not required: an internal engineering process decision with no legal, tax or insurance content.

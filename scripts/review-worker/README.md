# Fixora local Claude review worker (pilot)

Automates **Phase 1 plan revisions only** using the locally authenticated Claude Code CLI on macOS. It polls successful `Engineering Phase 1 Review (pilot)` workflow runs, downloads the `phase1-review` artifact, and acts only on `changes_requested`. It verifies that the reviewed SHA equals the current `req/<requirement-id>` branch head, edits only `docs/implementation/<requirement-id>-plan.md` in an isolated worktree, pushes the revision, and dispatches another independent OpenAI review. It stops after three revision cycles per requirement. **No Phase 2 work or approval is automated.**

That statement describes this macOS worker pilot only. `fixora-automation` operates under the founder decision `docs/00-governance/automation-risk-policy.md`.

## Prerequisites

- macOS logged-in user session; computer awake and online
- `gh` installed, authenticated with access to the private repository and permission to dispatch workflows / push to requirement branches
- `~/.local/bin/claude` installed and authenticated using the user's subscription
- Python 3 and a local Git checkout with `origin` pointing at `PlaidwareSolutions/fixora-platform`
- Audit `~/.claude/settings.json` first, including the unsafe wildcard Bash allow rule previously reported. Do not enable broad auto-approval.
- Ensure `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are unset. The worker refuses those variables.

## Install after merging the tooling PR

```bash
cd /Users/nawaz/projects/fixora-platform
git switch main && git pull --ff-only
bash scripts/review-worker/install-macos.sh
launchctl print gui/$(id -u)/com.fixora.phase1-review-worker
tail -n 50 ~/Library/Logs/fixora-review-worker.log
tail -n 50 ~/Library/Logs/fixora-review-worker.err.log
```

Run manually: `python3 scripts/review-worker/worker.py`.

Stop: `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.fixora.phase1-review-worker.plist`.

## Pilot limitations / safety

- First deployment should be supervised; run manually before relying on unattended scheduling.
- The worker changes **only** the exact plan path. It cannot alter governance files, code, or approvals.
- It directly commits to the existing requirement planning branch (not main); existing branch protections may prevent this. A separate plan PR can be added later.
- If Claude fails, branch diverges, artifact is missing, or a review is blocked, it does not implement anything.
- Only successful review runs with valid structured artifacts are considered.
- State persists at `~/.local/state/fixora-review-worker/state.json`; keep it to prevent duplicate processing. Do not reset it casually.
- Polls every ten minutes while logged in. Does not work while Mac is asleep/offline.
- This is a first pilot; no automated security sandbox is claimed. Claude reads untrusted review content, so monitor the first runs.

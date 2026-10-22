# FIXORA
# Automation Risk Policy

**Status:** Approved founder decision (`CLAUDE.md` "Authority" level 1; Architecture Constitution
section 32, level 1). Effective when merged to `main` through a pull request the founder reviews
and merges.

**Decision:** Full Autopilot with risk-based founder approval.

**Scope:** Fixora requirement engineering performed through the founder's automation controller
(`fixora-automation`), with Claude Code as engineer and Codex CLI as independent reviewer. This
policy decides who may approve, verify, mark DONE and merge engineering work. It changes no
architecture, domain ownership, requirement, acceptance criterion, product, legal, commercial or
security rule.

This policy concerns the engineering workflow only. It is not the product "AI auto-approval
threshold" reserved in Operating Manual section 6 and Constitution section 33, which remains an
unresolved founder decision.

# 1. Roles

- **Claude Code** plans, implements and fixes. Its own output never approves itself and is never
  evidence that a check passed.
- **Codex** independently reviews every Phase 1 plan and every final implementation, read-only,
  and classifies the risk of the work under review.
- **The controller** runs the required checks, applies this policy, records every decision with
  its reasons, and stops for the founder whenever this policy does not permit an automatic step.
- **The founder** decides everything HIGH RISK, may override or reverse any automatic decision,
  and controls pause, stop, Autopilot and auto-merge at any time (section 7).

# 2. Decision

While the founder has switched Autopilot on, LOW RISK requirement work may be planned,
implemented, independently reviewed, verified, marked DONE and merged without a separate founder
approval for each step. Automatic merging additionally requires the founder to have switched
auto-merge on. HIGH RISK work stops for the founder's approval before the affected work proceeds.

With Autopilot off, every gate is manual, exactly as before this policy.

# 3. LOW RISK (may proceed automatically)

- Phase 1 plans within the established architecture and approved requirement scope.
- Internal design, refactoring and implementation that stay inside that scope.
- Tests, ordinary fixes, and correction of review findings the engineer can resolve without a
  founder decision.
- Phase 3 final verification, which always runs automatically.
- DONE authorization for fully verified work (section 5).
- Committing, pushing, opening, updating and merging eligible pull requests (section 6).
- The Operating Manual section 24 post-merge progress-report reconciliation and its report-only
  pull request.
- Starting the next eligible requirement from merged `main` evidence.

# 4. HIGH RISK (founder approval required)

Everything Operating Manual sections 5, 6 and 22 and Constitution sections 31 and 33 already
reserve for an ADR or a founder/legal/commercial decision, and in addition:

- new or materially changed architecture contracts, ADRs, or domain ownership;
- breaking event, API, schema or integration changes;
- changes to requirements or acceptance criteria that alter their intent;
- significant product-scope or user-facing behaviour changes;
- destructive or irreversible migrations, or anything that could destroy production data;
- authentication, authorization, secrets, privacy or security controls;
- billing, payments or other financial behaviour;
- deployment, infrastructure or production configuration;
- CI protections, branch or repository settings, governance documents (including this policy),
  and the automation's own trust boundaries;
- new third-party dependencies;
- exceptions to governing specifications, including new architecture-test classifications or
  exceptions (`tests/architecture/README.md`);
- unresolved disagreement between the engineer, the reviewer and the documents;
- any uncertain risk classification, and any incomplete or unverifiable evidence.

When the founder approves a HIGH RISK gate for a requirement, that approval covers only the named
categories for that requirement. A new category asks again. `uncertain` and
`unresolved_disagreement` are never pre-approved. Passing tests never lower the risk.

# 5. Conditions for anything automatic

Every condition must hold. If one does not hold, or cannot be established, nothing proceeds
automatically: the step stops and waits for the founder.

1. Codex reviewed exactly the material being approved (the plan, or the exact reviewed tree) and
   recommended it, with no critical or major finding remaining and no open founder question.
2. The work is LOW RISK by both Codex's classification and the controller's mechanical rules on
   the actual diff, re-assessed on the exact commit to be merged. Uncertain means HIGH RISK.
3. Only checks the controller actually ran count as evidence. A required check that did not run,
   timed out or produced no result is never treated as passed.
4. Phase 3 verification ran the applicable Operating Manual section 13 checks, and every required
   check passed or carries a recorded founder disposition.
5. DONE evidence is unchanged (Operating Manual section 24). DONE authorization lets the
   requirement file be set to `**Status:** DONE` in the implementation pull request; the
   requirement counts as DONE only after merge to `main` with an ID-first, non-merge
   implementation commit. The progress report is reconciled only after merge, from updated
   `main`; a feature branch never marks itself DONE in the report.

# 6. Automatic merging

In addition to section 5, automatic merging requires, checked immediately before merging:

- Autopilot and auto-merge are both on, and the controller is neither paused nor stopping.
- The pull request head is exactly the reviewed and verified commit, and the merge is made only
  for that head, so it is refused if the head has moved.
- Every GitHub check on that head has completed and none is failing, GitHub CI has passed, no
  required review is missing or requesting changes, and no review conversation is unresolved.
- GitHub reports the pull request as mergeable without conflicts, and `main` has gained nothing
  but report-only commits since the work's base.

GitHub branch protection, rulesets and required checks are never bypassed: no administrator
override, no force-push, no direct push to `main`, no dismissing reviews, no disabling workflows,
and no change to repository or branch-protection settings. Changing those settings is HIGH RISK
and is done only by the founder.

As of this decision (2026-10-21), `main` has no GitHub branch protection and no required status
checks configured. Until the founder configures them, the checks above are enforced by the
controller alone, and the CI workflows that run on the pull request are the required checks for
this policy.

If GitHub refuses a merge, the pull request stays open, the founder is told the exact reason, and
the merge is not retried blindly. Automatic merging never merges the same pull request twice.

**Merging is not deployment.** Nothing in this policy authorizes any deployment, production
change, production data change or destructive action. Production promotion continues to require
the approval step in the Railway + Cloudflare Deployment Manifest, section 15. Any automation that
would deploy on merge is itself HIGH RISK and would not make an automatic merge a release
approval.

# 7. Founder control

These controls must remain available at all times. Each takes effect before the next automatic
decision of a running controller and loses no work:

- `fixora autopilot off` makes every gate manual again.
- `fixora automerge off` disables automatic merging immediately; `fixora automerge dry-run`
  reports what would merge without merging.
- `fixora pause` stops after the current step; no step and no merge starts while paused.
- `fixora stop --now` cancels the running step, which re-runs on the next start.

The controller stays inactive (every gate manual) unless this document is on `main`.

# 8. Amended statements

This decision ranks above the documents below (`CLAUDE.md` "Authority"). Each is amended in place
to point here:

- `engineering/control/review-policy.md`, Scope ("Human approval remains mandatory before
  Phase 2 ... merge a PR"): continues to describe the GitHub Actions review pilot, whose output
  never authorizes anything. For work under this policy, Phase 2 authorization, DONE authorization
  and merging of LOW RISK work are granted by this standing founder decision and carried out by
  the controller after independent review. HIGH RISK work still requires explicit founder
  approval.
- `engineering/control/README.md` ("Only the existing human approval gate can authorize
  implementation"): the same distinction. The pilot's human acceptance records under
  `engineering/control/phase1-approvals/` remain human-only and are not written by the controller.
- `scripts/review-worker/README.md` ("No Phase 2 work or approval is automated"): describes the
  macOS review-worker pilot only; `fixora-automation` operates under this policy.
- Operating Manual section 24 ("This is an explicit governance step, not automation; no CI or bot
  performs it"): the reconciliation may be performed by the controller following the same steps
  and the same freshness rule, checked mechanically against repository evidence and reviewed
  independently by Codex before it merges. No CI job performs it.

# 9. Changing this policy

Any change to this document, to `CLAUDE.md` or to other governance documents is HIGH RISK
(`ci_governance`). It is never approved or merged automatically; the founder reviews and merges
it personally.

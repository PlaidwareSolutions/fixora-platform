# Session hand-over: Fixora platform, 2026-12-01

Written for: the Claude session (in any Claude tool) that continues this project, and the owner. It replaces nothing in the authority chain of `CLAUDE.md`; it says where the work stands, what to do first, and what a newcomer would get wrong. The repository is public: this file holds no secrets, no personal names and no machine paths.

## Update after the pause (2026-12-01, later the same day)

At the owner's instruction the lead session merged the two pull requests that were waiting. Where the sections below disagree with this update, this update is current.

- **#506 (FIX-ID-009) is merged** (merge commit `1f8d6da6`) and reconciled (#535): **175 of 255 DONE**, Wave 8 at 8 of 34, 8 IN PROGRESS (FIX-ID-009 is no longer one of them). Migrations 0001 to 0103 are on `main`; every service in Development and Staging was rebuilt from that commit after its CI passed. First actions 3 and 5 of section 3 are done.
- **#520 is merged** (merge commit `0a077470`): the pull request that completes a requirement now sets it DONE in its own diff (`node scripts/reconcile.mjs --sync --pr N`), and no reconciliation pull request follows. The "Reconciliation" paragraph of section 7 describes the earlier way and applies only to work merged before this. On `main`, `node scripts/progress-metrics.mjs --check` now fails on a real disagreement; `node scripts/reconcile.mjs --sync` repairs it.
- **Train 4 is unblocked:** FIX-OPS-004 Part A1 (migration 0104) can follow now that 0102 and 0103 are on `main`.
- **Still open:** G-TECH-015-FLAKE-1 is undiagnosed. G-ID-009-3 is resolved (2026-12-01): the grant-aware staff strength rule already refused a staff-kind grant on a weak session on every route; now pinned by `apps/api/src/staff-grant-supply-reads.integration.test.ts`. A second slow-runner timeout was seen in CI on the Operations property tests (`domains/operations/src/domain/state-machines/machines.test.ts`, 5 s limit); they now have a 30 s limit.
- **Added to the repository at the owner's instruction:** the co-founder user testing guide (`docs/testing/`) and the four packages prepared for outside counsel as sent (`docs/01-business/counsel-packages/`). They hold questions prepared by engineering, not counsel's answers; none is recorded yet.
- Section 9, an account of how the development was executed, was added for the next tool to improve on.

## 1. How to start

1. Read `CLAUDE.md`, then `docs/00-governance/claude-led-engineering-operating-model.md`, then the progress report `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` (its "Now" section and the ledger are current as of the commit named in its header).
2. Read this file to the end before touching a branch.
3. Run `node scripts/progress-metrics.mjs --check` on `main`. Right after a reconciliation merge it reports one finding, `PROGRESS_REPORT_STALE` (the header cites the commit the reconciliation was made on, one merge behind `main`); that is expected under the current rules and goes away once #520 is merged. Any other finding means the report and the requirement files disagree: resolve it before anything else.
4. Do the first actions of section 3 in order.

Until 2026-11-30 the work ran as four parallel Claude Code sessions: a lead (Waves 5 and 6, the only reconciler and the only editor of `docs/progress/`), a Wave 7 lead, a Waves 8 to 11 lead, and a technician-app lead. The owner paused all four on 2026-11-30 to move the project to another Claude tool. One session can do all of it; the split was for speed, not ownership.

## 2. State at the pause

- **`main`:** the reconciliation that carries this file, on top of `af388bb6` (train 3, `9251585c`, plus one test-only fix, #532). **174 of 255 requirements DONE** (Wave 5 at 20 of 23, Wave 7 at 13 of 19, Wave 8 at 7 of 34); 8 IN PROGRESS: FIX-TECH-019, FIX-COM-002, FIX-COM-004, FIX-COM-006, FIX-HO-014, FIX-OPS-002, FIX-OPSW-007, FIX-SEC-005.
- **Merge trains 1, 2 and 3** are merged (#526, #529, #531; records `docs/implementation/train-2026-12-01.md`, `train-2.md`, `train-3.md`).
- **Deployment:** train 3 is deployed. The CI run of `main` on the train commit `9251585c` failed (a date-bound unit test and the technician update browser test), so that deployment was skipped; after the test-only fix #532 (`af388bb6`) the run was green, every code service deployed at `af388bb6` in Development and Staging, and the smoke passed 50 of 50 in each on 2026-12-01 (UTC). Migrations 0001 to 0101 are applied in both.
- **CI:** the repository was made public by the owner on 2026-11-30; GitHub-hosted runners no longer draw on the monthly Actions budget. A failed browser job now uploads its Playwright traces as the `e2e-test-results` artifact (7 days).
- **Environments:** Development and Staging only. There is no Production environment and no real customer. Email is switched off. Account erasure is built and switched off; six domains only report what they hold.
- **Nothing is running:** no builder, watcher or server belongs to the paused sessions.

## 3. First actions, in order

1. **Confirm the deployment state above** with `railway deployment list` for the API and worker in both environments; smoke both (`scripts/railway/smoke.mjs`).
2. **Diagnose G-TECH-015-FLAKE-1** before trusting a red `main` again: the technician update browser test (`tests/e2e/src/specs/tech-015-update-pwa.spec.ts`, the D7 state) has failed twice on CI in about six runs and never locally. The second failure (run on `9251585c`) reports that after "Update now" the other tab could not be read for 45 s, which points at a tab stuck in a reload or gone, not a slow reload. Open the trace from that run's `e2e-test-results` artifact (it expires seven days after 2026-12-01; the owner's machine holds a copy) and look first at `apply()` in `apps/technician/src/lib/pwa/update-controller.ts` (the 10 s takeover timer, a silent `false` return, a reload deferred while work is held). It may be a real intermittent fault in the update path. Until it is understood, a red `main` from this test alone means the deployment was skipped: deploy by hand (section 7).
3. **#506 (FIX-ID-009):** its CI was green on `7d06e7c9` on 2026-12-01; the owner merges it (if GitHub asks for an update first, merge `main` into its branch as a new commit, never a force-push). Then reconcile it and deploy; its migrations are 0102 and 0103.
4. **Train 4:** stack, in this order, onto `main` after #506: `req/FIX-OPSW-006-dispatch-workbench`, `req/FIX-OPS-004-case-producers` (its migration 0104 needs 0102 and 0103 on the base), `feat/tech-019-part2`. Renumber the Wave 8 register sections at stacking, run the whole battery on the combined head, one pull request. FIX-TECH-019 completes with its Part 2 if the requirement file agrees.
5. **#520:** if the owner has merged it, the train marks its own requirements DONE (section 5); otherwise reconcile after the merge as before.
6. ~~Close G-ID-009-3 before any real operations-agent account exists~~ Resolved 2026-12-01 (section 6).
7. Then the next rows by wave, section 4's "not started" lists, and the owner question round of section 5.

## 4. Work that is built but not merged

Every branch below is pushed, has no pull request unless one is named, and was never force-pushed.

| Work | Branch | Head | State | Next |
| --- | --- | --- | --- | --- |
| FIX-ID-009: staff administration reads, the `ops_agent` role (22 permissions), the second-person rule for role changes, the contact reveal behind a reason and a recent sign-in | `req/FIX-ID-009-staff-administration-reads` (pull request #506, `needs-owner`); same head on `req/FIX-ID-009-catchup` | `7d06e7c9` | Built; two HIGH reviews; full local battery green (integration 65 of 65, browser 838); migrations 0102, 0103 | CI was green on this head on 2026-12-01; the owner merges; then reconcile and deploy |
| FIX-OPSW-006 Part 1: dispatch exception workbench (Operations app, no server change) | `req/FIX-OPSW-006-dispatch-workbench` | `72d49d6a` | Built; two HIGH reviews; Operations unit 394, Operations browser 91 of 91 | Train 4 |
| FIX-OPS-004 Part A1: five Operations case events, five case-intake consumers, one working case per subject and kind; migration 0104; system-actor registry version 34 | `req/FIX-OPS-004-case-producers` | `5c8663a2` | Built; HIGH review; integration green with 0104 temporarily renumbered locally | Train 4, after #506 |
| FIX-TECH-019 Part 2: critical workflow abandonment (technician app only) | `feat/tech-019-part2` | `ea330431` | Built; reviewed twice; technician unit 1680, new browser specs 12 of 12 | Train 4; completes the row if the requirement file agrees |
| Governance: a completing pull request marks its own requirement DONE | `governance/done-in-completing-pr` (pull request #520, `needs-owner`) | `7d8a138d` | Reviewed three times; green; behind `main` by train 3 | The owner merges (merge `main` in first if GitHub asks) |

**Numbers in use.** Migrations: `main` ends at 0101; 0102 and 0103 are FIX-ID-009; 0104 is FIX-OPS-004 Part A1; 0105 onward is free. System-actor registry: `main` is at version 33 (28 to 33 are the six held erasure reports); 34 is FIX-OPS-004 Part A1; 35 onward is free.

**Planned next, nothing built.**
- Wave 5: FIX-VS-005 and FIX-VS-006 (end-of-wave Staging runs; need the owner).
- Wave 6: the remaining parts of FIX-COM-002, FIX-COM-004 and FIX-COM-006; Commerce `ResolveReconciliationItem` (G-COM-004-8).
- Wave 7: FIX-HO-015 (service history; carries the history read route moved from FIX-HOME-008), FIX-VS-008, FIX-VS-010 (after the G-ENG-005-3 gauge), FIX-HO-019, FIX-HO-020; FIX-HO-014 Part 4 waits on OD-ENG-001-01; the email-verification build (needs the accepted ADR-0014 amendment and a requirement row); the address-removal build.
- Wave 8, in this order: the audited reveal of an audit row (OD-PLAT-009-01; `audit-event.reveal`, platform_admin only) with FIX-MGMT-013; FIX-OPS-002 Part 2 (manual-action routes: declare the kinds with their ports, pass `signedInRecently`, save `EXECUTING` before the owning-domain call); FIX-OPS-005; FIX-OPSW-010; FIX-OPSW-011 and 012 (blocked until those exist); FIX-OPS-004 Part A2 (timeline, SLA scheduling) and Part B (waits for FIX-COM-004). "Live use" of every Wave 8 staff screen waits for the FIX-SEC-005 live proof.
- Waves 9 to 11: packages opened, owner answers recorded; every row needs its own plan. Wave 11 is Production: no lane without the owner's explicit go-ahead.

Older unmerged branches (`req/FIX-CON-004-invite-remove*`, `req/FIX-PLAT-008-implementation`, the `tooling/phase1-*`, `adr/*provider*`, `docs/*provider*`, `handoff/FIX-EVT-002-snapshot-*` and `test/phase1-*` branches) are superseded history from October and early November; nothing on them is owed.

## 5. Waiting on the owner

**Pull requests only the owner merges**

- #520, "a completing pull request marks its own requirement DONE": green and current at the pause. After it merges, a train marks its own requirements DONE in the same pull request (run its `--sync` on the train branch) and no separate reconciliation follows. Its rule text predates merge trains and the repository being public; a wording follow-up is owed (list in the pull request discussion and in section 7).
- #506, FIX-ID-009: see section 4.

**Decisions with no engineering recommendation (never invent these; keep the fail-closed placeholder)**

- Staff reason-code lists, one question: escalation reasons for an Operations case (OD-OPS-002-01: every escalation is refused until named), credential decision reason codes (G-OPSW-007-1), dispatch escalation and takeover reason codes (G-OPSW-006-1).
- The interval of the owner's periodic review of staff accounts (OD-ID-009-03).
- OD-W6-07 (review window and payout release); G-SEC-005-3 and G-SEC-005-4; the owner actions for the FIX-SEC-005 live proof (OD-W8-13), which gate "live use" of every Wave 8 staff screen; the ADR-0019 PC-7 amendment; the three questions in #520's description (defaults are in force).
- The softer rule for a failed independence read on a completed work order (G-HO-014-1); the problem-report wording (placeholder marked not for release) and the sign-off statement wording (OD-W7-13, counsel).
- The money second-person amount, the dashboard minimum group size, OD-W9-05, OD-W9-10, OD-W9-23, every retention period (OD-FUL-RET-01, OD-SUP-RET-01, OD-W3-09 and the four per-domain gaps G-DIAG-RET-1, G-HOME-RET-1, G-ID-RET-1, G-RISK-RET-1), and every counsel, CPA and broker item: no professional answer is recorded; every gate they cover stays fail-closed.
- The product rename (to the name and domain the owner has chosen): not started; nothing is renamed until the owner says go and settles its scope (user-visible name and hosting first; package names and requirement ids are a separate question). OD-TECH-015-02 (icons, short name) waits on it.

**Decisions adopted under the owner's standing rule (the owner may reopen each)**

The owner's rule of 2026-11-30: where engineering has a recommended option, adopt it, proceed and report. Adopted that day: an operations agent holds the eight Operations case and queue permissions (carrying out OD-W8-03 B); an operations agent may take over a service request (dispatch.assign, behind a recent sign-in); a diagnosis sent for human review opens no Operations case (reading OD-W8-15 A as the specific rule over OD-W8-14 A; G-OPS-004-4; reopening costs one migration, one case kind and queue, one system-actor entry); no notes queue and no checklist-progress queue in the technician app for the alpha (G-TECH-016-1, G-TECH-016-2). The rule does not cover values only the owner or counsel can name, questions where engineering gives no recommendation (who may see personal data), irreversible or outward-facing actions, or merging governance, ADR and spend pull requests.

**Owner actions outstanding**

- Email: a zone for the chosen sending domain on the company Cloudflare account, the provider account, the DNS records for the sending subdomain, then sealing the provider keys when engineering asks. Email stays switched off (`EMAIL_PROVIDER=none`) and no real recipient is used before counsel answers OD-W7-12.
- Activating the risk test lists in Development, then Staging (`docs/runbooks/risk-test-lists.md`; Staging needs a second staff approver).
- A Staging coverage re-save; the two end-of-wave Staging runs FIX-VS-005 and FIX-VS-006, which need the owner at the keyboard.
- Whether counsel-related engineering drafts (`docs/execution/wave-9/counsel-annex-draft.md`, `docs/execution/wave-11/counsel-cpa-broker-tracker-draft.md`) should stay in a public repository.
- Whether to replace local machine paths in about 144 plan files (a username in a worktree path; low sensitivity; history would keep them).
- Tightening the Actions setting for outside contributors from "first-time" to "all" (a repository setting).

## 6. Engineering gaps to keep in view

- **G-ID-009-3 (resolved 2026-12-01; kept as the record):** the gap below was already closed on `main` by FIX-SEC-004 H-S1 (`enforceStaffGrantStrength` wraps every authoriser in the API pipeline, and the authoriser names a platform staff grant on the organization-typed keys); proved and pinned by `apps/api/src/staff-grant-supply-reads.integration.test.ts`. As registered: six Supply technician read routes are not staff routes, so a staff-kind role reaches them with an ordinary session, outside the staff rules (second factor, eight-hour limit). The Operations app's forwarder only passes the session on; the API applies the staff rules only to routes marked staff. Remedy, not built: staff-route twins of the two reads the credential workbench uses (`getTechnician`, `getTechnicianEligibility`), or a server rule refusing a staff-kind role's grant on a non-staff route without a staff session.
- **G-ID-009-2:** the local staff script records an unsalted hash of each call body; fix before it is opened to the contact reveal or the email lookup. The contact reveal has no caller yet.
- **G-TECH-015-FLAKE-1:** section 3, item 2.
- **G-PLAT-EVT-REDELIVER-1 (blocks live payouts):** a published event whose consumer has an open failure record, or that is past the sweep cutoff, is settled and never redelivered. Remedy owed: an audited operator command that re-delivers one event to one consumer.
- **Account erasure:** six domains (Service Execution, Operations, Supply, Fulfillment, Commerce, Ecosystem) only report their tables as held (owner decisions, founder rounds 31 and 32); the erasure halves of G-SVC-DEL-1, G-OPS-001-1, G-SUP-DEL-1, G-FUL-DEL-1, G-COM-DEL-1 and G-ECO-DEL-1 wait for counsel and block real customers. Four domains have tables with no retention class yet (G-DIAG-RET-1, G-HOME-RET-1, G-ID-RET-1, G-RISK-RET-1): a per-table pass is owed.
- **Sign-in session safety, residues:** a person change made in another browser tab is not seen by this tab's controller; a server-only person change with an unchanged provider subject is not detected on the client; whether the live identity provider SDK always supplies the user id right after sign-in is unverified (if not, screens restart on renewal; nothing leaks): check at the next Staging sign-in run.
- **CI contract check (`scripts/check-ci-workflow.mjs`):** it reads the workflow line by line; steps are now read strictly, but everything outside a job's `steps:` (triggers, permissions, job-level conditions) is still matched as text. A re-run of a failed browser job may be unable to upload a second artifact under the same name (unverified).
- **The smoke does not notice a skipped deployment** of an earlier commit when the newest commit is documentation only. Not fixed; the manual check in section 7 covers it.
- **Operations:** G-OPS-004-3 (a suspended technician with open work opens no case until Fulfillment publishes an event for it); G-OPSW-006-2 and -3 and G-OPSW-007-2 (staff reads the workbenches lack); G-OPS-003-2 (no arrow for declining a proposal).
- **Wording debt in #520's rule text:** it describes one level of batching, not trains; its ledger evidence form differs from the rows written for trains 1 to 3; nothing calls `scripts/pre-merge-check.mjs` yet; "private" now describes only the rendered progress page.

## 7. How the work is done here

- **Authority and decisions.** `CLAUDE.md` lists the order. Owner decisions are recorded in `docs/01-business/founder-decisions/founder-round-NN.md` (latest: 33). Open decisions and gaps live in `docs/execution/wave-N/founder-decisions-needed.md`; cite them by id, never by section number (sections are renumbered when branches are stacked).
- **Lanes.** One builder per lane in its own git worktree, plan first (`docs/implementation/<ID>-plan.md`), then build, then an independent reviewer on a pushed ref. Review tier HIGH for anything that changes authorization, audit, money, what is sent to the server or kept on a device, staff reads of personal data, or a CI or deployment control; fix rounds until no blocker or major remains; every new rule is broken by hand once to prove a named test fails.
- **Merge trains.** Reviewed branches are merged onto one train branch, the whole battery is run on the combined head (cross-lane failures only show there), and the train is one pull request and one CI run. Record: `docs/implementation/train-N.md`. The battery: `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `contracts:validate`, `test:contract`, `events:validate`, `db:validate`, `node --test scripts/*.test.mjs`, `node scripts/engineering-control/check-planning-docs.mjs`, `pnpm test:integration` then `pnpm test:integration:recovery`, `pnpm test:e2e`. Integration and browser suites each need their own empty PostgreSQL database and a Redis database of their own.
- **After a train merges.** Let `main`'s CI finish on the merge commit before merging anything else: the hosting platform deploys only when the check suite of that commit succeeds, and a cancelled or failed run means every service's deployment is skipped, silently for the smoke (`scripts/railway/smoke.mjs` judges only the newest commit). Confirm a successful deployment at or after the train commit for the API and the worker in both environments (`railway deployment list --service <name> --json`); if skipped, deploy `main` with `railway redeploy --from-source --service <name> -y`, API first (its pre-deploy step runs the migrations), then the worker, the AI worker and the five web apps; Development before Staging. If the manifest gained a variable, `scripts/railway/apply.mjs plan` then `apply` per environment. Then smoke, then reconcile.
- **Reconciliation** (the way used until #520 merged on 2026-12-01; see the update at the top): only after the merge, on a `docs/reconcile-*` branch: requirement Status lines, the progress report through `node scripts/reconcile.mjs --manifest <file>`, then a second commit that syncs the computed claims as of the branch head (compute with main = HEAD, keep `main_sha` at the real `main` commit); without the second commit the progress-site build test fails in CI. A requirement is DONE only when every part is on `main` and its acceptance criteria are met; a merged part is recorded as a part. Check the requirement file, not the train's description.
- **Numbers that must not collide.** Migrations are numbered without gaps (`db:validate` refuses a gap); the system-actor registry (`contracts/schemas/system-actors.json`, `platform/events/src/actors.ts`) has one version per addition. Current use is in section 4. Generated contract files and the count pins (one name per line) are regenerated (`pnpm contracts:generate`, `FIXORA_UPDATE_PINS=1`), never merged by hand.
- **Public repository.** Everything committed, every pull request text and every CI log and artifact is world-readable. No secrets, sealed values, personal data or privileged advice. Sealed deployment values are set by the owner and never appear in a session; staff session tokens are never handled by a session (the owner runs `scripts/staff/staff-call.mjs`).
- **Boundaries that held throughout.** No Production lane without the owner's explicit go-ahead. No hand writes to a deployed database. Never flip a deployed service to a development mode or add a localhost origin to a deployed API. Never amend or force-push a pushed branch. Governance, ADR, spend, sequence and catalog pull requests carry the `needs-owner` label and only the owner merges them.

## 8. What a newcomer would get wrong

- **A date in a test is a time bomb.** `main` went red on 2026-12-01 because a fake session started on a fixed day; use the clock or an injected `now`.
- **A promise started before it is awaited can reject unobserved.** Build refusals as thunks; an unhandled rejection fails a run in which every test passed.
- **Gate the combined head, and the whole of it.** Run `pnpm test` (not only `node --test scripts/*.test.mjs`, which misses `scripts/staff`), the architecture suite and the count pins whole, never filtered.
- **Built outputs are imported.** `apps/api` reads the built `dist` of the domains, and the app unit suites import the built `packages/staff-shell`: rebuild after changing either. Before browser runs, build the API's e2e bundle (`pnpm --filter @fixora/api run build:e2e`) and the contractor app, or the harness exits 1.
- **Browser runs:** default ports unless busy (three homeowner specs hard-code one port); one run at a time on one machine; never beside a train gate. Playwright never delivers console messages of a page that is reloading.
- **Integration runs:** an empty database and a Redis database of your own; never `FLUSHDB`. BullMQ keeps a finished job id for about a minute, so a worker test that republishes the same event clears the harness keys first. Audit rows written in one transaction tie on `occurred_at`: sort in assertions.
- **Applied migrations are immutable**, comments included (checksums are compared with the ledger).
- **The manifest transcription test** reads the first code-formatted word after a bold "Section N, ..." amendment bullet as an operation name: no backticks there.
- **Use `pnpm exec prettier`** (`npx` fails on the pinned engines); turbo filters take paths (`--filter='./apps/technician'`); a filter that matches nothing succeeds silently.
- **The progress-site renderer refuses angle brackets** in the report, and the progress site itself sits behind access control: never fetch it from a session; build it locally (`pnpm progress-site:build`).
- **Operations app pages may not import `lib/`**; gating lives in components. Its lint does not cover `e2e/`.
- **Never claim from a train's description.** Train 2's said FIX-TECH-019 would complete; its Part 2 was not built. Read the requirement file.

## 9. How the development was executed (an account to improve on)

Section 7 gives the rules. This section describes the way of working as it was actually run until the pause, with what held up and what cost time, so that the next tool can change it on purpose. Nothing here is a governance rule; where it differs from the Operating Manual, the manual wins until the owner approves a change.

### 9.1 The shape

- **One owner, who does not write code.** The owner decides product, legal, commercial and spending questions, merges governance pull requests, seals deployment secrets, and sits at the keyboard for Staging runs that need a staff session. Everything else is done by Claude sessions.
- **Lead sessions and their subagents.** A lead session plans, briefs, reviews results, stacks branches, runs the gates, merges and reconciles. It does not build inside its own context: each requirement is given to a builder subagent in its own git worktree, and each review to a separate reviewer subagent that sees the pushed code and the requirement, not the builder's reasoning.
- **Four leads at the peak** (from 2026-11-27): Waves 5 and 6 with all reconciliation; Wave 7; Waves 8 to 11 planning and the Operations work; the technician app. The split followed code ownership so that lanes rarely touched the same files. Sessions could not see each other's context; the owner carried messages between them by pasting.

### 9.2 The life of one requirement

1. **Row.** A requirement file under `docs/requirements/wave-N/` with acceptance criteria, listed in the wave's execution sequence and in the catalog.
2. **Plan.** `docs/implementation/<ID>-plan.md`: sources read, decisions taken with the option not taken, what is out of scope, the tests, every open question registered with an id. The owner removed the plan-approval gate on 2026-10-31; the lead adopts the plan unless it contains a reserved decision.
3. **Build** in a worktree, by a builder that may not push, install or use the network.
4. **Review** by an independent reviewer, tier chosen by risk; fix rounds until no blocker or major finding is left. Each new rule is broken by hand once to show that a named test fails.
5. **Gate.** The full local battery on the branch (section 7).
6. **Train.** Reviewed branches are stacked on one train branch, the battery is run again on the combined head, one pull request, one CI run on the exact head.
7. **Deploy and smoke.** The hosting platform deploys `main` after its CI passes; the smoke script checks Development, then Staging.
8. **Reconcile.** Status lines and the progress report are updated after the merge; a requirement is DONE only on `main`.

### 9.3 How decisions were taken

- Questions for the owner were gathered per wave and asked in rounds of up to four, each with options, the trade-off and a recommendation. Answers are recorded in a numbered founder-round file before anything is built on them.
- Since 2026-11-30 the owner's standing rule is to adopt the recommended option and report. It does not cover values only the owner or a professional can name; those stay as fail-closed placeholders with a registered id.
- Open questions and engineering gaps live in one register per wave. A gap has an id, an owner and a condition for when it must be closed.

### 9.4 What made the parallel work safe

- One worktree per lane; nobody edits another lane's checkout.
- Reserved numbers handed out by one lead: migration numbers and system-actor registry versions.
- Two integration-test slots on the one machine, each run with its own database and Redis database.
- One reconciler and one editor of the progress report.
- Generated files and count pins are regenerated at stacking, never merged by hand.

### 9.5 What held up well

- Independent review found real faults in most HIGH-tier lanes; the second review round still found some.
- The combined-head battery caught failures that no single lane showed.
- Fail-closed placeholders let building continue while about two dozen owner and counsel answers were outstanding, without inventing any value.
- The plan and register files made it possible for a session to resume after losing its context.

### 9.6 What cost time or went wrong

- **The owner as message carrier.** Coordination between sessions depended on the owner pasting status notes. It was slow and it loaded the person whose time was scarcest.
- **Reconciliation by hand.** The progress report is one very long file whose table cells are edited by exact text match; cells keep growing with "Earlier text". The reconciliation of FIX-ID-009 alone needed three corrections before the site build passed (a doubled cell, an extra cell, a count in a second table). #520 moves the DONE mark into the completing pull request, which removes one step, not the file's fragility.
- **Requirements split into parts.** Many rows merged as "Part 1" and stayed IN PROGRESS. Once, a row was announced complete from a train description when a part was unbuilt. The requirement file is the only reliable source.
- **Deployment depends on an unbroken CI run of `main`.** A quick second merge cancels the first run and the deployment is skipped without any alarm; the smoke does not notice. A deployment was skipped three times this way (two cancelled runs, one failed run).
- **A flaky browser test is still undiagnosed** (G-TECH-015-FLAKE-1) and has turned `main` red twice.
- **State outside the repository.** Helper scripts, hand-over briefs and the lead's memory were on one machine. About 224 worktrees and many test databases were never cleaned up.
- **Stacking friction.** Register sections were renumbered and count pins regenerated at every stack; a lane whose migration number came after an unmerged one could only be tested under a temporary number.
- **Owner questions piled up.** Lanes registered questions faster than rounds were held; five built features wait on lists only the owner can name.
- **The local battery is long and the machine is one.** With two integration slots, gates queued behind each other, and nothing else could run during a train gate.
- **Context loss.** Long sessions were summarized several times; details survived only where they had been written into a plan, a register or a record.

### 9.7 Questions for whoever improves this

1. Can one tool replace the four sessions and the pasted messages, with lanes as its own subagents and a shared task list?
2. Should the progress report be generated from the requirement files, the ledger data and the merge history, with only short narrative written by hand?
3. Should a requirement be sized so that it merges whole, with later work as a new row, so that IN PROGRESS means "being built now"?
4. Can the deployment be tied to a check that cannot be cancelled by the next merge, or can the smoke fail when a service is behind `main`?
5. Should owner questions be asked when a lane registers them, in small batches, so that built work does not wait?
6. Which of the machine-local helpers belong in the repository as scripts with tests?

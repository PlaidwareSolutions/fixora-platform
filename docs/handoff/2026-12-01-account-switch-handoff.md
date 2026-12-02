# Hand-off: moving the project to a new Claude account (2026-12-01)

Written for: the coordinator and lane threads of the new Claude project that continues this repository, and for the owner. It is a snapshot taken at 2026-12-01 23:45 UTC. It changes nothing in the authority chain of `CLAUDE.md`. Where it disagrees with a requirement file, the progress report on `main` or the operating model, those win. The repository is public: this file holds no secrets, account identifiers or personal details.

Read with it, in this order: `CLAUDE.md`, `docs/00-governance/claude-led-engineering-operating-model.md` (section 13 is the current way of working), `docs/execution/handover/2026-12-01-session-handover.md` (sections 1, 7, 8 and 9 still apply; its state sections are older than this file), and `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`.

## 0. Update, 2026-12-02 00:40 UTC (read this first; it wins over sections 2 to 4)

- **Merged since the snapshot:** #597 and #602 (FIX-CON-010). `main` has **199 DONE**; migrations end at **0129**.
- **In the merge queue (`queue` label):** #589 (OPSW-010/011), #591 (MGMT-009, now Parts 1 and 2), #604 (MGMT-014), #605 (HO-013 Part 1), #607 (VS-005/006 Part 2a), #608 (INT-002), #610 (this doc), #613 (G-COM-002-1 payer card entry), #615 (merge queue: batches leave out members whose migration version clashes).
- **Drafts pushed for hand-over:** #611 (FIX-OPS-004 Part A2 + FIX-OPSW-003, Operations) and #612 (FIX-MGMT-015 Part 1, stacked on #604). #609 (FIX-DIAG-011) is open with `needs-owner`.
- **Work-in-progress bundles** in the old project's files: `handover/lane4/lane4-wip.bundle` (Homeowner lane: FIX-GROW-004 Part A in progress) and `handover/lane1-operations/` (bundle + patches). Restore with `git fetch <bundle> '+refs/heads/*:refs/remotes/bundle/*'` and continue on your own branch. Copy `handover/` over with the other project files (section 10).
- **Stripe is set up (sandbox):** Connect with direct charges, Stripe-hosted onboarding and the Express dashboard. `PAYMENT_PROVIDER_SECRET` and `PAYMENT_PUBLISHABLE_KEY` are set on `fixora-api` and `fixora-worker` in Railway Development and Staging. **The Stripe adapter (FIX-COM-006 Part 2) is in progress in the Commerce lane** and is its next row. After it merges, the owner adds the webhook signing secret and sets `PAYMENT_PROVIDER=stripe` in Development. Owner to-do 1 in section 8 is therefore done; the webhook secret replaces it.
- **Optional for the owner:** to let the queue re-run a failed batch once, give `MERGE_QUEUE_TOKEN` Actions read and write.

## 1. Kickoff prompt for the new project

Paste this as the first message in the new project's chat:

```text
Continue the Homendly (repo name: fixora-platform) build from the previous Claude project.
Read docs/handoff/2026-12-01-account-switch-handoff.md on main first (section 0 is the latest), then the files it lists.
1. Re-check live state before acting: open PRs and the `queue` label, main's CI, and
   `node scripts/progress-metrics.mjs --check`. The hand-off is a snapshot; GitHub and main win.
2. Restart one thread per lane in section 3 of the hand-off, each picking up at its "Now" row,
   then its "Next" rows. At most five build threads plus the verification and merge-queue threads.
3. Standing rules (section 5): threads merge every mergeable PR themselves through the merge
   queue, and take the recommended option on every decision automatically, except Production,
   spend, owner-only values and irreversible outward actions.
4. Copy the project files listed in section 10 into this project if they are not already here.
5. Bring my open to-dos (section 8) and product gaps (section 9) to me as decision cards or a short checklist, once.
```

## 2. State at the snapshot

- **198 of 255 requirements DONE** on `main` (`main` at merge of #599, `ccc9251d`). 18 are IN PROGRESS, 39 not started.
- Migrations on `main` end at **0128** (`0128_identity-audit-event-reveal-permission.sql`). Nobody reserves numbers: every branch takes the next free number on `main` and renumbers if the queue ejects it.
- Development and Staging on Railway deploy `main` automatically after its CI passes. There is no Production (Wave 11).
- Merge queue is live with batching on (section 4).

## 3. Lane map

Each lane owns the apps and domains named. "Now" is in flight at the snapshot; "Next" is the lane's queue in order. Many "built locally" items lived only in the old threads' containers; if a branch below is missing on GitHub, rebuild from the plan file named in the requirement row.

| Lane | Owns | Now | Next |
| --- | --- | --- | --- |
| 1. Operations | `apps/operations`, Operations domain | #589 FIX-OPSW-010 + FIX-OPSW-011 (case workspace, manual actions, service-exception lists), in the queue | FIX-OPS-004 Part A2 (built and reviewed), then FIX-OPSW-003 (ops search, built and reviewed), then FIX-OPSW-004, 008, 009, 012 to 015 |
| 2. Management | `apps/management` | #604 FIX-MGMT-014 (one confirmation pattern + rollback), in the queue | FIX-MGMT-015 Part 1 (built, reviewed: headers, CSRF on every mutation, axe on every screen, analytics catalogue); Part 2 waits on FIX-SEC-005 (OD-W8-13) and a screen-reader pass. Then FIX-MGMT-006, 007, 010, 011. FIX-MGMT-008 has no pricing owner yet |
| 3. Commerce | Commerce domain, `platform/payments`, `apps/contractor` payouts | #602 FIX-CON-010 (contractor payout report + CSV; stays IN PROGRESS until real payouts exist), in the queue | G-COM-002-1 payer card-entry setup command (built, HIGH review approved; migration was 0129, renumber), needed by FIX-HO-013. Then FIX-COM-006 Part 2, the Stripe adapter (plan on `main`, blocked on Stripe test keys). FIX-COM-002 / 004 / 005 close after the adapter |
| 4. Homeowner + Wave 7 | `apps/homeowner`, Engagement domain | #605 FIX-HO-013 Part 1 (homeowner payment page; stays IN PROGRESS until G-COM-002-1 and the Stripe adapter land), in the queue | FIX-GROW-004 Part A (Growth send request, consumers, jobs; building), then FIX-ENG-007 (plan in project files, interface agreed with Growth), then FIX-ENG-008. FIX-VS-008 Part 2 and FIX-VS-010 Part 2 wait on Staging |
| 5. Growth + Intelligence | Growth, Intelligence domains | #601 FIX-INT-003 (state machines), in the queue; #608 FIX-INT-002 (application layer), open, not yet labelled | FIX-DIAG-011 (built; migrations were 0129/0130, renumber), then FIX-GROW-005, FIX-INT-004, FIX-INT-005. Owner approved four extra push branches for this lane on 2026-12-01 so finished rows can queue in parallel |
| 6. Wave 11 production readiness | unowned rows, deployment docs | #591 FIX-MGMT-009 Part 1 (partners and integrations screen), in the queue | FIX-MGMT-009 Part 2 (test-delivery producer, built and reviewed; marks MGMT-009 DONE), then FIX-VS-012 Part 1. PROD-001/003/004 need Production and owner go-ahead |
| Verification | `vs-*` proofs | #607 FIX-VS-005 + FIX-VS-006 Part 2a (local two-browser journey), in the queue | Part 2b: one Staging session with the owner closes both (checklists in the two plans, section 10). Next unowned: FIX-VS-009 Part 1 after OPSW-006/010/011, FIX-VS-011 Part 1 after the Growth rows. FIX-VS-007 waits on the Stripe adapter |
| Merge queue | `.github/workflows/merge-queue.yml`, `scripts/merge-queue*.mjs` | Watching for the first passing batch, to confirm GitHub marks member PRs as merged | Fix whatever the first passing batch shows; otherwise idle |

The Ecosystem lane (FIX-ECO-*) is finished.

**Not started at the snapshot (39):** FIX-CON-010, FIX-DIAG-011, FIX-ENG-007, FIX-ENG-008, FIX-GROW-004, FIX-GROW-005, FIX-HO-013, FIX-INT-002, FIX-INT-003, FIX-INT-004, FIX-INT-005, FIX-MGMT-006 to 011, FIX-MGMT-014, FIX-MGMT-015, FIX-OPSW-003, 004, 008 to 015, FIX-PROD-001, 003, 004, 005, 007, 008, FIX-VS-007, 009, 011, 012. Several are in open PRs above; the requirement files decide status.

## 4. Open pull requests at the snapshot

| PR | Lane | Content | State |
| --- | --- | --- | --- |
| #589 | Operations | FIX-OPSW-010 + FIX-OPSW-011 | `queue` |
| #591 | Wave 11 | FIX-MGMT-009 Part 1 | `queue` |
| #601 | Growth + Intelligence | FIX-INT-003 (DONE in its diff, no migration) | `queue` |
| #602 | Commerce | FIX-CON-010, migration 0128 must renumber (0128 is taken on `main`) | `queue` |
| #604 | Management | FIX-MGMT-014 | `queue` |
| #605 | Homeowner | FIX-HO-013 Part 1 | `queue` |
| #607 | Verification | FIX-VS-005 + FIX-VS-006 Part 2a (test only) | `queue` |
| #608 | Growth + Intelligence | FIX-INT-002, migration must take the next free number | open, label `queue` when green |
| this PR | hand-off | this file | `queue` |

The queue keeps processing labelled PRs without any thread. A new session can usually not push to the old threads' branches (`claude/project-thread-*`): if one of these PRs is ejected, the owning lane opens a new PR from its own branch with the old branch merged in, says which PR it replaces, and the old one is closed.

## 5. Owner's standing rules

- **Merge it yourself.** Threads merge every mergeable PR themselves (through the merge queue), including ones that would otherwise wait for the owner. Reaffirmed 2026-12-01.
- **Take the recommended option.** On every question or decision, adopt the recommended option automatically and report it. Exceptions: Production, spend, owner-only values (keep fail-closed placeholders), and irreversible outward actions. When the owner asks for a specific decision as a card, do not auto-take it.
- Never force-push or amend a pushed branch. No secrets or personal data in the repository (it is public).

## 6. How work merges: queue, CI and local checks

### Merge queue (operating model 13.6)

- Label a ready, reviewed, conflict-free PR `queue`: `gh api -X POST repos/PlaidwareSolutions/fixora-platform/issues/<N>/labels -f 'labels[]=queue'`. Never merge by hand, except to fix or revert a red `main`.
- **Batching is on:** the queue tests two or three green entries together in a `merge-queue/batch-<numbers>` PR. Lanes never touch batch PRs. A failed batch sends its members through one at a time.
- **On eject:** read the comment. Resync (merge `main`, take `main`'s progress report with `git checkout origin/main -- docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, then `node scripts/reconcile.mjs --sync --pr <N>`), renumber migrations to the next free number on `main`, regenerate generated files, push, and relabel. A failure in code you did not touch: re-run the failed jobs once, relabel, and tell the coordinator if it fails twice; the owning lane fixes the flake.
- Progress-report-only conflicts are resolved by the queue itself.
- **Nobody reserves migration numbers.**

### CI layout

- `.github/workflows/ci.yml`: static, integration matrix (rest, api-1, api-2) and browser matrix (1 to 4), gated by the `checks` job. A full run is about 9 minutes.
- Suite assignment lives in `scripts/ci-suites.mjs`; a new Playwright project fails CI until it is assigned there.
- PRs touching only domains, the five web apps or docs run affected integration suites; everything else and `main` run in full. Browser always runs in full.
- Draft PRs run no CI (`checks` is red until ready). If a push lands just before "ready for review" and no real run starts, convert to draft and back. A PR in conflict with `main` gets no CI run: check `mergeable_state`.
- `main` runs are never cancelled. Railway deploys only after `main`'s CI passes. Smoke check (10) fails a service that is behind `main`.

### Local-check gotchas (run these before marking ready)

- `cd tests/architecture && pnpm run test:architecture` (ADR-0011 route-reach rules; the unit run misses them).
- `node --test scripts/*.test.mjs`, `pnpm test` whole, and `eslint .` in every changed package. Changing `scripts/**`: also `pnpm run lint:root`.
- New or removed API route: run the whole `apps/api` unit suite and regenerate the pins with `FIXORA_UPDATE_PINS=1`.
- Cloud containers: `git fetch --unshallow origin main` before `reconcile.mjs`; Node 24 is required; the preinstalled pnpm shim breaks turbo (wrap pnpm with Node 24); Playwright wants Chromium build 1248 (symlink the preinstalled build).
- Domain-spec amendment bullets: `- **Section N (`Name`, ...)**` for a clarification; `- **Section N, ...**` declares a new operation.
- More in section 8 of the 2026-12-01 session hand-over.

## 7. Founder decisions to carry over (all on `main`)

- **OD-W6-17:** payment provider is **Stripe Connect**.
- **OD-W6-05:** platform fee is **15% of the job** (first `commerce.platform-fee` version; activation per environment stays an owner step).
- **ADR-0021 accepted:** Stripe **direct charges** with the 15% application fee.
- **OD-W6-06 (in part):** refunds **return the fee in proportion**.
- **Still open:** the minimum ticket, and fee variation by trade or market.
- Earlier rounds (round 34 and before) are in `docs/01-business/founder-decisions/`.

## 8. Owner's open to-dos

1. **Stripe test-mode keys as environment secrets.** The owner has a Stripe account with Connect. The keys needed are the **test-mode** ones (`sk_test_...`, `pk_test_...`, from the dashboard's test mode or a sandbox), never live keys (`sk_live_...`). Set them as Railway environment secrets for Development and Staging; never paste them into a chat, issue or file. This unblocks FIX-COM-006 Part 2.
2. **Written Stripe answers** on US data storage, deletion during the contract term, and incremental authorization.
3. **Run `scripts/railway/smoke.mjs` on Development and Staging** (needs the Railway CLI).
4. **Screen-reader pass for FIX-HO-020** (and later FIX-MGMT-015 Part 2).
5. **OD-W8-13**, which blocks FIX-SEC-005 Part 3 and the Management live proofs.
6. **One Staging session** for FIX-VS-005 and FIX-VS-006 Part 2b (checklists in both plans, section 10).
7. Also open: merchant of record and negative balance with counsel; the minimum ticket.

## 9. Open product gaps (raised, not decided)

- **G-P2a-1:** no technician screen records a work task.
- **G-P2a-2:** the homeowner's change page shows no price, though FIX-VS-006 Part 2 expects it.

Both came out of the verification lane's Part 2a work. Bring them to the owner as decision cards with a recommendation.

## 10. Project files to copy into the new project

These live in the old project's shared files, not in the repository. Copy them over (the owner downloads them from the old project's Library, or a thread on the owner's computer copies them):

- `plans/FIX-ENG-007-plan-draft.md` (Engagement promotional delivery plan, used by Lane 4)
- `plans/batch-1-briefs.md`
- `lane-3/adr-0019-pc7-amendment-draft.md`
- `lane-3/payment-provider-evidence-2026-12.md`
- `lane-5/adr-0016-note.md`
- `handoff/` (a copy of this file)
- `handover/lane4/` and `handover/lane1-operations/` (work-in-progress git bundles and patches, section 0)

## 11. Agreed contracts worth knowing

- **Growth to Engagement send request** (FIX-GROW-004 Part A and FIX-ENG-007): `CAMPAIGN_SEND_REQUESTED` v1, one per recipient, keyed by `campaign_recipient_id`, published by Growth in the transaction that moves the recipient to SEND_REQUESTED; no address, consent, channel or template. Engagement picks the template from `campaign_type`. Outcome comes back on `NOTIFICATION_DELIVERED` / `NOTIFICATION_FAILED` v2 with `campaign_send_outcome`. Full text in the FIX-ENG-007 plan draft.
- **Payments:** ADR-0019 PC-4 and PC-7 amendments are on `main`; payout release is by a person only (OD-W6-07 A) and stays fail-closed until the owner activates the policy version.

# FIX-PROD-006 - Plan and Implementation Record (Operational runbooks and escalation ownership)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-006.md` (Wave 11, sequence 03 of 9, P0; owner
platform; OD-W11-19 adopted at A in founder round 28).
**Branch:** `claude/project-thread-ro7bgx` (lane 6: unowned rows).
**Review tier:** LIGHT (operating model section 13.3: documentation only; no code, contract,
migration or configuration change). The review checklist of AC-3 is section 4.
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and
of 2026-12-01). No founder, legal or commercial value is set: no escalation person, no support hours,
no customer wording, no alert threshold. Nothing is created, spent or keyed.
**Delivery in two parts.** Part 1 (this branch): ten of the eleven IDS section 57 runbooks written
or pointed to, the index, and the gaps the writing found. Part 2: the payment provider outage
runbook once FIX-COM-006 is DONE, and the escalation persons and support hours once FD-15 is answered
(OD-W11-09). **The requirement is IN PROGRESS after Part 1 merges; DONE only with Part 2.** The drills
(the runbooks' tests) are FIX-PROD-004's.

## 1. What exists against IDS section 57

| Runbook | Before | Part 1 |
| --- | --- | --- |
| PostgreSQL restore | `postgresql-restore.md` (Development, Staging) | Indexed; the Production restore drill stays FIX-PROD-001's |
| PostgreSQL unavailable | none | `postgresql-unavailable.md` |
| Redis unavailable | handed here by FIX-DATA-006 | `redis-unavailable.md` |
| Worker queue backlog | none | `worker-queue-backlog.md` |
| R2 upload failure | `r2-upload-failure.md` (every environment) | Indexed; unchanged |
| AI provider outage | none | `ai-provider-outage.md` |
| Payment provider outage | none | **Part 2**: written 2026-12-25 (section 7). Earlier: FIX-COM-006 is IN PROGRESS; writing against an adapter not on `main` would describe code that may change |
| Messaging provider outage | none | `messaging-provider-outage.md` (FIX-ENG-006 is DONE; email is the only channel, OD-W7-03) |
| Authentication provider outage | none | `authentication-provider-outage.md` |
| Cloudflare issue | none | `cloudflare-issue.md` |
| Railway service outage | none | `railway-service-outage.md` |
| Bad deployment rollback | `deploy/railway/README.md` Staging section | Indexed with the Production section FIX-DEP-008 wrote; a page of its own since 2026-12-28 (section 8) |

The three erasure runbooks (account, diagnosis media, home waitlist) were not indexed; they are now.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| P-1 | Template (OD-W11-19 A) | Header (owner, record, applies to, last drilled, escalation role and person), the **[owner]** marker sentence, Symptom, Detection (a table of signal and where, ending with the alert row), First five minutes, Steps, Verification, Customers | A free-form page per runbook (OD-W11-19 C) |
| P-2 | Escalation (AC-2) | The role always (platform, diagnosis or engagement on-call); the person "not named (FD-15, OD-W11-09)" | Naming a person now (a founder value) |
| P-3 | Alerts (OD-W11-22) | Every detection table ends with "Alert: none yet", naming the OD-W11-22 signal that would cover it; a missing signal or tool is a gap (section 3), not a promise | Inventing thresholds |
| P-4 | Customers | Each customer-facing outage says what customers see and that **[owner]** decides whether and how they are told; a legal statement is worded with counsel (OD-W11-14). No wording is fixed | Draft customer wording (a commercial and legal value) |
| P-5 | Repairs | Every repair goes through the owning domain's command, the audited staff script, or a repository tool; never a hand edit of a table, outbox or ledger row (business rule 1) | — |
| P-6 | Production steps | Every live write in Production, every destructive step and every change to Cloudflare, Railway limits or secrets is **[owner]** | — |

## 3. Gaps found (lead items, register section (f))

| ID | Gap | Runbooks |
| --- | --- | --- |
| G-PROD-006-1 | The audited staff script (`scripts/staff/staff-call.mjs`) has no Production target, so the staff-driven repairs the runbooks name have no Production path yet | messaging, worker backlog |
| G-PROD-006-2 | **Built** (`docs/implementation/G-PROD-006-2-plan.md`). A consumer that used up its attempts gets the event again through `requestEventRedelivery` (G-PLAT-EVT-REDELIVER-1, #555). An event the dispatcher parked before publishing is started again through `restartParkedEvent`, with the same right (owner decision of 2026-12-25) | worker backlog |
| G-PROD-006-3 | **Closed by G-ENG-005-3 (#561).** `fixora-worker` samples `engagement.notification.failed_final` and `.needs_person`, by channel. No alert uses them yet (OD-W11-22) | messaging |
| G-PROD-006-4 | **Built for Fixora's own servers** (section 3.1); the signal from the browser is under way (`docs/implementation/G-PROD-006-4-plan.md`). Before it, the authentication provider adapter wrote no log line of its own and no authentication metric existed | authentication |
| G-PROD-006-5 | **Built for test money in #1357, still blocks real payments** (`docs/implementation/G-PROD-006-5-plan.md`). Monitoring of incoming payment reports: staff see a record when an expected one is missing, and when a correctly signed one is refused. Still open: it messages nobody, and the wait of 60 minutes is a demo value (OD-W11-22) | payment |

### 3.1 G-PROD-006-4 built (2026-12-25)

**Review tier: HIGH** (operating model section 13: the adapter of an external provider, on the path of
every signed-in request). No verdict, answer, error or right changes; only what is reported.

- **What.** One counter, `auth.provider.calls` with `operation` and `outcome`, and one log line,
  `authentication provider call failed`, for an operational failure. Both label sets are closed in
  `platform/auth-stytch/src/observe.ts`; its README lists them.
- **Where.** The API's session check and the staff applications' server sign-in. The API's composition
  requires the logger and the telemetry, so leaving them out does not compile.
- **A refusal is counted, not logged.** A wrong code or an ended session is ordinary, and a line for
  each would bury the outage. Which names are such a refusal is a closed list per operation; any other
  refusal is a provider failure, counted and logged, whatever the person is told.
- **Never reported:** credential, code, address, user id, request path, provider text. A test searches
  both outputs for each of them.
- **Broken by hand, each failed a test and was restored:** an unreadable answer not reported; refusals
  logged; a timeout named "unreachable"; a request path in the log; and after the independent review: the
  observers left out of the staff applications; the API's body timeout renamed; the send-code answer
  not checked; a nameless 404, an unknown name, or a session name at enrolment counted as refused; the
  unknown-address names removed; reporting unguarded; a stalled answer's status lost.
- **Not visible today:** the staff applications' counts. The exporter writes at `debug` and they log from
  `info`; the level is not raised for this, and the runbook says to read their log lines.
- **Left open.** The browser sign-in of homeowners, contractors and technicians goes straight to the
  provider and leaves no signal here. No alert threshold is set (OD-W11-22). Not seen against a real
  provider: none answers the tests.

## 4. Review checklist (AC-3)

- [x] No runbook tells anyone to edit a table, an outbox row or a ledger row by hand.
- [x] No secret, token, password, connection string value or personal data; variables are named only.
- [x] Every runbook names its detection signals, its **[owner]** steps and its escalation role, with
      the person "not named (FD-15, OD-W11-09)".
- [x] No founder, legal or commercial value (person, hours, threshold, customer wording) is set.
- [x] Every command named exists on `main` and is read-only unless marked as a live write.

## 5. Acceptance criteria

Read again on 2026-12-28 against the files; section 8 closed what was missing.

| AC | State | Evidence |
| --- | --- | --- |
| AC-1 Every IDS section 57 runbook exists for Production and is indexed with its owner | Met | Twelve of twelve in the index, compared with the list of IDS section 57 by `scripts/runbooks.test.mjs`. The two that need Production to exist say so: a restore and a rollback there are written, and not proven |
| AC-2 Detection signal, owner-approval steps, escalation role; the person named or "not named (FD-15)" | Met | The same test checks each of the twelve. No person is named (OD-W11-09) and no alert exists (OD-W11-22): each guide says both |
| AC-3 No direct table edit, secret or personal data | Met | Section 4, read again; the test looks for table changes, passwords in an address, e-mail addresses and telephone numbers in every runbook, and CI scans for secrets |

**The requirement stays IN PROGRESS.** Two of its dependencies are not DONE: FIX-COM-006 (the payment guide
describes its code) and FIX-DEP-008 (the Production rollback). When they are, both guides are read against
them once more. No guide has been drilled on Staging; that is FIX-PROD-004's.

## 6. Validation

Documentation only: `pnpm run format:check`, the secrets scan and `node scripts/progress-metrics.mjs
--check` on the branch; CI's docs checks on the head.

## 7. The payment provider outage guide (Part 2, 2026-12-25)

`docs/runbooks/payment-provider-outage.md`, in the form of P-1. The adapter is on `main` now, though
FIX-COM-006 is not DONE, so the guide describes `main` at `0903bd1d7` and says that no environment has a
provider. Payment changes in review are not described; a change that alters a row of its table updates it.
The gaps only the owner can close are named there: PAY-OUT-1 to PAY-OUT-4. Part 2 still waits for the
escalation persons and support hours (FD-15, OD-W11-09), so **FIX-PROD-006 stays IN PROGRESS.**

## 8. The three older guides (2026-12-28)

The restore, the R2 upload and the rollback guide were written before the template and did not follow it: no
detection, no escalation role, and nothing about Production in the first.

- **`postgresql-restore.md`:** symptom, detection, first five minutes, verification and customers, and a part
  "In Production". It sets no value: which path exists there is OD-W11-05, and what happens to people who were
  erased after the backup is OD-DATA-006-05.
- **`r2-upload-failure.md`:** the same sections around its table.
- **`bad-deployment-rollback.md`:** new. It says how to notice a bad release and which way back to take, and
  points to the procedures in `deploy/railway/README.md`, which stay the source.
- **`scripts/runbooks.test.mjs`:** the twelve against IDS section 57, the index and the template; every runbook
  against AC-3. It cannot judge whether a step is right. One runbook was in no index
  (`worker-fixture-composition.md`); it is now.

**Not visible to the guides:** an upload that fails between the person's device and R2 leaves no line at Fixora,
and damaged data that no service reads is found by people only. Review tier: STANDARD (documents and a test).

**Independent review (2026-12-28, head `ca6a180c1`): changes required, wording only.** The question was whether
each state and command is true against the deployment README, the manifests and the code. All twelve guides were
read again with it.

| Guide | What was wrong | Now |
| --- | --- | --- |
| Restore | Services were redeployed before the erased people were settled and the owner had agreed | One order: stopped, plan, pending migrations, what the backup brought back **[owner]**, Redis, redeploy, smoke |
| Restore | "Last drilled" read as if a restore of a live database had been tried; a payment comparison was cited that does not exist | Says what was drilled. The comparison is named as missing |
| Restore (found on reading again) | A replay was called safe after every restore, but the newer markers are gone too. In Production nothing can migrate without starting the API | Both named as open, for FIX-PROD-001 |
| Rollback | "The old release still runs" after a failed migration | A table per service: the AI worker is down, the web apps may already be new |
| Rollback | No step for a worker that gave up at the migration gate; health addresses that do not exist; a feature flag that does not exist | Step 5, the right addresses, and the three facts about switching off |
| Upload, Cloudflare | `r2.mjs prove` writes an object that is kept, also on Production | Development and Staging; on Production **[owner]** |
| Cloudflare (found on reading again) | It asked for the service's own Railway domain; the manifests refuse one | Look at the deployment and its HTTP log |
| Railway outage, PostgreSQL unavailable (found on reading again) | Railway's health check was given as a standing signal; it only runs while a deployment starts | Said so |
| Backlog, AI provider (found on reading again) | A restart and a variable change without their conditions | Live write, **[owner]** on Production; the change redeploys the service |

The test now also finds an `UPDATE` with an alias, `TRUNCATE` without `TABLE`, and `DROP` or `ALTER` of a table
or schema.

## 9. The payment guide against the finished adapter (2026-12-31)

FIX-COM-006 is DONE since 2026-12-30 (test money only), and FIX-ENG-006 since 2026-11-30, so the two dependencies
for payment and messaging are met. The guide was read again against `main` at `0765c8695`: every code, job type,
command and label it names was looked up in the code. Three things were wrong or missing, and are corrected:

| What | Where it comes from |
| --- | --- |
| Raising a hold and setting up companies are withheld as well, not only payouts. A refused higher hold is no outage. *Since 2026-12-31 setting up companies is on in the row of Staging, for test money only: a setup that fails there can be an outage once a provider is selected* | `PAYMENT_ENVIRONMENTS` (`platform/payments-stripe/src/environments.ts`), G-HO-013-H5-2 |
| Reports that Fixora refuses (a wrong webhook secret, another API version) had no steps in the guide | `platform/payments-stripe/src/verifier.ts`, `platform/webhooks/src/errors.ts`; the resend limits of `payment-webhook-resend.md` |
| One label was quoted in words the page no longer uses | `apps/operations/src/lib/payments/labels.ts` |

**Found, not built here:** G-PROD-006-5, monitoring of incoming payment reports. Built for test money in #1357, still
blocks real payments. The guide now names its two records, and no longer says that every `commerce-check-...` record is a check that failed.

**What is left for DONE:** the names of the people on call (FD-15, OD-W11-09) and the Production rollback of
FIX-DEP-008. The outline's rule stands: every prefixed dependency is met before DONE. **FIX-PROD-006 stays
IN PROGRESS.** Review tier: STANDARD (documents).

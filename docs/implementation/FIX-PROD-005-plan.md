# FIX-PROD-005 Privacy export and deletion drill: plan (Part 1: sections 1 to 11; Part 2: sections 12 to 16)

Requirement: `docs/requirements/wave-11/FIX-PROD-005.md` (Wave 11, P0, tier HIGH: personal data and destructive operations). Part 1 runs on a developer's machine and in CI only. It touches no hosted environment, no provider and no real person.

## 1. What exists and what is missing

- The export, the ADR-0017 deletion protocol, the hold and each domain's erasure are built and tested one by one (`apps/worker/src/privacy-export`, `identity-deletion`, `deletion-protocol`, `waitlist-deletion` integration tests; the domains' own suites).
- Nothing takes one person through all of it and then looks everywhere for what is left. G-SVC-DEL-2 asks this requirement to assert completeness: every place that holds the person's data either erased it or is named as still holding it.

## 2. The drill

`apps/worker/src/privacy-drill.integration.test.ts`, a worker integration suite, so CI runs it on every pull request against a real PostgreSQL and a real Redis. Every clock is the test's own, and its days lie in the past: the database checks an erasure's window with its own clock, so an erasure dated in the future is refused there.

1. **Plant.** One synthetic homeowner (who is also a technician, so that Supply is covered) gets one row in every table that can name a person. The rows are generated from the database's own catalogue (section 3).
2. **Export.** The person asks for a copy through `RequestDataExport`; Home Intelligence, Diagnosis and Engagement write their sections and Identity builds the bundle. The bundle holds the person's data and nothing of a second person. After seven days it expires and its files go.
3. **Close and wait.** The person closes the account; the deletion becomes due after the decided 14 days.
4. **Hold.** A legal hold on the person vetoes the deletion everywhere; every planted row and file is still there. The hold is released and the run starts again.
5. **Erase.** After the 24-hour window every participant's own pass runs.
6. **Search** every table, every Redis key and every stored file.
7. **Expire.** Every active retention operation runs as of 400 days later, the worker's clean-up of finished jobs runs, and the search runs again, for what a decision keeps for 30 days or one year only.

Events travel through the real outbox, the real BullMQ publisher and the worker's own consumer router.

## 3. The search

- **What it looks for** (each kind reported separately): the internal account id; the sign-in subject, e-mail address and phone number; the street address; free text. Each is a random value made for the run. Each is also looked for in hexadecimal and Base64, and e-mail, phone and subject by their SHA-256.
- **Where in PostgreSQL:** every base table of every schema that the database reports, each row read whole as text. The list comes from the database, never from the repository.
- **Where in Redis:** every key and value of the run's logical database, of every Redis type; an unknown type fails.
- **Where in storage:** every key and every byte the in-memory bucket holds.
- **What it reports:** table, kind and count. Never a value.

**It must be able to fail.** Before the erasure the same search must find the person in every table where a row was planted. After it, a leftover is planted on purpose in a table that was clean, in Redis and in storage; the search must report exactly those.

**New tables.** Every table needs a line in the register (section 4). A table without one fails, and so does a line without a table. The rows are generated: every column whose name says it holds a person's id gets the person's id, and every text column that could hold a sentence or an e-mail address gets one, unless the register says why not. So a new column on an old table is planted, found and reported without anyone remembering it.

**The limit of that guard.** It goes by a column's name and type. It does not notice a new column that holds a person's id under another name (`requested_for`, `payer`), an id kept as plain text or inside a list, a text column that is named as program text in the planter, or a new writer that puts the person's id in a column already excused as a staff member's. A reviewer has to catch those; section 11 lists the excused columns.

## 4. The register

`apps/worker/src/test-support/privacy-drill-register.ts` names each table once:

| Answer | Meaning | What the drill demands |
|---|---|---|
| `erased` | the run removes the person | planted, found before, nothing after |
| `expires` | a decision keeps it for a short time | found after the erasure, gone after the expiry |
| `kept` | a decision allows keeping it | exactly the listed kinds, with the decision |
| `open` | no period or rule is decided: this blocks real customers | exactly the listed kinds, with the open question |
| `no person` | it does not name the person directly | never contains one of the person's own values. When its rows still lead to the person through another record's id, the line also names the open question |

The kinds found must equal the kinds listed, both ways: a new leftover fails, and so does a listed one that is gone. A deferred retention class is **not** a decision that allows keeping: it is listed as open under its question. No period or legal rule is set here.

## 5. Decisions

| # | Decision | Why |
|---|---|---|
| D-1 | The test composes the Trust & Risk half itself | No deployable composes it (`domains/trust-risk/src/contracts/application.ts`). Switching it on is the owner's step in the runbook, not this change |
| D-2 | Rows are planted with triggers and foreign keys off for that one transaction, as the test's superuser | Reaching about 200 tables through commands is not practical. CHECK, NOT NULL and unique rules stay on. The erasure itself runs with every guard on |
| D-3 | References between planted rows follow the real foreign keys | An erasure that deletes through a join has to find its rows |
| D-4 | A staff member's own ids are out of the drill, column by column, with the reason | The drill is about a homeowner and technician. Erasing a staff account is not asked for here |
| D-5 | The hold on a related work order (step 4, second half) is recorded as blocking, and the drill shows what happens today | OD-ENG-004-02 is open |

## 6. Also in this change

Two comments said the hold check is not used in production and that the worker wires an "unresolved" port. FIX-ID-006 Part B replaced that: the check is Trust & Risk's own consumer and the port is accepted and ignored. Comments only: `apps/worker/src/retention-holds.ts`, `domains/customer-identity/src/application/ports/retention-holds.ts`.

## 7. Not in Part 1

Stytch, the AI, e-mail and payment providers; logs and the observability sink; backups and what a restore brings back (OD-DATA-006-05); what counsel accepts as proof (OD-W11-14); the run on Staging. All four acceptance boxes stay open and the requirement stays IN PROGRESS.

## 8. Verification

The drill; hand breaks (an erasure statement removed, a register line removed or added, a new table, a new column, a search that skips a schema); the worker's integration suites; `pnpm exec turbo run test`; typecheck, lint, format, architecture and progress checks.

## 9. Rollback

Test code, two comments and documents. Reverting the pull request restores the previous state; no migration, contract, configuration or running behaviour changes.

## 10. What the drill found (synthetic data, this repository's code, no hosted environment)

The run works end to end: the export arrives and expires, a hold stops everything, and after its release every participant erases. Of 239 tables, 145 do not name the person directly and 94 can. **24 of the 94 are clean after the erasure and 70 still hold something** (three of the 70 only for a decided time: sent events, saved answers and solved failures). The account id is anonymous by then, and a table counts as holding free text when it can hold a person's words, not because a real one was seen.

| What is left | Where | Why it may stay |
|---|---|---|
| The facts about the home and serial numbers | `home.facts`, `home.equipment_identifiers` | Decided: FD-14 statement 2 |
| The payment and the claims | `commerce.payments`, `risk.claim*` | That they are kept is decided (FD-14 statement 2). **For how long is open (F-3)** |
| The internal ids in the audit record | `platform.audit_events` | That they are kept is decided (FD-14 statement 3). **For how long is open (F-3)** |
| The times a technician can work, before and after a change, in the audit record | `platform.audit_events` | That they are recorded is decided (owner decision 2026-12-25, statement 3), and rows stay unchanged (FD-14 statement 3). **For how long is open (F-3)** |
| The reason a person typed, in the audit record | `platform.audit_events` | **Open:** G-PROD-005-2 (new). Statement 3 covers internal ids only |
| The anonymous account row | `identity.users` | Decided: ADR-0011 |
| Sent events; solved failures | `platform.outbox_events`; `platform.job_failures` | Decided: FD-14 statement 8, 30 days and one year; gone when the retention run is made |
| The saved answer to **somebody else's** request, for example when closing another account made this person the owner of the household | `platform.idempotency_records` | Decided: FD-14 statement 8, 30 days. The person's own saved requests go at the erasure |
| **The street address of the home** | `home.property_addresses` | **Open:** G-HOME-RET-1 |
| What the person typed about warranties and maintenance | `home.warranties`, `home.maintenance_records` | Open: G-HOME-009-3 (they stay with the home; what happens to the typed text is not decided) |
| Who said a fact about the home | `home.fact_provenance`, `home.fact_disputes` | Open: G-HOME-RET-1 |
| Consents, terms, memberships, invitations, access and roles, and the records of the request itself | 12 `identity` tables | Open: G-ID-RET-1 |
| Estimate and scope text, the media-use block | 3 `diagnosis` tables | Open: G-DIAG-RET-1 |
| Work order text, evidence photos and signatures | 10 `service` tables and the files | Open: OD-W5-11 (kept until counsel names a period) |
| Requests and reschedules | 2 `fulfillment` tables | Open: OD-FUL-RET-01 |
| Notes and manual actions | 2 `operations` tables | Open: OD-W8-12 (kept until counsel names a period) |
| Technician and company records, credential documents | 6 `supply` tables and the files | Open: OD-SUP-RET-01, OD-W3-09 |
| The link to the payment provider's customer; who asked for an authorisation or a raised hold (the payer) | 3 `commerce` tables, `provider_call_intents` among them | Open: OD-W6-14 |
| Home history, "do not contact" entries, erasure records | `home`, `engagement` | Open: OD-W7-14 |
| Erasure records of marketing and analytics | `growth`, `intelligence` | Open: OD-W9-21 |
| Incidents, complaints, holds and other risk records | 7 `risk` tables | Open: OD-RISK-007-01, OD-RISK-008-03, G-RISK-RET-1 |
| Finished queue jobs with the account id | Redis | At most 30 days after the job ended (a part-owner, 2026-12-24); the worker removes them every hour (G-PROD-005-1) |
| Records linked through another id (next table) | 71 of the 145 tables | Open under each domain's question |

**Linked through another id.** These tables do not name the person, but their rows name a record that does. The drill does not search for them, so "no person" there never means "nothing about the person".

| Linked through | Tables | Open question |
|---|---|---|
| The technician. `supply.technicians` still holds the same account id after the erasure | `background_checks`, `credentials` | OD-W3-09 |
| The same | `technician_skills`, `training_records`, `service_profiles`, `manual_confirmations`, `eligibility_decisions`, `equipment_expertise`, `availability`, `job_preferences`, `minimum_tickets`, `service_zones` | OD-SUP-RET-01 |
| The payment and its work order | authorizations, captures, refunds, disputes, fees, payouts and the provider and reconciliation records of `commerce`; 3 `platform.payment_*` tables | OD-W6-14 |
| The service request | `service.work_orders` and 6 more `service` tables | OD-W5-11 |
| The same | 8 `fulfillment` tables (offers, assignments, appointments and others) | OD-FUL-RET-01 |
| The diagnostic case. It loses the account, but `fulfillment.service_requests` names both the case and the account | 7 `diagnosis` tables | G-DIAG-RET-1 |
| The access grant | `home.properties`, `equipment`, `property_systems`, `part_equipment_fact_records`; `identity.households` | G-ID-RET-1 |
| The request, work order, technician or payment a staff case or a finding is about | 5 `operations` and 4 `risk` tables | OD-W8-12, G-RISK-RET-1 |

The command-key tables (`*.aggregate_operations`, `diagnosis.case_operations`) also hold the id of the payment, case or work order they belong to.

**Four things matter most:**

1. **The anonymous id still leads to the address.** The access grant names the account and the home, and the home names its street. The drill follows that path after the erasure and finds the address.
2. **So it does to the technician and the payments.** The drill finds both rows by the account id after the erasure, and the linked tables hang on them.
3. **A hold on the person's work order does not stop the erasure** (OD-ENG-004-02). The drill records this as today's behaviour, not as approved.
4. **Nothing erases by itself.** No deployable composes the Trust & Risk half, and no pass is scheduled; both are the owner's "Switching it on" steps in `docs/runbooks/account-erasure.md`.

**What the export holds:** sections from Identity, Home Intelligence, Diagnosis and Engagement only. Whether that is complete against FD-14 is acceptance box 1 and is not claimed here.

## 11. Columns excused as "a staff member", and who writes each

Each was checked against the code that writes it and the role that may call it. **One was wrong:** `commerce.provider_call_intents.asked_by_user_id` holds the payer's own id for `AuthorizePayment` and `AdjustAuthorization` (`payment.authorize` belongs to `homeowner`). It is now planted and listed as open.

**One left this list later:** `fulfillment.dispatch_attempts.actor_user_id` named only staff until a homeowner could answer a question of staff in the app (G-ID-009-4, 2026-12-29). That answer holds the homeowner's own id, so the column is now planted and listed as open under OD-FUL-RET-01. The rows of manual dispatch, takeover, escalation and withdrawing an offer still name staff, and the matching job names nobody.

| Column | Written by | Who may |
|---|---|---|
| `commerce.payee_onboarding_intents.asked_by_user_id` | the payout set-up | `platform_admin` only; no contractor screen is decided (migration 0147) |
| `commerce.payout_release_intents.asked_by_user_id`, `commerce.reconciliation_items.resolved_by_user_id` | paying out and retrying; closing an item | `platform_admin` |
| `diagnosis.ai_rollouts` (`proposed_by`, `decided_by`), `diagnosis.human_reviews.reviewer_user_id` | AI rollout and review commands | `platform_admin` |
| `ecosystem.attention_items.resolved_by`, `ecosystem.partner_entitlements` (granted, revoked) | partner commands | `platform_admin` |
| `growth.audience_definitions`, `segments`, `campaign_versions`, `campaigns` (created, validated, approved) | campaign commands | `platform_admin` |
| `home.service_region_coverage_versions.recorded_by_id` | `UpdateServiceRegionCoverage` | `platform_admin` |
| `identity.role_change_requests` (`proposed_by`, `decided_by`) | role change commands | `platform_admin`. The person the change is about is in `user_id`, which is planted |
| `operations.internal_notes`, `manual_actions`, `ops_assignments.assigned_by_user_id`, `ops_escalations` | staff case commands | staff roles |
| `operations.ops_assignments.assignee_user_id` | the same; **the command takes any id and does not check that it is a staff member's** | staff choose it. A homeowner's id would be stored, by mistake only |
| `platform.event_redeliveries.requested_by_user_id`, `platform.feature_flag_rollouts` (`proposed_by`, `decided_by`) | redelivery and flag commands | `platform_admin` |
| `risk.eligibility_blocks`, `manual_overrides`, `policy_versions`, `retention_holds` (created, cleared, approved, placed, released) | risk commands; a block can also come from the program | `platform_admin` |
| `risk.risk_findings.created_by_actor_id` | the program, or a reviewer (`RecordRiskFinding`). The register said only "the program"; corrected | `platform_admin` |
| `service.customer_signoffs.recorded_by_user_id` | empty when the homeowner signs; the staff member otherwise | `platform_admin` |
| `supply.credentials.decided_by_user_id`, `service_profiles.approved_by_user_id`, `manual_confirmations.confirmed_by_user_id` | the reviewer's decisions. A reviewer who belongs to the company is refused | `platform_admin` |
| `supply.training_records.recorded_by_user_id` | nothing in the running code writes it today, only a test does | - |

The columns excused as "the program that recorded the row" (`recorded_by` in 6 `home` tables, `risk.fraud_signals`, `risk.payment_facts`) are written with a registered program id. The general subject columns (`subject_id` of staff cases, timeline, findings, blocks and overrides) name a request, order, technician, company, case or payment, never an account.

A staff member can also be a customer. Their staff actions keep their id under D-4, which this drill does not test.

## 12. Part 2: the copy, the logs and the restore

Part 2 adds three parts to the same drill. Test code and documents only: no migration, contract, configuration or running behaviour changes. No period and no legal rule is set.

| # | Part | How |
|---|---|---|
| P2-1 | **What the copy is made from** | `apps/worker/src/test-support/privacy-drill-copy.ts` names every table that can name a person once: in the copy, or left out and why. The drill makes the whole copy with the real command, consumers and job inside a transaction that is undone, once with and once without the person's rows of one table. The table is in the copy exactly when the two differ. Then the same with **another person's** rows of each table: the copy must not change at all. A new table that can name a person needs a line, or the drill fails |
| P2-2 | **The logs** | Every line the run logs, at every level, is searched for both people. Only the account id may be found |
| P2-3 | **After a restore** | The whole database is backed up twice, as rows: before the person closes the account, and while the request waits. After the erasure each backup is put back, with empty queues as `docs/runbooks/postgresql-restore.md` says |

**Limits.** P2-1 covers the tables that name the person directly. The tables that only lead to the person through another id (section 10) are not compared, with one exception that is in the copy: `engagement.delivery_attempts`, compared both ways. It cannot compare the tables the run writes itself; their lines are stated, not proven. P2-2 covers only the log lines of the steps the drill runs: the commands, the consumers and the jobs. The drill does not start the API program, a sign-in or the AI worker; section 18 searches their lines. What the hosting provider or an outside service logs is not checked. P2-3 is a logical backup of the test database; a provider's own backup is FIX-PROD-001's drill.

## 13. What Part 2 found (synthetic data)

**The copy is not complete.** Of the 83 tables with a planted row, 18 feed the copy and 65 do not.

| Left out | Tables | Why |
|---|---|---|
| Payments; requests and changed appointments; the job, its photos, reports and sign-offs; answers, transcripts and estimates of a diagnosis; complaints, claims and incidents; a technician's own company records; campaigns; invitations, memberships and roles; the audit record; AI evaluation records; a referral somebody else made | 48 | **Open:** G-PROD-005-3 (new). The content was approved in November 2026. 27 of the 48 tables were built later; 21 already existed and were not included, among them the requests, the diagnosis answers and transcripts, and the company records |
| The home's facts, address, history and access | 11 | Shared by the household, so left out (FIX-ID-006 plan, C10). The owner is still to confirm that reading |
| Typed warranties and maintenance | 2 | Open: G-HOME-009-3 |
| Notes and manual actions of staff | 2 | Open: OD-W8-07, counsel |
| Saved answers and failure records | 2 | Technical. Saved answers go after 30 days, and a failure record one year after it is resolved. A failure record that is still open never goes by itself |

**The logs of the steps the drill runs are clean** of names, addresses, contacts and typed words (limits in section 12). They hold the account id, as the audit record does. How long log lines are kept is open (FD-14 F-4).

**After a restore:**

1. **A backup from before the request brings the whole person back, and nothing erases them again until they ask again.** The restored database knows of no request. This confirms the gap `postgresql-restore.md` names.
2. A backup from while the request waited finishes the erasure with the normal steps, which go on from where they were.
3. Asked again, the normal way erases the person a second time. Erased files stay erased; the rows that came back point at files that are gone, and the second erasure takes that well.
4. A legal hold placed after the backup is lost with it. The second erasure of the drill ran without the hold's record.

**So after any restore two lists are needed that the restored database does not hold: who was erased, and what was put on hold, since the backup.** Where such lists live and how long they are kept is part of OD-DATA-006-05 (counsel). Nothing is built for it here.

## 14. Each acceptance criterion today

| Criterion | Met | Can be built in the repository | Needs Staging or Production | Needs the owner or counsel |
|---|---|---|---|---|
| 1. The copy is complete against FD-14 and expires | It expires after 7 days, with its files (drill). What it holds is proven (P2-1) | The first missing sections are Part 3 (section 17); the other areas once G-PROD-005-3 is answered for them | One run with the real file store | What the copy must hold (G-PROD-005-3) |
| 2. The erasure completes; a hold stops it | In the drill, for a hold on the person | Done, switched off by default (section 19) | The run on Staging, after "Switching it on" | Holds on a job (OD-ENG-004-02); the switch itself |
| 3. An evidence line per store and processor | The lines below | Nothing more | The lines that say so | What counts as proof (OD-W11-14) |
| 4. The after-restore result is recorded | The result is recorded (section 13) and marked blocking | Re-applying erasures and holds, once the rule is decided | A provider backup (FIX-PROD-001) | The rule (OD-DATA-006-05) |

The requirement stays IN PROGRESS.

**Evidence per store and processor (OD-W11-21, option A).** "Proof" is counsel's column and stays open for every line.

| Store or processor | What was checked | Result | State |
|---|---|---|---|
| PostgreSQL | The drill searches every table | Exactly the register's list is left (section 10) | **Blocking:** the open questions of section 10 |
| Files (R2) | The drill, with a stand-in for the store | Diagnosis files and the copy go; work and credential files stay | **Blocking:** OD-W5-11, OD-W3-09; a run with the real store |
| Redis | The drill, real Redis | Only finished jobs, at most 30 days | **Blocking:** a run on Staging. The repository part is done |
| Logs of the program | P2-2 for the steps the drill runs; section 18 for the API program, a sign-in and the AI worker | The account id only (limits in section 18) | **Blocking:** how long logs are kept (FD-14 F-4); the log service is not chosen |
| Sign-in provider | Read in the code | An erasure removes Fixora's link to the account there. Nothing asks the provider to delete | **Blocking:** counsel brief question 1.4 |
| AI provider | Read in the code and FD-14 statement 7 | Nothing asks for a deletion. Statement 7 is a condition for the contract: at most 30 days, except flagged content. The acceptance of the provider's terms is on record (`docs/01-business/founder-decisions/anthropic-terms-acceptance-2026-11-14.md`); whether they meet the condition was not checked here | **Blocking:** the same question, and evidence of the contract |
| E-mail provider | Read in the code | It receives the address and the message. Nothing asks for a deletion | **Blocking:** the same question |
| Payment provider | Read in the code | It holds a customer record for the payer. Nothing asks for a deletion; payment records may have to be kept (FD-14 F-3) | **Blocking:** the same question, and F-3 |
| Backups | P2-3 | A restore brings the person back | **Blocking:** OD-DATA-006-05 |

## 15. Not in Part 2

- **The Trust & Risk half in the worker.** The requirement's first precondition. `account-erasure.md` makes it a step of the owner's switch-on, and the erasure passes may not be scheduled before OD-ENG-004-02. It can be prepared switched off by default, as a change of its own. (Done: section 19.)
- New sections of the copy (G-PROD-005-3), deletion at outside processors, any list that survives a restore.
- The Staging run.

## 16. Verification of Part 2

The drill (14 tests) on a real PostgreSQL and Redis. Broken by hand, each caught: a wrong line in the list of the copy; a section of the copy that loses its rows; a log line with an e-mail address; a restore that forgets a table; another person's rows in the copy, tried on the eleven queries of the Home, Diagnosis and Engagement sections that name the person (each break named by its table). The restore check notices a forgotten table only if the run had changed its rows. Rollback: revert; nothing but tests and documents changes.

## 17. Part 3: requests, jobs and the person's own problem reports in the copy

**Decision (G-PROD-005-3, OD-W2-08): recommended option, confirmed by the part-owner on 2026-12-28.** The copy also holds the person's requests, jobs and own problem reports; somebody whose account is closed gets only what they wrote themselves. No retention time and no legal wording is decided by it. Review tier HIGH (personal data across domains). First area only; every other area stays as section 13 says.

| # | Point | Decision |
|---|---|---|
| P3-1 | Rule | Only what the person already sees in an app. Never another person's details: no technician, staff member, company or account id, no name, no file, no internal decision |
| P3-2 | Always in it | The person's **own requests** as they made them (trade, postal code, when) and their **own problem reports** (their words and the time) |
| P3-3 | Only while the person can still open that home in the app: their account is active, and a household they belong to has an access grant that was not taken back. A grant to a person directly opens nothing in the app, so it does not count | The request's state and appointments; the job (state, scope versions with their prices, changes and decisions) and, once the work is completed, the current findings, parts and outcome. These are the rules of the app's own reads. Somebody who left a household, or whose account is closed, gets P3-2 only |
| P3-4 | Another household member's requests | Not in it (round 15, the household rule; only the creator sees the price and the findings) |
| P3-5 | Two sections | `marketplace-fulfillment.json` and `service-execution.json`, each written by its own domain on `PRIVACY_EXPORT_REQUESTED`, as the three existing ones are |
| P3-6 | Facts of another domain | Asked for through the composition, inside the writer's own read: which homes the person can open (Customer & Identity) and which requests are theirs (Marketplace Fulfillment). No domain reads another's table |
| P3-9 | Clean-up | The clean-up pass removes the names it knows, then asks the store what is still stored for that copy and removes that as well. The row says "deleted" only when the store answers that nothing is left. A request the pass could not finish goes to the back, so requests that keep failing never hold up the others. So it does not matter which version of the program wrote a file |
| P3-7 | A new table must be placed | A test without a database compares the list of the copy with the tables of the migrations: every table that names a person, or leads to one, is "in the copy" or "left out" with a reason. The drill proves the lines of this area too, linked tables included, and that another person's rows never change the copy. A third answer, "decides what is in it", is for the access grants: they are not in the copy, but they decide whether a job is. The drill also refuses a table the register calls "no person" when one of its columns points to a table of the list, by a foreign key or by its name. **Limit:** an id kept under a general name (`aggregate_id`, `subject_id`) is not recognised |
| P3-8 | Release | Customer & Identity expects the two files from the same change on. Before a deployment no copy may be in preparation (`docs/runbooks/account-erasure.md`, "Deploy check"); one that is fails after its deadline and can be asked for again |

Not in the copy, and said so in the list: photos and files of a job, tasks, sign-offs, the choice after a refused change, the times a person offered when booking, and everything about offers, matching and dispatch. (Since G-ID-009-4, 2026-12-29: the questions Fixora asked the person in the app about their own request, when, and their answer. An answer is always in the copy, a question without one only while the home is open to them. Who asked is not told.) No migration, no route, no new event; two system actors. Their registry version is 52, after the 51 of #1042. No check notices when two open branches use the same number, so it is done by hand (noted, not built here): the branch that merges second takes `main` in, keeps the actors of both, and takes the next free number in `platform/events/src/actors.ts` and `contracts/schemas/system-actors.json`. If this part merged first after all, it would take 51, and #1042 would take 52.

**To know:** what a technician writes about a job (the scope, a finding, a part, the outcome) is passed on word for word, as the app already shows it to the person who booked. Nothing looks for a name in those words.

**Tests.** `apps/worker/src/privacy-export-bookings.integration.test.ts` checks both sections field by field: whoever booked (every record of a job by its exact fields, with a technician and a staff member planted in every column that can name one and searched for in the whole text), a job still running, corrected findings, parts and outcomes, an access that was taken back or made to the person directly, another member of the same household, somebody who left, a closed account, and a copy that is no longer wanted. `privacy-export.integration.test.ts` runs the storage and failure cases of the older sections for the new ones as well. The drill gives section 13 new numbers: the tables this part adds are listed as "in the copy" in `privacy-drill-copy.ts`.

**Rollback.** No data is changed. The older clean-up deletes only the names it knows: after a plain revert the two new files of a copy would stay in the store while its row says "deleted". So:

1. **Keep the clean-up.** Revert the commits of the two sections only. The commit "the clean-up of a copy asks the store what is left" stays; it works for every version (tested with a name this version does not know).
2. **If that commit has to go too,** first let the running version remove every copy that can hold the new sections: refuse new requests (take the `PRIVACY_EXPORT_*` keys off `fixora-api`), wait until no request is `REQUESTED`, `PREPARING` or `READY` (a copy that is ready expires after 7 days), and until every request asked for since the release has `objects_deleted_at`. Then revert. Or keep `marketplace-fulfillment.json` and `service-execution.json` in the reverted clean-up's list of names.
3. As with the release itself, no copy may be in preparation (`docs/runbooks/account-erasure.md`).

## 18. The log lines of the API program, a sign-in and the AI worker

Tests only. P2-2 searches the lines of the commands, consumers and jobs; these are the programs around them.

| Program | How | Found |
|---|---|---|
| API | `apps/api/src/privacy-logs.integration.test.ts` starts the real request pipeline and routes over PostgreSQL and calls **every operation of the contract** three times: as the contract asks, malformed, and with a database whose errors repeat the values. One marker is in every free text of the body, the query, the path and the headers. Four real saves of a homeowner (an e-mail address, a home address, a case, an answer) are made, and three of them again while the write fails. Every line, at every level, is searched for the marker, the sign-in token and the person's id at the sign-in provider | None of them |
| Sign-in | A permission check, an account lookup and a sign-in provider that fail with the person in their error, in the same suite. The adapter of the real provider was already covered by `platform/auth-stytch/src/observe.test.ts` | Nothing personal |
| AI worker | `adapter.integration.test.ts`: an answer and a transcript of the household go to the provider (scripted, no real call), which answers well, answers in the wrong form, repeats their words in an error, or cannot be reached. `media-pipeline.integration.test.ts`: every line of the whole suite, with a tool and a transcription that fail with the transcript, the file name and a link in their error and its cause | No words, no file name, no link |

**Limits.**

- Most operations of the contract end in "not found" or "not allowed for you", because the suite has one home and no booked job. The lines of the commands behind them are P2-2's.
- The addresses where payment, e-mail and partner providers send their reports are not in the contract, so this suite does not call them.
- The contract has no field for a phone number, so none is searched for.
- A value with a fixed form (an id, a date, a choice) cannot hold the marker.
- A refused request names its wrong fields in the line, and a field **name** the caller made up was among them. Fixed by #1060: such names are counted, not repeated.
- The staff and customer web servers, the hosting provider and outside services are not searched.

**Broken by hand, each caught:** the cause of a failed request in its line; the person's id at the sign-in provider in the line; the raw path of an unknown address in the line; an answer of the household in a line of the AI worker; the cause of a failed media step in its line. Rollback: revert; nothing but tests and this document changes.

## 19. Part 4: the decision half of an erasure in the worker, switched off

**What it adds.** An erasure has two halves. One decides: is there a legal hold, and has the waiting time ended? The other deletes. The first half existed in Trust & Risk and ran in tests only. `fixora-worker` can now run it, behind `ACCOUNT_ERASURE_DECISIONS_ENABLED`, which is off everywhere. **With the switch off the worker does what it did before. With it on, still nothing is deleted.**

| Decision | Why |
|---|---|
| D-1. One switch for the consumer and the sweep | One without the other leaves requests waiting for ever |
| D-2. Off by default, `false` in every manifest | Switching on is the owner's step (`docs/runbooks/account-erasure.md`, step 2) |
| D-3. Production refuses to start with it on | No erasure pass is scheduled. A cleared request that nobody acts on leaves a growing time in which a new hold is not noticed. The change that schedules the passes lifts this |
| D-4. The four erasure passes stay unscheduled | They wait for OD-ENG-004-02 and go in together. The worker test that refuses a job with such a name is unchanged and also runs with the switch on |
| D-5. The sweep runs every five minutes, at most four, in batches of 50, each batch one transaction | Engineering constants. The waiting time (24 hours, decided) is a policy version and is not in the code |
| D-6. A hold that cannot be read ends the run as failed and clears nothing of that batch | Fail closed; the next run reads again |
| D-7. The consumers for diagnosis files and home waitlists stay out | They have their own switch-on guides |

**Where it is proven.**

| Rule | Test |
|---|---|
| Batches, a stop, a failed read, counts only in the log | `domains/trust-risk/src/application/commands/deletion-sweep-job.test.ts` |
| The whole decision path with the scheduled sweep, and a hold placed after a failed late check | `apps/worker/src/identity-deletion.integration.test.ts` |
| The real worker, off: the request is recorded and nobody decides; it stays undecided until engineering publishes it again. On: a hold vetoes, a released hold starts the check again. Nothing is erased in either | `apps/worker/src/account-erasure.integration.test.ts` |
| The switch, and the refusal in Production before anything opens | `apps/worker/src/account-erasure-config.test.ts`, `bootstrap.test.ts` |
| Off in every manifest; on or sealed in Production is refused | `scripts/railway/manifest.test.mjs` |

**Also checked.** The two comments the requirement calls outdated (`apps/worker/src/retention-holds.ts`, `domains/customer-identity/src/application/ports/retention-holds.ts`) already say what is true; nothing to change.

**Not in this part.** The passes, the policy version, the 14-day delay, any environment. No migration, no change to an API or an event.

**Rollback.** The variable back to `false` in the order of the runbook; or revert, since nothing is composed while it is off.

## 20. Ids of staff members (2026-12-30, G-PROD-005-3)

The check for the person's copy asked about a table only when a column pointed to a listed table by a foreign key or by the usual name (`user_id`). It did not see `created_by_user_id` and the like. **Now every column that ends in `_user_id` counts as an account**, so a table that is not listed yet fails the drill when it gets such a column, until it has a line. A new column in a table that already has a line is not reported.

It named twelve tables without a line. The ids of accounts in them are of staff members, never of a customer. They are listed as not decided yet; what the copy holds does not change.

| Table | What it holds about staff |
|---|---|
| `commerce.payee_onboarding_intents` | Who asked for a company to be set up at the payment provider |
| `ecosystem.partner_entitlements` | Who gave a partner access, and who took it away |
| `growth.campaigns` | Who wrote, checked and approved a campaign |
| `growth.campaign_versions`, `growth.segments`, `growth.audience_definitions` | Who wrote it |
| `platform.event_redeliveries` | Who asked for an event to be sent again. The event it names can be about a customer |
| `growth.campaign_runs`, `growth.campaign_triggers`, `growth.eligibility_rules`, `growth.suppression_rules` | Nothing themselves: they belong to a campaign or a version, which names who wrote it |
| `ecosystem.webhook_deliveries` | Nothing itself: it was sent for a partner access, which names who gave it |

**Not decided here:** whether a staff member's own copy holds any of it, how long it is kept, and what happens to it when a staff member's account is closed. That is for the owner and counsel.

**Still not seen by this check:** an account id under a name without `_user_id`. Six tables that are not in the list of the copy have one. The register of the drill, whose own check does ask about those names, says that they are of staff members:

| Table | Columns |
|---|---|
| `diagnosis.ai_rollouts`, `platform.feature_flag_rollouts` | `proposed_by`, `decided_by` |
| `ecosystem.attention_items` | `resolved_by`. Its `subject_id` is a delivery, an integration or an external identifier, not an account |
| `home.service_region_coverage_versions` | `recorded_by_id` |
| `platform.business_setting_changes` | `drafted_by`, `validated_by`, `approved_by`, `closed_by` |
| `risk.policy_versions` | `created_by_actor_id`, `approved_by_actor_id` |

## 21. Every domain answered (2027-01-01, G-SVC-DEL-2)

One case is added to the drill, after the erasure. For every run of the person's erasure, the domains whose own pass erases (6), Trust & Risk, which decides, and the domains that wrote a report (6) are together every directory under `domains/`. And each table of a reporting domain in which the search still finds the person is named in that domain's report.

Broken on purpose, each caught: one reporter left out of the run; one table left out of Commerce's report. **Not shown:** that the worker of an environment runs these consumers.

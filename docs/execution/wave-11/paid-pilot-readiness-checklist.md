# FIXORA
# Paid-pilot readiness checklist

**True on:** 2026-12-24, at commit `5b1eefbfe` of `main`. Any later merge can change it: run the gate check again (section 2).
**Requirement:** FIX-PROD-007, Part 1. **Prepared by:** engineering. **Signed by:** nobody yet; the go or no-go is the owner's (OD-W11-13), and nothing here is one.

## 1. The short version

**Fixora is not ready for real people, paid or unpaid.** Most of the planned pieces are finished (the current count is in `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`), and they run on test systems only. What is missing is mainly decisions, wording and accounts that only the owner and the advisers can give, and then the tests that need them.

Of the 340 lines below, **30 are met, 294 are blocking and 8 were not checked**. Another 8 are working rules the lead adopted and the owner has not decided. Nothing has been waived. One problem often appears in several lists, so these are lines, not separate problems.

**What blocks an unpaid beta** (a few invited homeowners, no money)

1. There is no live system. The place, the monthly budget, the backups and the web address are not decided.
2. There are no terms of service and no privacy notice, so nobody real can sign up.
3. The AI's safety advice, questions and wording are placeholders that counsel has not replaced. By reading the code, the live system would refuse to start with them.
4. The live sign-in service, AI key and file storage do not exist. Photo and video processing is still locked, and so is choosing any AI model: the approval step for it is decided but not built.
5. Staff may not look at real customer data until the staff sign-in is proven live.
6. Nobody is named to answer support or an incident.
7. A person's data cannot be erased yet, and seven serious security findings wait for a decision.

**What blocks the paid pilot** (everything above, and)

1. No real payment can be taken and no contractor can be paid. The live payment account, tax answers and payment wording are missing, and several payment gaps are open, such as what happens to a card hold when a job is cancelled.
2. No real technician can be approved: the licence list, insurance minimums, background checks and contractor agreement are missing.
3. The owner has not set the money limits, the minimum job price, the cancellation rules or when a contractor is paid.
4. The job sign-off, warranty and price wording is not approved.
5. The full payment run, the backup restore test, the load test and the failure drills are not done.

**Who must act**

| Who | First steps |
| --- | --- |
| Owner | Decide whether, where and with what budget the live system exists (OD-W11-03), then the web address, backups and who approves releases (OD-W11-04, -05, -15). Decide the shape of the beta and pilot and what must be closed first (OD-W11-10, -13). Name the support and incident people (FD-15). Open the live supplier accounts when ready (OD-W11-06) |
| Counsel | First the terms and privacy notice, then the safety wording (section 8, items 1 and 2): the beta waits for both. Then the other items of section 8 |
| Accountant (CPA) | Sales tax, payout tax reporting and record keeping (section 8, items 18 to 20, with counsel) |
| Insurance broker | Contractor insurance minimums and the claims policy (section 8, items 7 and 17, with counsel) |
| Engineering | The staff screens, the payment run, confining the media tool, the two AI changes (RG-34, then RG-12), job results, the payment gaps of section 13 and the security review. Then the Production tests once Production exists |

If the beta includes contractors doing real work, the contractor and job-wording items of the paid pilot also block the beta. The owner decides that (OD-W11-10).

## 2. How to read this

- **Met:** the evidence was read in this repository and is named. **Blocking:** not true yet, or decided only in part. **Waived in writing:** the owner accepted a named risk in a decision record; none exists. **Not checked:** the reason is given.
- **Adopted by the lead:** a working rule the lead adopted under the standing delegation, not decided by the owner, who may object. It is counted apart and is never "met".
- Engineering never marks an item of the owner, counsel, the CPA, the broker or a supplier as met without that person's recorded decision.
- `RG-` numbers are the gates found by `node scripts/release-gates/check.mjs`. It reads the code and settings, contacts nothing and fails while any gate is open, unknown or missing from section 3. CI does not fail on an open gate; it fails on a line nobody registered, an entry that is gone, or a disagreement with this list: a gate without its row in section 3, any other entry without its row in section 14, a refusal by environment called neutral, or a count that does not match its rows.
- Steps 5 and 6 of the requirement, the pilot evidence and the owner's signature, are Part 2.

## 3. Gates found in the code and the Production settings

Written from the gate check, which fails when this table and the code disagree. "Holds back" is an engineering reading of the source records; the owner decides which locks the pilot needs (OD-W11-13). If contractors do real work during the beta, the "Paid pilot" rows about contractors and job wording hold it back too.

0 met, 38 blocking, 0 not checked.

| ID | Gate (holds back) | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| RG-01 | Production does not exist: no project, no region, no budget (Beta and pilot) | Owner | blocking | `deploy/railway/production.json`: workspace, project, environment, region and budget are `null` |
| RG-02 | Production backups are not decided (Beta and pilot) | Owner, with counsel on deleted data | blocking | `deploy/railway/production.json`, `recovery` is `null` |
| RG-03 | No product domain and no public addresses (Beta and pilot) | Owner | blocking | `deploy/cloudflare/production.json`, every host `null`. The owner has stated a direction for the product domain (founder round 31), not a decision |
| RG-04 | No Production file storage and no storage keys (Beta and pilot) | Owner; engineering for the narrower key | blocking | `deploy/cloudflare/r2/production.json`; the storage settings Staging has are absent. A narrower key or a second bucket is still to be chosen |
| RG-05 | The public edge protection does not cover Production (Beta and pilot) | Owner (thresholds); engineering (change) | blocking | `platform/security/edge/baseline.json` lists Development and Staging only; eight thresholds are unresolved |
| RG-06 | The restore drill refuses Production (Beta and pilot) | Engineering, after RG-01 and RG-02 | blocking | `scripts/recovery/restore-drill-rules.mjs` |
| RG-07 | The audited staff script and staff sign-in tool have no Production target (Beta and pilot) | Engineering, after RG-01 | blocking | `scripts/staff/`; every staff action in Production would need it |
| RG-08 | No approved Production release (Beta and pilot) | Owner | blocking | `deploy/railway/promotions/production/` holds no approval |
| RG-09 | No live sign-in service (Beta and pilot) | Owner (live environment, terms, keys) | blocking | `platform/auth-stytch/src/config.ts` refuses the provider's test environment; no provider is selected in Production |
| RG-10 | The staff applications are not open for real data (Beta and pilot) | Owner (staff addresses, access list, support contact); engineering (live proof) | blocking | The staff hosts, access settings and session store are absent from Production; both consoles still say "not for real data" |
| RG-11 | Diagnosis safety values, questions and wording are placeholders (Beta and pilot) | Counsel and the owner; engineering records them | blocking | `assertReleaseSettings` and its five siblings refuse the placeholders. By reading the code, `fixora-api` cannot start as Production today; not run |
| RG-12 | The real AI provider is refused in Production (Beta and pilot) | Engineering (reviewed change citing the accepted terms, after RG-34); owner (Production key, spending limit, the four daily limits for reading labels) | blocking | `PRODUCTION_PROVIDER_TERMS_SIGNED` is false. The terms were accepted on 2026-11-14 (`anthropic-terms-acceptance-2026-11-14.md`). Lifting this is not enough: RG-34 must be built first, or the provider sends nothing even when selected. Counsel's review stays the beta gate for customer media (OD-W2-09). **Still to be decided by the owner:** the four daily limits for reading labels (per person, per home, in all, and the money of a day); without them the API does not start in Production with a provider named (FIX-DIAG-013 D-47) |
| RG-13 | Photo and video processing is refused in Production (Beta and pilot) | Owner; engineering (confinement of the media tool) | blocking | `apps/ai-worker/src/media/processing-config.ts`; the media tool is not confined yet (TM-I-04) |
| RG-14 | Automatic matching is refused in Production (Owner says (OD-W11-13)) | Owner | blocking | `apps/worker/src/fulfillment-config.ts` |
| RG-15 | The contractor agreement is not available in Production (Paid pilot) | Counsel | blocking | `apps/api/src/composition/supply.ts` answers "no agreement" in Production |
| RG-16 | Background checks refuse everywhere (Paid pilot) | Owner (vendor); counsel; engineering (adapter) | blocking | `refusingBackgroundCheckPort` is composed in every environment |
| RG-17 | Job sign-off, problem and feedback wording is interim (Paid pilot) | Counsel | blocking | No sign-off statement is served in Production, so a homeowner cannot sign off a job |
| RG-18 | Warranty and maintenance screens are closed: interim wording (Paid pilot) | Counsel | blocking | `apps/homeowner/src/lib/records/` |
| RG-19 | No approved terms of service, privacy or waitlist wording (Beta and pilot) | Counsel | blocking | The terms page itself says that its text is a draft and ends with "(Placeholder)". The approach is approved (`counsel-round-30.md`); no wording has come back |
| RG-20 | The support pages have no contact (Beta and pilot) | Owner | blocking | `apps/homeowner/src/components/support-contact.tsx`, `apps/contractor/src/components/support-contact.tsx` |
| RG-21 | No real payment is possible (Paid pilot) | Owner (live account, keys); CPA and counsel | blocking | `LIVE_KEY_ENVIRONMENTS` is empty, `PRODUCTION_PAYMENT_APPROVAL` is `null` (Production may select no provider, with any key), six payment cases are unproven (`platform/payments-stripe/src/unproven-cases.json`; while one is listed, neither of the two opens anything), and the homeowner app offers no payment in Production |
| RG-22 | Paying contractors is switched off (Paid pilot) | Owner; CPA and counsel | blocking | `PRODUCTION_PAYOUTS` is withheld and no contractor payment sign-up is composed |
| RG-23 | Price, payment and scope-change wording is placeholder text (Paid pilot) | Counsel | blocking | Homeowner and technician price and payment screens; the payment setup card and to-do line of the Contractor app |
| RG-24 | No amount set above which a second person approves money (Paid pilot) | Owner | blocking | `MONEY_SECOND_PERSON_AMOUNT` is `null` |
| RG-25 | Email is switched off (Owner says (OD-W11-13)) | Counsel (wording and consent); owner (keys) | blocking | `EMAIL_SWITCH_ON` is `null`; the adapter exists (FIX-ENG-006 DONE) |
| RG-26 | Marketing messages are switched off (Owner says (OD-W11-13)) | Counsel; owner | blocking | `PROMOTIONAL_SWITCH_ON` and the unsubscribe wording are `null` |
| RG-27 | Technician location sharing and arrival estimates are undecided (Beta and pilot) | Owner, with counsel | blocking | `LOCATION_CAPTURE_DECIDED` is false; `ETA_SOURCE` is unresolved |
| RG-28 | The staff override of a matching rule is not authorized (Owner says (OD-W11-13)) | Owner | blocking | `OVERRIDE_PATH_AUTHORIZED` is false |
| RG-29 | What a homeowner may see about the technician is not decided (Paid pilot) | Owner | blocking | `TECHNICIAN_FIELDS` is empty: the homeowner sees no name or photo of the person coming |
| RG-30 | No automatic process may confirm a contact address (Owner says (OD-W11-13)) | Owner | blocking | `VERIFY_CONTACT_ADDRESS_SYSTEM_ACTOR_KEYS` is empty; email needs it |
| RG-31 | How long records are kept is undecided for many record types (Beta and pilot) | Counsel, with the CPA; owner | blocking | `platform/retention/src/registry.ts`, every class marked deferred |
| RG-32 | Account and media erasure is switched off (Beta and pilot) | Owner, after counsel; engineering | blocking | `ACCOUNT_DELETION_DELAY` is unresolved. In `docs/runbooks/account-erasure.md` step 1 is done; of step 2 the decision half is built behind a switch that is off and refused in Production (`apps/worker/src/account-erasure-config.ts`); the erasure passes are not scheduled, and steps 3 and 4 are not done |
| RG-33 | Reminder and stale-work times are not set (Owner says (OD-W11-13)) | Owner | blocking | `UNFULFILLED_AFTER`, `REMINDER_LEAD`, `STALE_SCOPE_CHANGE_AFTER`, `SIGNOFF_REMINDER_AFTER` |
| RG-34 | Every AI model switch is refused, the first one included (Beta and pilot) | Engineering | blocking | `ai-rollout-commands.ts` and a database rule refuse it. The owner's approval step is decided (OD-DIAG-011-01, founder round 34) and not built (hand-off H-2 of FIX-DIAG-011) |
| RG-35 | Recording the result of a job is refused (Paid pilot) | Engineering | blocking | The API passes no list of results, so the job record falls back to none. The three results are decided (OD-SVC-002-02, 2026-12-24) and not built. Closing a job does not need a result |
| RG-36 | No answer to a safety question stops a case (Beta and pilot) | Owner and counsel (which answers stop a case, OD-W2-04); then Engineering | blocking | Gap G-HO-004-1, line Z-97. A yes brings the case to a person first (amendment A-58); the policy is still told only the number of answers (`domains/diagnosis-ai/src/application/commands/case-commands.ts`) |
| RG-37 | The assigned technician is not told the address of the job (Beta and pilot) | Counsel (OD-W4-09); then Engineering and the owner | blocking | Line Z-45. The recommended rule is built and off. `TECHNICIAN_CUSTOMER_DISCLOSURE` starts in Development and Staging only, on made-up homes, and the manifest check refuses it in Production |
| RG-38 | The question to a waiting customer has no approved words (Paid pilot) | Owner | blocking | G-ID-009-4. "Do you still want us to keep looking?" and its answers are placeholders in `apps/homeowner/src/components/tracking/keep-looking.tsx`. The server refuses to ask where no placeholder is accepted, as in Production; staff then reach the customer another way. The page also says “Your request stays open”; read that sentence again when the rule for customers who cannot be reached is approved, because staff can then close while the question waits. |

## 4. Hand-offs from earlier waves

`outline.md` section 4.

6 met, 30 blocking, 1 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| H-1 | Production configuration handed to FIX-DEP-003 | Engineering; owner | blocking | Part 1 is on `main` (`deploy/railway/production.json`); creating Production is Part 2. RG-01 |
| H-2 | Where Production lives | Owner | blocking | OD-W11-03 open |
| H-3 | The product domain | Owner | blocking | OD-W11-04 open. RG-03 |
| H-4 | A separate login for database changes | Owner (create and seal) | blocking | The code refuses to migrate Production without it (`platform/database/src/cli.ts`); the login does not exist until Production does |
| H-5 | Production rollback | Engineering; owner | blocking | Written in `deploy/railway/README.md`, "Production promotion and rollback"; no Production release has used it. FIX-DEP-008 is IN PROGRESS |
| H-6 | Release order wording in the manifest and the specification | Engineering | met | Amendments of 2026-12-01 in `railway-cloudflare-deployment-manifest.md` and `initial-deployment-specification.md` |
| H-7 | Whether Production must run the exact tested build | Owner | blocking | OD-W11-07 open |
| H-8 | Backups, recovery targets, storage protection | Owner; counsel | blocking | OD-W11-05 open. RG-02 |
| H-9 | Hand-offs of the Staging restore drill | Engineering | blocking | The drill passed on Staging and Development (`docs/runbooks/restore-drill.md`, drill log 2026-11-01). FIX-PROD-005 is IN PROGRESS: its drill shows what a restore does to an erasure (plan section 13). FIX-PROD-001 and -004: see their own rows |
| H-10 | Testing of retention and deletion (FD-14 F-5) | Engineering | blocking | FIX-PROD-005: the drill runs in CI; Staging and the open questions remain |
| H-11 | Erasure is switched off | Owner; counsel | blocking | RG-32 |
| H-12 | One storage key opens the whole bucket | Owner; engineering | blocking | TM-I-03 open in `security-threat-model.md`. RG-04 |
| H-13 | The beta entry list | Owner | blocking | Section 6 below |
| H-14 | The AI provider in Production | Engineering; owner | blocking | RG-12, RG-34 |
| H-15 | The sign-in provider in Production | Owner | blocking | RG-09; terms and prices to be re-read before first use |
| H-16 | Staff access to real data | Owner; engineering | blocking | Rule R-1 stands (ADR-0015). RG-10 |
| H-17 | The small set of staff screens needed first | Engineering | blocking | FIX-OPSW-006, FIX-OPSW-007 and FIX-OPSW-008 (in the repository), FIX-OPSW-011 and FIX-SVC-007 are DONE; FIX-SEC-005 is IN PROGRESS |
| H-18 | Real money waits for Production | Owner | blocking | OD-W6-09. RG-21, RG-22 |
| H-19 | Counsel and the accountant on money | Counsel; CPA | blocking | Section 8, items 15 to 20 |
| H-20 | Email and message wording | Counsel | blocking | Section 8, items 10 to 14 |
| H-21 | Contractor credentials, insurance, background checks, agreement | Counsel; broker; owner | blocking | Section 8, items 6 to 9. The suspended technician's way back is built (FIX-RISK-012 DONE) |
| H-22 | Terms of service and privacy notice | Counsel | blocking | Section 8, item 1. RG-19 |
| H-23 | Founder decisions due before pilot or launch | Owner | blocking | Section 7 |
| H-24 | Numeric service targets | Owner; engineering | not checked | The app specifications set them from real Production measurements, so there is nothing to read yet |
| H-25 | The Redis key naming rule | Engineering | blocking | Built: every key is made in one place as `fixora:{environment}:{purpose}` (`platform/queues/src/keys.ts`), and the queues share `fixora:{environment}:queue`, not one prefix per queue as the Initial Deployment Specification section 17 writes it. Left: the lead accepts that form for finding DEP2-1 |
| G-1 | Dependencies of the Wave 11 rows | Engineering | met | Filled in `master-requirements-catalog.yaml` |
| G-2 | FIX-DEP-003 also covers Cloudflare, storage and sign-in | Engineering | met | Stated in `docs/requirements/wave-11/FIX-DEP-003.md`; the catalog title still names Railway only |
| G-3 | A production-readiness specification with recovery targets | Engineering; owner | blocking | `docs/05-platform/production-readiness-specification.md` is a draft with every target "Not set" (OD-W11-05) |
| G-4 | A requirement that lifts the refusals | Engineering | met | FIX-PROD-008 exists (READY); the refusals themselves are section 3 |
| G-5 | Named requirements for the first staff screens | Engineering | met | Founder round 23, OD-W8-16 A; their state is H-17 |
| G-6 | What counts as pilot evidence | Owner | blocking | OD-W11-12 open |
| G-7 | The twelve incident guides | Engineering | met | All twelve are written and indexed in `docs/runbooks/README.md`. The people to call are G-8 |
| G-8 | Named people for incidents | Owner | blocking | "Not named" in every guide; FD-15, OD-W11-09 |
| G-9 | Somewhere for alerts to go | Owner (vendor) | blocking | No monitoring vendor is chosen; OD-W11-06 |
| G-10 | A load test and an expected volume | Owner; engineering | blocking | FIX-PROD-003 is IN PROGRESS: the scenarios run on a developer machine and in CI, not on Staging; the volume is OD-W11-10 |
| G-11 | Threat model and open security reviews | Engineering; owner | blocking | Both halves are written, the payment journey included (`docs/05-platform/security-threat-model.md`, sections 4 and 5). Open: the findings that wait for a decision (X-4) and the look at Production as created |
| G-12 | No requirement names the beta | Owner | blocking | OD-W11-10 open |

## 5. The fifteen refusals of the outline

`outline.md` section 5, read again on the date above. All fifteen still refuse.

0 met, 15 blocking, 0 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| R-1 | Production tools | Owner | blocking | RG-01, RG-06, RG-07, RG-08. Changed since the outline: the deployment tools now read a Production file and refuse to apply it while values are unset |
| R-2 | Real AI provider | Engineering; owner | blocking | RG-12. Found since: RG-34 refuses it as well |
| R-3 | Diagnosis release gate | Counsel | blocking | RG-11 |
| R-4 | Photo and video processing | Owner | blocking | RG-13 |
| R-5 | Automatic matching | Owner | blocking | RG-14 |
| R-6 | Contractor agreement | Counsel | blocking | RG-15 |
| R-7 | Background checks | Owner; counsel | blocking | RG-16 |
| R-8 | Live sign-in | Owner | blocking | RG-09 |
| R-9 | Message and sign-off wording | Counsel | blocking | RG-17. Changed: the sign-off statement and two homeowner screens refuse as well |
| R-10 | Warranty wording | Counsel | blocking | RG-18. Changed: now enforced by the records screens |
| R-11 | Safety lists and templates | Counsel | blocking | RG-11 |
| R-12 | Erasure | Owner; counsel | blocking | RG-31, RG-32 |
| R-13 | Email | Counsel; owner | blocking | RG-25. Changed: the adapter is built (FIX-ENG-006); the switch is off |
| R-14 | Staff applications | Owner; engineering | blocking | RG-10. Changed: the hosts are configured for Development and Staging; the live proof has not been run |
| R-15 | Real payments | Owner; CPA; counsel | blocking | RG-21, RG-22, RG-23. Changed: the provider is chosen and its adapter runs on test keys only |

## 6. Beta entry list

`docs/runbooks/diagnosis-slice.md`, "Beta entry checklist", nineteen items.

3 met, 16 blocking, 0 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| B-1 | Counsel's safety values | Counsel | blocking | Interim values in test environments only. RG-11 |
| B-2 | Approved recommendation codes and result templates | Counsel | blocking | Nothing listed. RG-11 |
| B-3 | Which AI result leads to which recommendation | Owner; counsel | blocking | Not decided; an unmapped result cannot be published |
| B-4 | The staff review screen in use | Owner; engineering | blocking | Built (FIX-OPSW-001, FIX-OPSW-005 DONE); not usable with real data under rule R-1. RG-10 |
| B-5 | AI provider terms and the switch | Engineering | blocking | Terms accepted 2026-11-14; the switch is still off. RG-12, RG-34 |
| B-6 | Which AI provider | Owner | met | Decided 2026-11-09 (OD-W2-01, `docs/execution/wave-2/founder-decisions-needed.md`) |
| B-7 | AI spending limit looked at again | Owner | blocking | $50 a month, "revisit before beta" (OD-W2-12) |
| B-8 | Photo and video limits | Engineering | blocking | One flat set of limits is wired; per-kind limits and audio types are open (B-17) |
| B-9 | The diagnosis process switched on | Engineering; owner | blocking | Built; refused in Production. RG-12, RG-13, RG-34 |
| B-10 | Homeowner sign-in transport; screening of sign-ups | Owner | blocking | OD-W2-10, OD-0011-1 open |
| B-11 | Erasure switched on | Owner | blocking | RG-32 |
| B-12 | Export format and counsel's confirmations | Counsel | blocking | Approach decided (round 15); values owed |
| B-13 | Minimum evidence and longest wait for a case | Owner | blocking | OD-DIAG-002-02, OD-DIAG-003-01 open |
| B-14 | No price estimates in the diagnosis | Owner | met | OD-W2-06 decided: no figures |
| B-15 | Staging run and smoke record | Engineering | met | Run 2026-11-22: 7 of 7, smoke 50 of 50 (run record in the same runbook). A later commit is not covered |
| B-16 | Inviting real people | Owner | blocking | The owner's call, after items 1 to 5 and 8 to 11 |
| B-17 | Size caps per kind, audio format, video format checks | Engineering | blocking | Open in the runbook |
| B-18 | One controlled real AI call, then the provider switched on | Engineering; owner | blocking | The call was made 2026-11-22; the switch was not turned. RG-12, RG-34 |
| B-19 | Confine the media tool and its storage key | Engineering; owner | blocking | TM-I-03, TM-I-04 open |

## 7. Founder decisions

The register in `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`; the timing in brackets is the register's.

1 met, 15 blocking, 1 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| FD-01 | Launch area (before pilot) | Owner | met | `FD-01-launch-corridor.md`; its sales-tax follow-up is section 8, item 18 |
| FD-02 | Trades and job types (before MVP) | Owner | blocking | Heating and cooling, plumbing, electrical decided (round 20); job types per trade open |
| FD-03 | AI confidence and human review (before beta) | Owner | blocking | Open |
| FD-04 | Approved do-it-yourself advice (before trust-first recommendations) | Owner | blocking | Open |
| FD-05 | Contractor classification and agreement (before supply activation) | Owner; counsel | blocking | Open. RG-15 |
| FD-06 | Licences and credentials (before activation) | Owner; counsel | blocking | Open |
| FD-07 | Insurance minimums (before paid pilot) | Owner; broker; counsel | blocking | Open |
| FD-08 | Background checks (before paid pilot) | Owner; counsel | blocking | Open. RG-16 |
| FD-09 | Quality suspension thresholds (before scaled supply) | Owner | blocking | Open; whether the pilot needs it is OD-W11-13 |
| FD-10 | Review window and payout release (before payments) | Owner | blocking | Open. A testing rule is in use (OD-W6-07 A); B is due before the paid pilot |
| FD-11 | Who is the merchant (before payment design) | Owner; CPA; counsel | blocking | Decided as an option (round 18); follow-ups F-1 to F-6 are due before real money, including who carries a lost dispute |
| FD-12 | Fee, minimum price, cancellation, refund (before paid pilot) | Owner | blocking | The 15% fee, its proportional refund and blocking a quote below the minimum are decided; cancelling free until the technician is on the way is decided (2026-12-26); the minimum price is a placeholder only, and the later cancellation fee is open |
| FD-13 | Warranty and insurance wording (before launch) | Counsel | blocking | Rule decided (round 19); wording and the guarantee question are open. RG-18 |
| FD-14 | Retention, deletion, consent (before beta) | Counsel | blocking | Rules decided; F-1, counsel's review, is due before the beta, and F-3 before the paid pilot |
| FD-15 | Support hours and incident people (before pilot) | Owner | blocking | Open. An incident opens a staff case (2026-12-26); hours, names and paging are open. RG-20 |
| FD-16 | Day 100, 200 and 300 targets (before launch) | Owner | blocking | Open; whether the pilot is "launch" is OD-W11-13 |
| FD-17 | Funding after Day 300 (later) | Owner | not checked | Not due before the pilot; nothing to read |

## 8. Answers owed by counsel, the accountant and the broker

The twenty items of `counsel-cpa-broker-tracker-draft.md`. The owner sent it on 2026-11-29 and reports the approach approved; the record says no value, list or wording came back (`counsel-round-30.md`).

0 met, 20 blocking, 0 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| T-1 | Terms of service and privacy notice text | Counsel | blocking | RG-19. Beta waits for it |
| T-2 | Safety templates, recommendation codes and wording | Counsel | blocking | RG-11. Beta waits for it |
| T-3 | Erased people in backups, and after a restore | Counsel | blocking | RG-02 |
| T-4 | Deletion at outside processors, and the proof | Counsel | blocking | FIX-PROD-005 |
| T-5 | Messages when related records are on hold | Counsel | blocking | RG-32 |
| T-6 | Licence and credential list per trade | Counsel | blocking | No technician can be activated |
| T-7 | Contractor insurance minimums | Counsel and broker | blocking | No technician can be activated |
| T-8 | Keeping licence, insurance and check documents | Counsel | blocking | RG-31 |
| T-9 | Contractor agreement wording | Counsel | blocking | RG-15 |
| T-10 | Which messages are transactional; email consent | Counsel | blocking | RG-25 |
| T-11 | Warranty wording and message previews | Counsel | blocking | RG-17, RG-18 |
| T-12 | Private feedback wording | Counsel | blocking | RG-17 |
| T-13 | Keeping message records and feedback | Counsel | blocking | RG-31 |
| T-14 | Whether any workmanship guarantee is offered | Counsel and owner | blocking | FD-13 F-2 |
| T-15 | Payment, refund and cancellation wording | Counsel | blocking | RG-23 |
| T-16 | Disputes and what evidence may be sent | Counsel | blocking | Real disputes |
| T-17 | Claims and remediation policy | Counsel and broker | blocking | Real claims; test lists only today |
| T-18 | Sales tax on repair, parts and fee | Counsel and CPA | blocking | RG-21 |
| T-19 | Payee identity and payout tax reporting | Counsel and CPA | blocking | RG-22 |
| T-20 | Keeping payment, tax and claims records | Counsel and CPA | blocking | RG-31 |

## 9. Outside suppliers

OD-W11-06. Engineering opens no account and holds no key.

0 met, 7 blocking, 0 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| V-1 | Sign-in (Stytch): live environment, terms re-read, keys | Owner | blocking | RG-09 |
| V-2 | AI (Anthropic): Production key with US processing | Owner | blocking | Terms accepted; key not sealed. RG-12, RG-34 |
| V-3 | Payments (Stripe Connect): live account, terms, keys, written answers on data handling | Owner | blocking | Chosen 2026-12-01 (`owner-decision-2026-12-01-payment-provider-and-platform-fee.md`). RG-21 |
| V-4 | Email (Resend): account, terms, sending domain, keys | Owner | blocking | Chosen in founder round 29. RG-25 |
| V-5 | Background checks: provider and terms | Owner | blocking | Evidence gathered (`background-check-vendor-evidence-2026-11.md`); none chosen. RG-16 |
| V-6 | Monitoring and alerts | Owner | blocking | None chosen. G-9 |
| V-7 | Hosting (Railway) and edge (Cloudflare): Production plan and resources | Owner | blocking | RG-01, RG-03, RG-04 |

## 10. Wave 11 decisions and gaps

`founder-decisions-needed.md`. "Met" here means the owner's decision is recorded, not that its work is finished.

6 met, 19 blocking, 0 not checked, 8 adopted by the lead.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| OD-W11-01 | Approve the package | Owner | met | Decided in founder round 28 |
| OD-W11-02 | Start preparation early | Owner | met | Decided in founder round 28 |
| OD-W11-03 | Production: whether, when, where, budget | Owner | blocking | Open in the Wave 11 register |
| OD-W11-04 | Product domain | Owner | blocking | Open in the Wave 11 register |
| OD-W11-05 | Backups and recovery | Owner | blocking | Open in the Wave 11 register |
| OD-W11-06 | Live suppliers and keys | Owner | blocking | Open in the Wave 11 register |
| OD-W11-07 | One tested build for all environments | Owner | blocking | Open in the Wave 11 register |
| OD-W11-08 | Independent security assessment | Owner | blocking | Open in the Wave 11 register |
| OD-W11-09 | Support hours and incident people | Owner | blocking | Open in the Wave 11 register |
| OD-W11-10 | Pilot shape, people, volume | Owner | blocking | Open in the Wave 11 register |
| OD-W11-11 | Real-money limits | Owner | blocking | Open in the Wave 11 register |
| OD-W11-12 | Pilot evidence | Owner | blocking | Open in the Wave 11 register |
| OD-W11-13 | Who signs, and what must close first | Owner | blocking | Open in the Wave 11 register |
| OD-W11-14 | One package for the advisers | Owner | met | Decided in founder round 28 |
| OD-W11-15 | Who approves releases and has access | Owner | blocking | Open in the Wave 11 register |
| OD-W11-16 | Where drills run | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-17 | What the load test measures | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-18 | Threat-model method | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-19 | Incident guide standard | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-20 | How switches are turned on | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-21 | Privacy test scope | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-22 | Minimum monitoring | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| OD-W11-23 | Database login and release step | Lead | adopted by the lead | Adopted by the lead under the standing delegation, not decided by the owner (`founder-round-28.md`) |
| G-DEP-003-1 | Edge protection rules for Production | Owner; engineering | blocking | RG-05 |
| G-DEP-008-1 | Where the database-change login is kept | Engineering | blocking | Open; engineering suggests keeping it on the API service for the pilot |
| G-DEP-008-2 | An approval cannot prove a person approved it | Owner | blocking | Open; a second account for engineering sessions is suggested before the first release |
| G-DEP-008-3 | The Production file would deploy every commit by itself, without an approval | Engineering | blocking | Open; changed with FIX-DEP-003 Part 2, before the first apply. Nothing applies the file today |
| G-PROD-004-1 | Privacy export holding a database connection while the file store works | Engineering | met | Files are read and written with no transaction open (`docs/implementation/G-PROD-004-1-plan.md`). Two partner calls of the same register entry must change before a real partner is connected; none is today |
| G-PROD-006-1 | Staff script for Production | Engineering | blocking | RG-07 |
| G-PROD-006-2 | A way to restart a stopped background job | Engineering | met | An event one consumer failed: `requestEventRedelivery`. An event that never reached the queue: `restartParkedEvent`, for the same administrators (owner decision of 2026-12-25). Both in `docs/runbooks/event-redelivery.md` |
| G-PROD-006-3 | A count of failed notices | Engineering | met | `fixora-worker` counts them by channel (`engagement.notification.failed_final` and `needs_person`, G-ENG-005-3). No alert uses the count yet: G-9 |
| G-PROD-006-4 | A signal for failing sign-ins | Engineering | blocking | Built where Fixora's own servers call the sign-in provider: the session check of the API and the staff sign-in, a log line for each failure, and a count that is not visible at today's log level (`docs/implementation/FIX-PROD-006-plan.md`, section 3.1). Still open: homeowners, contractors and technicians sign in from the browser straight at the provider, and that step leaves no signal at Fixora. No alert uses either yet: G-9 |
| G-PROD-006-5 | Monitoring of incoming payment reports | Owner; engineering | blocking | Built for test money (#1357): staff see a record under Job failures when expected reports stay away or a correctly signed one is refused. Still open: it messages nobody (G-9); the owner decides the wait, 60 minutes is a demo value (OD-W11-22); and a payment provider is switched on only once every `fixora-api` runs this version |

## 11. Requirements the sign-off waits for

The dependency line of `docs/requirements/wave-11/FIX-PROD-007.md`; status lines read on the date above.

5 met, 13 blocking, 0 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| FIX-DEP-003 | Production environment | Engineering; owner | blocking | IN PROGRESS, Part 1 of 2 |
| FIX-DEP-008 | Release and rollback | Engineering; owner | blocking | IN PROGRESS, Part 1 of 2 |
| FIX-PROD-001 | Restore from a real backup | Engineering; owner | blocking | IN PROGRESS, Part 1 of 2 |
| FIX-PROD-002 | Threat model | Engineering; owner | blocking | IN PROGRESS: Parts 1 and 2 of 3 are written, the payment journey included; Part 3, the look at Production as created, is open |
| FIX-PROD-003 | Load test | Engineering | blocking | IN PROGRESS, Parts 1 and 1b |
| FIX-PROD-004 | Failure drills | Engineering | blocking | IN PROGRESS: Parts 1 to 3 rehearsed on a developer machine and in CI |
| FIX-PROD-005 | Export and erasure test | Engineering | blocking | IN PROGRESS: the drill runs in CI |
| FIX-PROD-006 | Incident guides | Engineering | blocking | IN PROGRESS, Part 1 of 2 |
| FIX-PROD-008 | Turning the switches on | Engineering; owner | blocking | READY |
| FIX-VS-007 | Payment + payout foundation end-to-end | Engineering | blocking | IN PROGRESS |
| FIX-VS-008 | Completion -> Digital Twin learning | Engineering | blocking | IN PROGRESS |
| FIX-VS-010 | Transactional engagement/notifications | Engineering | blocking | IN PROGRESS |
| FIX-SEC-005 | Staff sign-in | Engineering; owner | blocking | IN PROGRESS; live proof waits for the owner |
| FIX-OPSW-006 | Staff dispatch screen | Engineering | met | DONE in the repository, 2026-12-25; no real staff data before the live proof of FIX-SEC-005, which has its own line |
| FIX-OPSW-007 | Staff credentials screen | Engineering | met | DONE in the repository, 2026-12-25; no real staff data before the live proof of FIX-SEC-005, which has its own line |
| FIX-OPSW-011 | Staff service-exceptions screen | Engineering | met | DONE |
| FIX-SVC-007 | Service part of that screen | Engineering | met | DONE |
| FIX-OPSW-008 | Staff payment screen | Engineering | met | DONE in the repository, 2026-12-31, for test money; no real staff data before the live proof of FIX-SEC-005, which has its own line |

## 12. Exit criteria of Wave 11

`outline.md` section 9.

0 met, 9 blocking, 0 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| X-1 | Production exists, matches the repository, no secret in the repository, no public data store | Owner; engineering | blocking | RG-01 |
| X-2 | A release approved by the owner, with its own database login and a rehearsed rollback | Owner; engineering | blocking | RG-08 |
| X-3 | A timed restore from a real Production backup; recovery targets recorded | Owner; engineering | blocking | The rules of the drill are written and tested (FIX-PROD-001 Part 1); no real backup exists |
| X-4 | Threat model written; every Critical and High finding fixed or accepted | Engineering; owner | blocking | 8 High findings in `security-threat-model.md`: 1 mitigated, 7 await an owner decision |
| X-5 | Load test at the stated pilot volume | Engineering; owner | blocking | not run: FIX-PROD-003 has the scenarios, and no volume is stated (OD-W11-10) |
| X-6 | Each outside service made to fail on purpose | Engineering | blocking | FIX-PROD-004 is IN PROGRESS: database, Redis, file storage, AI, email and payment failures are rehearsed on a developer machine and in CI, not on Staging |
| X-7 | Export and erasure of a made-up person, start to end | Engineering; counsel | blocking | In CI with a made-up person (FIX-PROD-005); not yet on Staging. Requests, jobs and own problem reports are in the copy (decided 2026-12-28); the other areas are open (G-PROD-005-3) |
| X-8 | Every incident guide exists with a named person | Engineering; owner | blocking | One guide missing; no person named |
| X-9 | This checklist complete and signed | Owner | blocking | Not ready to present |

## 13. Other open items the registers tie to real people or real money

The registers of Waves 2 to 12 were read item by item for what is still open and due before a payment provider is connected, the beta, the pilot, or real people or money. Items without such a deadline are not repeated here. Each stays open in its own register.

9 met, 112 blocking, 6 not checked.

| ID | What | Who acts | State | Evidence or reason |
| --- | --- | --- | --- | --- |
| Z-1 | G-COM-002-9: a payer can stay on hold after an unclear customer record | Engineering | blocking | "Blocks live keys". A staff command exists for test money. Still open: the sandbox run, nothing found after 23 hours, and two different answers, which no command settles: the payer or the company then stays held until an engineer acts. Since G-COM-002-28 that also happens when the first answer arrives during a repeat and differs |
| Z-2 | G-COM-002-10: a payout the provider never confirms | Engineering | met | Built and merged (FIX-COM-002 plan, Part 13) |
| Z-3 | G-COM-002-11: no new sign-up link for a contractor whose link lapsed | Engineering | blocking | Due before real payouts. Staff can make a new one for test money. Still open: the Stripe adapter withholds the call, and the sandbox run |
| Z-4 | G-COM-002-12: a disputed payout can drop out of sight | Owner; engineering | blocking | "Blocks live keys". Built for test money 2026-12-29: two people settle such a payout from the provider's own record (`owner-decision-2026-12-29-payout-outcome-by-two-people.md`). Still needed: the owner's confirmation of that rule, and the sandbox proof |
| Z-5 | G-COM-005-2: a dispute that arrives before its charge | Engineering | blocking | The stop is built and merged (FIX-COM-005 plan, section G-COM-005-2); its follow-up fix, pull request #739, is merged too. The payout after a dispute the homeowner lost is merged for test money (#740). Looked at again before live keys |
| Z-6 | G-COM-005-3: two reports at the same moment | Engineering | met | Built, merged and closed in the register on 2026-12-24: a report locks its payment first, and the last two races (a raise of a hold, and the reports of a retried payout) are raced as well |
| Z-7 | OD-COM-002-02: the list of refund reasons | Owner | blocking | Open |
| Z-8 | OD-COM-002-03: may staff charge for their own company | Owner | blocking | Decided for testing 2026-12-24; again before real money |
| Z-9 | OD-W6-21 B: contractors start their own payment sign-up | Engineering | blocking | Decided 2026-12-24. The company's own setup page and its two commands are on `main` for test money (FIX-CON-013, IN PROGRESS). Still needed: one company finishes the setup in the provider's test mode on Staging |
| Z-10 | OD-W6-06: cancellation and refund rules | Owner; counsel | blocking | Fee refund decided; after dispatch staff-assisted cancellation is wanted (founder direction 2026-12-28; read as staff cancelling, not built); who may cancel then, and the rest, open |
| Z-11 | Erasure halves of Service, Commerce, Fulfillment, Supply, Ecosystem and Operations | Counsel; engineering | blocking | Each domain only reports what it holds (G-SVC-DEL-1, G-COM-DEL-1, G-FUL-DEL-1, G-SUP-DEL-1, G-ECO-DEL-1, G-OPS-001-1). Periods: RG-31 |
| Z-12 | G-SVC-DEL-2: nothing knows which domains must answer an erasure | Engineering | blocking | Every domain is now named once as erasing, or as reporting what it still holds (`platform/retention/src/erasure-coverage.contract.test.ts`); none is exempt. Left: the drill of FIX-PROD-005 proves that each of them answered |
| Z-13 | G-DIAG-RET-1, G-HOME-RET-1, G-ID-RET-1, G-RISK-RET-1: tables without a keeping rule | Engineering | blocking | "Blocks real customers until that pass is done" |
| Z-14 | OD-HO-014-02: a homeowner's own problem reports in an erasure | Counsel | blocking | Asked with the tracker |
| Z-15 | OD-HO-021 H1: passkey changes without a server check | Engineering; owner | blocking | A decision record is due before the beta |
| Z-16 | OD-HO-018-02: the real app icon | Owner | blocking | "Release to real users"; placeholder letter today |
| Z-17 | OD-W4-08: what a booking commits a homeowner to | Owner; counsel | blocking | Wording due before real homeowners book |
| Z-18 | OD-W4-17: exact booking hours and days | Owner | blocking | Starting values decided; to be confirmed before real bookings |
| Z-19 | OD-SUP-003-01: a "revoked" state for credentials | Engineering | blocking | Due before any real technician; no such state in the Supply rules |
| Z-20 | G-TECH-009-1: nobody is prompted about a rejected job change | Engineering | blocking | The staff list (`GET /api/v1/manage/unconfirmed-rejection-paths`), the "Service exceptions" screen that shows it (FIX-OPSW-011, DONE) and its entry on the staff home page are on `main`. No message is sent to anybody. The gate is the lead's to close |
| Z-21 | OD-TECH-016-01: photos kept on a phone while offline | Owner; counsel | blocking | To be asked before the paid pilot |
| Z-22 | G-OPSW-009-4, G-OPSW-009-1: complaint, incident and claim outcome lists | Counsel; owner | blocking | Complaint and incident lists in test environments only; no claim outcome list is approved, so no claim can be decided |
| Z-23 | G-SEC-005-1: staff sign-in never tried against the live provider | Engineering; owner | blocking | Holds rule R-1. RG-10 |
| Z-24 | G-SEC-005-4: no limit on staff email codes | Engineering; owner | blocking | An answer is due before rule R-1 lifts |
| Z-25 | OD-ID-009-03: how often staff accounts are reviewed | Owner | blocking | Open; the review itself is built |
| Z-26 | OD-W12-10: how accurate the AI must be for real users | Owner | blocking | Open; blocks label reading and voice only |
| Z-27 | OUT-01: approved policy versions in the Production database | Owner; engineering | not checked | Twenty-one policies are declared in the code; their values live in a database that does not exist yet. The gate check lists them |
| Z-28 | Open "/security-review" boxes | Engineering | not checked | Fifteen requirement files hold an unticked box; each was not read against its pull request |
| Z-29 | The live state of Staging and Development | Engineering | not checked | This part contacts no environment; the last recorded smoke run is cited in B-15 |
| Z-30 | G-COM-005-4: two people to release a payout after a dispute | Engineering | blocking | Merged for test money (#744): whoever closed an item about a dispute may not release or repeat that payout. Still needed: a record of the refused try (Z-107), and a look at the rule again for real money |
| Z-31 | Sealed secrets: whether each holds the right value | Owner | not checked | The repository holds names only, by design |
| Z-32 | G-COM-004-1 (b) and (c): a card hold already placed is not released when a job is cancelled (paid pilot) | Engineering | blocking | Due before a payment provider is composed. New asks are refused; the old hold stays until a person acts. Decided for test money: the whole hold is freed by itself, with nothing charged, when work never started; otherwise a person decides (`owner-decision-2026-12-24-cancelled-job-card-hold.md`, narrowed by `owner-decision-2026-12-28-card-hold-only-before-work.md`; ADR-0023). Real money is a separate decision. Built in two parts (#910, #912); done in an environment once `docs/runbooks/card-hold-release.md` was followed there. "Blocks live keys": the sandbox run of a release that was sent and did not free the hold, and of the staff commands that end such a case (built for test money, FIX-COM-005 box 4); the charge for unfinished work (Z-100); and failure counts kept by one worker. A cancellation fee stays undecided |
| Z-33 | G-COM-006-1: a card hold that ends before it is charged: staff are told before and after (test money); the rule for what follows is open | Engineering | blocking | Due before a payment provider is composed |
| Z-34 | G-COM-006-2: how long payment webhook markers are kept | Engineering | blocking | Adopted at 30 days and active in the register of keeping periods (`webhook-receipt-marker`, `platform/retention/src/registry.ts`); expired markers are removed by the worker (`apps/worker/src/retention.ts`). Whether the line closes is the lead's to say |
| Z-35 | G-COM-006-3: a genuine payment event the system cannot read reaches a person | Engineering | blocking | Built (test money): staff get one item with the event's id, type and account. Still open: see it work at a real endpoint, and approve the text |
| Z-36 | G-COM-002-5: a lasting provider fault looks like an ordinary unclear call | Engineering | blocking | A counter or alert is owed before a provider is connected. Built 2026-12-29 (`docs/implementation/G-COM-002-5-plan.md`): a failed read by the API is counted by error code, and a refused or unreadable one, also one refused for a wrong key, shows under Job failures. Not yet seen with a real key: to be tried once in the environment where the provider is first switched on |
| Z-37 | G-COM-004-9: a payment report that matches no payment reaches a person only as a record | Engineering | blocking | Built and merged (#760, #772): each such report opens one item. Still open before a payment provider is composed: the item does not say which record at the provider it is about, nor the amount. Built 2026-12-29 (`docs/implementation/G-COM-002-5-plan.md`): the staff list of open items shows both |
| Z-38 | G-COM-004-10: how often an unclear payment call is read again | Engineering | blocking | To be checked against the provider's limits; the provider is chosen, the check is not recorded |
| Z-39 | G-COM-002-7: the contractor's account status decides whether a payment or a payout may start | Engineering | blocking | Built (test money; tested against the scripted provider). Still open: see the provider's report of a changed account arrive at the endpoint, and approve the two texts |
| Z-40 | OD-W6-21 C: contractor payment status read by the credentials domain, not confirmed by hand | Owner | blocking | Open before real payouts |
| Z-41 | OD-COM-003-02, with OD-COM-001-01: an approved change at the same or a lower price | Owner | blocking | "Live money". The charge is refused today and goes to a person |
| Z-42 | OD-COM-003-03: payments and refunds in a state with no way out | Owner; counsel | blocking | "Live money". Only the retry of a failed payout is decided |
| Z-43 | OD-W4-10, with OD-FUL-008-01: a no-show, and replacing a technician already on the way | Owner; counsel | blocking | Decided in part. Staff end a visit under way with `endVisitUnderWay`, by the staff script; no screen yet. Since G-FUL-002-1 the homeowner's own cancellation is refused then. No-shows and every cost are open |
| Z-44 | OD-W4-15: may the technician see the homeowner's photos | Counsel | blocking | Option decided; the consent wording is owed, and nothing is shown until then |
| Z-45 | OD-W4-09: what a technician may see of the customer | Owner; counsel | blocking | Area only today; with counsel since founder round 20. Recommendation A is built and off (2026-12-28): the address from acceptance until the work is completed, on made-up homes only. No name or phone: Fixora holds neither. Also for counsel: the end date for a forgotten visit, and the maps link. Before the switch goes on in Staging, testers are told to enter no real address. Gate RG-37 |
| Z-46 | OD-W12-04: consent for a technician's photo of a label | Owner; counsel | blocking | Open; made-up photos only until then; blocks label photos by technicians only |
| Z-47 | OD-W3-10: the one-page training outline | Owner | blocking | Due before the first real technician is activated |
| Z-48 | OD-SVC-004-01: a cancelled job does not end the technician's access by itself | Owner; engineering | blocking | Due before invited users; a person ends it today. The 2026-12-24 decision on the card hold did not answer this half |
| Z-49 | G-ENG-005-1: no record that a person dealt with a failed notice | Engineering | blocking | Due before invited users |
| Z-50 | OD-ENG-004-02, G-HOME-008-2, G-HOME-009-3: messages and house history in an erasure | Counsel; owner | blocking | Rows are kept until counsel answers. RG-32 |
| Z-51 | G-ENG-006-1, -2 and -3, G-HO-017-2: four gaps due before email is switched on | Engineering | blocking | They hold back email only. RG-25 |
| Z-52 | G-SEC-005-3: staff are signed out when their web service sleeps | Owner; engineering | blocking | An answer is due before the live staff sign-in proof. RG-10 |
| Z-53 | G-COM-005-7: a dispute that names no charge does not stop its payout | Engineering | blocking | "Blocks live keys". Built 2026-12-30 for test money: no payout is released or sent while such a dispute is open. The option is looked at again before live keys |
| Z-54 | G-COM-002-13: a contradicting payout or payment answer can be lost, and a second payout sent | Engineering | blocking | Built and merged (#815): the answer is kept, and a person is told. Still open before live keys: no alert fires when the job that compares the answers does not run, because its limit is not set (OD-DATA-007-01), or when it hangs, because the scheduler gives a job no timeout (G-COM-002-31). A contradicting answer from before #815 cannot be found again |
| Z-55 | G-COM-002-14: a second hold, raise or refund can be sent while the first may still succeed | Engineering | blocking | "Blocks live keys" |
| Z-56 | G-COM-004-9: an older `fixora-worker` refuses version 2 of the reconciliation event | Person with Railway access | not checked | Before version 2 is published in Production, see in Railway that only the new worker runs (`docs/implementation/G-COM-004-9-plan.md` section 6). GitHub's status is not enough there |
| Z-57 | G-OPSW-008-6: two staff refunds of one payment can be asked for in the short time before the first is recorded | Owner; engineering | blocking | To decide before live keys; does not block test money |
| Z-58 | G-COM-002-16: a hold, charge, raise or refund whose answer is lost, and that Stripe does not know, can never be cleared | Engineering | blocking | "Blocks live keys". Built 2026-12-29 for test money: two staff members end it. Built 2026-12-30 for test money: every one of these that Stripe answered with "pending", and a release of a hold (G-COM-005-44), can be asked about, and a person confirms what Stripe then shows. Still needed: the sandbox run, and an owner's answer for a request that stays "pending" for good |
| Z-59 | G-COM-002-17: after a stop, a refund's only item still says "declined" although Stripe answered that it was made | Engineering | met | Built and merged (#815). What real Stripe does is not tested |
| Z-60 | G-COM-002-19: a second payout is sent when a retry follows a reported failure before the first call has answered (proven) | Engineering | met | Built (FIX-COM-002 plan, Part 18). What real Stripe does is not tested |
| Z-61 | G-COM-005-9: payouts that get stuck and that no staff command moves | Engineering; owner | blocking | "Blocks live keys". Commands (test money) exist for "too busy" and "could not be reached", within 23 hours, and for a payout that Stripe refused or Fixora withheld, and for one that Stripe can show as paid or failed. A payout reported failed after a refused repeat may be retried when every attempt was answered; the register lists the kinds that still get stuck there, for example when that retry finds Stripe too busy (G-COM-005-19) |
| Z-62 | G-COM-005-12: a charge that worked although its attempt reads declined or unknown cannot be recorded | Engineering | blocking | "Blocks live keys". Built for test money: staff read the hold itself and a person confirms it (ADR-0019, ADR-0021). Still needed: the sandbox proof (Z-66), and the rule for a hold that ends before its charge (G-COM-005-14) looked at again for live money |
| Z-63 | G-COM-005-13: what a declined refund does at the provider is not proven | Engineering, with whoever holds the sandbox access | blocking | "Blocks live keys". Still needed: the sandbox run. Built 2026-12-29: two people settle a refund whose reference another refund holds; no further refund goes out before a staff member checked every earlier one at the provider, and a second person asks for it when the outcome was in doubt. What is left is point 1, for the sandbox run. Also G-COM-005-37: a refund that fails after it was recorded as paid. Seen in the sandbox on 2026-12-29 (ADR-0021, amendment about a request that never arrived): the lists show a new entry at once with our id, how a pending refund looks, and that a repeat gives the first answer back. Seen as well: a refund that fails later, with its events; every further refund of that charge is then refused (G-COM-005-40), and Fixora's returned fee does not come back (G-COM-005-41). Still to see: whether the provider can still pay a refund that it declined (point 1) |
| Z-64 | G-COM-005-5 and G-COM-005-8: the staff check of a payment's disputes has not run against the Stripe sandbox, and three rules taken for test money are to be looked at again | Owner; engineering | blocking | "Blocks live keys"; built for test money |
| Z-65 | G-COM-002-20: a payout report that names no request can go unnoticed when staff retry | Engineering | blocking | "Blocks live keys". Built (test money): a payout already known, one that names our request, and one that names nothing (part 3). Still open: the sandbox check of part 2, and the approval of the staff texts of part 3 |
| Z-66 | G-COM-005-11: what a declined charge does at the provider is not proven | Engineering, with whoever holds the sandbox access | blocking | "Blocks live keys". Still needed: the sandbox run of its six steps, and the check of the hold's own status that follows from it |
| Z-67 | G-COM-002-21: a payment after the work is completed, for the company that did it | Engineering | met | Built and merged (#864, and its open end with #883). Tried with a scripted provider only |
| Z-68 | G-COM-002-22: a payment made before a job was taken back or cancelled can still be held and charged | Engineering | met | Built and merged (#883). What is left, a job taken back during the call, is Z-79 |
| Z-69 | G-COM-002-23: a refund of a closed or cancelled job was recorded and never sent | Engineering | met | Built and merged (#877). Not tried with real Stripe. The sandbox run stays open in Z-63 |
| Z-70 | G-COM-005-15: a hold of another amount than asked ends in no state | Engineering | blocking | "Blocks live keys". Built and merged for test money (#858). A wrong hold that was charged can be recorded and refunded since 2026-12-29 (Z-71). Two holds for one request, and a hold told of without its name, can be ended by two people since 2026-12-29. Still needed: the sandbox proof, and a way out for a hold that names no request (register) |
| Z-71 | G-COM-005-16: a charge or a refund of another amount than asked has no way out | Engineering | blocking | "Blocks live keys". Built for test money 2026-12-29 for a charge: two people record what was charged, and what is above the approved price is owed back by a refund. Still needed: an owner's rule for the company's pay after such a charge (until then it waits), the wording, and the sandbox proof (Z-66). Residual: when the provider keeps a dispute of such a charge open, or its list does not show a dispute that was reported (`MISSING_DISPUTE`), the charge stays undecided. Then no refund goes, and a newer payment of the job is not charged, until the commerce lead decides |
| Z-72 | G-COM-005-17: what the provider shows for a refund that was sent more than once and then refused, or made for another amount | Engineering, with whoever holds the sandbox access | blocking | "Blocks live keys". The way out is built for test money (2026-12-29): two people settle it from the provider's own record. Still needed: to see in the sandbox run (Z-63) that the record looks as expected. Seen on 2026-12-29: a repeated request gives the first answer back unchanged, so an old "paid" can come after a report that the refund failed. Fixora no longer records it then |
| Z-74 | G-HO-013-H5-1: a hold that the card provider will not raise has no way to another card | Engineering | blocking | "Blocks live keys". Part (i), a new hold in place of the old one, is built for test money (2026-12-29). Two staff members settle a replaced hold that is said to be charged, a new hold of another amount, and each hold of a request that named several. Left: the owner's rules for a new total no card holds (OD-COM-001-01) and for two charges of one job, and a way out when several holds are reported for a new request that was already ended as "it never arrived", one of them said to be charged. #1275 must be on `main` before live keys |
| Z-75 | G-HO-013-H5-2: Stripe's incremental authorization on Fixora's pricing | Owner; engineering | blocking | "Blocks live keys". Written answer owed (ADR-0021), and one sandbox run. On the sandbox account it is not available (2026-12-29): raises are switched off in code, so a job with approved extra work cannot be paid until this or G-HO-013-H5-1 is solved |
| Z-76 | G-COM-002-30: an answer from before migration 0152 that contradicted its record was never kept | Engineering | not checked | Before live keys: confirm that no real payout request is older than that migration |
| Z-77 | G-COM-002-25: a refused refund that is later reported as declined can never be asked for again | Engineering | met | Built and merged. A refund that was tried twice, or whose try has no clear answer, still counts after "declined" until two people free it: Z-88. What real Stripe sends stays with Z-63 (G-COM-005-13, point 1) |
| Z-78 | G-COM-002-26: a refund is still sent when the payment becomes disputed after staff asked for it | Engineering | blocking | Built and merged for the named case: it is asked again just before the send. A dispute report that is being saved is waited for since 2027-01-01. Still open: refunds while a dispute is unclear, with a rule that the owners decide before live keys. Not tested with real Stripe. A dispute reported after the send cannot be stopped |
| Z-79 | G-COM-002-27: a charge for a job that was taken back or cancelled before its work was completed | Engineering | blocking | "Blocks live keys". Built for test money 2026-12-30 (#1291): staff get one item, also when the job ended after the charge, and it stays until the homeowner has everything back or the work reads completed. Giving everything back takes two refunds (OD-COM-003-01). Still needed: the approved wording, and the owner's rule for what a company is paid when work was started and not completed (also Z-100) |
| Z-80 | G-COM-002-28: a second, different customer record or company account can go unnoticed when the server stops at the wrong moment | Engineering | blocking | "Blocks live keys". No money moves. Built and merged: the second one is kept and a person is told, also after a stop. Still open: an answer that never reached Fixora's database; a record staff saw by looking and then did not confirm; a first answer that is kept but that no page shows (register) |
| Z-81 | OD-COM-002-06: one person can receive a company's setup address and later release its payouts | Owner | blocking | To be answered before live keys. Since 2026-12-29 the server refuses it for test money (option B). One administrator role still holds both permissions |
| Z-82 | G-COM-005-21: a charge tried twice with different fees, and made after all, cannot be recorded | Engineering | blocking | "Blocks live keys". Built for test money 2026-12-29: the read keeps the fee that the provider names on the charge, and the split follows the try for the charged amount that asked for exactly that fee. A fee that fits no such try, or no fee after tries at different rates: since 2026-12-30 two people record the charge with no fee, no payout follows, and the company's pay waits. Still needed: the sandbox proof that Stripe names it (Z-66) |
| Z-83 | G-COM-005-23: a payout the provider was too busy for stays stuck when whoever released it also asked for a check of its disputes, or closed an item about one | Engineering | blocking | "Blocks live keys". Built 2026-12-29 for test money: a third person who judged nothing may send it again. The rule is a recommended option, so an owner looks at it again before live keys |
| Z-84 | G-COM-005-24: a new card can be charged although the old, wrong hold is reported as charged afterwards | Engineering | blocking | Built for test money 2026-12-28: no other card is held or charged for the job once the old hold is said to be charged, and the last alert about it stays. A false report can be set aside by two staff members (FIX-COM-005 box 4). Since 2026-12-29 the first charge of a payment looks for such news about its own hold too, and the homeowner's page says that it is being checked. Still needed: the sandbox proof (Z-66), the wording, and an owner decision on a dispute without a charge at the provider |
| Z-85 | G-COM-005-25: a raise, a charge or a refund the provider did not take can be sent again without a time limit | Engineering | blocking | Built for test money 2026-12-28: 23 hours from the first try, by the database's clock, checked in the claim; after that nothing is sent. Still needed: the sandbox proof (Z-66) |
| Z-86 | G-COM-005-26: a payout with a request that Stripe never answered cannot be started again | Engineering | blocking | "Blocks live keys". Refused for safety, so nothing is paid twice; the contractor waits. Built for test money 2026-12-29: one staff member reads the provider's record, another one confirms it. Still needed: the owner's confirmation of that rule, and the sandbox proof (Z-66) |
| Z-87 | G-COM-002-31: nobody is told when a payment check keeps failing | Engineering | met | Built and merged: staff see one record under Job failures. They must open the list, no message goes out (OD-W11-22). What the count leaves out is in its plan (`docs/implementation/G-COM-002-31-plan.md`). A worker that does not run at all, and a payment check that hangs, stay with Z-54 |
| Z-88 | G-COM-002-29: a refund that was tried and not paid cannot be given up | Engineering | blocking | "Blocks live keys". Built for test money on 2026-12-29: each case has an end, proven by test. Two people confirm with the provider's record that such a refund took nothing, and a declined one that was too large stops counting once its item is closed as not owed. Still needed: the sandbox run (Z-63), and the owner's answer whether two people may do this with real money |
| Z-89 | G-COM-002-32: a refund that was sent again and paid while a dispute was recorded has no item that says so | Engineering | blocking | Built for test money 2026-12-28: a second item says that the money went out |
| Z-90 | G-COM-005-27: a wrong hold could be ended and a new card held when only a dispute said the old one was charged | Engineering | blocking | "Blocks live keys". Built for test money. The alert on the payment when the dispute comes after it ended is built too (2026-12-28). Still needed: a dispute that names only the charge |
| Z-91 | G-COM-005-28: a payment with a refund that took nothing could never release its payout | Engineering | blocking | "Blocks live keys". Built for test money. Still needed: a way out for a refund Stripe could not be reached for, that is unclear, or that was sent twice |
| Z-92 | G-COM-005-29: a hold whose answer and report disagree, or whose request number was already used, has no way out | Engineering | blocking | "Blocks live keys". Built 2026-12-29 for test money: two people end it on the provider's own record. The cases without a command are named in the register; in them no money moves, the homeowner cannot enter another card, and the alert stays open |
| Z-95 | G-COM-005-32: a payout that failed cannot be paid again when Stripe's report beat its answer to the repeat | Engineering | blocking | Built for test money 2026-12-28: judged by the last answer; paid again only when every payout that was made has failed |
| Z-96 | G-OPS-004-10: nobody is paged for a recorded incident, such as an injury | Owner | blocking | Recording one opens a case that the staff home names first (G-OPS-004-9). Staff see it only when they look; no email, text message or page is approved or built |
| Z-97 | G-HO-004-1: which answers to a safety question stop a case, and what the household is then told, is not decided | Owner and counsel (OD-W2-04); then Engineering | blocking | Blocks the beta; gate RG-36. Built 2026-12-28 (amendment A-58): a yes always reaches a person, first in the lists and with a notice on the staff home, and the reviewer reads the answers. Open: the list of answers that stop a case, the final questions and wording, and paging (Z-96) |
| Z-98 | G-HO-CONSENT-1: a person whose photo, voice or privacy consent was given under an earlier wording is not asked again, and a second grant records no newer version | Engineering | blocking | Due before real consent wording is released. The version is recorded with a new consent and is in the consent history; renewing it needs a server change (`domains/customer-identity`). Not built |
| Z-99 | G-COM-002-33: an unclear look at an ended refund can hold back the rest of the payment | Engineering | blocking | "Blocks live keys". Built for test money. Built 2026-12-30 for test money: one that was shown as pending is asked for by the provider's own number. Still needed: an owner's answer for a refund that is never shown clearly. Fails closed: no money goes out twice |
| Z-100 | G-COM-004-1: staff can charge a part of a card hold for a job that ended after work was started | Owner and counsel; then engineering | blocking | "Blocks live keys". Built for test money 2026-12-28: two people, a reason, a record of the job, never more than the hold or the approved price, once. Still needed: the approved words for the homeowner and the legal side; a message to the homeowner; how the company is paid for it (the payout stays refused); an open support line for objections; and the sandbox run of a charge below the hold, which must free the rest |
| Z-101 | G-COM-005-33: a card hold could be made for a price that the payment page did not show | Engineering | blocking | "Blocks live keys". Built for test money 2026-12-29: a hold, and raising it, names the approved scope that the homeowner saw, and is refused when another one stands. Still needed: the approved wording |
| Z-102 | G-COM-005-34: disputes of a payment that was partly refunded | Engineering | blocking | "Blocks live keys". Built for test money (#1160, #1203). Still needed: the sandbox proof, how the item of a payout ends when the bank gave a part back and the rest was refunded (with Z-106), and an owner's answer for the disputed part |
| Z-103 | G-COM-005-40: a refund the provider cannot return to the card needs an owner's rule | An owner's rule | blocking | "Blocks live keys". Seen in the sandbox on 2026-12-29. Built for test money: two people record that it was given back another way, and Fixora moves no money by it. Left: which way is allowed and who does it. Until then nobody uses it for real money |
| Z-104 | G-COM-005-41: Fixora's fee stays returned when a refund fails later | Engineering | blocking | "Blocks live keys". Seen in the sandbox on 2026-12-29. Built for test money: staff see what the provider says Fixora kept. Shown in test mode on 2026-12-30 with a full test key. Left: the same read with a restricted key, and an owner's answer on whether the company gives that share back. The company is not paid too much by a payout |
| Z-105 | G-COM-005-42: a refund made by hand at the provider, recorded and then failed, cannot be taken out of the record | Engineering | blocking | "Blocks live keys". It fails closed: it does not count as given back and no further refund goes out, but the payment stays held. Built for test money 2026-12-30 (#1254). One that is paid once more after that stays with a person |
| Z-106 | G-COM-005-6: who bears the loss and the fee when a homeowner wins a dispute | Owner; counsel | blocking | "Blocks live keys". The company's payout stays refused, and staff have an item that says so. When the payout went out before the dispute, nothing takes it back |
| Z-107 | G-COM-005-10: a refused second-person try leaves no record | Engineering | blocking | Due before real money. The refusal itself is safe |
| Z-108 | G-COM-005-20: a request whose own answer and the provider's record name different amounts | Engineering | blocking | "Blocks live keys". Built for test money: two people settle a charge and a refund. Still needed: the sandbox proof |
| Z-109 | G-COM-005-35: what Fixora learns when a company's bank account changes later | Engineering | blocking | To be decided with the sandbox run before payouts are switched on |
| Z-110 | G-COM-005-36: how many card setups and refused cards one person may have | Owner (OD-SEC-002-01); then engineering | blocking | No limit is set, and none is assumed |
| Z-111 | G-COM-005-38: two refunds for different reasons can read as one | Engineering | blocking | Due before live keys. The amount still owed can read wrong and no alert says so. Fixora asks for no more than the charge, as far as it knows |
| Z-112 | G-COM-005-39: records whose order rests on the clock | Engineering | blocking | Built for test money for the order of refunds and checks (#1290). Still needed: the lead's look at the other places that order by time |
| Z-113 | G-COM-005-43: the list of waiting pay reads every given-back charge of a company | Engineering | blocking | "Before live keys". Speed only |
| Z-114 | G-COM-005-45: more was given back than Fixora can record | Engineering | blocking | "Before live keys". Refunds and the payout stay held, and staff see the refund. The customer's total reads too low |
| Z-115 | G-COM-005-47: money given back another way, beside a refund made by hand | Engineering | blocking | Built for test money (#1310). What is left is Z-114 |
| Z-116 | G-COM-005-49: the order of refund records when the clock is set back | Engineering | blocking | "Before live keys". The amount still owed can read wrong and no alert says so. Fixora asks for no more than the charge, as far as it knows |
| Z-117 | G-COM-005-50: when a closed refund opens again | Engineering | blocking | "Before live keys", with Z-116. Whether it opens again does not always follow what staff said |
| Z-118 | G-COM-005-51: a request for a hold whose lost answer was found later, with more than one hold named | Engineering | blocking | Built for test money (#1337): two people settle it. Looked at again before live keys |
| Z-119 | G-COM-005-52: an item about the setup of a company's account is ended by one person | Engineering | blocking | "Before live keys". No money moves by it. Two people are the better rule, as for a customer record |
| Z-120 | G-COM-005-53: who had a part in a request before the two-person rule was deployed | Engineering | blocking | "Before live keys". The version with the rule has to run in every process before the first live key is set |
| Z-121 | G-COM-005-54: a payout that did not pay was never seen in the provider's list | Engineering | blocking | "Before live keys". Still needed: seen once at the provider |
| Z-122 | G-COM-005-55: one record stands for all companies whose payouts are not compared | Engineering | blocking | "Before live keys". A second company that fails does not show |
| Z-123 | G-COM-005-56: whose a payout is, when that is not clear | Engineering | blocking | Built for test money (#1349): nothing goes out, each payout has an alert, and two people settle it. Looked at again before live keys |
| Z-124 | G-COM-005-57: the alert that a company's pay waits, for a job that ended | Engineering | blocking | Built for test money (#1349). Looked at again before live keys |
| Z-125 | G-COM-005-58: a way out when the provider's data changes after two people have settled a payout | Engineering | blocking | "Before live keys". Nothing is sent and the alert stays open, but staff cannot end it. A rule for two people is needed |
| Z-126 | G-COM-005-59: a new hold that was declined and is reported as made | Engineering | blocking | Built for test money (#1344): an alert of its own, and two people settle it. Still needed: seen once in the sandbox, where possible |
| Z-127 | G-COM-005-60: another hold is reported under the number of a decided request | Engineering | blocking | Built for test money (#1344). Left: a report in the moment between a saved answer and its use, when the process stops there, is told later |
| Z-128 | G-COM-005-61: the checks of payouts read whole tables | Engineering | blocking | "Before live keys". Speed only |
| Z-129 | OD-W12-06: counsel's wording of the consent for voice input | Counsel; owner | blocking | Open. It blocks voice input only: Wave 12 does not hold the paid pilot (`docs/execution/wave-12/execution-sequence.md`). The rule, a consent of its own, was decided on 2026-12-28. Until the wording exists nobody can give the consent and voice input stays off (PR-14) |
| Z-130 | FIX-CON-011 plan, G-5: a change of a member's roles must name the roles it was based on | Engineering | blocking | The server takes `expected_role_keys` as an optional field. Before the first Production release: the Contractor page sends it, then the server requires it |

## 14. Refusals that stay

The gate check lists these apart and does not count them. Every entry of its register that is not a gate has one row here, so nothing it finds is missing from this list; the `N-` lines matched a search word, and a person judged that none holds a release back. The check itself refuses an `N-` line only when the line, or the branch it opens, refuses by environment in words it knows (added 2026-12-29). The first two are the permanent refusals of `outline.md` section 5. The others were found by the new search. The lead has classed PR-01 to PR-10 as refusals that stay (PR-10 was added by FIX-DIAG-013 and confirmed on 2026-12-24); that is a lead classification, not an owner decision, and the outline's permanent list stays at two. PR-11 (registered 2026-12-26) and PR-12 (registered 2026-12-28, after its code) are of the same kind: a value marked as a sample is refused in Production. Their class is an engineering classification, not an owner decision. PR-10 does not settle the reading of real technicians' photos: in any environment other than Development that still needs its own approval, for privacy (OD-W12-04) and for whether the provider terms accepted under OD-W2-09 cover such photos, and it is not decided.

| ID | Refusal | Kind |
| --- | --- | --- |
| PM-01 | An injected AI provider is refused in Production | Permanent (outline section 5) |
| PM-02 | The controlled real-provider run is refused in Production | Permanent (outline section 5) |
| PR-01 | A Production process refuses to start on a database ahead of its build | Protection |
| PR-02 | Production migrations need the separate migration login | Protection |
| PR-03 | Test fixtures are never composed in Production | Protection |
| PR-04 | The scripted test partner is never composed in Production | Protection |
| PR-05 | The marketing test mode is refused in Production | Protection |
| PR-06 | Production refuses test values, self-approval, and deciding a claim one opened or a card hold charge one proposed | Protection |
| PR-07 | The fixture sign-in and unprotected staff access work in local Development only | Protection |
| PR-08 | Outside Production, email goes to the provider simulator only | Protection |
| PR-09 | Plain local addresses are accepted in Development only | Protection |
| PR-10 | A technician's label photo is read as synthetic test data in Development only; reading real photos elsewhere is not decided and needs its own approval | Protection |
| PR-11 | A sample minimum job price sets no minimum in Production | Protection |
| PR-12 | A sample rule for a homeowner who cannot be reached closes no job in Production; the numbers of the rule are not decided | Protection |
| PR-13 | A sample support contact is neither approved, used nor shown in Production; the real contact is not decided (RG-20) | Protection |
| PR-14 | The draft wording of the voice input consent can open nothing; nobody can give that consent until counsel's wording exists (OD-W12-06) | Protection |
| PR-15 | A message to a customer cannot be made to fail on purpose in Production; the drill for it exists for Development and Staging only and is off | Protection |
| OUT-01 | A policy with no approved, active version in the Production database refuses what it governs | Outside the repository (line Z-27) |
| OUT-02 | Without an approved list of claim outcomes, complaint categories or incident reasons, the command that needs it refuses | Outside the repository |
| OUT-03 | A notice without an active template is not sent, and a trial without approved variants does not start | Outside the repository |
| N-01 | Development-only logging and runtime switches | Neutral |
| N-02 | Lists of environment names, help texts and messages | Neutral |
| N-03 | Empty values that mean empty | Neutral |
| N-04 | Names that match a search word only | Neutral |
| N-05 | Refusing defaults the deployed application replaces with the real reader | Neutral |
| N-06 | Settings that are empty on purpose | Neutral |
| N-07 | One person's approval of one technician's service profile: the ordinary rule before that step | Neutral |

# FD-13 Warranty and Insurance Advisory Language

| Record | |
|---|---|
| ID | FD-13 |
| Register timing | Required before launch (`master-business-plan.md` section 16) |
| Decided | 2026-11-23, at the level of what Fixora records and says; the wording itself is not decided |
| Decided by | Founder (Nawaz), founder round 19 (`founder-round-19.md`), question OD-W7-04 of `docs/execution/wave-7/founder-decisions-needed.md` |
| How | Structured interview: the question gave the background, the options and their trade-offs; the founder chose one option |
| Status | DECIDED at the level of rules; the WORDING stays OPEN behind the counsel gate below |

## Background

The business plan sets the direction: warranty and insurance guidance is "advisory information only; never definitive coverage determination" (section 8.12), and "warranty/insurance outputs remain advisory" (section 11.2). Its risk register lists misguided warranty advice as a trust risk. Until this decision no warranty record or warranty wording existed on `main`: FIX-HOME-001 deferred the `Warranty` and `Manual` entities to FD-13, and FIX-HO-003 proves by a source scan (AC-10) that no warranty coverage statement is shown.

## Decision

1. **What is recorded.** Fixora records only the warranty information the homeowner types in, labelled as the homeowner's own entry. Nothing is inferred, imported or computed into a warranty record in Wave 7.
2. **What is shown.** The dates the homeowner entered are shown. Fixora never says or implies that a repair is covered, not covered or claimable.
3. **Insurance.** Fixora says nothing about the homeowner's insurance.
4. **Wording.** Interim wording is for testing only (Development, Staging, the internal alpha), labelled "INTERIM — pending counsel review" in the manner of founder round 16. Counsel approves the wording before any real user sees it.

## Options considered

| Question | Options offered | Chosen |
|---|---|---|
| What warranty content Wave 7 carries (OD-W7-04) | (A) homeowner-entered facts only, dates shown, no computed coverage state, no insurance content, interim wording in tests; (B) A plus a computed "expiring" reminder; (C) A plus a "may be covered, check with ..." routing prompt; (D) no warranty content in Wave 7 | A |

Sub-questions (iv), whether technicians or contractors make warranty statements through Fixora and whether a Fixora workmanship guarantee is part of the offer, were not put as separate choices; under statement 2 no such statement is shown.

## Consequences (engineering reading)

- **FIX-HOME-009** (Home Intelligence: warranty and maintenance records, added by correction W7-C6) records homeowner-entered warranty facts with provenance `USER_PROVIDED` (status `REPORTED`); it computes no coverage state. Whether the specification's `UNKNOWN -> ACTIVE -> EXPIRING -> EXPIRED` machine is exercised beyond holding dates is for its plan, and no expiry state is shown to the homeowner as a coverage statement.
- **FIX-HO-016** shows the homeowner's own entries with a "you entered this" label and their dates, and never a coverage, claim or insurance statement. FIX-HO-003's no-warranty-wording scan is replaced by a scan against the approved wording list, never removed.
- **Notifications.** No warranty-expiring message is sent in Wave 7 (no computed reminder; OD-W7-10 stays open).
- **Release gate.** The release composition refuses interim warranty wording for real users, as it does for interim safety wording.

## Follow-ups

| ID | Follow-up | Owner | Needed by |
|---|---|---|---|
| F-1 | Counsel wording for warranty labels and any disclaimer (counsel annex `counsel-annex-messaging-2026-11.md`, OD-W7-13) | Founder sends; counsel answers | Before any real user sees warranty content |
| F-2 | Whether Fixora offers any workmanship guarantee, and what technicians may say about parts or workmanship warranties | Founder (commercial), with counsel | Before the paid pilot |
| F-3 | Whether a computed expiry reminder or a "may be covered" routing prompt is ever offered (options B and C) | Founder with counsel | Not scheduled |

## Counsel status

Required before release. Statements 1 to 3 are the founder's business position; the wording that expresses them, and any disclaimer, waits for counsel (statement 4).

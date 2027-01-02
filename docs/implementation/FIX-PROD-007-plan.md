# FIX-PROD-007 - Plan and Implementation Record (Paid-pilot readiness checklist), Part 1 of 2

**Requirement:** `docs/requirements/wave-11/FIX-PROD-007.md` (Wave 11, sequence 09 of 9, P0; owner platform).
**Branch:** `req/FIX-PROD-007-readiness-checklist`.
**Review tier:** STANDARD (operating model section 13.3): a document and a read-only script. No gate, refusal, product code, contract, migration or deployment configuration changes.
**Decision rule:** no founder, legal, tax, insurance or commercial value is set, nothing is waived and no item is marked met without its evidence read in the repository.

## 1. Two parts

| Part | Primary flow | Contents |
| --- | --- | --- |
| 1 (this branch) | Steps 1 to 4 | The checklist document and the executable gate check |
| 2 | Steps 5 and 6 | The pilot evidence (OD-W11-12) and the owner's go or no-go record (OD-W11-13). Waits for the sign-off dependencies, the owner, counsel, the CPA, the broker and the vendors |

The requirement is IN PROGRESS after Part 1 merges; DONE only with Part 2.

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The document | `docs/execution/wave-11/paid-pilot-readiness-checklist.md`: a plain-language first page, then the full tables. States: **met** (evidence read in the repository), **waived in writing** (an owner's record naming the risk), **blocking**, **not checked** (with the reason), and **adopted by the lead** (under the standing delegation, not decided by the owner; counted apart, never as met) | A generated document: evidence and owners are read by a person |
| D-2 | The check | `node scripts/release-gates/check.mjs`: it searches the code and the Production configuration for everything that looks like a gate and compares each find with `scripts/release-gates/register.json`. A find the register does not hold is reported and blocks | A hand-kept list the script only prints: a new refusal would stay invisible, which is the risk the outline names ("Ready can drift") |
| D-3 | How a find is identified | File and exact code line (comments removed, spaces collapsed) with its count, never a line number. An edit above a gate does not break the register; a second copy of a registered line is found | Line numbers |
| D-4 | Classes | **gate** (refuses or is unset today, blocks), **permanent** (only the two outline section 5 names), **protection** (a stricter Production rule nobody plans to lift, found by this search; a lead classification), **outside** (a value the repository cannot show, such as an active policy version), **neutral** (matched the search, refuses nobody). Each entry carries its reason | Extending the outline's permanent list silently |
| D-5 | A register entry that no longer matches | Reported and blocks: a gate was lifted or a protection was removed, and a person updates the register and the checklist in the same change | Ignoring it |
| D-6 | The document and the check agree | Every open gate has one row (`RG-nn`) in the checklist that is not marked met; a missing row, or a row for a gate that does not exist, blocks | Trusting two lists to stay equal |
| D-7 | Output | File, line, the register's words. Never a code line, a value or a variable's content. No network, no process started, no environment read, no file written | Printing the matched line |
| D-8 | Exit codes | 0 nothing blocks; 1 something blocks; 2 the check could not read what it needs | Treating an unreadable file as no findings |
| D-9 | CI | Not a CI check in this part (instruction for Part 1). Its unit tests run with the other script tests and use fixtures only, so a new refusal elsewhere never fails another person's pull request | Requirement step 3 asks for CI: raised as an open point (section 5). **Amended 2026-12-29:** the register is held current in CI; see the last note |

## 3. What the check reads

- `apps`, `domains`, `platform` and `packages` source without tests, test support, fixtures, generated code and build output: the word "production", comparisons with and lists of the other environments, switch constants left empty, refusing stand-ins, a fallback to a list nobody configured (`UNCONFIGURED`), a refusal thrown until something is approved (`*_NOT_APPROVED`, `*_OWNER_APPROVAL_REQUIRED`), release checks, `unresolved(...)` values, declared policies, deferred retention, text marked as a placeholder.
- `deploy/railway/production.json`, `deploy/cloudflare/production.json`, `deploy/cloudflare/r2/production.json`: every `null`, every adapter that is off, and every setting Staging has and Production does not (names only).
- `platform/security/edge/baseline.json` and `deploy/railway/promotions/production/`.
- `scripts/`: environment lists that leave Production out.

## 4. Proof

Unit tests over fixtures for each rule, and by hand on this repository (recorded in section 6): a new refusal, a new placeholder constant and a new unset Production setting are each added, found and removed.

## 5. Limits and open points

1. **CI (open).** The requirement's step 3 and its second acceptance criterion ask for the check in CI; Part 1 was told not to add it. It exits 1 while any gate is open, so a CI step would have to run it only for unregistered, stale or disagreeing entries, or accept the exit code until the pilot. To be settled with the lead before Part 2; the criterion stays unticked. **2026-12-29:** the first way is built (last note).
2. **What the search cannot see.** A refusal that uses none of the searched words, such as a lower-case constant or a rule that lives only in a database; an active policy version (`OUT-01` lists the policies declared); whether a sealed value is right; and whether approved wording has replaced a placeholder that stays in the code for tests. Also not found:
   - an environment map that simply has no Production entry;
   - a switch written as an empty `{}` (found since 2026-12-29);
   - a setting that exists only in `deploy/cloudflare/staging.json` (the Staging comparison reads the Railway files only);
   - a refusal thrown with another ending, such as `_UNDECIDED`, `_UNCONFIGURED` or `_NOT_CONFIGURED`. Those in the tree were read by hand on 2026-12-24: they belong to payments (`RG-21`), job results (`RG-35`), marketing (`RG-26`), policy versions (`OUT-01`), or to a list the start-up code already supplies. Two have no line of their own: a missing notice template (`ENGAGEMENT_TEMPLATE_NOT_CONFIGURED`, data in the database) and a trial with no approved variants (`INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED`). A new one would not be reported. (Found since 2026-12-29; both have an entry, `OUT-03`.)
   - an approval refusal thrown through a variable instead of directly inside `AppError(...)`;
   - a test for an environment that another file exports, where it is used. Its own line is found; inside one file a name is followed (2026-12-29);
   - a placeholder held in an object, such as `const zzPlaceholder = Object.freeze({...})`, and a placeholder that is only the key of an object;
   - whether a line registered as neutral refuses, when it refuses by what it gives back (`return env === 'production' ? [] : [...]`), through a variable, or by something other than the environment (`throw new AppError(X_UNDECIDED)`). The line is found and needs an entry; that `neutral` is wrong for it only a reviewer sees.
3. **The protections (`PR-01` to `PR-09`)** stay. This is a lead classification (2026-12-24, with the independent reviewer's agreement), not an owner decision. The outline's permanent list stays at two.
4. **"Holds back"** (beta, pilot, or neither by itself) is engineering's reading of the source records. The owner decides which locks the pilot needs (OD-W11-13); until then every gate counts as blocking.
5. **The outline is not edited.** Its section 5 stays the 2026-11-27 reading; section 5 of the checklist records what changed.
6. **For Part 2: a written waiver and the exit code.** Today a gate marked "waived in writing" causes no disagreement but still counts as open, so the check exits 1. Part 2 must decide whether a waiver with an owner's record lets the check exit 0, and how the check would verify that record, or whether a waived gate blocks until the owner signs past it.
7. **For Part 2: `PERMANENT_FILES` works by file name only.** An entry of class `permanent` may name any line of the two listed files, so another refusal in one of them could be registered as permanent and stop blocking. A reviewer of a register change reads for that; Part 2 may pin the exact lines.

## 6. Hand proof (2026-12-24, on this repository, each change undone)

| Change made by hand | What the check reported | Exit |
| --- | --- | --- |
| A Production refusal added to `domains/commerce/src/policies/refund.ts` | Not in the register, at the added line | 1 |
| An empty switch added to `platform/payments-stripe/src/compose.ts` | Not in the register, at the added line | 1 |
| An unset setting added to `fixora-api` in `deploy/railway/production.json` | Not in the register, by setting name | 1 |
| `PRODUCTION_PROVIDER_TERMS_SIGNED` set to true | `RG-12` stale, and the changed line not in the register | 1 |
| `RG-12` marked met in the checklist | Marked met and still open | 1 |
| The `RG-21` row removed from the checklist | No row in the checklist | 1 |
| `deploy/cloudflare/production.json` removed | The file cannot be read | 2 |

Eight key rules of the check were each broken once (unregistered finds, extra copies, stale entries, met while open, open gates, the permanent list, the exit code, the comparison with Staging); each time the named unit test failed.

## 7. Independent review (2026-12-24, head `e347d9961`) and what changed

| Finding | Change |
| --- | --- |
| OD-W11-16 to -23 were shown as met by the owner | They are the lead's, adopted under the standing delegation (`founder-round-28.md`). New state, counted apart |
| The AI model switch lock was missing | `RG-34`; `RG-12` now says that lifting it is not enough |
| The job result lock was missing | `RG-35`; closing a job does not need a result |
| G-COM-004-1 (b) and (c) was missing | Checklist Z-32; its remedy is not presented as decided |
| Two code patterns were not detected | Two new rules; they brought 18 more lines into the register |
| Six rules could be broken unnoticed | Six tests, and three for the new rules. Nine breaks by hand (the six rules and the new ones); each time the named test failed |
| The registers were searched, not read | Read item by item, Waves 2 to 12: checklist Z-32 to Z-52, and Z-11 and Z-22 widened |

**Second review (2026-12-24, head `16284d2b4`): approved.** Four low points, settled by the lead: `RG-35` says it needs a hand update, Z-48 names the owner, Z-5 and Z-32 follow the merges and decisions of the day, Z-53 (G-COM-005-7) is new, and the variable-thrown refusal is a named limit.

## Note 2026-12-28: the register is brought back in step

The check reported 26 unregistered lines and 5 register entries that matched nothing. Read against the code, no gate or protection was added or removed. All of them come from three merges:

| Merge | Pull request | What moved |
| --- | --- | --- |
| #892 | #871 (FIX-DIAG-013) | One more record type with no decided keeping period (`diagnosis.label_read_calls`, RG-31). The check cannot tell which of the equal lines is the new one, so it named all 20 |
| #968 | #955 (Operations design) | Four notices were reworded or restyled (RG-10, N-02) |
| #1078 | #1065 (C-10) | The guidance of the minimum price error also names the trade (PR-11) |

The register now holds the lines as they are: 36 gates open, 0 unregistered, 0 stale, 0 disagreements.

It went unnoticed because the check is not in CI (D-9, open point 1), and its own tests read small trees, not this repository. It also exits 1 as long as any gate is open, so its exit code did not change. Open point 1 stays open. The smallest answer to it is a step that fails only on unregistered, stale or disagreeing entries and lets open gates pass; it would also fail a pull request that only rewords a registered line.

## Note 2026-12-28 (second): lines added since

| Merge | Pull request | What was added | Registered as |
| --- | --- | --- | --- |
| #1088 | #1070 (G-FUL-002-1, Q7a) | The policy `fulfillment.unreached-homeowner`. Its numbers are not decided and it has no version | `OUT-01`; its refusal of a sample in Production is the protection `PR-12` |

A count was behind as well: checklist line Z-27 said nineteen policies. The code declares twenty-one with this one.

## Note 2026-12-29: six lines of two merges

| Pull request | What was added | Registered as |
| --- | --- | --- |
| #1093 | Label reading has four limits a day. Nobody has decided them; with a provider named, the API does not start in Production without them (three lines) | The gate `RG-12`: it already waits for the owner's spending limit, so no new gate is counted |
| #1075 | Whoever proposed to charge a kept card hold may confirm it alone outside Production only (three lines) | The protection `PR-06`: the same rule, for one more decision |

The result again is 37 gates open, 0 unregistered, 0 stale, 0 disagreements. The class of each is an engineering classification, not an owner decision.

## Note 2026-12-29 (second): four lines of the management app, and CI

| Line | What it is | Registered as |
| --- | --- | --- |
| `policy-screen.tsx`, `pricing-screen.tsx`: `NO_VERSIONS` | The empty list a page uses while its versions are still being read. It refuses nobody | `N-03`, like the other empty lists |
| `price-list.ts`: the mark "(Placeholder)" | Stands beside every price of the price page. Prices entered there are always saved as examples (OD-W9-19) | The protection `PR-11` |
| `price-refusals.ts` | Tells the person that the live service does not accept an example price. The server's refusal is `PR-06` | The protection `PR-11` |

No new number and no new gate; no price or threshold is set or approved. The same kinds of line of the support contact are in `PR-13`. The result again is 37 gates open, 0 unregistered, 0 stale, 0 disagreements.

**CI (amends D-9, open point 1).** `scripts/release-gates/register-current.test.mjs` runs the existing check over this repository, in `pnpm workspace:test`. It fails on an unregistered line, a stale entry, a checklist row that disagrees, or an unsound register. Open gates do not fail it. The reason for the change: the register fell behind four times, found by hand each time. The cost: a pull request that adds or rewords such a line must update the register too.

**Still true:** the search sees only the words and forms of section 5. The second acceptance criterion stays unticked for the lead to judge.

## Note 2026-12-29 (third): the question to a waiting customer

| Line | What it is | Registered as |
| --- | --- | --- |
| `keep-looking.tsx`: three texts marked "(Placeholder)" | The question staff can put to a customer in the app, and what the page says after the answer (G-ID-009-4). The server refuses to ask where no placeholder is accepted, as in Production | The new gate `RG-38`, the owner's: approve the words |

The result is 38 gates open, 0 unregistered, 0 stale, 0 disagreements. The class is an engineering classification, not an owner decision.

## Note 2026-12-29 (fourth): a wider search, a row for every entry, and the counts

| What passed and should not | What the check does now |
| --- | --- |
| A value named as a placeholder, such as `NEW_LIMIT_PLACEHOLDER = 5` | A name in capitals that says `PLACEHOLDER` is found, whatever its value; a name in small letters when its value is a text or a number |
| A refusal "outside Development", through a local variable | The words are found, and a local variable or small function that tests the environment is followed inside its file. The label photo setting of the technician app is back in `RG-12` |
| A new Production refusal registered as neutral | A line that refuses by environment cannot be `neutral`. Every register entry needs exactly one checklist row: a gate in section 3, any other in section 14 |
| A wrong count in the checklist | Each section's count and the total of section 1 are compared with the rows. Four were behind: sections 3, 10 and 13, and the total |

Also found now: a refusal ending in `_UNDECIDED`, `_UNCONFIGURED` or `_NOT_CONFIGURED`, and an empty `{}` table. The new lines went to existing entries, and three help texts that describe a refusal moved from `N-02` to `PR-06`. The scope note that the Operations screen hides in Production, because it is refused there, moved from `N-02` to `RG-11` (three lines). One entry is new, `OUT-03` (notice templates and trial variants: records of a database). No gate was added, lifted or marked met: 38 gates open, 0 unregistered, 0 stale, 0 disagreements. Fifteen rules were each broken once by hand; each time a named test failed.

**The second acceptance criterion** ("fails when a refusal or placeholder exists that the checklist does not list") stays unticked. The check runs in CI, and one of each form it knows, added by hand, fails it. Read strictly the sentence covers every refusal, and a search of the text cannot promise that: the forms left in section 5 are not seen.

## Note 2027-01-01: keeping periods by name

**Plan (tests and tooling only, tier STANDARD).** The lines of `platform/retention/src/registry.ts` that leave a keeping period open are equal, and the register only counted them (20 and 7). A period decided for one record type while another was left open in the same change passed unseen; so did any record type made by one of the file's helpers, which hold one such line for many types. The check now loads that file, a list of data without imports, and compares the ids of the open record types with the new list `deferredClasses` of the register: 193 today. A new id is "not in the register", a missing one "no longer found". The existing entries and counts stay as they are, and no keeping period changes. From now on a change that adds, decides or removes such a record type updates the list. **Still a limit:** other equal lines (counts of 2 or 3) are only counted.

**Proof:** the cases "the record types whose keeping period is undecided" in `check.test.mjs`; the swap and the helper case failed before the change. By hand on this repository, then undone: a swap of two types in the real file gives 1 unregistered and 1 stale, both by name; the check before the change gives 0 and 0. Four rules were each broken once (new ids, missing ids, the list's soundness, an empty or nameless registry); each time a named test failed. The result on this repository is unchanged: 38 gates open, 0 unregistered, 0 stale, 0 disagreements.

**Work that waits for `main` on 2027-01-01 and changes this file.** A branch that adds, decides or removes an open record type must change `deferredClasses` too, whichever of the two comes to `main` second:

| Branch | Record type | The list |
| --- | --- | --- |
| #1367 (migration 0202) | adds `commerce-hold-look`, open | add the id |
| Every branch that contains it | the same one, and none of their own | nothing more once #1367 has it |
| FIX-DIAG-014 and FIX-TECH-024 | change the words of `diagnosis-label-read-call`, which stays open | nothing for their own change |

## Engineering lines compared with the code (2027-01-01)

The lines that name Engineering were read again against `main` at `06491c17a`. Three are met now (Z-6, Z-77 and Z-87): each was to be met when its pull request merged, and it has. Z-78 merged as well and stays blocking: a part of it is open. The text of Z-9, Z-12, Z-20, Z-34, Z-80, H-25, G-11, X-6, FIX-PROD-004 and FIX-VS-007 was out of date; they stay blocking. Other waiting changes touch the same count lines, so the counts are computed again at each merge. Nothing was run on an environment for this.

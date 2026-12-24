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
| D-1 | The document | `docs/execution/wave-11/paid-pilot-readiness-checklist.md`: a plain-language first page, then the full tables. States: **met** (evidence read in the repository), **waived in writing** (an owner's record naming the risk), **blocking**, **not checked** (with the reason) | A generated document: evidence and owners are read by a person |
| D-2 | The check | `node scripts/release-gates/check.mjs`: it searches the code and the Production configuration for everything that looks like a gate and compares each find with `scripts/release-gates/register.json`. A find the register does not hold is reported and blocks | A hand-kept list the script only prints: a new refusal would stay invisible, which is the risk the outline names ("Ready can drift") |
| D-3 | How a find is identified | File and exact code line (comments removed, spaces collapsed) with its count, never a line number. An edit above a gate does not break the register; a second copy of a registered line is found | Line numbers |
| D-4 | Classes | **gate** (refuses or is unset today, blocks), **permanent** (only the two outline section 5 names), **protection** (a stricter Production rule nobody plans to lift, found by this search, engineering's reading), **outside** (a value the repository cannot show, such as an active policy version), **neutral** (matched the search, refuses nobody). Each entry carries its reason | Extending the outline's permanent list silently |
| D-5 | A register entry that no longer matches | Reported and blocks: a gate was lifted or a protection was removed, and a person updates the register and the checklist in the same change | Ignoring it |
| D-6 | The document and the check agree | Every open gate has one row (`RG-nn`) in the checklist that is not marked met; a missing row, or a row for a gate that does not exist, blocks | Trusting two lists to stay equal |
| D-7 | Output | File, line, the register's words. Never a code line, a value or a variable's content. No network, no process started, no environment read, no file written | Printing the matched line |
| D-8 | Exit codes | 0 nothing blocks; 1 something blocks; 2 the check could not read what it needs | Treating an unreadable file as no findings |
| D-9 | CI | Not a CI check in this part (instruction for Part 1). Its unit tests run with the other script tests and use fixtures only, so a new refusal elsewhere never fails another person's pull request | Requirement step 3 asks for CI: raised as an open point (section 5) |

## 3. What the check reads

- `apps`, `domains`, `platform` and `packages` source without tests, test support, fixtures, generated code and build output: the word "production", comparisons with and lists of the other environments, switch constants left empty, refusing stand-ins, release checks, `unresolved(...)` values, declared policies, deferred retention, text marked as a placeholder.
- `deploy/railway/production.json`, `deploy/cloudflare/production.json`, `deploy/cloudflare/r2/production.json`: every `null`, every adapter that is off, and every setting Staging has and Production does not (names only).
- `platform/security/edge/baseline.json` and `deploy/railway/promotions/production/`.
- `scripts/`: environment lists that leave Production out.

## 4. Proof

Unit tests over fixtures for each rule, and by hand on this repository (recorded in section 6): a new refusal, a new placeholder constant and a new unset Production setting are each added, found and removed.

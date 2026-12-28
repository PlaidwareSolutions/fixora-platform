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
| D-9 | CI | Not a CI check in this part (instruction for Part 1). Its unit tests run with the other script tests and use fixtures only, so a new refusal elsewhere never fails another person's pull request | Requirement step 3 asks for CI: raised as an open point (section 5). **Changed 2026-12-28:** see section 8 |

## 3. What the check reads

- `apps`, `domains`, `platform` and `packages` source without tests, test support, fixtures, generated code and build output: the word "production", comparisons with and lists of the other environments, switch constants left empty, refusing stand-ins, a fallback to a list nobody configured (`UNCONFIGURED`), a refusal thrown until something is approved (`*_NOT_APPROVED`, `*_OWNER_APPROVAL_REQUIRED`), release checks, `unresolved(...)` values, declared policies, deferred retention, text marked as a placeholder.
- `deploy/railway/production.json`, `deploy/cloudflare/production.json`, `deploy/cloudflare/r2/production.json`: every `null`, every adapter that is off, and every setting Staging has and Production does not (names only).
- `platform/security/edge/baseline.json` and `deploy/railway/promotions/production/`.
- `scripts/`: environment lists that leave Production out.

## 4. Proof

Unit tests over fixtures for each rule, and by hand on this repository (recorded in section 6): a new refusal, a new placeholder constant and a new unset Production setting are each added, found and removed.

## 5. Limits and open points

1. **CI (open).** The requirement's step 3 and its second acceptance criterion ask for the check in CI; Part 1 was told not to add it. It exits 1 while any gate is open, so a CI step would have to run it only for unregistered, stale or disagreeing entries, or accept the exit code until the pilot. To be settled with the lead before Part 2; the criterion stays unticked. **Settled 2026-12-28 (section 8):** a test in CI fails on unregistered, stale and disagreeing entries only.
2. **What the search cannot see.** A refusal that uses none of the searched words, such as a lower-case constant or a rule that lives only in a database; an active policy version (`OUT-01` lists the policies declared); whether a sealed value is right; and whether approved wording has replaced a placeholder that stays in the code for tests. Also not found:
   - an environment map that simply has no Production entry;
   - a switch written as an empty `{}`;
   - a setting that exists only in `deploy/cloudflare/staging.json` (the Staging comparison reads the Railway files only);
   - a refusal thrown with another ending, such as `_UNDECIDED`, `_UNCONFIGURED` or `_NOT_CONFIGURED`. Those in the tree were read by hand on 2026-12-24: they belong to payments (`RG-21`), job results (`RG-35`), marketing (`RG-26`), policy versions (`OUT-01`), or to a list the start-up code already supplies. Two have no line of their own: a missing notice template (`ENGAGEMENT_TEMPLATE_NOT_CONFIGURED`, data in the database) and a trial with no approved variants (`INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED`). A new one would not be reported.
   - an approval refusal thrown through a variable instead of directly inside `AppError(...)`.
   - **a swap between equal lines.** The register counts equal lines of one file, it does not know which is which. When one is lifted and another is added in the same change, the count stays the same and nothing is reported. In `platform/retention/src/registry.ts` that means: one retention class activated and a different one deferred goes unnoticed. The reviewer of a change to that file reads for it. Proposed, not built: section 9.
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

## 8. The register had drifted, and CI now notices (2026-12-28)

On `main` at `e75cee2e8` the check reported 25 finds not in the register and 4 stale entries. Nothing failed, because only the homeowner and diagnosis wording was tested against the real tree. Each one was read:

| Reported | What it is | Register |
| --- | --- | --- |
| 20 in `platform/retention/src/registry.ts` | **One new line, not twenty.** The register held 19 lines `status: 'deferred',`; the 20 equal lines cannot be told apart, so the check names each. The new one is `diagnosis-label-read-call` (`diagnosis.label_read_calls`, FIX-DIAG-013): no period is named, and G-DIAG-RET-1 decides it together with the provider cost record. The other 19 were read as well: each is still deferred and names what it waits for | `RG-31`, 20 lines. Its reason now says that each class names its blocker, and that engineering first finds out for some whether a decision already covers them (checklist line Z-13) |
| 2 in `apps/operations/.../review/not-for-real-data.tsx`, 1 stale | The same notice of rule R-1, wrapped over two lines when its sentence changed | `RG-10`, the old line replaced by the two new ones |
| 1 in `packages/staff-shell/src/state-view.tsx`, 1 stale | The same sentence "Who to contact: a placeholder"; only its CSS class changed. There is still no contact | `RG-10`, line replaced |
| 2 in `apps/operations/.../claims/claim-forms.tsx`, 2 stale | Help texts that say what Production refuses; "the server" became "Fixora". They refuse nobody: the refusal itself is in `claim-commands.ts` and registered as `PR-06` | `N-02`, lines replaced |

None was a false hit and none was resolved. No gate was added or lifted, so the checklist did not change.

**The test:** `scripts/release-gates/register-current.test.mjs` runs in `pnpm workspace:test`, which CI runs through `pnpm test`. It fails on a find nobody registered, on a stale entry and on a disagreement with the checklist, names file and line and says what to do. Open gates do not fail it.

| Change made by hand, undone after | `pnpm workspace:test` |
| --- | --- |
| A Production refusal added to `domains/commerce/src/policies/refund.ts` | Fails: not registered, with file and line |
| The contact sentence of `state-view.tsx` replaced | Fails: `RG-10` stale |
| Nothing | Passes |

**This reverses D-9 on purpose:** a pull request that adds, lifts or rewords a gate now has to update the register itself. Two pull requests that each add a copy of an equal line, such as a deferred retention class, agree only once the count is right for both.

**The second acceptance criterion stays unticked.** The check runs in CI now, but the search cannot see every way a refusal can be written (section 5, point 2), so "fails when a refusal or placeholder exists that the checklist does not list" is not fully true.

## 9. Notes of the third review (2026-12-28, approved at `86b5f3ff7`)

| Note | Settled |
| --- | --- |
| M1: an unsound register, such as a made-up `permanent` entry or a gate that names nobody, passed the new test although the check stops with exit 2 | The test also asserts what `registerProblems` finds and prints it as `UNSOUND`; one "would fail" case for each of the two examples |
| M2: a swap of equal lines is not noticed | Named in section 5, point 2, and in `scripts/README.md`; the proposal below |
| M3: the checklist said the check is not in CI | Corrected in its section 2 |
| M4: the "one more copy" case depended on a count in the register | It takes a line that the tree holds more than twice today |

**Proposal for M2 (not built).** For this one file, let the search add the `id` of the class around the line to what it reports, and let `RG-31` list these ids in place of the count of 20. A swap would then show as one new and one stale entry, by name, and two pull requests that each defer a class would each add a line of their own instead of both changing one number. Cost: about 20 lines in `detect.mjs` with their tests, and one register edit. One point to solve first: eight of the lines stand in shared helper functions that serve several classes, so for those the `id` is the name of the helper, and a class moved from one helper to another would still go unnoticed.

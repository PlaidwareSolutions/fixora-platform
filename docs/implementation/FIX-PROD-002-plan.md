# FIX-PROD-002 - Plan and Implementation Record (Security threat-model review and remediation)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-002.md` (Wave 11, sequence 05 of 9, P0; owner
platform (security); OD-W11-18 adopted at A in founder round 28).
**Branch:** Part 1 `claude/project-thread-ro7bgx` (lane 6: unowned rows), merged; Part 2
`req/FIX-PROD-002-journeys`.
**Review tier:** STANDARD for Part 1 and Part 2 (a document and register entries; no code, contract or
configuration change). Each fix a later part makes carries its own tier and a regression test that
fails on the pre-fix code.
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and
of 2026-12-01). **No residual risk is accepted here:** acceptance is the owner's, per finding, in
writing (OD-W11-18). No vendor is chosen (OD-W11-08).
**Delivery in parts.** Part 1 (merged): the infrastructure half of the threat model, written from
the configuration on `main` and the Production configuration of FIX-DEP-003 Part 1
(`docs/05-platform/security-threat-model.md`). Part 2: the application half; the journeys merged by
2026-12-28 first, the payment journey after pull requests #869 and #781 are merged (decision P-5). Part 3: the review of the Production deployment as created (after FIX-DEP-003 Part 2) and,
if OD-W11-08 chooses one, the outside test's findings. **The requirement is IN PROGRESS after Part 1
merges; DONE only when every part is done and every Critical and High finding is fixed or accepted.**

## 1. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| P-1 | Where the model lives | One document, `docs/05-platform/security-threat-model.md`, holding the trust boundaries and the findings register; the application half is added to the same file | A register per domain (the boundaries cross domains) |
| P-2 | Method and scale (OD-W11-18 A) | STRIDE per trust boundary; Critical, High, Medium, Low as defined in the document's header | A checklist review only (OD-W11-18 C) |
| P-3 | Status of a finding | open, mitigated (with evidence on `main`), owner decision (naming the register item), accepted (the owner's written acceptance and date). A finding that fails closed today is still open until its decision is made | Closing a finding because Production does not exist yet |
| P-4 | Remediation in Part 1 | None needed in code: every High finding of the infrastructure half either is already mitigated (TM-I-05, by FIX-DEP-008) or fails closed behind an owner decision (TM-I-01 to 04, 07, 11, 12). The new decision items are recorded in the register, not invented | Fixing by documentation (business rule 2) |

| P-5 | Start of Part 2 (lead) | Write it now for the journeys that are on `main`, although not every row the requirement names as a precondition is DONE; leave out the payment journey while #869 and #781 wait for review; read the journeys again when those rows are DONE | Waiting for every row (known gaps would stay unwritten); writing about payment code that is still changing |
| P-6 | Form of Part 2 | One table per journey, each row with what could happen, the control in the code with its test, what is missing, severity, status and who decides. IDs `TM-A-nn` | The shorter table of Part 1 (the lead asked for the control and the gap apart) |
| P-7 | A public repository | A weakness that somebody could use is named by its area only; the detail goes to the engineering lead | Writing the way to use it in a public document |
| P-8 | No fix in Part 2 | Findings only. Each fix is its own pull request with a test that fails first | Fixing inside the document's pull request |

## 2. Part 1 result

Ten trust boundaries, seventeen findings: no Critical; eight High (TM-I-05 mitigated by FIX-DEP-008
Part 1; TM-I-01, 02, 03, 04, 07, 11 and 12 waiting on owner decisions that already exist in the
registers, each failing closed today); six Medium; three Low. The four "before Production" items each
map to a finding with its decision (document section 4, AC-3). One new lead item: TM-I-10, the record
of each Production secret's creation and expiry, joins the FIX-DEP-003 Part 2 sealing session.

### 2a. Part 2 result (payment journey left out)

Seven journeys, thirty-five findings (`TM-A-01` to `TM-A-35`), two more boundaries (TB-11, TB-12). No
Critical. Eleven High: nine closed by a control on `main`, two not closed (TM-A-08, the safety
answers, gate RG-36; TM-A-09, the media tool, held back with TM-I-04). Eighteen Medium, two of them closed. Six
Low, none closed. No new register item was written: five findings have none yet or only a partial one (TM-A-03, 11, 12, 13, 15) and
are for the engineering lead to raise.

## 3. Acceptance criteria

| AC | Parts 1 and 2 |
| --- | --- |
| AC-1 A threat model covers every trust boundary of the Production deployment and every pilot journey | Boundaries: met for the configuration (section 2 of the document); journeys: met for the seven merged ones (section 5); the payment journey is open |
| AC-2 Every Critical and High finding fixed (with a failing-first test) or accepted in writing | Open: no Critical; the Highs that are not closed wait on owner decisions (section 3) or are TM-A-08 and TM-A-09; none accepted |
| AC-3 The "before Production" items each have a finding with a decision | Met (document section 4) |
| AC-4 The outside test's findings, if OD-W11-08 chose one | Not decided (OD-W11-08) |

## 4. Validation

`pnpm run format:check`, the secrets scan and `node scripts/progress-metrics.mjs --check`; CI's docs
checks on the head.

Part 2: the same checks and `node scripts/release-gates/check.mjs`; every file and test named in
section 5 of the document exists on the branch. Controls and tests were read, not run again, for this part.

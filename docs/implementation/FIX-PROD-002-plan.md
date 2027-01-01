# FIX-PROD-002 - Plan and Implementation Record (Security threat-model review and remediation)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-002.md` (Wave 11, sequence 05 of 9, P0; owner
platform (security); OD-W11-18 adopted at A in founder round 28).
**Branch:** Part 1 `claude/project-thread-ro7bgx` (lane 6: unowned rows), merged; Part 2
`req/FIX-PROD-002-application-half`, merged, and `req/FIX-PROD-002-payment-journey`.
**Review tier:** STANDARD for Part 1 and Part 2 (a document and register entries; no code, contract or
configuration change). Each fix a later part makes carries its own tier and a regression test that
fails on the pre-fix code.
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and
of 2026-12-01). **No residual risk is accepted here:** acceptance is the owner's, per finding, in
writing (OD-W11-18). No vendor is chosen (OD-W11-08).
**Delivery in parts.** Part 1 (merged): the infrastructure half of the threat model, written from
the configuration on `main` and the Production configuration of FIX-DEP-003 Part 1
(`docs/05-platform/security-threat-model.md`). Part 2: the application half; the journeys merged by
2026-12-28 first, then the payment journey (decisions P-5 and P-9). Part 3: the review of the Production deployment as created (after FIX-DEP-003 Part 2) and,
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
| P-9 | The payment journey (2026-12-28) | Read the code of pull request #1075, which holds #869, #781 and #1086, and merge this text after it. Name what #1089 builds as in progress. Test money only: a new look when live keys or payouts are switched on | Waiting for every payment change (there will always be one more) |
| P-6 | Form of Part 2 | One table per journey, each row with what could happen, the control in the code with its test, what is missing, severity, status and who decides. IDs `TM-A-nn` | The shorter table of Part 1 (the lead asked for the control and the gap apart) |
| P-7 | A public repository | A row may name its area only; the detail is with the engineering lead | A second, private register |
| P-8 | No fix in Part 2 | Findings only. Each fix is its own pull request with a test that fails first | Fixing inside the document's pull request |

## 2. Part 1 result

Ten trust boundaries, seventeen findings: no Critical; eight High (TM-I-05 mitigated by FIX-DEP-008
Part 1; TM-I-01, 02, 03, 04, 07, 11 and 12 waiting on owner decisions that already exist in the
registers, each failing closed today); six Medium; three Low. The four "before Production" items each
map to a finding with its decision (document section 4, AC-3). One new lead item: TM-I-10, the record
of each Production secret's creation and expiry, joins the FIX-DEP-003 Part 2 sealing session.

### 2a. Part 2 result, the first seven journeys

Seven journeys, 44 findings (`TM-A-01` to `TM-A-44`), two more boundaries (TB-11, TB-12). No
Critical. High: 12 closed by a control on `main`, 2 not closed (TM-A-08, the safety answers, gate RG-36;
TM-A-09, the media tool, held back with TM-I-04). Medium: 3 closed, 19 not closed. Low: 1 closed,
7 not closed. Findings without a register item are for the engineering lead to raise.

### 2b. Part 2 result, the payment journey

Nineteen findings (`TM-A-45` to `TM-A-63`), no Critical. High: 9 closed by a control, 5 not closed: one
staff person charges or refunds alone (TM-A-51), or releases a payout alone (TM-A-53); the setup page of a
company's bank account (TM-A-54); who may sign in at the provider's own site (TM-A-55); a refund paid twice
(TM-A-63, G-COM-005-13). Medium: 5 not closed. None of them can cost real money today, because only test
money is possible and payouts are off. TM-A-22 (the first scope) and TM-A-39 (the
content of events) were read again.

## 3. Acceptance criteria

| AC | Parts 1 and 2 |
| --- | --- |
| AC-1 A threat model covers every trust boundary of the Production deployment and every pilot journey | Boundaries: met for the configuration (section 2 of the document); journeys: met for all eight (section 5; the payment journey on 2026-12-28) |
| AC-2 Every Critical and High finding fixed (with a failing-first test) or accepted in writing | Open: no Critical; the Highs that are not closed wait on owner decisions (section 3) or are TM-A-08, 09, 51, 53, 54, 55 and 63; none accepted |
| AC-3 The "before Production" items each have a finding with a decision | Met (document section 4) |
| AC-4 The outside test's findings, if OD-W11-08 chose one | Not decided (OD-W11-08) |

**AC-3 on 2027-01-01 (the case for a reviewer; the box stays unticked).** "The 'before Production' items of the
required reading each have a finding with a decision."

- **For ticking it:** section 4 of the document has a row for each of the four items the requirement names in its
  primary flow, step 3: bucket-wide credentials (TM-I-03), the media worker (TM-I-04), beta checklist item 19 and
  staff access rule R-1 (TM-I-12). Each row names what decides it.
- **Against ticking it now:** for all four the "decision" is that an owner decides, or a requirement finishes, before
  Production; until then the thing stays shut. No owner has answered yet. Step 3 also names the open
  `/security-review` boxes of earlier requirements, and section 4 has no row for them.
- **To decide:** whether "a decision" means a named decision that keeps the thing shut, or the owner's answer; and
  whether the open `/security-review` boxes need a row first.

## 4. Validation

`pnpm run format:check`, the secrets scan and `node scripts/progress-metrics.mjs --check`; CI's docs
checks on the head.

Part 2: the same checks and `node scripts/release-gates/check.mjs`; every file and test named in
section 5 of the document exists on the branch. Controls and tests were read, not run again, for this part.

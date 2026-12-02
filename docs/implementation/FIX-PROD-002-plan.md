# FIX-PROD-002 - Plan and Implementation Record (Security threat-model review and remediation)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-002.md` (Wave 11, sequence 05 of 9, P0; owner
platform (security); OD-W11-18 adopted at A in founder round 28).
**Branch:** `claude/project-thread-ro7bgx` (lane 6: unowned rows).
**Review tier:** STANDARD for Part 1 (a document and register entries; no code, contract or
configuration change). Each fix a later part makes carries its own tier and a regression test that
fails on the pre-fix code.
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and
of 2026-12-01). **No residual risk is accepted here:** acceptance is the owner's, per finding, in
writing (OD-W11-18). No vendor is chosen (OD-W11-08).
**Delivery in parts.** Part 1 (this branch): the infrastructure half of the threat model, written from
the configuration on `main` and the Production configuration of FIX-DEP-003 Part 1
(`docs/05-platform/security-threat-model.md`). Part 2: the application half, once the pilot's features
are merged. Part 3: the review of the Production deployment as created (after FIX-DEP-003 Part 2) and,
if OD-W11-08 chooses one, the outside test's findings. **The requirement is IN PROGRESS after Part 1
merges; DONE only when every part is done and every Critical and High finding is fixed or accepted.**

## 1. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| P-1 | Where the model lives | One document, `docs/05-platform/security-threat-model.md`, holding the trust boundaries and the findings register; the application half is added to the same file | A register per domain (the boundaries cross domains) |
| P-2 | Method and scale (OD-W11-18 A) | STRIDE per trust boundary; Critical, High, Medium, Low as defined in the document's header | A checklist review only (OD-W11-18 C) |
| P-3 | Status of a finding | open, mitigated (with evidence on `main`), owner decision (naming the register item), accepted (the owner's written acceptance and date). A finding that fails closed today is still open until its decision is made | Closing a finding because Production does not exist yet |
| P-4 | Remediation in Part 1 | None needed in code: every High finding of the infrastructure half either is already mitigated (TM-I-05, by FIX-DEP-008) or fails closed behind an owner decision (TM-I-01 to 04, 07, 11, 12). The new decision items are recorded in the register, not invented | Fixing by documentation (business rule 2) |

## 2. Part 1 result

Ten trust boundaries, seventeen findings: no Critical; eight High (TM-I-05 mitigated by FIX-DEP-008
Part 1; TM-I-01, 02, 03, 04, 07, 11 and 12 waiting on owner decisions that already exist in the
registers, each failing closed today); six Medium; three Low. The four "before Production" items each
map to a finding with its decision (document section 4, AC-3). One new lead item: TM-I-10, the record
of each Production secret's creation and expiry, joins the FIX-DEP-003 Part 2 sealing session.

## 3. Acceptance criteria

| AC | Part 1 |
| --- | --- |
| AC-1 A threat model covers every trust boundary of the Production deployment and every pilot journey | Boundaries: met for the configuration (section 2 of the document); journeys: Part 2 |
| AC-2 Every Critical and High finding fixed (with a failing-first test) or accepted in writing | Open: no Critical; the Highs wait on owner decisions; none accepted |
| AC-3 The "before Production" items each have a finding with a decision | Met (document section 4) |
| AC-4 The outside test's findings, if OD-W11-08 chose one | Not decided (OD-W11-08) |

## 4. Validation

`pnpm run format:check`, the secrets scan and `node scripts/progress-metrics.mjs --check`; CI's docs
checks on the head.

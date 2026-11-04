# Wave 2 consolidated development backlog

**Derived view, not authority, and a draft.** The requirement files in `docs/requirements/wave-2/` and `execution-sequence.md` are authoritative. All rows are READY and NOT STARTED; nothing is eligible until the Wave 2 entry gates hold (the Wave 1 exit gate and the owner's approval of the sequence). Exception: lane A (FIX-DIAG-001 and FIX-DIAG-003) is approved to start alongside Wave 1 (2026-11-03).

Readiness vocabulary follows Wave 1: `done`, `ELIGIBLE` (every dependency DONE and every ADR Accepted), `blocked by <IDs>`. The early-start column is the analysis of the sequence, not an approval.

| Seq | ID | Title | Early start (analysis) | Blocking decision |
| --- | --- | --- | --- | --- |
| 01 | FIX-DIAG-001 | Diagnosis & AI: schema, aggregate and repository foundation | Approved 2026-11-03 (lane A, alongside Wave 1) | OD-DIAG-001-01 (anonymised transcript as a property fact), not blocking the build or the deletion of transcripts |
| 02 | FIX-DIAG-003 | Diagnosis & AI: state-machine and invariant enforcement | Approved 2026-11-03 (lane A, after FIX-DIAG-001 merges) | OD-DIAG-003-01 setting only |
| 03 | FIX-DIAG-002 | Diagnosis & AI: command/query application layer | Plan now; implement after FIX-ID-005 merges | OD-W2-02, OD-W2-03, OD-W2-04 (placeholders keep it moving) |
| 04 | FIX-DIAG-004 | Diagnosis & AI: canonical events and consumers | Part A and B could; Part C cannot (OD-W2-01); Part D cannot (OD-W2-11, OD-0011-2) | OD-W2-01 (Part C), OD-W2-11 and OD-0011-2 (Part D) |
| 05 | FIX-RISK-006 | Trust & Risk: risk findings | Could, after FIX-DIAG-004 Part A | OD-W2-04 for real severity |
| 06 | FIX-DIAG-005 | Diagnosis & AI: authorization, policy, audit and failure tests | Cannot until FIX-ID-005 merges; then could | OD-W2-05 (operational half; decided 2026-11-03: alpha script, FIX-OPSW-001 and -005 before beta; turnaround open) |
| 07 | FIX-HO-004 | Start diagnostic intake | Cannot | OD-W2-03, OD-W2-04 |
| 08 | FIX-HO-005 | Guided video capture and upload | Cannot | OD-W2-02, OD-W2-07, OD-DEP-005-05 |
| 09 | FIX-HO-006 | Diagnostic processing status | Cannot | OD-W2-05 (turnaround target still open) |
| 10 | FIX-HO-007 | Diagnostic result and safety guidance | Cannot | OD-W2-04, OD-W2-07 (OD-W2-06 decided 2026-11-03: no figures) |
| 11 | FIX-ID-006 | Customer & Identity: homeowner privacy controls and data export | Cannot (as a whole) | OD-0011-2, OD-W2-08, OD-W2-11 |
| 12 | FIX-VS-002 | Video-first Diagnose end-to-end | Cannot | OD-W2-01, OD-W2-09 (real provider part); beta checklist |
| carried | FIX-HOME-005B | Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B) | Cannot until OD-0011-2 and OD-RISK-002-04 are decided | OD-0011-2, OD-RISK-002-04 |
| carried | FIX-EVT-003B (proposed ID; needs a catalog row) | Events: redispatch of a job lost from Redis after publication | Cannot until FIX-ID-004 is DONE on `main` | None (decided 2026-11-03, item 2); merges before the first invited users and before FIX-VS-002 |
| carried | FIX-OPSW-001 | Authentication/role-gated shell (catalog Wave 8, moved forward) | Cannot; requirement file not yet written | OD-W2-05 decided 2026-11-03: before the invited beta |
| carried | FIX-OPSW-005 | AI review queue/workbench (catalog Wave 8, moved forward) | Cannot; requirement file not yet written | OD-W2-05 decided 2026-11-03: before the invited beta |

## Founder and counsel items by register ID

See `founder-decisions-needed.md`: OD-W2-01 to OD-W2-13 (Wave 2) and OD-W3-01 to OD-W3-14 (Wave 3).

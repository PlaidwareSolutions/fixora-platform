# FIXORA
# Wave 12 Execution Sequence

**Status:** Scheduled at the owner's request, 2026-12-23 (`docs/01-business/founder-decisions/owner-decision-2026-12-23-label-reading-and-voice-input.md`). The placement and order below are the engineering recommendation, taken under the owner's standing rule; the owner may change them.
**Wave:** 12 - Low-Typing Input (label reading and voice)
**Requirements:** nine new rows (catalog 262 to 271).

## When it runs

- **Wave 12 does not hold the paid pilot.** No row of Waves 0 to 11 depends on it, and its open items stand on the FIX-PROD-007 checklist as lines that block Wave 12 features only.
- **Open rows of Waves 5 to 11 keep priority.** The limits of operating model section 13 stand: at most five build threads, and one thread per client application and domain package.
- **Lane A (label reading) may start as soon as a thread is free.** Its first row's dependencies are DONE.
- **Lane B (voice) may start with its no-vendor half** (FIX-PLAT-012 Part 1) once FIX-ID-010 is DONE. The rule of OD-W12-06 was decided on 2026-12-28. Its real half waits for the owner's vendor choice (OD-W12-05).
- No calendar date is set: the pace depends on the open rows ahead of it, on that choice and on counsel's wording.

## Ordered sequence

| Seq | Requirement | Title | Dependencies (real) |
| ---: | --- | --- | --- |
| 01 | `FIX-DIAG-013` | Diagnosis & AI: read make, model and serial number from an equipment label photo | FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-DATA-004, FIX-ID-005, FIX-API-003, OD-W12-02, OD-W12-03, live: OD-W2-09, OD-W12-04, OD-W12-08, OD-W12-10 |
| 02 | `FIX-HO-023` | Homeowner: photograph an equipment label instead of typing it | FIX-DIAG-013, FIX-HO-002, FIX-HO-003, FIX-HO-005, FIX-HOME-002, OD-W12-03, live: OD-W2-09, OD-W12-10 |
| 03 | `FIX-TECH-023` | Technician: photograph a part or equipment label instead of typing it | FIX-DIAG-013, FIX-TECH-011, FIX-TECH-016, FIX-SVC-008, OD-W12-03, live: OD-W2-09, OD-W12-04, OD-W12-10 |
| 04 | `FIX-ID-010` | Customer & Identity: consent to voice input for homeowners and technicians | FIX-ID-002, FIX-ID-004, FIX-ID-005, OD-W12-06, OD-W12-07 |
| 05 | `FIX-PLAT-012` | Speech-to-text for forms: provider port, vendor adapter and dictation route | FIX-PLAT-008, FIX-DIAG-006, FIX-SEC-001, FIX-SEC-002, FIX-API-003, FIX-ID-010, Part 2: OD-W12-05 with its ADR, OD-W12-08, OD-W12-09, live: OD-W12-06, OD-W12-10 |
| 06 | `FIX-DIAG-014` | Diagnosis & AI: turn a dictated note into proposed form values | FIX-DIAG-007, FIX-DIAG-011, FIX-DIAG-012, FIX-PLAT-012, live: OD-W2-09, OD-W12-08, OD-W12-10 |
| 07 | `FIX-TECH-024` | Technician: speak findings, tasks, parts and scope instead of typing | FIX-PLAT-012, FIX-DIAG-014, FIX-ID-010, FIX-TECH-007, FIX-TECH-008, FIX-TECH-009, FIX-TECH-011, FIX-TECH-016, FIX-TECH-022, OD-W12-09, live: OD-W12-05, OD-W12-06, OD-W12-08, OD-W12-10 |
| 08 | `FIX-HO-024` | Homeowner: speak the problem description and notes instead of typing | FIX-PLAT-012, FIX-ID-010, FIX-HO-004, FIX-HO-014, FIX-HO-016, OD-W12-09, live: OD-W12-05, OD-W12-06, OD-W12-08, OD-W12-10 |
| 09 | `FIX-VS-013` | Label reading and voice input end-to-end | FIX-DIAG-013, FIX-HO-023, FIX-TECH-023, FIX-ID-010, FIX-PLAT-012, FIX-DIAG-014, FIX-TECH-024, FIX-HO-024, Part 2: OD-W12-05, OD-W12-08, OD-W12-10 |

**Reading a dependency cell:** as Wave 11's sequence states. Entries before any prefix gate the start; `Part 2:` and `live:` gate only that part or real use, and every entry must be met before the row is DONE.

## Notes on the order

- **02 and 03 can run side by side** once 01 is DONE; they are in different applications.
- **07 before 08.** Technicians type the most in the field, and the homeowner screens reuse what theirs prove.
- **Label reading can be switched on alone.** FIX-VS-013 proves each half separately, so voice never delays it.

## Decisions that gate a start

OD-W12-05 (speech vendor) and the wording of OD-W12-06 (voice consent, with counsel) must be answered before voice can be finished. The rule of OD-W12-06 is decided and gates no start any more. Neither blocks Lane A.

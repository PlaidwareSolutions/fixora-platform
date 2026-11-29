# Founder Round 31: Eight Answers on Claims, Staff Reads, Equipment Types, Deletion Reporting, Offline Photos and Location

| Record | |
| --- | --- |
| Date | 2026-11-29 (UTC) |
| Decided by | The owner (two question rounds with the Waves 5 and 6 lead, held in chat; eight answers) |
| Related | `docs/execution/wave-4/founder-decisions-needed.md` (OD-W4-05, OD-W4-06); `docs/execution/wave-5/founder-decisions-needed.md` (OD-TECH-016-01, G-SVC-DEL-1); `docs/execution/wave-6/founder-decisions-needed.md` (OD-RISK-009-05); `docs/execution/wave-7/founder-decisions-needed.md` (G-SVC-008-1, OD-SVC-008-B1, OD-HO-014-01); `docs/execution/wave-8/founder-decisions-needed.md` (OD-PLAT-009-01, OD-SUP-007-01); `docs/implementation/FIX-OPS-001-plan.md` (G-OPS-001-1) |

The owner answered in chat on 2026-11-29. Round 30 is the counsel record of the same day, so this is round 31. Each answer below is the owner's; in every question the owner chose the option engineering had labelled as recommended. No value, period or wording was named by anyone.

## The owner's answers

- **OD-RISK-009-05, the event a withdrawn claim publishes: option A, `CLAIM_CLOSED` version 2.** The version 1 payload with `outcome_code` and `policy_version_id` nullable and a required `closed_reason` (`DECIDED` or `WITHDRAWN_IN_ERROR`). Commerce keeps one path that releases a payout hold. The catalog and registry entries for version 2 follow the W6-C4 precedent.
- **OD-PLAT-009-01, free-text reasons and change summaries in the audit read: option A, a per-row reveal.** A `platform_admin` reveals one row's reason and summaries; every reveal is itself audited. Counsel's view is still asked in the OD-W8-12 annex.
- **OD-SUP-007-01, the reviewer's evidence read: option A.** The typed licence or policy detail is shown beside the document, in the reviewer's read only, audited as the read is.
- **G-SVC-008-1 (and with it OD-SVC-008-B1), the technician's equipment list: option A.** Every equipment item's id and category key; no model, serial, fact, provenance or actor. OD-SVC-008-B1 closes with it: once the server returns every item's category, the screen's rule "offer only items that carry a category" offers every item.
- **OD-HO-014-01, staff reads of a homeowner's statement: the full text, each read audited**, as built (one audit row per page naming the statements shown; `work-order.staff-read`).
- **G-SVC-DEL-1 and G-OPS-001-1, account deletion and the domains it does not reach: build the reporting now.** The deletion run reports each Service Execution and Operations table as held and under which class. Nothing is erased and no retention period is named; erasure waits for counsel on FD-14 and OD-W5-11. Both gaps stay registered as blocking real customers until erasure is decided and built.
- **OD-TECH-016-01, a photo taken while offline: option A for the alpha.** Photos are added only while online; nothing of a photo is kept on a technician's device. To be asked again, with counsel, before the paid pilot.
- **OD-W4-05 and OD-W4-06, technician location and ETA: option A for both, for the alpha.** No location is captured and no ETA is shown; en route and arrival are taps. To be decided again before the invited beta.

## Not decided here

- Every counsel item (OD-W5-11, OD-W6-10 to OD-W6-14, OD-W7-12 to OD-W7-14, OD-HO-014-02) and every retention period.
- OD-W6-07 (review window and payout release), OD-ID-009-01 and OD-ID-009-02, G-ID-009-1, G-SEC-005-3 and G-SEC-005-4, the ADR-0019 PC-7 amendment and the three questions on pull request #520: still owed to the owner in a later round.
- The product name and domain. The owner said the same day that `homendly.com` is bought for the product and that a rename from Fixora to Homendly will start at a time the owner picks; nothing is renamed by this record.

## What follows (engineering, no further decision)

1. Trust and Risk builds the claim withdrawal with `CLAIM_CLOSED` version 2, and Commerce's consumer moves to it.
2. The audit reveal route is built with FIX-OPSW-012 and FIX-MGMT-013.
3. `GetCredentialEvidence` returns the typed detail to the reviewer.
4. Home Intelligence's `ListEquipmentForTechnician` returns every item's category key; FIX-SVC-008 Part B needs no screen change for it.
5. A Service Execution participant and an Operations participant in the ADR-0017 run that report held tables.
6. The registers' entries for the items above gain a dated decision line with this record's name.

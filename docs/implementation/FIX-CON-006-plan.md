# FIX-CON-006 - Implementation Plan (Insurance management)

**Requirement:** `docs/requirements/wave-3/FIX-CON-006.md` (Wave 3, sequence 17, P1; owner `platform`). Requirement tier STANDARD; this plan asks for **HIGH** because it handles uploads (certificate of insurance documents), as for FIX-CON-005.
**Branch:** `req/FIX-CON-006-insurance-management`, worktree `/Users/nawaz/projects/fixora-con6`, stacked on `req/FIX-CON-005-credential-management` (base `bac9aa7f`; merge its final head or `main` before the battery).
**Decision rule:** the owner auto-adopts recommended options on mechanics. No founder, legal or commercial value is set. OD-W3-03 (insurance types and minimum limits, with the broker) is still pending: no minimum limit, required coverage type or proof standard appears anywhere; nothing in the screens compares a policy with a requirement.
**Binding sources:** FIX-CON-005 plan and code (credential panel, uploader, fail-closed conventions, copied), ADR-0012 (R8 to R10), ADR-0013, ADR-0014, FIX-SUP-001/002/005 (insurance is a `Credential` of kind INSURANCE with an `InsurancePolicy` detail record, contractor-held only), FIX-DATA-004, FIX-RISK-013, Contractor App Specification, Client Experience Standard section 15.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Record route | Exists (FIX-SUP-002): `POST /contractors/{contractorId}/insurance`, `recordInsurance`, permission `credential.submit`, organization from the path (`ofContractor`), body `RecordInsuranceRequest` (`credential_code`, `carrier_name`, `policy_number`, `effective_at`, optional `issued_at`, `expires_at`); starts SUBMITTED; idempotent; already in the FIX-SUP-005 matrix |
| Read | The company list route `listContractorCredentials` (FIX-CON-005, permission `credential.read`) already returns insurance rows (kind INSURANCE) with status, `expires_at` and the rejection reason code. The response carries no carrier, policy number or effective date by design (specification section 18) |
| Documents | `requestCredentialEvidenceUpload` / `confirmCredentialEvidenceUpload` take any credential id, so a certificate attaches to the insurance row exactly as a licence document does; they fail closed with `SUPPLY_EVIDENCE_LIMITS_NOT_SET` / `SUPPLY_STORAGE_UNAVAILABLE` until the limits exist (OD-SUP-002-01) |
| Minimums | None exist (OD-W3-03: no field, no policy version, no requirement set). Eligibility already answers "not eligible" without them |
| Server work | **None.** No route, permission, migration, contract change, event or census change is needed. The 0049 slot is not consumed |

## 2. Decisions (lead-adopted recommended answers; none blocks)

| ID | Topic | Adopted |
| --- | --- | --- |
| D-1 | No backend change | Screens only, on the existing `recordInsurance` and `listContractorCredentials`. The matrix already covers `recordInsurance` (allow administrator and staff; deny the standard seven; unknown and foreign company uniform 403); a new e2e/unit tests prove the screen sends nothing else |
| D-2 | Screen | `/insurance` in `apps/contractor`, inside `Protected` and the frame, offered to `contractor_admin` only (NAV and `offersSection`, same table); a technician sees no entry and the URL shows the forbidden state without a list request. H1 "Insurance". Rows are the INSURANCE credentials of the company (filtered by the server's `kind`): code, server status, expiry from the server (`expires_at`; "No expiry date recorded" when null), rejection reason code only when REJECTED. The word "expires" is the server's date, never recomputed; EXPIRING and EXPIRED are the server's statuses, the client computes no expiry state |
| D-3 | Record form | Insurance code (same contract pattern and hint as CON-005: no list is published, none suggested), carrier, policy number, effective date (required by the contract), issued and expiry dates (optional; expiry not before effective). The holder is the path; no actor or organization from a body. A renewal is a new record; the earlier stays **Amended 2026-12-26** (recommended option taken under the part-owner's standing instruction): each row has "Renew", which opens the form with that record's own code already set, shown as words and sent unchanged. It is the company's own earlier entry, not a suggestion: the form for a new one still suggests, defaults and lists nothing, and the server still receives a new credential |
| D-4 | Certificate upload | Per insurance row, "Upload a document for CODE" (neutral: the proof standard of OD-W3-03 may not be a certificate): the CON-005 `UploadControl` (exported and reused, not copied) with its funnel event parameterised. Link held for one attempt only; completion copy "Document received. It has not been reviewed."; limits unset, store unavailable or no `PUBLIC_STORAGE_ORIGIN` all show the same calm "not available yet" and the record stays |
| D-5 | Fail closed on minimums | The screen contains no coverage amount, limit, required type, "meets", "sufficient", "compliant" or "approved" wording; a copy-scan test pins this. A note says Fixora has not published minimum coverage and a recorded policy counts only when it shows Verified |
| D-6 | No override, no staff surface | No verify/reject/override control and no `/manage/` operation (the existing source scan covers the new files); administrators cannot change a status |
| D-7 | Reporting | Funnel names only: `insurance_viewed`, `insurance_recorded`, `insurance_document_uploaded`; the pinned list test is updated |
| D-8 | Docs | Requirement file: DONE with completion record on the branch (counts as DONE only on reconciliation after merge). Contractor README gains the route line |
| D-9 | Not in scope | Minimums, required coverage types and proof standard (OD-W3-03); retention (OD-W3-09); the broker's list; a document viewer; showing carrier or policy number back (the contract returns neither); staff review |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand |
| --- | --- | --- |
| Expiry shown is the server's; no client expiry logic | `insurance.test.tsx` rows, `con-006-insurance.spec.ts` | Not broken separately (no client expiry code exists to break; the test pins an expired date on a SUBMITTED row) |
| Only INSURANCE rows listed | `insurance.test.ts` | Replaced the kind filter with `true`: the named test failed; restored |
| Form validates required carrier, policy number, effective date; body has no holder | `insurance.test.ts` | Not broken separately (same shape as CON-005 form tests) |
| No coverage/minimum/approval wording | `insurance.test.ts` copy scan | Changed the note to "approved when it meets the minimum": the copy scan failed; restored |
| Rejected shows reason code only | `insurance.test.tsx` | Same guard function as CON-005 (`rejectionCodeOf`, broken there) |
| Administrator only | `org-context.test.ts` | Added `technician` to the NAV row: two tests failed; restored |
| Upload only for a record under review; never reads as approval; limits unset is calm | `insurance.test.tsx`, e2e | Removed the `UPLOADABLE` guard in `InsuranceRows`: the named test failed; restored |
| Browser | `con-006-insurance.spec.ts` | n/a |

Results are recorded in section 5 when run.

## 4. Open decisions register (nothing invented)

| ID | State here |
| --- | --- |
| OD-W3-03 (insurance minimums) | Pending values; no limit, type or standard; screens manage records only |
| OD-W3-09 (retention) | Open; no duration, no deletion control |
| OD-SUP-002-01 (evidence limits) | Open (backend); upload fails closed |
| OD-W3-11 | PARTIAL as FIX-SUP-005 / CON-005: nothing says who reviews or when |

## Dated note (2027-01-01): a record without an answer

A policy whose answer was lost keeps its request code while the panel is open, also after another one was sent, and the add form and the renewal form share it. **Limit:** the panel holds it. After another page, another company or a reload it is gone: the list is read anew and does not say that a send was in doubt, so the person looks there before sending it again.

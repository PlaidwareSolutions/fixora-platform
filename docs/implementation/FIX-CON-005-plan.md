# FIX-CON-005 - Implementation Plan (Credential/license management)

**Requirement:** `docs/requirements/wave-3/FIX-CON-005.md` (Wave 3, sequence 16, P0; owner `platform`). Review tier STANDARD in the requirement; this plan asks for **HIGH** because it adds a server read route and handles uploads (the requirement itself says to raise the tier for uploads).
**Branch:** `req/FIX-CON-005-credential-management`, worktree `/Users/nawaz/projects/fixora-con5`, from `main` at `a1fa315c`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented. Counsel round 14 (2026-11-11) approved the approach and the fail-closed defaults; the concrete values (OD-W3-02 credential list, OD-W3-03 insurance minimums, OD-W3-09 retention periods) are still pending, so everything that depends on them keeps failing closed exactly as the backend does.
**Binding sources:** ADR-0012 (R8 to R10: roles are opaque keys, the organization is `supply.contractors.id`, resolved from the resource), ADR-0013, ADR-0014, FIX-CON-001 plan (provider, `Protected`, `StateView`, reporting, role tables), FIX-CON-002/003/007 plans (the minimum-supporting-work and organization-typed-permission precedents), FIX-SUP-002 (credential routes, evidence upload and confirm), FIX-SUP-005 (matrix and its inventory guard, and the OD-W3-11 PARTIAL precedent), FIX-DATA-004 (private signed uploads), FIX-RISK-013 (a value that does not exist fails closed), FIX-HO-005 (browser uploader, copied), Contractor App Specification sections 3 and 11, Client Experience Standard section 15.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Submit, upload, status routes | Exist (FIX-SUP-002): `submitContractorCredential`, `submitTechnicianCredential`, `requestCredentialEvidenceUpload`, `confirmCredentialEvidenceUpload`, `getCredential`, `listTechnicianCredentials`. Organization-typed: `credential.submit`, `credential.read`, `credential.evidence.upload`, held by `contractor_admin` and `platform_admin` only (migration 0032), resolved from the path or the credential (`ofContractor`, `contractorOfCredential`) |
| Company-held list route | **Missing at `a1fa315c`.** The repository has `listCredentialsForContractor` (company-held rows, `technician_id IS NULL`) and eligibility already reads it, but no query, route or contract exposes it. Without it the company's licences cannot be shown (CON-003 precedent: minimum supporting work, built here) |
| Rejection | `SupplyCredentialResponse.decision_reason_code` is a closed-code string (`^[A-Z][A-Z0-9_]{0,63}$` on the staff reject request). No free text exists in the response; "reason code only" is already the contract |
| Upload limits | `requestCredentialEvidenceUpload` refuses `SUPPLY_EVIDENCE_LIMITS_NOT_SET` while OD-SUP-002-01 is undecided (and `SUPPLY_STORAGE_UNAVAILABLE` where no store is composed). So today the upload cannot succeed in any deployed environment; the screen must say so calmly, not invent a limit |
| Credential codes | No list exists (OD-W3-02). The request takes a code by pattern `^[A-Z][A-Z0-9_]{0,63}$`; eligibility answers "not eligible" and the requirement set `null` with no active `trust-risk.technician-compliance` version. Nothing in the client may name a credential |
| Browser upload | Direct `PUT` to the signed link needs the storage origin in `connect-src`. The contractor app has none; the homeowner app has `PUBLIC_STORAGE_ORIGIN` (FIX-HO-005) and the `putObject`/`xhrTransport` uploader |
| Migration | None needed. The 0049 slot is not consumed; the lane renumbers nothing |

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Missing read | One route: `GET /api/v1/contractors/{contractorId}/credentials`, operation `listContractorCredentials`, query `ListContractorCredentials` on Supply (reads `listCredentialsForContractor` in a transaction of its own; an unknown company is `SUPPLY_CONTRACTOR_NOT_FOUND`). Response `ContractorCredentialsResponse { contractor_id, credentials: SupplyCredentialResponse[] }`, oldest first (the repository order). No licence number, policy number, decider or document key (specification section 18) | Compose from technician lists (rejected: company-held rows have no technician) |
| D-2 | Permission | **Reuse `credential.read`**: who may submit and upload may read the status; technicians do not hold it. Organization from the path by `ofContractor`; an unknown and a foreign company both answer 403 (H-3). No new key, no Identity migration, `SUPPLY_PERMISSIONS` unchanged | A new key (rejected: it would grant the same people the same facts) |
| D-3 | No override | The screens contain **no** verify, start-verification, reject, approve, activate or manual-override control, and call no `/manage/` operation. A source-scan test pins this by operation name. "Uploaded does not mean approved": the only place "Verified" appears is the server's own status | A disabled approve button |
| D-4 | Screens | `/credentials` in `apps/contractor`, inside `Protected` and the frame. H1 "Credentials"; the company's credentials as rows (kind, code, server status, expiry, rejection code when REJECTED); "Add a credential" form (kind Licence or Other; code; for a licence: number, issuing authority, jurisdiction `XX-YY`; optional dates); per row "Upload a document". The same panel is mounted on the technician detail for that technician's credentials (`submitTechnicianCredential`, `listTechnicianCredentials`), replacing the read-only list from CON-003. Insurance rows are listed read-only with their status; recording insurance is FIX-CON-006 | Company page only |
| D-5 | Credential code | A text field validated by the contract pattern. No code is suggested, defaulted or listed; the page says the list of required credentials has not been published and a code that no requirement names satisfies nothing. When OD-W3-02 lands, a later requirement swaps the field for a picker over the requirement set (hand-off) **Amended 2026-12-26** (recommended option taken under the part-owner's standing instruction): each row has "Renew", which opens the form with that record's own kind and code already set, shown as words and sent unchanged. It is the company's own earlier entry, not a suggestion: the form for a new one still suggests, defaults and lists nothing, and the server still receives a new credential | Invent a starter list (forbidden) |
| D-6 | Upload sequence | Choose a file; the client sends only its content type and exact size (no limit of its own, no type allow-list: OD-SUP-002-01 is the server's); `requestCredentialEvidenceUpload` (one intent), `PUT` to the link with the server's `required_headers` (the HO-005 `putObject`, copied: link held for one attempt, never stored, logged, reported or put in a URL), then `confirmCredentialEvidenceUpload` (one intent). Then the list is re-read from the server. Completion copy is "Document received. It has not been reviewed." and never the word approved or verified; the confirm answer's `verified` is about the stored object, and the screen does not use it as a credential status | Optimistic status change (forbidden) |
| D-7 | Fail closed | `SUPPLY_EVIDENCE_LIMITS_NOT_SET` and `SUPPLY_STORAGE_UNAVAILABLE`: "Document upload is not available yet" (calm notice, the credential record stays). `SUPPLY_EVIDENCE_LIMIT_EXCEEDED`, `_MISMATCH`, `_SLOTS_FULL`, `_NOT_PENDING`: one closed message each by code table, an unknown code shows the shared state view; the message text of the server is never read. With `PUBLIC_STORAGE_ORIGIN` unset the upload control is not offered at all and says the same | Show raw server text |
| D-8 | Rejection | A REJECTED credential shows its `decision_reason_code` as a code and nothing else (no explanation, no remedy text: reason vocabulary is not an enum). The code is shown only when status is REJECTED; a stale code on another status is not shown. A renewal is a new credential (the form), never an edit **Amended 2026-12-26:** the code is shown spelled out as words ("Document unreadable"), still without explanation or remedy; the code itself stays in the row's data | Free-text reason |
| D-9 | Status words | Reuses the closed tables of CON-003 (`CREDENTIAL_STATUS_LABEL`, `CREDENTIAL_KIND_LABEL`), keyed by the OpenAPI enums; an unknown value shows "Unknown status". A helper line states that a credential counts only when it shows Verified, and that Fixora reviews submissions. It does **not** say who reviews or when: OD-W3-11 is PARTIAL here as in FIX-SUP-005 (fail closed everywhere; "reaches a person" waits on the Operations queue) | Promise a review time |
| D-10 | Config and CSP | Optional `PUBLIC_STORAGE_ORIGIN` joins the contractor public section, settings validation (https; http on loopback in development) and the CSP `connect-src` (only that origin is added). Copied from the homeowner app | A wildcard origin |
| D-11 | Roles (R10) | The `NAV` table gains "Credentials" for `contractor_admin`; `offersSection` reads the same table. A technician sees no entry; the URL shows the forbidden state without requesting the list; a 403 renders the same state | A separate guard |
| D-12 | Reporting | Funnel events `credentials_viewed`, `credential_submitted`, `credential_document_uploaded` (names only: no code, id, status or file facts); the pinned list test is updated | |
| D-13 | Matrix and counts | `listContractorCredentials` joins the FIX-SUP-005 matrix (allow administrator of A and staff; deny the standard seven, unknown and foreign company identical). Counts, contract, bootstrap and census tests move in the same commit | |
| D-14 | Contract and spec | OpenAPI `listContractorCredentials` and `ContractorCredentialsResponse`; generated artefacts and client regenerated; baseline comparison passes (additive). One dated bullet in the Supply domain document, the `ListContractorCredentials` manifest entry and the application contract test | |
| D-15 | Not in scope | Insurance entry (FIX-CON-006); the credential list, insurance minimums and retention periods (OD-W3-02, 03, 09, open: nothing invented; no retention duration appears); a reviewer or a review queue (OD-W3-11); verify, reject and override (staff routes, untouched); a document viewer (no read link exists for a contractor; evidence stays private) | |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| Only the company-held credentials of that company appear | `supply-matrix` "listContractorCredentials lists only the company-held credentials ..." | Dropped `AND technician_id IS NULL` from `listCredentialsForContractor` (domain rebuilt) | the named test failed; restored |
| Same people as the write | `supply-matrix` row `listContractorCredentials`, the route-table cover and the size pin | Swapped the route's permission to `contractor.read` (technicians hold it) | the row's deny cases, the cover test and the size pin failed; restored |
| Unknown and foreign company answer alike | `supply-matrix` "an unknown id answers 403 ..." (the row is in its loop) | Covered by the new row; the generic loop replaces the contractor id | passes with the row |
| A rejected credential shows its reason code only | `credentials.test.ts`, `credentials.test.tsx` | Removed the REJECTED guard in `rejectionCodeOf` | two tests failed; restored |
| Limits not set fails closed, calmly | `credentials.test.ts` (code map), `credentials.test.tsx` | Mapped `SUPPLY_EVIDENCE_LIMITS_NOT_SET` to `try_again` | the map test failed; restored |
| Upload completion never reads as approval | `credentials.test.tsx`, `credentials.test.ts` (copy scan), `con-005-credentials.spec.ts` | Changed the received line to "received and approved"; separately put "approved" in the not-available copy | the received test, then the copy scan and the not-available test failed; restored |
| Only the administrator is offered the page | `org-context.test.ts` | Added `technician` to the NAV row | two navigation tests failed; restored |
| Licence detail only for a licence; no required code listed | `credentials.test.tsx` | Forced the licence fields off | the form test failed; restored |
| No override control and no staff route | `source-scan.test.ts` | Added the word `verifyCredential` to a source file | the named test failed; restored |
| Only the uploader opens a storage connection; the storage origin is the only addition to connect-src | `source-scan.test.ts`, `security-headers.test.ts`, `settings.test.ts` | Not broken separately (the uploader scan is the same shape as FIX-HO-005's, which was) | pass |
| Browser | `con-005-credentials.spec.ts` (6 tests): signed-out redirect on the real API; list, rejected code, blank form sends nothing, add and renewal; upload happy path ends "received", status stays Submitted, link not in the URL; limits-not-set notice; technician forbidden with no list request; server 403. Run with the neighbouring `con-001` to `con-011` specs: 61 passed | | |

## 4. Open decisions register (nothing invented)

| ID | State here |
| --- | --- |
| OD-W3-02 (credential list) | Open; no code is named; D-5 |
| OD-W3-03 (insurance minimums) | Open; untouched; insurance is read-only here |
| OD-W3-09 (retention) | Open; no duration; no deletion control |
| OD-W3-11 (ambiguity reaches a person) | PARTIAL, as FIX-SUP-005: fail closed; D-9 |
| OD-SUP-002-01 (evidence limits) | Open (backend); the upload fails closed; D-7 |

All questions had a clear recommended answer consistent with recorded decisions; adopted, none blocks.

## 5. Evidence

Pre-push battery on the lane (`lane-battery.sh`, DB `fixora_test_con5`, Redis 8): lint, typecheck, architecture, build, bundles, contracts:validate, test:contract, events:validate, db:validate, full integration at concurrency 1, recovery, planning docs, PG18 integration and the full e2e (191 passed) all exit 0. Two first-run failures were fixed in a follow-up commit: `format:check` (Prettier on `openapi.yaml`) and the manifest-transcription test (the query order follows the specification's amendment order, so `ListContractorCredentials` goes last); both re-verified locally (`prettier --check .`, `validate-workspace.domains.test.mjs` 27 of 27, `contracts:validate`, planning docs). No migration, no new permission, no event.

## 6. Completion

Built on the branch; the requirement file is marked DONE on the branch and counts as DONE only by reconciliation after merge to `main`. Independent review: HIGH requested (new read route, uploads). Single part; no later part.

## Hand-offs

- Deployed environments offer no upload until `PUBLIC_STORAGE_ORIGIN` is set on `contractor-web`, the bucket CORS allows `PUT` from the app origin, and the document limits exist (OD-SUP-002-01). Nothing was set by this requirement.
- OD-W3-02: when the required-credential list lands, a later requirement swaps the code field for a picker over the requirement set.
- OD-W3-11: PARTIAL as FIX-SUP-005: nothing here says who reviews or when.

## Dated note (2027-01-01): a record without an answer

A credential whose answer was lost keeps its request code while the panel is open, also after another one was sent, and the add form and the renewal form share it. **Limit:** the panel holds it. After another page, another technician or a reload it is gone: the list is read anew and does not say that a send was in doubt, so the person looks there before sending it again.

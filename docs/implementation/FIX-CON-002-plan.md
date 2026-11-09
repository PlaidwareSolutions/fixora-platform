# FIX-CON-002 - Implementation Plan (Company profile/onboarding)

**Requirement:** `docs/requirements/wave-3/FIX-CON-002.md` (Wave 3, sequence 13, P0; owner `platform`). Review tier STANDARD in the requirement; this plan asks for **HIGH** because it adds a server route that writes, two permissions and an acceptance record.
**Branch:** `req/FIX-CON-002-company-profile`, worktree `/Users/nawaz/projects/fixora-con2`, from `origin/main` at `1dd67054`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented; the two gaps are designed around (D-4 to D-6, D-9).
**Binding sources:** ADR-0012 (R8 to R11, R16, R17: roles are opaque keys, the organization is `supply.contractors.id`, resolved from the resource; Identity owns permission rows), ADR-0013, ADR-0014, FIX-CON-001 plan (provider, `Protected`, shell, `StateView`, reporting, role tables), FIX-CON-003 plan (the minimum-supporting-work precedent), FIX-SUP-002 (routes and conventions), FIX-SUP-005 (the authorization matrix), FIX-RISK-013 (a value that does not exist yet fails closed, nothing is invented), Client Experience Standard, `docs/execution/wave-3/founder-decisions-needed.md` (OD-W3-01 open).

## 1. Check before building

| Source | Finding |
| --- | --- |
| Edit route | **Missing at `1dd67054`.** `ContractorResponse` is `id`, `legal_name`, `version`; the only contractor routes are `createContractor` (staff), `getContractor`, the zone, credential, insurance and technician routes. `ContractorRepository.saveContractor` (compare-and-set on the version) exists and no command uses it |
| Profile fields | The Supply specification section 3 lists `Contractor` with no fields; migration 0029 gives the table `legal_name` and `version` only; the contractor app specification names the screen "Business profile and contacts" without fields. **The legal name is the only profile field any source names**, so the profile is the legal name. Contacts, trading name, address, identifiers: not invented (OD-CON-002-01, new, founder with counsel) |
| Agreement | No table, command, query, route or wording exists anywhere. OD-W3-01 (classification, counsel question A-1) is open, so no wording, term or version can exist yet |
| Existing permissions | `contractor.read` (administrator, technician, staff) is right for reading the agreement status. No existing key fits a write to the company (`service-zone.set`, `technician.*` and `credential.*` name other acts), so two keys are added (D-3) |
| Version guard | The route pipeline requires `expected_version` on a versioned route and the repository save compares it; both are used |
| FIX-RISK-013 pattern | A value that does not exist yet (the requirement set) is read through a port; with no value the answer is "none", the decision fails closed and nothing is invented. The agreement version label follows the same shape (D-5) |
| Parallel lane | FIX-CON-003 (#273) adds `listTechnicians` (130 operations, matrix 35 routes, allow 47, deny 262) and contractor roster screens (`routes.ts`, `org-context.ts` NAV, `reporting.ts`). This lane's numbers stack on it at resync (section 5) |

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Server surface | Three routes, the smallest honest set: `POST /api/v1/contractors/{contractorId}/profile` (`updateContractorProfile`, versioned), `GET .../agreement` (`getContractorAgreement`), `POST .../agreement/acceptance` (`acceptContractorAgreement`). Organization from the path through the existing `ofContractor` resolver (an unknown or foreign company is 403, H-3); the actor is `request.actor`; no organization or user in any body. A write route is `POST` because the router has no `PATCH` (the zone writes are `POST` too). **Lead-adopted** | `PATCH` (needs a router change) |
| D-2 | Profile fields | The legal name only; the command is closed (`expected_version`, `legal_name`), trims, 1 to 200 characters, no control character (the migration's own check). The same name is `unchanged` (no version bump, no audit row). Audit `contractor.update` carries the new version, never a name (CONFIDENTIAL). No event: the requirement publishes none | Invent contact fields (rejected: OD-CON-002-01) |
| D-3 | Permissions | Two new keys, both `organization`-typed: `contractor.update` (contractor administrator, platform administrator: R17 (b), as 0032) and `contractor.agreement.accept` (**contractor administrator only**). Reading the agreement reuses `contractor.read`. Staff must not hold the accept key: an acceptance is the company's own act, and a staff-recorded one would be a fabricated acceptance. Migration 0039 (Identity owns the rows). `SUPPLY_PERMISSIONS` 24 to 26; identity keys 92 to 94; links contractor_admin 15 to 17, platform_admin 67 to 68 | Give staff the key; reuse `service-zone.set` |
| D-4 | Acceptance record | Migration 0038: `supply.contractor_agreement_acceptances` (contractor, version **label**, accepting user id by reference, accepted-at), unique per company and label, append only (the `reject_update` guard), label pattern `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. **No wording, no term, no classification column.** The row is the whole acceptance: "an administrator accepted version X at time T" | A status column; wording in the table |
| D-5 | Versioned placeholder, fail closed | The active version label is an optional composition option `agreementVersion?: () => string \| null` of the Supply application, default none, and **neither deployable composes a version** (the production options pass `() => null` explicitly). With no active version: `GetContractorAgreement` answers `NOT_AVAILABLE` and `AcceptContractorAgreement` refuses 422 `SUPPLY_AGREEMENT_NOT_AVAILABLE` before any write, whatever label the client sends; a throwing or malformed source is none. A label that is not the active one is 409 `SUPPLY_AGREEMENT_VERSION_STALE`. So an acceptance cannot be fabricated by the client, by staff, or by a missing source. Counsel's answer arrives as a later requirement that supplies the label source (and the reading surface, D-9) | A hard-coded placeholder version (rejected: it would make acceptance possible with no agreement) |
| D-6 | Acceptance semantics | The first acceptance of a label is `created` (201); repeating it is `unchanged` (200) and keeps the first record; a new active label reads `PENDING` again and the earlier acceptance stays as history in the answer. Accepting writes an audit row `contractor.agreement.accept` (label only) and publishes no event | Overwrite the earlier acceptance |
| D-7 | Contract and spec | OpenAPI: three operations and the schemas `UpdateContractorProfileRequest`, `AcceptContractorAgreementRequest`, `ContractorAgreementResponse` (status enum NOT_AVAILABLE, PENDING, ACCEPTED); generated artefacts and client regenerated; baseline comparison passes (additive). Supply spec amendment (three bullets), manifest names `UpdateContractorProfile`, `AcceptContractorAgreement`, `GetContractorAgreement`, application contract test updated | |
| D-8 | Screen | `/profile` in `apps/contractor`, inside `Protected` and the frame: one H1 "Company profile", a "Business profile" section (a labelled legal-name field, Save, a status line) and an "Agreement" section. The `NAV` table gains "Company profile" for `contractor_admin`; a technician sees no entry and the URL shows the forbidden state without any read. Every write goes through the generated client with one intent (idempotency key) per submission; a version conflict reloads the latest and shows the conflict state, never overwrites. A 403 shows the forbidden state | A separate page per section |
| D-9 | Agreement UI | `NOT_AVAILABLE`: "The agreement is not available yet", no button. `PENDING`: the version label and an "Accept version X" button. `ACCEPTED`: the label and the date. The copy states no term and no consequence (a test scans the copy). **Hand-off:** the button reads only a label; the requirement that activates a version must also show the wording before it can be accepted (nothing renders wording today because none exists) | A disabled button |
| D-10 | Reporting | Funnel events `profile_viewed`, `profile_saved`, `agreement_accepted` (names only; no name, label or id) | |
| D-11 | Shared files | `apps/contractor` `routes.ts`, `org-context.ts` (one NAV row), `reporting.ts` (three names), `use-server.ts` (`useCommand`, copied from the homeowner app) and a new `commands.ts` (copied): the first contractor write, so the submission runner arrives here. Resync with #273 touches the same three lists and is additive | |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| No active version: nothing is accepted, nothing written | `supply-matrix` "the agreement fails closed" (422 for any label, fingerprint unchanged) | Removed the active-version refusal and the stale-label check, recorded the client's label | the fail-closed test and the "names its version" test failed; restored |
| A stale profile version is not written | `supply-matrix` "the company profile saves ..." | Removed the version comparison and saved with the current version | failed; restored (note: removing only the command's comparison does not fail, the repository's compare-and-set catches it, defence in depth) |
| Staff cannot accept for a company | `supply-matrix` row `acceptContractorAgreement` (staff denied), `authorization-matrix` seeded links, seeds census | Linked `contractor.agreement.accept` to `platform_admin` in 0039 | the row, the pinned size, the dedicated test and the seeded-links test failed; restored |
| The accept button exists only for a pending version | `company-profile.test.tsx` | Showed the button whenever a label exists | "shows an accepted version ... no button" failed; restored |
| Only the administrator is offered the profile | `org-context.test.ts`, `con-002-profile.spec.ts` | Added `technician` to the NAV row | the navigation test failed; restored |

Also: `agreement-repository.integration.test.ts` (one row per company and version, first kept, append only by name, label pattern by name), `agreement-version.test.ts` (a throwing or malformed source is none), `agreement.test.ts` (copy keyed by the contract enum, no term in the copy, name rules, UTC date), `company-profile.test.tsx` (the three states, the form), seeds census and `authorization-matrix` link tables, bootstrap and contract route counts, the matrix inventory (three rows), and the browser spec `con-002-profile.spec.ts` (signed-out redirect on the real API; save survives reload; blank not sent; conflict not overwritten; server 403; not-available, accept and reload; technician forbidden with no read; axe on the sign-in-free states: the profile form, not-available, pending, accepted, conflict, server-refused and technician-forbidden).

## 4. Out of scope and designed around

- **OD-W3-01 (agreement, classification):** open. No wording, version, classification or legal field. Fails closed (D-5).
- **OD-CON-002-01 (new):** which profile facts beyond the legal name. Not decided, not invented (D-2). Register: `docs/execution/wave-3/founder-decisions-needed.md` section 6b.
- The dashboard heading keeps the previous company name until the next load after a rename (the organization context is read at sign-in); a rename shows in the profile form at once.

## 5. Resync with FIX-CON-003 (#273)

#273 landed while this lane was built (`162cffd0`) and was merged in. The stacked pins are: 133 operations, bootstrap routes 133, matrix 38 routes (27 public-side, 11 staff), allow 52, deny 283, published routes in the API contract test 130. The contractor `routes.ts`, `NAV` (Dashboard, Technicians, Company profile), funnel list and the `con-001` navigation assertion keep both sides; the screen uses CON-003's `offersSection`.

## 6. Evidence (head after the merge)

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm format:check` | 85 of 85, 83 of 83, clean |
| `pnpm contracts:validate` | clean, baseline comparison additive |
| `pnpm test:architecture` | 31 of 31 |
| `pnpm workspace:test` | 1327 pass, 0 fail |
| `apps/contractor` unit | 13 files, 84 tests |
| `apps/api` full integration (`pnpm test:integration`, `REDIS_URL` set) | 58 files, 479 passed, 1 todo |
| `domains/marketplace-supply` integration | 14 files, 122 passed |
| `domains/customer-identity` integration (seeds census) | 23 files, 271 passed |
| `platform/database` integration (migration gate) | 6 files, 54 passed |
| Browser: `con-001`, `con-002`, `con-003` specs | 24 passed (`con-002` alone: 8 passed, three runs in a row) |

## 7. Completion

Pending independent review and merge; DONE only by reconciliation after merge.

## 8. Review round notes

- `contractor.update` is held by `platform_admin` through R17 (b) on a public route, and the matrix now has an explicit staff allow case in the profile test. It joins the FIX-SEC-004 H-S1 follow-up list: staff keys on public routes bypass the staff factor rules (the known M-C/H-S1 exposure).
- Production leaves `agreementVersion` at `() => null`; `supply-composition.test.ts` pins it. The first non-null value must be a deliberate, reviewed act under the requirement that adopts counsel's wording (OD-W3-01).
- Migration 0038 makes the acceptance record append only against UPDATE, DELETE and TRUNCATE, as `identity.terms_acceptances` does.

## Reviews (completion)

Independent HIGH review: **ACCEPTED WITH NOTES** — both rulings in the lane's favour: the fail-closed agreement option is accepted (with the condition, now pinned by a test, that the first non-null version is a reviewed act of the requirement adopting counsel's OD-W3-01 wording, from a governed immutable record tied to the wording itself), and withholding `contractor.agreement.accept` from staff is ratified — a staff-recorded acceptance would claim a consent the company never gave. Four minors and three notes, plus the security review's two below-bar items, fixed at `24c7a315`: the production-null pin test, DELETE and TRUNCATE guards on the consent table (the `identity.terms_acceptances` precedent), the copied conflict-handling unit test, the honest technician-forbidden request assertion, the explicit staff-rename coverage with `contractor.update` joining the FIX-SEC-004 H-S1 follow-up list, the wording corrections and axe on all seven states. Security review: **clean** — consent integrity verified end to end; the merge commit carried only the expected conflict resolutions. Lead read of the fix diff passed. Coverage: pre-flight + CI gate (owner decision 2026-11-08).

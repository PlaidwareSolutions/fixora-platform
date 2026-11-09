# FIX-CON-003 - Implementation Plan (Technician roster)

**Requirement:** `docs/requirements/wave-3/FIX-CON-003.md` (Wave 3, sequence 12, P0; owner `platform`). Review tier STANDARD.
**Branch:** `req/FIX-CON-003-technician-roster`, worktree `/Users/nawaz/projects/fixora-con3`, from `origin/main` at `4fb283ed`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented.
**Binding sources:** ADR-0012 (R8 to R10: roles are opaque keys, the organization is `supply.contractors.id`, resolved from the resource), ADR-0013, FIX-CON-001 plan (provider, `Protected`, `AppShell`, `StateView`, reporting, role tables), FIX-SUP-002 (routes and conventions), FIX-SUP-005 (the authorization matrix and its inventory guard), Client Experience Standard.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Roster list route | **Missing at `4fb283ed`.** `/contractors/{contractorId}/technicians` had only `POST` (`inviteTechnician`) and `/technicians/me`. The repository already had `listTechniciansForContractor`; no query, route or contract used it |
| Lead ruling (2026-11-09) | The route is this requirement's minimum supporting work (Marketplace Supply participates). Build it here, reusing an existing permission if one honestly fits |
| Detail routes | `getTechnician`, `getTechnicianEligibility`, `listTechnicianCredentials`, `getTechnicianSkills` exist and are organization-typed (`technician.read`, `technician.eligibility.read`, `credential.read`) |
| Names | `TechnicianResponse` carries no name and no person (`user_id` never leaves the server). The roster identifies a technician by the first eight characters of its id; nothing is invented |
| Status vocabulary | `TechnicianResponse.status` (13 values), `SupplyCredentialResponse.status` (6) and `.kind` (3) are OpenAPI enums. `TRAINING_PENDING` and `SANDBOX_TEST` have no defined content (OD-W3-10, gap G-7), so labels are the names and nothing more |
| E2E composition | Every Supply route is stubbed (`stubSupplyRoutes`, refusing database) and there is no control to seed a membership or a technician. Screens run against a mocked API origin (ho-003 precedent); only the signed-out redirect is real |

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Missing list route | Build it here (lead ruling): query `ListTechnicians`, route `GET /api/v1/contractors/{contractorId}/technicians`, operation `listTechnicians` (130 operations) | Wait for a separate requirement |
| D-2 | Permission | **Reuse `technician.read`** (the key `getTechnician` uses): `contractor_admin` and `platform_admin` hold it, the technician's own keys do not. No new key, no Identity seed migration, no seeds census change, `SUPPLY_PERMISSIONS` stays at 24 | A new `technician.list` key (rejected: it would grant the same people the same facts) |
| D-3 | Organization | Resolved from the path by the existing `ofContractor` resolver; Supply confirms the company exists before the permission is decided, so an unknown company and a foreign one both answer 403 (H-3). The body and query never name an organization | Organization in the query |
| D-4 | Paging | `limit` (1 to 50, default 50, else 400) and `after` (the previous page's `next_after`, a technician id); keyset on `(created_at, id)`. The cursor row is looked up inside the same contractor, so another company's id as a cursor yields an empty page. One extra row is read to know whether another page exists. Items are `TechnicianResponse` exactly (ids, status, version, approval flag) | Offset paging; a page-count total |
| D-5 | Matrix | `listTechnicians` joins the FIX-SUP-005 matrix: allow administrator of A and staff; deny anonymous, no role, technician of A, another technician of A, administrator and technician of B (the cross-organization direction), removed member; reads assert the status code and the nothing-written fingerprint. Counts 34 to 35 routes, 23 to 24 public, attempts allow 45 to 47 and deny 255 to 262. A dedicated test proves only the company's own technicians appear, a foreign cursor reads nothing and the cursor chain ends | |
| D-6 | Contract | OpenAPI `listTechnicians` and `TechniciansResponse`; generated artefacts and client regenerated; baseline comparison passes (additive) | |
| D-7 | Spec | One dated bullet in the Supply domain document and the `ListTechnicians` manifest entry; the application contract test lists it | |
| D-8 | Screens | `/technicians` (roster) and `/technicians/[technicianId]` (detail) in `apps/contractor`, inside `Protected`, in the existing frame. The roster: heading, rows of reference, status, since-date, approval flag; "Show more" appends the next page, each page read on its own. Empty roster: "No technicians yet", calm, not an alert | Table component |
| D-9 | Detail | Four independent reads: the technician (status, since, service-profile approval), eligibility (eligible or not, reason codes as codes, requirement set when named), credentials (kind, code, status, expiry) and skills (a count: skill ids are opaque and no catalog route is in scope). A failing section shows its own state and leaves the rest | One combined read |
| D-10 | Status copy | Closed tables keyed by the OpenAPI enums (a missing key does not compile); `technician-status.test.ts` pins their keys to `contracts/generated/api/openapi.json`. An unknown value shows "Unknown status", never raw text, never a prototype property. Reason codes are shown as codes: their vocabulary is not an enum and no copy is invented | Free text |
| D-11 | Roles (R10) | The `NAV` table gets a `Technicians` row for `contractor_admin`; `offersSection(role, href)` reads the same table, so the menu and the screen cannot disagree. No role-literal comparison. A technician-role person sees no entry, and opening the URL shows the forbidden state without requesting the roster; the server refuses anyway and a 403 renders the same calm state | A separate guard table |
| D-12 | Reporting | Funnel events `roster_viewed` and `technician_detail_viewed` (names only; no id, status or role); the pinned list test is updated | |
| D-13 | Not in scope | No mutation: invite and remove are FIX-CON-004; credential, insurance and zone management are later rows | |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| Only the contractor's own technicians appear; a foreign cursor reads nothing | `technician-repository.integration.test.ts` (keyset and foreign cursor); `supply-matrix` dedicated test | Dropped `AND c.contractor_id = $1` from the cursor lookup | "a listed contractor returns its technicians in creation order" failed; restored |
| Status copy is the contract's enum | `technician-status.test.ts` | Removed `SANDBOX_TEST` from the table | "names every technician status of the contract" failed; restored |
| Roster is administrator-only | `org-context.test.ts` (nav and `offersSection`) | Added `technician` to the `Technicians` row | Both navigation tests failed; restored |
| Server refuses and the matrix inventory | `supply-matrix` row | The inventory test failed until the row was added (the guard working) | Row added |
| Browser | `con-003-roster.spec.ts`: signed-out redirect (real API); roster, status copy, paging with cursor, axe; detail with one failing section, axe; empty, axe; technician role (no entry, forbidden, roster never requested), axe; server 403; retry after 503 | | |

## 4. Evidence

Full `apps/api` integration suite (`pnpm test:integration`, 58 files): 55 files passed without Redis (457 tests passed, 16 skipped, 1 todo) and the 3 files that need Redis (`rate-limit`, `readiness`, `vertical-slice`) passed with `REDIS_URL` set (with `bootstrap`, 19 tests in the 4-file re-run). `supply-matrix`: 40 tests passed. Review round 1 fixes: M-1 bootstrap `routes: 130`; m-1 foreign technician created before the company's own; m-2 `limit=51` and `after=not-a-uuid` refused 400.

## 5. Completion

Pending independent review and merge; DONE only by reconciliation after merge.

## Reviews (completion)

Independent HIGH review (new server route raises the tier): **CHANGES REQUIRED** — one must-fix (the bootstrap route-count pin, which the subset pre-flight missed and the full suite catches) and two test hardenings (the foreign-cursor matrix test could not detect a dropped contractor scope because of creation order; the malformed-cursor and over-limit 400 cases were untested). All fixed at `9591596d`; the scope mutation was re-verified for real (dropping `AND c.contractor_id = $1` and rebuilding the domain package fails the matrix test — note: the API suite runs the domain's built dist, so mutations need a rebuild to be visible). Security review: **clean** — the cursor is bound to the path's company at the SQL level with no existence oracle (foreign, nonexistent and own-last cursors answer identically), no parameter yields an unscoped query or a 500, the permission reuse carries the same organization binding as the single reads, and the merge commit was verified to contain no conflict edits. Lead read of the fix diff passed. Coverage: pre-flight + CI gate (owner decision 2026-11-08).

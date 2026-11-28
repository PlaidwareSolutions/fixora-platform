# FIX-TECH-014 - Phase 1 Plan and Implementation Record (technician: credential alerts)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-014.md` (Wave 5, sequence 16 of 23, P1; owner platform (client); app `apps/technician`). Review tier: **HIGH** for the server read of D-2 (a new route, operation, permission key and identity seed migration), **STANDARD** for the screens.
**Branch / worktree:** `req/FIX-TECH-014-credential-alerts`, `/Users/nawaz/projects/fixora-wt-tech014`, from `origin/main` at `d3b5f84a` (FIX-TECH-012 merged).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set: no lead time, no window, no notification, no legal wording.
**Server, contract, migration, permission, event:** one read in Marketplace Supply (`GetMyCredentialStatus`, `GET /api/v1/technicians/{technicianId}/my-credential-status`), one organization-typed permission key `technician.self.credentials.read` held by the `technician` role (migration `0080`, the number reserved for this lane), one new response schema composed of existing ones. No command, event, policy, state, table or configuration key is added.

## 1. Understanding

An approved technician must see, before travelling, whether Fixora lets them take work, and why not when it does not: an expired credential, a suspended profile, or a block. The requirement asks for the state on Today and on `/credentials`, and an alert for an expired, suspended or blocked state, all from the server's answer; no lead-time warning until OD-W5-13 gives one.

### 1.1 Facts from the code (base `d3b5f84a`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **The technician role holds four Supply keys:** `contractor.read`, `technician.self.profile.create`, `technician.self.profile.submit`, `technician.self.read` (0032), plus `technician.self.availability.read` and `.set` (0058). The credential and eligibility reads (`listTechnicianCredentials`, `getCredential`, `getTechnicianEligibility`) are under `credential.read` and `technician.eligibility.read`, held by `contractor_admin` and `platform_admin` only | `platform/database/migrations/0032_identity-supply-permissions.sql`, `0058_...`; `apps/api/src/authorization-matrix.integration.test.ts` | **Gap:** no read a technician may call states their credentials or eligibility. D-2 adds one in the owning domain |
| F2 | **`getMyTechnician`** answers the caller's own record per company (`TechnicianResponse`: `status` among 13 values, `SUSPENDED` included). The home screen (`/home`, the landing screen after sign-in) reads it per membership through `loadTechnicianContext` | `apps/api/src/routes/supply.ts`; `apps/technician/src/lib/context.ts` | The suspended state is already a server statement; D-2 repeats it in the same read as the credentials |
| F3 | **Credential states** (`SupplyCredentialResponse.status`): `SUBMITTED`, `VERIFYING`, `VERIFIED`, `REJECTED`, `EXPIRING`, `EXPIRED`. The DTO carries kind, opaque code, status, `expires_at`, `decision_reason_code`, version; never a licence or policy number, decider or document key | `openapi.yaml` `SupplyCredentialResponse`; `domain/aggregates/dto.ts` `toCredentialDto` | The screen shows state, never a document (business rule 2) |
| F4 | **Expiry scans** (FIX-SUP-004): a credential goes `VERIFIED` -> `EXPIRING` when it enters the warning window, and to `EXPIRED` once past expiry. The window is OD-SUP-004-01, decided 2026-11-08 as 30 days, set per environment as `SUPPLY_EXPIRY_WARNING_WINDOW_DAYS` (never in code) | `docs/execution/wave-3/founder-decisions-needed.md` (section 7, OD-SUP-004-01); `docs/04-domains/04-marketplace-supply.md` section 16 note | `EXPIRING` is a server-held lead-time state. OD-W5-13 (below) does not let the app warn on it yet: D-5 |
| F5 | **Eligibility** (`GetTechnicianEligibility`): computed now in one transaction from the technician's and the company's credentials (status AND time: a past expiry is not current even while the status still says `VERIFIED`), the skills, Trust & Risk's block state through Supply's port (`CLEAR`, `BLOCKED`, `UNKNOWN`), the service area and the account status. Closed reasons: `NO_ACTIVE_REQUIREMENTS`, `TECHNICIAN_NOT_ACTIVE`, `CREDENTIAL_NOT_CURRENT`, `SKILL_MISSING`, `ELIGIBILITY_BLOCKED`, `BLOCK_STATE_UNKNOWN`, `OUTSIDE_SERVICE_AREA`, `SERVICE_AREA_UNKNOWN`. Every unknown input is a reason, never a pass | `domain/state-machines/eligibility.ts`; `application/queries/supply-queries.ts`; `application/commands/eligibility-inputs.ts` | "Blocked" is the server's reason `ELIGIBILITY_BLOCKED` (FIX-RISK-010's block, read by Supply); the technician needs no Trust & Risk route |
| F6 | **Technician-self routes precedent (FIX-SUP-006):** `/technicians/:technicianId/my-availability` under `technician.self.availability.read`, organization resolved by `contractorOfOwnTechnician` (only the caller's own record; `REJECTED` and `INACTIVE` resolve to nothing), the query re-checks ownership; a `technician.self.*` key gets the 12-hour technician session age by construction | `apps/api/src/routes/supply.ts` (`ofOwnTechnician`, `route`); `supply-queries.ts` `getMyAvailability` | D-2 follows it |
| F7 | **No `/today` route exists.** The app's landing screen after sign-in is `/home` ("Your technician profile"); the specification's route names are illustrative (section 5) | `apps/technician/src/app/home/page.tsx`; `src/app/page.tsx`; Technician App Specification section 5 | "Today" is `/home` (D-1) |
| F8 | **No notification channel:** Engagement delivery for technicians is another wave's; OD-W5-13 option A keeps alerts in the app | register OD-W5-13 | No push, email or SMS is sent; nothing is scheduled |
| F9 | **Times:** no Supply response carries a time zone; the app shows every instant in UTC with the label (`whenUtc`) | `apps/technician/src/lib/time.ts` | An expiry date is shown as `whenUtc(expires_at)`; the client compares no dates |

### 1.2 Decisions the requirement depends on

- **OD-W5-13 (decided 2026-11-16, round 17, option A first):** alerts only on server-held expired, suspended and blocked states, in the app; a lead-time warning follows only when the founder names the number for the app. Placeholder in force: no lead-time warning appears.
- **OD-SUP-004-01 (decided 2026-11-08: 30 days):** the server's warning window that produces `EXPIRING`. It is a Supply setting and the source of the `EXPIRING` state; it is not a decision that the app warns (OD-W5-13 was asked and decided later, for the app, as option A). See G-TECH-014-2.
- **OD-W3-02 (credential requirements):** where no active requirement set exists the server says `NO_ACTIVE_REQUIREMENTS`; the screen shows it as the server's reason, nothing more.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Where | **Today = `/home`** (F7): above the profile cards, one "Can you take work?" summary per technician profile with its alerts and a link to `/credentials`. **`/credentials`** (new route, protected): per profile, the alerts, the eligibility answer with every reason in plain words, and the technician's credentials in the server's order. A "Credentials" navigation link (additive) | A new `/today` route (renames the landing screen other lanes and specs use); alerts on every screen (not asked) |
| D-2 | **Server: one self read (HIGH look)** | `GetMyCredentialStatus`: `GET /api/v1/technicians/{technicianId}/my-credential-status`, operation `getMyCredentialStatus`, permission **`technician.self.credentials.read`** (organization-typed, `technician` role only, migration `0080`). Organization resolved by a new resolver **`contractorOfOwnTechnicianRecord`**: the contractor only when the record is the caller's own, **in any status** (a suspended, rejected or inactive person still reads why); every other record (a colleague's, another company's, an invited slot, unknown, malformed) is the one 403 `AUTH_FORBIDDEN`. The query re-checks ownership (`SUPPLY_TECHNICIAN_NOT_FOUND` otherwise). **One READ COMMITTED transaction (not one snapshot: each statement sees what was committed when it ran):** `technician_status`, the technician-held `credentials` (`SupplyCredentialResponse`, unchanged), and `eligibility` (`TechnicianEligibilityResponse`, computed by the same function as `GetTechnicianEligibility`, refactored into one shared helper so both answer alike). The 12-hour technician session age applies by the key prefix | Granting the technician `credential.read` and `technician.eligibility.read` (organization keys: a technician would read every colleague's credentials and the company's); two self reads (two reads in two transactions, further apart than one); reusing `contractorOfOwnTechnician` (closes the read for `REJECTED`/`INACTIVE`, so the client would need a status rule to know when not to ask) |
| D-3 | Which credentials | **The technician's own** (technician-held) only. The company's own credentials (insurance is company-held only) are not shown: they are read under `credential.read` by the company's administrators. Their effect is stated by the eligibility reason `CREDENTIAL_NOT_CURRENT`, which counts them. Registered as G-TECH-014-1 | Showing the company's insurance to every technician (widens who reads company records without a decision) |
| D-4 | **Alerts (pure mapping, `alertsOf`)** | From the one answer, in this order: **suspended** when `technician_status` is `SUSPENDED`; **blocked** when `eligibility.reason_codes` contains `ELIGIBILITY_BLOCKED`; **expired**, one per credential whose `status` is `EXPIRED` (naming its kind and code). Nothing else raises an alert. No date is compared, no window computed: each alert is a server state | Alerting on `eligible: false` in general (a broader alert than the requirement names; the reasons are shown as state instead); computing "expires in N days" (a client rule and a lead-time warning) |
| D-5 | **`EXPIRING` under the OD-W5-13 placeholder** | An `EXPIRING` credential is shown exactly as a `VERIFIED` one ("Verified"), with its expiry date like every dated credential, no alert, no "soon", no badge, and the raw status code is not printed. Both count as current on the server (F5). When OD-W5-13 option B is decided, the `EXPIRING` copy changes in one place (`CREDENTIAL_STATUS_COPY`) | Printing "Expiring" (that is the lead-time warning OD-W5-13 has not given); hiding the expiry date of every credential (a fact of state, not a warning; the specification lists credential status on `/credentials`) |
| D-6 | Eligibility state | "Can you take new work?": **Yes** only when the server says `eligible: true`; otherwise **No**, with each reason in plain words in the server's order; an unknown reason is shown honestly ("a reason this app does not recognise") with its code, never dropped. A non-`ACTIVE` profile shows the server's reasons too (normally `TECHNICIAN_NOT_ACTIVE`) | Hiding eligibility during onboarding (a client status rule) |
| D-7 | Reading and freshness | Read on open, per profile, bound to that technician id (`useLoad` keyed by it), plus "Check again" by hand. **Not polled** (the states change by staff action or the hourly scan; HTTP default, specification section 12). **A failed read shows the error state with the support reference, never the last answer:** no alert, no "Yes", no "nothing to report" from a stale or absent view; on Today a failed read says the status could not be checked. A 403/404 is "not available" (the neutral copy), never "all clear". Nothing is cached on the device and nothing is queued (reads only) | Polling or SSE (no material gain); caching the last answer for offline (a stale "Yes" before travel is the failure this requirement exists to prevent) |
| D-8 | Copy | Plain words; no legal meaning, no consequence, time or promise beyond the server's state; "Ask your company or Fixora support" as the human path (specification section 14). No credential number or document is ever shown (none is in the contract) | |
| D-9 | Accessibility | Headings per region; the alerts are a labelled list under the heading "Needs your attention" (not `role="alert"`: they are page content read on open, not a change after an action); a polite live region announces the result of "Check again"; the tone is never colour alone (words carry it); axe on every state in both browser specs and at 360 px | `role="alert"` on page load (noisy for screen readers) |

None of D-1 to D-9 is a Constitution section 31 trigger: D-2 is one read in the owning domain under a new organization-typed self key, landed by a Customer & Identity seed migration, on the FIX-SUP-006 precedent (no ADR).

## 3. What the screens show (rule 7)

| Server state (one answer) | Today (`/home`) | `/credentials` |
| --- | --- | --- |
| `eligible: true`, no alert | "Can you take new work? Yes" + link | the same + the credential list |
| `technician_status` `SUSPENDED` | alert "Your profile is suspended" + "No" with reasons | the same + list |
| reason `ELIGIBILITY_BLOCKED` | alert "Fixora has placed a block on your profile" + "No" | the same + list |
| a credential `EXPIRED` | alert "Your <kind> <code> has expired" + "No" when the server says so | the same + list (status "Expired") |
| a credential `EXPIRING` | no alert; "Yes" or "No" as the server says | listed as "Verified", with its expiry date |
| `eligible: false` for other reasons | no alert; "No" with the reasons | the same + list |
| read failed (outage, timeout) | "We could not check your credentials right now" + reference + Check again; no state | the error state + Check again; no state |
| 403 / 404 | "Your credential status is not available here" | the same |

## 4. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 An expired, suspended or blocked state shows an alert from the server | Browser, **unmocked** `tests/e2e/src/specs/tech-014-credentials.spec.ts` (no `page.route`): a technician seeded `ACTIVE` with a `VERIFIED` fixture credential and the fixture policy; Today and `/credentials` say Yes with no alert; a real staff block (recorded through Trust & Risk's own command by the E2E control helper `placeBlock`) makes both show the blocked alert and No; a real staff suspension makes both show the suspended alert; the reads are the real route's. Mocked contract-guarded `tech-014-credentials-states.spec.ts`: an `EXPIRED` credential alert; every alert together; an unknown reason; a failed read and a failed re-read after a good one (no stale state); 403; 360 px. Unit `lib/credentials.test.ts` (`alertsOf` for each state and the absence of each) |
| AC-2 No lead-time warning until OD-W5-13 is decided | Unit: `alertsOf` raises nothing for `EXPIRING`, and its copy equals `VERIFIED`'s; component: an `EXPIRING` credential renders no alert, no "expir" word except the date label, and no status code. Mocked spec: an `EXPIRING` credential with a near date shows no alert |
| AC-3 Accessibility baseline | axe in both browser specs on every state; component tests for headings and the labelled alert list |
| D-2 server read | Domain integration (`domains/marketplace-supply`, PostgreSQL): the answer for the own record in `ACTIVE`, `SUSPENDED` and `REJECTED`; another person's record is `SUPPLY_TECHNICIAN_NOT_FOUND`; company-held credentials are absent; eligibility equals `getTechnicianEligibility` for the same record; a block answer `BLOCKED` gives `ELIGIBILITY_BLOCKED`. API: `supply-matrix.integration.test.ts` entry (own record 200; colleague, administrator, other company, stranger, removed member, staff 403; anonymous 401; no writes), `authorization-matrix` role pins, `staff-routes`/contract pins as the precedent requires; resolver tests |
| Rules (server statement only, no stale view, bound to the record, nothing sent but reads) | Source scan (the new operation in the allowlist; no date arithmetic in the credentials module); component tests; the mocked spec counts requests (reads only, no POST) |

## 5. Open decisions and gaps

No founder decision is opened; nothing is invented. Registered in `docs/execution/wave-5/founder-decisions-needed.md` as lead gaps:

- **G-TECH-014-1:** the technician does not see the company's own credentials (insurance is company-held only); their effect shows only as the eligibility reason `CREDENTIAL_NOT_CURRENT`, which does not say which credential. Showing them is a question of who reads company records.
- **G-TECH-014-2:** the server already marks a credential `EXPIRING` 30 days ahead (OD-SUP-004-01), while OD-W5-13 keeps the app from warning on it. If the founder decides OD-W5-13 option B with a number other than 30, the server's window and the app's warning differ: the app can only warn on what the server marks, so option B's number must be the Supply setting (one number), or the server needs a second statement.

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Migration `0080` grants the new key; it must run in each environment before the screens can read (the deploy runs migrations) | the lead |
| H-2 | FIX-TECH-019 covers these screens in its accessibility and telemetry pass | FIX-TECH-019 |
| H-3 | When Engagement delivers technician notifications (Wave 7), the alerts here are the in-app half; the channel is OD-W5-13 option C | Wave 7 |

## 7. Out of scope

Message channels (Wave 7); credential upload or renewal (FIX-CON-005, the contractor's); any notification; any lead-time warning; training status (no record: OD-W3-10 is an attestation).

## 8. Implementation record

**Status:** built on the branch; IN PROGRESS until the reconciliation after merge to `main`. Review tier: **HIGH** (a new read, operation, permission key and seed migration); the screens alone are STANDARD.

**Server (D-2, D-3).**
- **Query:** `getMyCredentialStatus` and the resolver `contractorOfOwnTechnicianRecord` in `domains/marketplace-supply/src/application/queries/supply-queries.ts`; `GetTechnicianEligibility` and the new read share one function (`eligibilityOf`), so they answer alike. DTO `MyCredentialStatusResponse` (`application/queries/dto.ts`). Manifest query `GetMyCredentialStatus`.
- **Permission:** `TECHNICIAN_SELF_CREDENTIALS_READ` (`technician.self.credentials.read`, organization-typed) in `application/commands/runtime.ts`, exported from `contracts/application.ts`; migration `platform/database/migrations/0080_identity-technician-credential-status-permission.sql` (technician role only).
- **Route:** `GET /api/v1/technicians/:technicianId/my-credential-status` (`getMyCredentialStatus`) in `apps/api/src/routes/supply.ts`, organization from `ofOwnTechnicianRecord`; the 12-hour technician session age by the key prefix.
- **Contract:** `contracts/api/openapi.yaml` (the path and `TechnicianCredentialStatusResponse`, composed of `SupplyCredentialResponse` and `TechnicianEligibilityResponse`); regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*`.

**Client (D-1, D-4 to D-9).** `apps/technician/src/lib/credentials.ts` (the read, `alertsOf`, the words; `EXPIRING` reads as `VERIFIED`), `src/components/credentials.tsx` (`CredentialStatusPanel`, `CredentialPanels`, `CredentialsScreen`), `src/app/credentials/page.tsx`, `ROUTES.credentials`, a "Credentials" navigation link, and the Today panels above the profile in `src/components/technician-context.tsx`.

**Tests.** Domain integration `domains/marketplace-supply/src/application/queries/credential-status.integration.test.ts` (3); API integration `apps/api/src/supply-credential-status.integration.test.ts` (2) and a `supply-matrix` row (one allow, nine denials; pins 49 routes, 65 allows, 376 denials); role pins in `authorization-matrix` and the identity seed test (142 keys, technician 20 links); route and operation counts (`staff-routes`, `api.contract` 224, `bootstrap` 227); unit `lib/credentials.test.ts` (11), component `components/credentials.test.tsx` (7), source scans (four new); browser `tests/e2e/src/specs/tech-014-credentials.spec.ts` (unmocked, 4) and `tech-014-credentials-states.spec.ts` (mocked, contract-guarded, 7). `tech-001-context.spec.ts` now serves the new read with a contract-checked body and names its profile heading exactly.

**Incidental test change.** `supply-matrix`'s `listTechnicians` test no longer expects one slot on the first page of 50: company A holds more than one page once every matrix row has run, and the paging loop in the same test proves the slot is listed.

**Break by hand (each committed first, restored after).** `alertsOf` raising nothing for `EXPIRED`: 3 tests fail. `EXPIRING` worded "Expiring soon": 4 fail. `EXPIRING` raising an alert: 3 fail. The domain owner guard removed: the domain integration test fails. The route resolving any record's organization: the API integration test fails.

**Not done.** No notification, no lead-time warning, no company credentials (G-TECH-014-1), no training status.

## 9. Review fix round and merge

**Review of PR #461:** APPROVE with three minors and two notes. Rulings: D-2 stands (a person reads their own record in any technician status); G-TECH-014-1 goes to the owner in the next question round as registered.

- **m1:** the `listTechnicians` paging loop in `supply-matrix.integration.test.ts` now asserts every row is company A's and the foreign row is never seen, so the exclusion is at least as strong as before the page-one change.
- **m2:** an unknown eligibility reason shows its code beside the sentence (`eligibility-reason-code`, `isKnownReason` in `lib/credentials.ts`). Tested in the component test and the mocked browser spec. Broken by hand (code never shown): the component test fails.
- **m3:** a component test proves `eligible: false` with an empty reason list never says "Yes". Broken by hand (Yes when no reason): it fails.
- **Note 1:** "one snapshot" is corrected to "one READ COMMITTED transaction" in the plan, the contract (`getMyCredentialStatus`, `TechnicianCredentialStatusResponse`), the code comments, the README and the three specification amendments. Each statement sees what was committed when it ran; the three parts are not one snapshot.
- **Note 2:** an API integration case: the own record of a person removed from the company (roles revoked, then membership ended) is refused 403 `AUTH_FORBIDDEN` and nothing is written.

**Merge:** local `origin/main` at `eb8aa516` (FIX-CON-009 Part 1, FIX-COM-002 Part 1, FIX-ENG-005, FIX-ID-008, FIX-HO-017 Part 1, FIX-HOME-008 Part 1; migrations to 0074). Both sides kept in every conflict (the FIX-CON-009 and FIX-TECH-014 amendments of the Supply and API specifications, in that order). Re-derived pins, each confirmed by running its test: published operations 237 (`api.contract`), routes 240 (`bootstrap`), identity permissions 152 with links contractor_admin 19, homeowner 25, platform_admin 89, technician 20 (seeds), Supply permissions 33 (application contract), Supply matrix 49 routes, 33 public, 16 staff, 65 allows, 376 denials (unchanged: the job report route is not in the Supply route module). The migration stays `0078_identity-technician-credential-status-permission.sql` (0075 to 0077 are reserved for lanes ahead); local runs renamed it to 0075 and restored it.

**Last merge and rename (lead instruction):** merged `ce281470`, the claims lane's head, which holds `main` `f49c6434` (complaints 0075 and 0076, FIX-TECH-016 Part 1), the staff close (0077) and claims (0078, 0079). The migration is renamed `0080_identity-technician-credential-status-permission.sql` and every reference with it. Both sides kept in every conflict: the FIX-TECH-016 and FIX-TECH-014 source scans, specification amendments and register entries side by side. Re-derived pins: published operations 255, started routes 258, identity permissions 160, platform_admin links 97, technician links 20.

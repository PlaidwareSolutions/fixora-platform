# FIX-SUP-002 - Implementation Record

**Requirement:** `docs/requirements/wave-3/FIX-SUP-002.md` (Marketplace Supply: command/query application layer; Wave 3, sequence 04, P0; owner `marketplace-supply`). Review tier **HIGH** (authorization and personal data).
**Branch:** `req/FIX-SUP-002-supply-application`, worktree `/Users/nawaz/projects/fixora-sup2`, started from `origin/main` at `8b5f81a`. Migrations `0031` (supply) and `0032` (identity permission seed), the next free numbers on `main`.
**Decisions that bind (not reopened):** OD-SUP-001-02 option A (the organization is `supply.contractors.id`, ADR-0012 R9 amendment); OD-W3-07 default (sole proprietor = one-person organization); OD-W3-14 option A; OD-W3-08 = 7 days (an Identity setting); founder round 8: more than one `contractor_admin` per organization is allowed, and `PAYMENT_PENDING` is satisfied by a recorded manual confirmation (actor, reason, time) until Commerce (W3-C5). The lead adopted the recommended option of every decision below under the owner's standing auto-adopt rule (marked **lead-adopted**); none is a founder answer.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Requirement, "Permissions seeded with FIX-ID-007" | **Not so.** Migration `0030` seeds the two roles and four *organization-invitation/member* permissions only; the technician role holds no permission (its comment says the requirements that own the technician routes seed them). Supply permissions are seeded here, by an Identity-owned migration (ADR-0012 R11: a `-- owner: customer-identity` file) |
| FIX-ID-007 H-1 | `getOrganizationMemberships(userId)` is exported by the Identity facade: organization ids only. The decider scope reads it; a failed read is `null` (unknown), which G-3 refuses |
| FIX-ID-007 H-2 | `createMarketplaceSupplyFacade().contractorExists` stays (the composition adapter and its test use it); `GetContractor` is added beside it as an application query, so the facade contract is unchanged |
| FIX-ID-007 H-3 | Every Supply route that passes `access.organization` resolves it from the **resource** (the technician's or credential's own contractor, read from Supply), never from a body; every such key is organization-typed and the route passes no resource. Matrix row: an administrator of A acting on a technician of B is refused |
| `Authorizer.organizationDecision` | Staff holding the key are allowed on any organization; others need an active membership in exactly the resolved organization and a role linked to the key. An `organizationId` beside a non-organization key is denied. So **staff-only decisions are platform-typed keys with no organization** and live under `/api/v1/manage` (FIX-SEC-004 D1), and contractor-facing keys are organization-typed |
| Staff rule of FIX-SEC-004 | A permission only staff roles hold is mounted only under `/manage`, and nothing under `/manage` is held by a non-staff role (`staff-routes.integration.test.ts`). The 35-route count in `staff-routes.test.ts` is raised to the new total |
| `StepGate.policyVersion` | An integer >= 1; `EvaluatePolicy` returns a string. The adapter parses `v<n>`/`<n>`; anything else is `UNDETERMINED` |
| `EvaluatePolicy` with no declared policy | Throws `POLICY_NOT_DECLARED`; the adapter maps any throw to `UNDETERMINED` (ops review). Supply declares **no** policy (values are the founder's), so every automated gate refuses in production. This is the built behaviour of the sequence ("No policy is active") |
| Eligibility requirements | A policy decision returns outcome and reason codes only, so it cannot carry a required-credential list. The requirement set is a port whose production adapter answers `null` until FIX-RISK-013 defines how it is read (OD-W3-02): nobody is eligible, nobody activates |
| Round 8 vs migration `0030` | The database still allows one active `contractor_admin` per organization (`organization_admin_unique_check`). That is Identity's guard and is **not** changed here (hand-off H-9). Nothing in Supply assumes a single administrator: the decider scope is a list |

Nothing stops the work.

## 2. Commands and queries

Section 7 and 8 names on the left; routes on the right. All routes are under `/api/v1`. POST routes require `Idempotency-Key`; those marked V require `expected_version` (FIX-API-004).

| Spec | Operation (route) | Notes |
| --- | --- | --- |
| `CreateContractor` | `createContractor` POST `/manage/contractors` | Staff. Creates the company; the first administrator is invited by an Identity route (FIX-ID-007) |
| `InviteTechnician` | `inviteTechnician` POST `/contractors/{contractorId}/technicians` | Creates the `INVITED` technician (no user). The person's link is the Identity organization invitation |
| `CreateTechnicianProfile` | `createTechnicianProfile` POST `/technicians/{technicianId}/profile` (V) | `startProfile` + service profile; the user is the signed-in caller |
| added | `submitTechnicianProfile` POST `/technicians/{technicianId}/profile/submit` (V) | `submitProfile` |
| added | `confirmOnboardingStep` POST `/manage/technicians/{technicianId}/steps/{step}/confirm` (V) | `step` in `identity`, `documents`, `training`, `sandbox`; each takes a policy gate |
| added | `confirmPaymentReadiness` POST `/manage/technicians/{technicianId}/payment-readiness/confirm` (V) | The recorded manual confirmation (W3-C5) |
| added | `approveTechnician`, `rejectTechnician` POST `/manage/technicians/{id}/approve|reject` (V) | Invariant 4 (G-3); approval writes `service_profiles.approved_at` |
| `ActivateTechnician` | `activateTechnician` POST `/manage/technicians/{id}/activate` (V) | Staff; eligibility inputs read here |
| `SuspendTechnician` | `suspendTechnician` POST `/manage/technicians/{id}/suspend` (V) | Staff |
| `DeactivateTechnician` | `deactivateTechnician` POST `/technicians/{id}/deactivate` (V) | Contractor administrator (and staff): ending a relationship only narrows |
| `SubmitCredential` | `submitTechnicianCredential`, `submitContractorCredential` POST `/technicians/{id}/credentials`, `/contractors/{id}/credentials` | `LICENSE` or `OTHER` |
| `RecordInsurance` | `recordInsurance` POST `/contractors/{id}/insurance` | `INSURANCE`, contractor-held only (amendment of 2026-11-06) |
| added | `requestCredentialEvidenceUpload`, `confirmCredentialEvidenceUpload` POST `/credentials/{id}/evidence-uploads[/{evidenceId}/confirm]` | Bucket from the store; `verified_at` from `verifyUpload` |
| `VerifyCredential`, `RejectCredential` | `startCredentialVerification`, `verifyCredential`, `rejectCredential` POST `/manage/credentials/{id}/start-verification|verify|reject` (V) | Staff; G-3 |
| `RecordBackgroundCheck` | `recordBackgroundCheck` POST `/manage/technicians/{id}/background-checks` | Through a port; production refuses (OD-W3-04) |
| `AssignSkill` | `assignTechnicianSkills` POST `/technicians/{id}/skills` (V) | Replaces the set |
| `SetServiceZone` | `setTechnicianServiceZones`, `setContractorServiceZones` POST `/technicians/{id}/service-zones`, `/contractors/{id}/service-zones` (V) | Replaces the set; regions confirmed by route |
| `SetAvailability` | `setTechnicianAvailability` POST `/technicians/{id}/availability` (V) | Replaces the windows |
| `GetContractor` | `getContractor` GET `/contractors/{id}` | |
| `GetTechnician` | `getTechnician` GET `/technicians/{id}`; `getMyTechnician` GET `/contractors/{contractorId}/technicians/me` | `user_id` never returned |
| `GetTechnicianSkills`, `GetAvailability`, `GetServiceZones` | GET `/technicians/{id}/skills|availability|service-zones`, `/contractors/{id}/service-zones` | |
| `GetCredentialStatus` | `getCredential`, `listTechnicianCredentials` GET `/credentials/{id}`, `/technicians/{id}/credentials` | Status and dates; no licence number, policy number, decider or key |
| `GetTechnicianEligibility` | `getTechnicianEligibility` GET `/technicians/{id}/eligibility` | One function, `evaluateEligibility` |
| `ListEligibleTechnicians` | **Deferred** | Its caller is Fulfillment (FIX-FUL, Wave 4) and it needs an active policy and the block feed (FIX-RISK-010); with no policy it would always answer empty. Recorded as a hand-off, not built |
| Credential evidence **read** | **Deferred** | A reviewer reading the document is the review path of OD-W3-11 (Wave 8 tool); no read link is issued here |

## 3. Decision list

| ID | Decision | Adopted | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D1 | Layout | `src/application/{commands,queries,ports}`, a composition-root entry `./application` (`createSupplyApplication`) like Diagnosis; commands take `(tx, input)`, queries read on their own transaction; the cross-domain facade is unchanged. **Lead-adopted** | Facade only | The routes (ADR-0011 T2) |
| D2 | Ports (ADR-0011 S2) | `DeciderScopePort` (Identity `getOrganizationMemberships`), `StepGatePort` (Trust & Risk `EvaluatePolicy`), `EligibilityRequirementsPort`, `EligibilityBlockPort`, `ServiceAreaPort`, `BackgroundCheckPort`. The ADR-0011 port graph gains Supply -> Customer & Identity and Supply -> Trust & Risk rows. Geography is **by route** for service-zone writes (FIX-HOME-006); `ServiceAreaPort` reads it for eligibility only. **Lead-adopted** | A Supply -> Home port for zones | Acyclic graph kept (Identity and Trust & Risk import nothing from Supply) |
| D3 | Authorization | Keys of section 4 below. Contractor-facing keys are organization-typed and the route passes only `access.organization`, resolved from the **resource** (technician -> its contractor, credential -> its contractor, contractor path -> confirmed), never a body (H-3); staff decisions are platform-typed under `/manage`. An unknown id and a foreign organization both answer 403 | A single key per operation | The matrix test |
| D4 | Decider scope | The staff decision routes read the caller's memberships through `DeciderScopePort`; a throw becomes `null` and G-3 refuses (`SUPPLY_DECIDER_SCOPE_UNKNOWN`). The service's colleague check stays. A positive permission check sits in front of G-3 (the staff key) | Trust the body | Invariant 4 |
| D5 | Step gates | A gate is obtained **after** the version check and **before** the transition, from `StepGatePort` with a per-step policy name table (`supply.onboarding.identity`, `.documents`, `.training`, `.sandbox`, `.approval`; names only, no values). The application refuses a gate whose `policyName` is not the table entry for its step (the review note of FIX-SUP-003). A throw, a malformed answer or `review` is `UNDETERMINED` with `ops_review` | A gate in the body | Fail closed |
| D6 | Payment readiness | A staff person records the manual confirmation (actor, closed reason code, time) in `supply.manual_confirmations` (migration `0031`, append-only), in the same transaction; the gate for the step is built **from that row**: `supply.onboarding.payment-readiness.manual` version 1, `SATISFIED`, reason `MANUAL_CONFIRMATION`. No Commerce port exists. **Founder-decided (W3-C5)**; the authority is "a staff role holding the key", the reading engineering took | A flag on the technician | OD-W3-05 stays open for the real rule |
| D7 | Eligibility inputs | `evaluateEligibility` is the one function for `GetTechnicianEligibility` and activation. Requirements: port, production answer `null` (OD-W3-02, FIX-RISK-013). Block state: port, production answer `UNKNOWN` until FIX-RISK-010. Service area: `COVERED` when a zone of the technician or contractor names a service region Home Intelligence knows; `NOT_COVERED` when zones exist and none is known; `UNKNOWN` when there is no zone or the read fails. **Lead-adopted** | Treat missing as covered | Never a pass by default |
| D8 | Actor binding | The actor is always `request.actor`. `createTechnicianProfile` takes no user id: the signed-in caller claims an `INVITED` technician with no user, the route having shown an active technician-role membership in that contractor. A caller already attached to another technician of the contractor is refused by the existing unique key (`SUPPLY_WRITE_CONFLICT`). Residual risk: any technician-role member of the same contractor can claim any open `INVITED` slot of it. Reviewed: the slot has no data, the claim moves it into the same review as every other, and the contractor administrator sees who claimed it; a stronger tie (the Identity invitation id) is hand-off H-10 to FIX-CON-004. **Lead-adopted** | Add an invitation column now | Self-service start |
| D9 | Self routes | `submitTechnicianProfile` and `getMyTechnician` refuse (`SUPPLY_ACTOR_NOT_PERMITTED`, 403) a caller who is not the technician's user. The technician role holds only the three `technician.self.*` keys | Reuse the administrator keys | A technician cannot read a colleague |
| D10 | Idempotency | The route draws a fresh `operationId` per handler run (a replay of the HTTP key never reaches it). Aggregate commands go through `createSupplyTransitionService` (record, replay, mismatch) or, for the replace commands, `OperationRepository.recordOperation` on the technician/contractor. Create commands use the `operationId` as the new row's id: a repeat finds the row and returns it as `unchanged`. A replay returns a DTO (never the raw `Technician`). The version is compared **before** any port call. Refusals propagate, so the request transaction rolls back (FIX-SUP-003 D-10) | Catch and continue | AC-4 |
| D11 | Audit | One `platform.audit_events` row per applied state change, written in the same transaction from the transition record, with closed values and ids only (status, operation, reason code, version); none on a replay. Actions: `contractor.create`, `technician.invite`, ... (see tests). No event is published (FIX-SUP-004) | Events now | Invariant 6 |
| D12 | Approval | `approveTechnician` writes `service_profiles.approved_at` and `approved_by_user_id` (the checked decider) in the same transaction; `activateTechnician` refuses (`SUPPLY_SERVICE_PROFILE_NOT_APPROVED`) when the profile is not approved (FIX-SUP-003 D-12) | A guard in the domain | Business plan 8.8 |
| D13 | Activate, suspend, deactivate | Activate and suspend are staff-only (`technician.activate`, `technician.suspend`); deactivate is the contractor administrator's (and staff's) because ending an engagement narrows access. None of them has a G-3 check, so the permission is the positive check. **Lead-adopted** | Staff only | OD-SUP-003-02 (no reinstatement) stands |
| D14 | Skills | `assignTechnicianSkills` is allowed only while the technician is in `INVITED` to `SANDBOX_TEST`; from `REVIEW` on it is `SUPPLY_SKILLS_LOCKED` (a change after approval would sidestep the review; re-review does not exist yet). Unknown skill, trade or region ids are `SUPPLY_REFERENCE_UNKNOWN` (422), found by a read before the write. **Lead-adopted** | Allow, with an audit row | The FIX-SUP-001 review item |
| D15 | Evidence | The store is optional (composed only where storage is wired): absent, `SUPPLY_STORAGE_UNAVAILABLE`. The limits (types, size) are a placeholder `null` (new register item **OD-SUP-002-01**): while null, requesting an upload is `SUPPLY_EVIDENCE_LIMITS_NOT_SET`. The bucket is `store.bucket`; the key is `evidenceObjectKey`; the confirm path calls `verifyUpload` and stores `verified_at` only for `verified`. A renewal is a new credential. Evidence rows are never deleted, so no lock is added; whoever adds deletion locks the credential row | Fixed defaults | AC "restricted" |
| D16 | Background check | Port `BackgroundCheckPort.readOutcome({providerKey, providerReference})`; the production adapter is `refusingBackgroundCheckPort` (`SUPPLY_BACKGROUND_CHECK_UNAVAILABLE`, 503); a fake lives beside it for tests. The recorded outcome comes from the port, never from the caller (OD-W3-04) | Caller supplies the outcome | No vendor chosen |
| D17 | Errors | New, owner FIX-SUP-002, list `SUPPLY_APPLICATION_ERRORS`: `SUPPLY_REQUEST_INVALID` 400, `SUPPLY_REFERENCE_UNKNOWN` 422, `SUPPLY_ACTOR_NOT_PERMITTED` 403, `SUPPLY_PROFILE_NOT_CLAIMABLE` 409, `SUPPLY_SKILLS_LOCKED` 409, `SUPPLY_SERVICE_PROFILE_NOT_APPROVED` 409, `SUPPLY_STORAGE_UNAVAILABLE` 503, `SUPPLY_EVIDENCE_LIMITS_NOT_SET` 422, `SUPPLY_EVIDENCE_LIMIT_EXCEEDED` 422, `SUPPLY_EVIDENCE_NOT_UPLOADED` 409, `SUPPLY_EVIDENCE_MISMATCH` 409, `SUPPLY_CREDENTIAL_HOLDER_INVALID` 422, `SUPPLY_BACKGROUND_CHECK_UNAVAILABLE` 503. Details are closed values | | Stable codes |
| D18 | Observability | Counter `supply.commands` (operation, result, error_code), log line per command with operation and aggregate id only | | Specification section 19 |
| D19 | Migrations | `0031_supply-manual-confirmations.sql` (owner marketplace-supply): the table, a no-update trigger, classification comments. `0032_identity-supply-permissions.sql` (owner customer-identity): 24 permission rows and their role links (section 4). Both expand-only | A table-less audit-only record | D6, D3 |
| D20 | Tests | Unit per module; integration on PG16 for the commands (order, rollback, replay, concurrency); API integration for the routes against the real authorizer (matrix, H-3). Each key rule is broken by hand once (section 7) | | |

## 4. Permissions (migration `0032`)

Platform-typed (no resource), `platform_admin` only, routes under `/manage`: `contractor.create`, `technician.step.confirm`, `technician.payment-readiness.confirm`, `technician.approve`, `technician.reject`, `technician.activate`, `technician.suspend`, `credential.verify`, `credential.reject`, `background-check.record` (10).

Organization-typed, `contractor_admin` and `platform_admin`: `technician.invite`, `technician.read`, `technician.deactivate`, `technician.skills.set`, `technician.availability.set`, `service-zone.set`, `credential.submit`, `credential.read`, `credential.evidence.upload`, `technician.eligibility.read` (10); `contractor.read` also `technician` (11).

Organization-typed, `technician` only: `technician.self.profile.create`, `technician.self.profile.submit`, `technician.self.read` (3). Total 24 new keys.

## 5. Acceptance criteria mapped to tests

| Criterion | Test (all under `domains/marketplace-supply/src` unless stated) |
| --- | --- |
| Every command and query exists or is deferred with its reason | section 2; `contracts/application.contract.test.ts` holds the operation list against `manifest.yaml` |
| Each handler follows the section 7 order | `application/commands/application.integration.test.ts`: a stale version and a refused state ask no port; a refused step writes nothing |
| A failed port read refuses and writes nothing | the same file: scope, gate, requirements, block, service area, store (signing and inspecting) each failing; row, version, operation id, audit rows and evidence rows unchanged; `apps/api/src/supply-routes.integration.test.ts` for the region lookup |
| A retried command returns the prior result | the same file: invite, profile, step, skills, availability, zones, approve, verify, activate, background check, evidence confirm each run twice with one operation id (evidence confirm is idempotent by state, `verified_at`, as it keeps no operation record), the DTO has no `user_id` and a replay adds no audit row; `application/commands/runtime.test.ts` for the helpers |
| Organization from the resource | `apps/api/src/supply-routes.integration.test.ts`: administrator of A on B's technician and credential refused on every contractor-facing route, unknown ids 403, and an attack row that names A in the body and query against B's resource (the decision is made on B) |
| Invariant 4 positive check | the same file: a contractor administrator cannot call any `/manage` decision; a staff member who is also a member of the contractor is refused by G-3 (approve, verify, payment confirmation, activation) |
| `approved_at` writer | `application/commands/application.integration.test.ts`: `approved_at` and `approved_by_user_id` equal the time and the checked decider |
| Unknown skill/trade/region ids 4xx | the same file and the route test |

Evidence for the coverage: the **pre-flight** (lint, typecheck, unit, contract, the integration suites touched and `test:architecture`) plus the **CI gate on the exact head** (owner decision 2026-11-08: no full battery). The independent review of the first head returned CHANGES REQUIRED (one major, eleven minors); the fix round is section 9.

## 6. Plan critique (fresh pass before code)

1. Every automated gate refuses in production, so the whole onboarding path stops at `IDENTITY_PENDING` until a policy is declared. That is the sequence's stated behaviour, but nothing in this requirement lets the pilot finish onboarding. The way through is a policy declaration by the owner of each step's rule (OD-W3-10, OD-W3-02), which is not Supply's to invent.
2. The staff keys sit in `platform_admin`, the only staff role. A narrower reviewer role is a founder/ADR matter (ADR-0012 R12); not added.
3. `getMyTechnician` is the only technician-role read. A technician cannot yet read credential details of their own; FIX-TECH adds it with the technician context.
4. Service-area `COVERED` is an engineering reading (a zone naming a known region); the pilot ZIP list (OD-W3-06) is not consulted.

## 7. Break-by-hand record

Branch head at the time: after `FIX-SUP-002: helper unit tests, credential decider and holder tests`. Each rule was broken once by hand (a script applied one edit, ran the named suite on PostgreSQL 16, recorded the result and restored the file with `git checkout`; the tree was clean afterwards). 26 of 26 caught. One edit first missed its target text (formatting), was corrected and run again.

| Rule broken | Test that failed |
| --- | --- |
| Version check removed before the port is asked | `application`: a stale version is refused before any port is asked |
| A step gate of another policy accepted | `runtime.test`: a gate is the policy for its step |
| A failed policy call read as satisfied | `application`: every policy-gated step fails closed |
| An unreadable decider scope read as empty | `application`: the whole onboarding path; an unknown decider scope refuses |
| Approval skips the decider scope | `application`: an unknown decider scope refuses, and so does a decider of the contractor |
| Verification skips the decider scope | `application`: the whole onboarding path (credential decider block) |
| An unknown block state read as clear | `application`: activation refuses on any unknown input |
| An unreadable service area read as covered | the same |
| Activation without an approved profile | the same |
| Approval does not write `approved_at` | `application`: the whole onboarding path |
| A replay of a replace command applies again | `application`: a replayed command returns the prior result |
| A repeated invite creates a second slot | the same |
| Skills editable after review | `application`: skills are locked from review on |
| Unknown skill ids reach the database | the same (a 422, not `SUPPLY_WRITE_REJECTED`) |
| A claimed slot can be claimed again | `application`: only the invited slot can be claimed |
| Anyone submits the technician profile | the same |
| An upload confirmed without inspecting it | `application`: evidence checks the upload |
| The bucket is not the store's | the same |
| The audit row of a transition is not written | `application`: the whole onboarding path |
| The manual confirmation is not recorded | `application`: the whole onboarding path; the manual payment confirmation is recorded |
| Technician-held insurance allowed | `application`: insurance is held by the contractor only |
| A refused state still asks the policy or Identity (the independence check of payment and activation sits after the state check) | `application`: a stale version / wrong state asks no port |
| A staff decision route outside `/manage` | `staff-routes.integration`: a permission only staff roles hold is mounted only under /manage |
| A technician route takes its organization from a caller-chosen value | `supply-routes.integration`: the same calls on another company answer 403 alike (H-3) |
| A credential route resolves the wrong organization | the same, and the evidence journey |
| A zone region not confirmed by the route | `supply-routes.integration`: zones confirm the regions with Home Intelligence |

## 8. As built, and hand-offs

Deltas from the plan above:

- The technician's own record is `GET /contractors/{contractorId}/technicians/me` (not `/me/technician`): the contractor is the path, so the organization is confirmed and the technician is found by (contractor, caller), with no ambiguity when one person is a technician of two companies.
- `inviteTechnician` answers the same `TechnicianResponse` as every technician command (with `service_profile_approved`).
- Two routes take no body: `inviteTechnician` and `confirmCredentialEvidenceUpload`.
- 34 routes: 23 outside `/manage` and 11 staff routes under `/manage` (the staff-route count of `staff-routes.test.ts` is 46).
- `AssignSkill`, `SetAvailability`, `SetServiceZone` and `RecordBackgroundCheck` record the operation id through `OperationRepository` (the replace commands are not state transitions); zone writes compare and bump the **contractor** version, also for a technician's zones (FIX-SUP-001 D-15), so `expected_version` of a technician's zones is the contractor's.
- A mismatching upload makes `ConfirmCredentialEvidenceUpload` refuse and change nothing; the slot stays `PENDING_UPLOAD` (the link refuses to overwrite, so a corrected file needs a new request). Diagnosis rejects the row; there is no repository method for rejecting evidence yet.
- `ConfirmOnboardingStep` takes no independence check beside its policy gate: a policy gate stands behind it (FIX-SUP-002 m-1 records the exemption). _Note, 2026-11-09: the exemption is superseded by FIX-SUP-005 F-1; the four step confirmations now apply the independence check._ `ConfirmPaymentReadiness` and `ActivateTechnician` do, because they have no decider in the domain operation.
- Not done by design: events (FIX-SUP-004), a progress-report change (the lead's reconciliation), the manifest (it lists the specification's names; the additions are in the specification amendment).

| # | Hand-off | To |
| --- | --- | --- |
| H-1 | `ListEligibleTechnicians` and the reviewer's read of credential evidence are deferred (section 2) | FIX-FUL; OD-W3-11 and the Wave 8 workbench |
| H-2 | The Identity guard still allows one active `contractor_admin` per organization (migration `0030`); founder round 8 allows several | A FIX-ID follow-up migration |
| H-3 | Register OD-SUP-002-01 (credential document limits) with the founder | The lead, in the next batch |
| H-4 | FIX-SUP-005's matrix should reuse `supply-routes.integration.test.ts` rows (foreign organization on every technician and credential route; staff decisions refused for partner roles) and add the empty-scope administrator on a decision route | FIX-SUP-005 |
| H-5 | FIX-SUP-004 adds the events and the `OpsCase` link for `details.ops_review`; the audit rows written here are the source of the transitions it publishes | FIX-SUP-004 |
| H-6 | FIX-RISK-013 must publish the requirement set (OD-W3-02) the `EligibilityRequirementsPort` reads, and FIX-RISK-010 the block feed | FIX-RISK-010, 013 |
| H-7 | Declaring the five step policies (`supply.onboarding.*`) with their context schemas, owned by whoever decides identity, documents, training, sandbox and approval content (OD-W3-10) | the owners of those rules |
| H-8 | The environment sets `ORGANIZATION_INVITATION_LIFETIME_MS` (7 days, round 8) | engineering, deployment |
| H-9 | Composing an object store and the evidence limits in the bootstrap when storage is wired | the deployment that wires storage |
| H-10 | Tie the technician slot to the Identity invitation (today any technician-role member of the same contractor can claim an open `INVITED` slot) | FIX-CON-004 |
| H-11 | FIX-CON-007 replaces D7 (service area = a zone naming a known region) with ZIP-list coverage; FD-01 named the pilot zone on 2026-11-08 (ZIP list 77406, 77407). D7 stays as the interim | FIX-CON-007 |
| H-12 | A reject-evidence path (a mismatching or abandoned `PENDING_UPLOAD` slot has none) and an orphan-object rule: the signed link carries `if-none-match`, so an object uploaded to a slot that is never confirmed stays in storage with no row confirming it. Needs a sweep or retention rule. The reject path must also **release** upload slots: five dead `PENDING_UPLOAD` slots block a credential for good (`SUPPLY_EVIDENCE_SLOTS_FULL`); until then the recovery is to submit a new credential | FIX-SUP-004 (jobs), FIX-DATA-007 (retention) |
| H-13 | Whether the signed upload URL should be carried in a `once` field of the answer (never stored) instead of the stored answer: an HTTP replay returns the stored URL, which may have expired | The evidence rework (with H-12) |

## 9. Fix round after the independent review

- **M-1.** Section 5 now names the real files. Added: replay with no new audit row for verify, approve, activate, background check and evidence confirm; a failing object store (signing and inspecting) refuses and writes nothing.
- **m-1.** `ConfirmPaymentReadiness` and `ActivateTechnician` apply the independence check (Identity scope, own contractor, technician); tests for the same-company, unknown-scope and technician-as-caller cases. `ConfirmOnboardingStep` stays exempt (policy gate).
- **m-4.** `ConfirmCredentialEvidenceUpload` refuses unless the credential is `SUBMITTED` or `VERIFYING`.
- **m-3.** A credential takes at most 5 open (`PENDING_UPLOAD`) slots; the sixth is `SUPPLY_EVIDENCE_SLOTS_FULL` (409). Reject path and orphan sweep are H-12.
- **m-5.** The matrix lists the five missing routes and an explicit H-3 attack row (body and query name company A against B's resource; the recorded decision request carries B).
- **m-6.** A concurrent pair of payment confirmations (one wins, the other refuses, one record for the winner) and an assertion that an `UPDATE` of `manual_confirmations` is rejected.
- **m-7.** `approved_at` and `approved_by_user_id` asserted directly.
- **m-8.** The ADR-0011 Wave 3 graph lists `ServiceAreaPort` (Home Intelligence `getGeographyPath`); a zone write's region confirmation stays by route.
- **m-2.** H-11. **m-9.** FIX-ID-007 hand-off H-2 is closed deliberately by adding `GetContractor` to the `./application` entry, not to `contracts/public.ts`; the facade keeps `contractorExists`. **m-10.** A note in `docs/requirements/wave-3/FIX-CON-004.md`. **m-11.** The comment on the link now says what happens; H-13; the region lookups run together (`Promise.all`).


## 10. Completion Record

- **Status:** requirement DONE on the branch (`req/FIX-SUP-002-supply-application`, final review head `c9669194`); the progress report is the lead's reconciliation after merge. Review tier HIGH.
- **Acceptance criteria**
  - [x] Every command of section 7 and query of section 8 exists or is deferred with its reason: section 2; `contracts/application.contract.test.ts`. Deferred: `ListEligibleTechnicians` and the reviewer's read of evidence (H-1).
  - [x] Each handler follows the section 7 order: `application/commands/application.integration.test.ts` (a stale version and a refused state ask no port, including payment confirmation and activation).
  - [x] A failed port read refuses and writes nothing: the same file (scope, gate, requirements, block, service area, store) and `apps/api/src/supply-routes.integration.test.ts` (region lookup).
  - [x] A retried command returns the prior result: the same file, every command twice with one operation id, no `user_id` in a DTO, no new audit row on a replay (evidence confirm is idempotent by state).
- **Review record**
  - Independent HIGH review: CHANGES REQUIRED, one major and eleven minors, all fixed over two rounds (section 9 and the second round).
  - Re-review: CHANGES STILL REQUIRED, blocker N-1 (undeclared decider error codes on two routes) and notes N-2 to N-4, all fixed.
  - Final pass: FIXES ACCEPTED at `c9669194`.
  - `/security-review` method: clean, no findings at threshold.
- **Coverage:** pre-flight + CI gate (owner decision 2026-11-08), no full battery. Pre-flight on the last code head: Marketplace Supply typecheck and lint clean, 134 unit, 8 contract and 86 integration tests; apps/api typecheck and lint clean, 384 unit, 7 contract and the `supply-routes`, `authorization-matrix` and `staff-routes` integration suites (17 tests); `test:architecture` 27; `contracts:generate` and `contracts:validate`. Break-by-hand: 26 of 26 caught (section 7).
- **Migrations:** `0031_supply-manual-confirmations.sql` (owner marketplace-supply); `0032_identity-supply-permissions.sql` (owner customer-identity).
- **Permissions (24):** ten staff decisions (`contractor.create`, `technician.step.confirm`, `technician.payment-readiness.confirm`, `technician.approve`, `technician.reject`, `technician.activate`, `technician.suspend`, `credential.verify`, `credential.reject`, `background-check.record`), eleven organization-typed administrator keys, three technician self keys (section 4).
- **Hand-offs owned elsewhere:** H-10 slot tied to the Identity invitation (FIX-CON-004); H-11 ZIP-list coverage replaces D7 (FIX-CON-007); H-12 reject-evidence path that releases slots, and an orphan-object rule (FIX-SUP-004, FIX-DATA-007); H-13 the signed URL carried in a `once` field (the evidence rework). H-1 to H-9 stand as listed in section 8.
- **Placeholders (all fail closed):** OD-SUP-002-01 (new: credential document types and size), OD-W3-02 (requirement set), OD-W3-04 (background-check provider), OD-W3-05 (payment rule beyond the manual record), OD-W3-10 (training and sandbox content, step policies), OD-W3-11 (credential review path), FIX-RISK-010 (block feed).
- **Known follow-ups, not in this requirement:** an Identity migration lifting the one-`contractor_admin`-per-organization guard of `0030` (founder round 8 allows several); `ORGANIZATION_INVITATION_LIFETIME_MS` (7 days) to be set in each environment.

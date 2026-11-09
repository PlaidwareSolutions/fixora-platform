# FIX-SUP-005 - Implementation Record (Marketplace Supply: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-3/FIX-SUP-005.md` (Wave 3, sequence 09, P0; owner `marketplace-supply`). Review tier **HIGH** (authorization).
**Branch:** `req/FIX-SUP-005-supply-safety-tests`, worktree `/Users/nawaz/projects/fixora-sup5`, from `origin/main` at `94fb3aba`. **A proving requirement:** no route, event, contract, screen, permission or migration is added. The deliverable is test evidence; a source change is allowed only where a test exposes a real gap, each in its own commit named for what it fixes, and each is flagged in the completion record.
**Decision rule:** the owner auto-adopts recommended answers on process and mechanics. Every decision below is the recommended option, marked **lead-adopted**. None sets a founder, legal or commercial value; OD-W3-07 is decided (a sole proprietor is a one-person organization; several `contractor_admin` users per organization), OD-W3-11 is open (the interim credential review path), and neither is given a value here: every test proves a refusal, never a threshold.
**Binding:** FIX-SUP-002 (hand-off H-4 and the security obligations of its completion record), FIX-SUP-003 (G-2, G-3), FIX-SUP-004 (consumers, scans, recalculation), FIX-ID-005/007 (the `Authorizer`, ADR-0012 R9 as amended), FIX-RISK-010/012/013 (block feed, override, requirement set), ADR-0011 (S4, S6), ADR-0012 (R9, R15), ADR-0014.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Brief: "specification section 22 (failure behaviour)" | Section 22 of `docs/04-domains/04-marketplace-supply.md` is **Testing Requirements** (state transition, invariant, authorization negative, policy version, idempotency, concurrency, repository, outbox atomicity, consumer duplicate delivery, failure/retry, API contract). The **failure model** is section 17 ("Eligibility and credential ambiguity fail closed; route to Ops review. ... Provider/network ambiguity never becomes assumed success"). The failure classes of D-8 are the section 17 classes, each tested in the kinds section 22 lists |
| Routes | 34 Supply routes in `apps/api/src/routes/supply.ts`: 23 public-side (an `organization` resolver, an organization-typed key) and 11 staff (platform-typed key, mounted under `/api/v1/manage`, `staffAccess`). The 35th-and-later routes of other domains are out of scope; the RISK-012 override route is covered only where it touches Supply (D-9) |
| Seeds (`0032`) | `platform_admin` holds the ten staff keys and the eleven administrator keys; `contractor_admin` the eleven; `technician` holds `contractor.read` and its three self keys. So the contractor-read routes **allow** a technician of the same company: a wrong-role case exists only for the other 21 |
| Existing estate | `supply-routes.integration.test.ts` (foreign organization on 23 routes with the H-3 attack; every staff route refused to partner roles; onboarding to `ACTIVE`), `staff-routes.integration.test.ts` (seed-wide /manage rule, staff hardening on one route), `authorization-matrix.integration.test.ts` (permission rows exist, role matrix equal), `identity-authorization.integration.test.ts` (R15 and the payment tripwire), `risk-override-routes.integration.test.ts`, `composition/supply-requirements|supply-blocks.integration.test.ts` (adapters over real Trust & Risk readers). None proves allow **and** deny for every route, the staff hardening on the Supply staff routes, the independence rule across every decision route, a policy-version lifecycle through Supply, or atomicity of every decision. This requirement adds those and does not repeat what is there |
| FIX-SUP-002 obligations | (a) "FIX-SUP-005 proves it": an empty-scope administrator on a decision route; (b) matrix rows reuse the foreign-organization rows; (c) G-3 only excludes people, so a positive check sits in front of it (the staff permission) and activate/suspend/deactivate need a caller rule; (d) the actor never comes from a body (`decider.userId`, `actorUserId`); (e) a replay returns no `user_id`; (f) evidence key and bucket; (g) `replaceSkills` locked from review. Each is a test target (D-3, D-5, D-6) |
| "Reaches a person" (AC3, primary flow 3) | **What exists:** the refusal itself reaches the staff member who made the call (`422 SUPPLY_STEP_GATE_UNDETERMINED`, the error carrying `details.ops_review: true` inside the domain), the request log line carries the error code, and the scheduled `EligibilityRecalculation` writes a warn line and a failure count. **What does not exist:** an `OpsCase` or any review queue entry. Specification section 20 and the `ops_review` comment promise "create or link an `OpsCase`"; Operations has no API before Wave 8 (hand-offs FIX-SUP-004 H-4 and H-5, OD-W3-11, FIX-OPSW-007). This requirement **proves what exists** and **records the gap with its register IDs**; it builds no queue (D-10) |
| Policy-version lifecycle through Supply | Real machinery exists: `createComplianceRequirementsReader` + `createRequirementsAdapter` (RISK-013) and the block feed (RISK-010). The API test-support wires **fakes** for these ports (`supply-api.ts`). A test-support-only switch to the real adapters is needed (D-6); no production file changes |
| Open values | OD-W3-02 (requirement set content), OD-W3-03, OD-W3-10 (step policy content), OD-W3-11 (review path), OD-W3-04 (provider), OD-W3-05 (payment rule beyond the manual record). Tests use opaque fixture codes (`FIXTURE_*`), declare no step policy, and assert only refusal |

Nothing stops the work. The brief says no new permission is expected: none is added; the 34 routes already hold their keys.

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives |
| --- | --- | --- | --- |
| D-1 | Where tests live | Route matrix, staff hardening, independence, atomicity and invariant-4 evidence in `apps/api` (the only place that composes the pipeline, the real `Authorizer` and the real Identity facade); the policy-version lifecycle in `apps/api` too (it needs Trust & Risk, Identity and Supply together, which only a composition root may import); state-machine failure classes that need no HTTP in the domain package. **Lead-adopted** | One mega file |
| D-2 | Case classes of the matrix | Per route: one **allow** (a success, not merely "authorized"), then **deny** cases drawn from: `anonymous` (401), `no role` (a signed-in stranger), `wrong role` (technician on an administrator key; administrator on a self key), `wrong organization` (an administrator or technician of company B on company A's resource), `removed member` (membership ended), `suspended user` (mutating routes), `self vs other` (a colleague technician on another technician's slot and record), and for the staff routes the three partner/household roles plus `one factor` and `session too old`. Every deny asserts **nothing written** | A smaller sample per route |
| D-3 | Inventory guard | A test builds the real route table and asserts the matrix covers **exactly** the Supply routes (by permission key set and operation id); a 35th route without a matrix row, or a row for a route that vanished, fails | Hand count |
| D-4 | "Nothing written" | A fingerprint scoped to the fixture's own ids: technician and credential rows (status, version), operation records, audit rows for those resources, outbox rows for those aggregates, manual confirmations. Compared before and after each deny sweep. No global count, so concurrent suites cannot disturb it | Table-wide counts |
| D-5 | Independence across routes | Decision routes: `approveTechnician`, `rejectTechnician`, `verifyCredential`, `rejectCredential`, `confirmPaymentReadiness`, `activateTechnician`, `confirmOnboardingStep`, `startCredentialVerification`, `recordBackgroundCheck`, `suspendTechnician`. Callers refused or not, per route: (1) an Identity member of the technician's company (administrator role) who also holds staff; (2) a staff member who is a Supply technician of the company but **no Identity member** (the RISK-012 SEC-1 shape); (3) the technician themselves as staff; (4) a staff member whose scope Identity cannot read; (5) an empty-scope staff member (acts for nobody: allowed, FIX-SUP-002 obligation) and a staff member of **another** company (allowed). Whatever a route allows that a person of the company could abuse is **recorded as a finding** (section 6); a fix is made only where invariant 4 or the brief's AC2 says the route is a decision of eligibility | Only the five routes the brief lists |
| D-6 | Real ports in test-support | `supply-api.ts` gains an optional `real` set (requirements, block feed, step gate, service area adapters over the real Trust & Risk readers and Identity facade) and the existing `control` fields gain a `'real'` value. Default unchanged, so no existing test changes. Test-support is excluded from the build and never composed by a bootstrap | A second harness |
| D-7 | Policy version tests | Through the real `Authorizer`, the real compliance policy, the real policy commands and the real block feed, over HTTP: no version = nobody eligible and activation refused; a version created, validated, approved but not active = nobody; active = eligible only with the required credential verified; **window closes** (the reader's clock moves past `effective_to`) = nobody again, with no job having run; retired = nobody; a version's content is frozen once it leaves `DRAFT` (asserted through the lifecycle commands only: the architecture suite, ARCH_POLICY_BACKDOOR_WRITE, forbids any package outside Trust & Risk writing a policy table, so the database guard itself stays Trust & Risk's own test); the decision Supply records names the policy and version; a second version replaces the first at activation and Supply follows | Faked reader |
| D-8 | Failure classes (section 17, tested as section 22 lists) | F1 policy cannot answer or is undeclared (real adapter: `POLICY_NOT_DECLARED`); F2 Identity scope unreadable on **each** decision route; F3 block state UNKNOWN; F4 requirement set absent or unreadable; F5 service area unknown or geography down; F6 object store signing and inspecting fail; F7 background-check provider refuses (never assumed success); F8 failure **after** the audit write and the event append (the request transaction fails before commit): no state, no audit row, no outbox row; F9 authorizer unavailable (503), database unavailable, organization resolver unavailable; F10 retry (same HTTP key, a new key against a spent version) and a concurrent pair on an exclusive transition. For F1-F9 the assertions are: refused with a stable code, **no partial state**, **no event without state**, **no state without audit** (D-4 fingerprint). Consumer duplicate delivery, scan repeat and retention stay with FIX-SUP-004's tests and are referenced, not duplicated | Re-prove SUP-004 |
| D-9 | Invariant 4 end to end | One proof per decision class, over HTTP with the real `Authorizer`: the signed-in staff member is the audit `actor_id`; the authorizer was asked for the route's permission key (no organization on a staff key); the audit row carries action, resource, `reason` (where the command takes one), the transition `from`/`to` and `version` in `after_summary`, and, for gated steps, the policy name and version; the request and correlation ids tie the audit row to the request log; the outbox event of the same transaction carries the same actor. Classes: step confirm, payment-readiness confirm (manual record), approve, reject, activate, suspend, verify credential, reject credential, background-check record, and (Supply-relevant) the RISK-012 override of a block on a technician, after which Supply's own read changes | Only approve |
| D-10 | Ops fallback ("reaches a person") | Prove what exists: (a) an undetermined gate on **each** gated route refuses with 422 `SUPPLY_STEP_GATE_UNDETERMINED`, writes nothing, and the request log carries the code and the request id; (b) an unknown block, no policy, unreadable scope each refuse **and** are visible to the person: eligibility read says `eligible: false` with the closed reason codes (`BLOCK_STATE_UNKNOWN`, `NO_ACTIVE_REQUIREMENTS`, `SERVICE_AREA_UNKNOWN`); (c) `EligibilityRecalculation` over a technician it cannot decide logs `warn` with the counts: asserted in FIX-SUP-004's `eligibility-recalculation.integration.test.ts` (the m-2 test, count and, added by this requirement, the warn line with `failed` and `requests_left_pending`). That line reaches no person. The missing `OpsCase` is recorded below as hand-off **H-1**, waiting on OD-W3-11 / FIX-OPSW-007 / Operations (Wave 8). **Nothing is built** | Add a table or a queue |
| D-11 | Override route | RISK-012's route is Trust & Risk's and is tested in `risk-override-routes.integration.test.ts`. Here only the Supply interactions: a block on a technician of company C overridden by an independent staff member makes Supply's activation proceed; the same attempt by an administrator of C, by a staff member who is an Identity member of C, by one who is only a Supply technician of C, and by the technician, is refused and Supply still reads `ELIGIBILITY_BLOCKED` | Duplicate the file |
| D-12 | Break by hand | Each key rule is broken once in the source, the named test run, the change reverted; the table is section 7 | - |

None of D-1 to D-12 is a Constitution section 31 trigger. No ADR.

## 3. Matrix inventory (routes x allow x deny)

Legend. Actors: **A-adm** administrator of company A (the resource's company); **A-tech** technician of A; **A-col** a second technician of A; **B-adm**, **B-tech** the same of company B; **stranger** a signed-in user with no role; **removed** a former administrator of A (membership ended); **susp** an administrator of A whose user is `SUSPENDED` (mutations only); **staff** a `platform_admin` with two factors and a young session; **staff-1f** the same person with one factor; **staff-old** two factors, session older than the limit; **anon** no credential. Deny cases are 401 for anon, `AUTH_FORBIDDEN` (403) for the others unless a row says otherwise; every deny asserts nothing written.

### 3.1 Public-side routes (23)

| # | Route (operation) | Key | Allow | Deny |
| --- | --- | --- | --- | --- |
| 1 | `getContractor` GET `/contractors/{c}` | `contractor.read` | A-adm, A-tech, staff (200) | anon, stranger, B-adm, B-tech, removed |
| 2 | `getContractorServiceZones` GET `/contractors/{c}/service-zones` | `contractor.read` | A-adm, A-tech, staff | anon, stranger, B-adm, B-tech, removed |
| 3 | `setContractorServiceZones` POST | `service-zone.set` | A-adm (200) | anon, stranger, A-tech (wrong role), B-adm, B-tech, removed, susp |
| 4 | `submitContractorCredential` POST | `credential.submit` | A-adm (201) | anon, stranger, A-tech, B-adm, B-tech, removed, susp |
| 5 | `recordInsurance` POST | `credential.submit` | A-adm (201) | anon, stranger, A-tech, B-adm, B-tech, removed, susp |
| 6 | `inviteTechnician` POST `/contractors/{c}/technicians` | `technician.invite` | A-adm (201) | anon, stranger, A-tech, B-adm, B-tech, removed, susp |
| 7 | `getMyTechnician` GET `/contractors/{c}/technicians/me` | `technician.self.read` | A-tech who claimed (200) | anon, stranger, A-adm (wrong role), B-tech, removed, **A-col** (404: another technician's record is not theirs) |
| 8 | `getTechnician` GET `/technicians/{t}` | `technician.read` | A-adm, staff | anon, stranger, A-tech (wrong role), A-col, B-adm, B-tech, removed |
| 9 | `getTechnicianSkills` GET | `technician.read` | A-adm, staff | as 8 |
| 10 | `assignTechnicianSkills` POST | `technician.skills.set` | A-adm (200) | as 8 plus susp |
| 11 | `getTechnicianAvailability` GET | `technician.read` | A-adm, staff | as 8 |
| 12 | `setTechnicianAvailability` POST | `technician.availability.set` | A-adm (200) | as 8 plus susp |
| 13 | `getTechnicianServiceZones` GET | `technician.read` | A-adm, staff | as 8 |
| 14 | `setTechnicianServiceZones` POST | `service-zone.set` | A-adm (200) | as 8 plus susp |
| 15 | `listTechnicianCredentials` GET | `credential.read` | A-adm, staff | as 8 |
| 16 | `submitTechnicianCredential` POST | `credential.submit` | A-adm (201) | as 8 plus susp |
| 17 | `getTechnicianEligibility` GET | `technician.eligibility.read` | A-adm, staff | as 8 |
| 18 | `deactivateTechnician` POST | `technician.deactivate` | A-adm (200) | as 8 plus susp |
| 19 | `createTechnicianProfile` POST | `technician.self.profile.create` | A-tech (200) | anon, stranger, A-adm (wrong role), B-tech, removed; **a second technician claiming a claimed slot** (409 `SUPPLY_PROFILE_NOT_CLAIMABLE`) |
| 20 | `submitTechnicianProfile` POST | `technician.self.profile.submit` | the claimer (200) | anon, stranger, A-adm, B-tech, removed, **A-col** (403 `SUPPLY_ACTOR_NOT_PERMITTED`) |
| 21 | `getCredential` GET `/credentials/{id}` | `credential.read` | A-adm, staff | anon, stranger, A-tech, B-adm, B-tech, removed |
| 22 | `requestCredentialEvidenceUpload` POST | `credential.evidence.upload` | A-adm (201) | as 21 plus susp |
| 23 | `confirmCredentialEvidenceUpload` POST | `credential.evidence.upload` | A-adm (200) | as 21 plus susp |

Also for all 23: an unknown id answers 403 exactly as a foreign one (it resolves to no organization), and the H-3 attack (company A named in body and query against B's resource) is decided on B. Those two cases exist in `supply-routes.integration.test.ts`; the matrix keeps them for the 23 as a loop over the same table.

### 3.2 Staff routes (11), all under `/api/v1/manage`

| # | Route (operation) | Key | Allow | Deny |
| --- | --- | --- | --- | --- |
| 24 | `createContractor` POST `/manage/contractors` | `contractor.create` | staff (201) | anon, stranger, A-adm, A-tech, staff-1f (`AUTH_MULTI_FACTOR_REQUIRED`), staff-old (`AUTH_SESSION_TOO_OLD`) |
| 25 | `confirmOnboardingStep` POST `.../technicians/{t}/steps/{step}/confirm` | `technician.step.confirm` | staff (200, gate satisfied) | as 24 |
| 26 | `confirmPaymentReadiness` POST | `technician.payment-readiness.confirm` | staff (200) | as 24 |
| 27 | `approveTechnician` POST | `technician.approve` | staff independent of A (200) | as 24 |
| 28 | `rejectTechnician` POST | `technician.reject` | staff (200) | as 24 |
| 29 | `activateTechnician` POST | `technician.activate` | staff (200, eligible) | as 24 |
| 30 | `suspendTechnician` POST | `technician.suspend` | staff (200) | as 24 |
| 31 | `recordBackgroundCheck` POST | `background-check.record` | staff (200, a provider that answers) | as 24 |
| 32 | `startCredentialVerification` POST `.../credentials/{id}/start-verification` | `credential.verify` | staff (200) | as 24 |
| 33 | `verifyCredential` POST | `credential.verify` | staff (200) | as 24 |
| 34 | `rejectCredential` POST | `credential.reject` | staff (200) | as 24 |

Each staff deny is also run as a homeowner (no partner role). The three staff-hardening denies run on all 11.

### 3.3 Independence matrix (AC2): decision route x person

Persons: **P1** staff and Identity member of A (administrator role); **P2** staff and Supply technician of A, no Identity membership; **P3** the technician themselves, as staff; **P4** staff whose Identity scope is unreadable; **P5** staff with an empty scope (allowed); **P6** staff member of company B (allowed). Routes: `approveTechnician`, `rejectTechnician`, `verifyCredential`, `rejectCredential`, `confirmPaymentReadiness`, `activateTechnician`, `confirmOnboardingStep`, `startCredentialVerification`, `recordBackgroundCheck`, `suspendTechnician`, and the RISK-012 override (D-11). P1-P4 are refused where the route is an eligibility decision (code `SUPPLY_SELF_APPROVAL_REFUSED` or `SUPPLY_DECIDER_SCOPE_UNKNOWN`, never a success); P5 and P6 pass the independence rule. Rows that the code allows for P1-P3 are listed in section 6.

### 3.4 Failure and invariant tests (files)

| File | Content |
| --- | --- |
| `apps/api/src/supply-matrix.integration.test.ts` | 3.1, 3.2, the inventory guard, the staff hardening |
| `apps/api/src/supply-independence.integration.test.ts` | 3.3 |
| `apps/api/src/supply-policy-versions.integration.test.ts` | D-7 (real compliance policy, real block feed, real step gate) |
| `apps/api/src/supply-failures.integration.test.ts` | D-8 and D-10 |
| `apps/api/src/supply-audit.integration.test.ts` | D-9 |
| `apps/api/src/test-support/supply-api.ts`, `identity-api.ts` | D-6 (test-support only) |

## 4. Acceptance criteria mapped to tests

| AC | Test (kind) |
| --- | --- |
| 1. Every route has allow and deny | `supply-matrix.integration.test.ts` (integration, real `Authorizer`) |
| 2. No self-approval by any route | `supply-independence.integration.test.ts` |
| 3. Ambiguity fails closed and reaches a person | `supply-failures.integration.test.ts` (what exists) and section 8, H-1 (what is a gap) |
| 4. Policy version tests | `supply-policy-versions.integration.test.ts` |
| 5. Failure tests per section 22 | `supply-failures.integration.test.ts` |
| 6. Invariant 4 end to end | `supply-audit.integration.test.ts` |
| Break by hand | Section 7 |

## 5. Plan critique (before code)

1. **The wrong-role cell is empty for two routes.** `contractor.read` is held by the technician role by design, so "technician on getContractor" is an allow. Stated in 3.1, not hidden.
2. **A success-only allow is slower than "authorized".** Every allow reaches a 2xx, which needs real states (an approved profile, a verified credential). The cost is a fixture builder walking the onboarding path over HTTP; the gain is that an allow cannot be a false pass on a 409.
3. **Fakes at the boundary.** The existing harness fakes the five Supply ports. The matrix keeps them for route allow cases that only need a satisfied port, and the D-6 switch moves the policy-version and failure tests to the real adapters. Anything that uses a fake says so in its title.
4. **The `confirmOnboardingStep` exemption** (FIX-SUP-002 m-1 recorded no independence check beside the policy gate) may leave the independence rule open for a person who is staff **and** of the company. The test decides; see section 6.
5. **No `OpsCase`.** AC3 is proved for what exists. A reviewer should not read the criterion as "an OpsCase is opened"; it cannot be until Operations ships.

## 6. Findings

| ID | Finding | What was done |
| --- | --- | --- |
| F-1 | **Real gap, fixed.** `confirmOnboardingStep` (identity, documents, training, sandbox) took no independence check (FIX-SUP-002 m-1 exempted it on the reading that a policy gate stands behind it). The gate cannot know who the caller is, so a company's own administrator who also holds the staff role (P1), a staff member who is a Supply technician of the company (P2) and the technician themselves (P3) could each confirm onboarding steps of their own technician. The other six decision routes already refused all four persons | Own commit `FIX-SUP-005 fix: confirmOnboardingStep applies the independence check`: `requireIndependentCaller` runs after the state check and before the gate is asked. The route declares the two refusal codes (`SUPPLY_SELF_APPROVAL_REFUSED`, `SUPPLY_DECIDER_SCOPE_UNKNOWN`) and `contracts/api/openapi.yaml` lists them on that operation (additive error codes; `contracts:validate` compared the baseline and passed; generated artefacts regenerated). No new route, event, permission or migration. Domain test added; broken by hand (section 7, row 3) |
| F-2 | Not a gap, recorded. `startCredentialVerification`, `recordBackgroundCheck` and `suspendTechnician` take no independence check. None decides eligibility: the first moves a credential toward a verdict (the verdict step refuses the same person, shown), the second records an outcome read from the provider port and moves no state, the third only narrows | Pinned by `supply-independence.integration.test.ts` (last test) |
| F-3 | Observation. A Supply decision's audit row holds the state before in `after_summary.from` (with `to` and `version`); `before_summary` is null. Invariant 4's "before and after" is met, in the transition shape. The RISK-012 override row has a separate before summary | Asserted as built; no change |
| F-4 | Observation. An object-store failure (signing or inspecting) surfaces as a 500 `INTERNAL_UNEXPECTED`, not a specific code: the commands let a store error propagate and `SUPPLY_STORAGE_UNAVAILABLE` is raised only when no store is composed. It fails closed (nothing written, slot left `PENDING_UPLOAD`); a `PROVIDER_*` mapping for storage is not declared on the evidence operations | Asserted as built (fail closed); a mapping is a follow-up for the storage requirement (FIX-DATA-004 owner), not safety |
| F-5 | Observation. The database still allows one active `contractor_admin` per organization (migration 0030; founder round 8 allows several; follow-up migration owed). The matrix therefore has one administrator per company; "suspended administrator" is the administrator's account suspended for the call, and "removed member" is a former technician-role member (the Identity guards forbid ending a membership while a role is active) | Recorded |
| F-6 | AC3 "reaches a person": see D-10 and H-1 |  |

## 7. Break-by-hand table

Each key rule was broken once in the source (a script applied one edit, rebuilt the domain where the edit was in it, ran the named suite on PostgreSQL 16 and restored the file with `git checkout`; the tree was clean afterwards). 14 of 14 failed as they must.

| # | Rule broken | Named test that failed |
| --- | --- | --- |
| 1 | The organization is taken from the body, not from the resource | matrix: "an unknown id answers 403 ... and the H-3 attack is decided on the resource" |
| 2 | The staff session rules are dropped from the staff routes | matrix: all 11 staff rows (the two hardening denies) |
| 3 | `confirmOnboardingStep` takes no independence check | independence: `confirmOnboardingStep` (and the domain test "a step confirmation applies the independence check") |
| 4 | `activateTechnician` takes no independence check | independence: `activateTechnician` |
| 5 | `confirmPaymentReadiness` takes no independence check | independence: `confirmPaymentReadiness` |
| 6 | Approval does not refuse a Supply colleague | independence: `approveTechnician` (P2) |
| 7 | Verification does not refuse a Supply colleague | independence: `verifyCredential` (P2) |
| 8 | An unreadable decider scope is read as empty | independence: six decision routes (P4) |
| 9 | A failed policy call is read as satisfied | failures: the `reject` and `real` undetermined-gate cases of both gated routes |
| 10 | A rejecting block feed is read as clear | failures: "block feed rejects: not eligible, activation refused" |
| 11 | A transition writes no audit row | audit: six decision classes; (failures: the commit-failure retry counts one audit row) |
| 12 | The approval event is not appended | audit: `ApproveTechnician` |
| 13 | The requirement set is cached past its window | policy versions: the window test and the replacement test |
| 14 | The policy name and version are left out of the audit row | audit: four decision classes |

## 8. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | **`OpsCase` for an undetermined gate or an unknown eligibility input does not exist.** Specification sections 17 and 20 and the `ops_review` flag expect one. Until Operations has an API and a review queue, the person who reaches it is the staff member whose call was refused (422), and the recalculation job leaves a warn line and a count. No queue is built here | OD-W3-11 (interim credential review path), FIX-OPSW-007, Operations (Wave 8); FIX-SUP-004 H-4 and H-5 |
| H-2 | **Background-check recording is allowed to a staff member of the technician's own company** with a caller-chosen `provider_key`/`provider_reference` (F-2). Harmless today: eligibility reads no background check and no domain reader exists. When FD-08 / OD-W3-04 makes a check an eligibility input, that requirement must add an independence check to `recordBackgroundCheck` or bind the provider reference to the subject provider-side | OD-W3-04 (FD-08) |

## 9. Fix round after the independent review

Independent HIGH review (tier HIGH, authorization): **ACCEPTED WITH NOTES** — no blocker, no major. The reviewer ruled the F-1 fix correct on documentary evidence: `technician.step.confirm` is a platform-typed key never linked to a partner role (migration 0032's own header), the route is staff-mounted, the spec says "a person confirms" with the staff permission as the positive check, and no document gives contractor administrators the confirmation; independent staff still succeed in the tests. Five minors (two-way inventory guard, the background-check forward tripwire H-2, the AC3 partial marking, the recalculation warn-line evidence, the invariant-4 amendment with the dated supersession note) and note N-2 were fixed at `871a376f`; the lead read of that diff passed. Security review: **clean** — the fix verified complete (both independence halves, nothing writes before the refusal, fail-closed scope, no leakage) and the new test-support verified unable to mask future regressions (defaults unchanged, no privileged fallback, opt-in real ports that throw when uncomposed).

## 10. Completion Record

- **Status:** tests and one fix complete on the branch `req/FIX-SUP-005-supply-safety-tests`, not merged. DONE only by the reconciliation after merge. Review tier HIGH (authorization).
- **Matrix size:** 34 routes (23 public-side, 11 staff). `supply-matrix.integration.test.ts` runs 45 allow and 255 deny attempts (pinned by a test), plus 23 unknown-id denials, the H-3 attack and the staff cross-organization read.
- **Acceptance criteria**
  - [x] 1. Every route has allow and deny cases: `supply-matrix.integration.test.ts`.
  - [x] 2. A contractor administrator cannot approve their own eligibility by any route: `supply-independence.integration.test.ts` (seven decision routes x four refused persons, two independent controls; the three non-deciding routes shown not to be a way round). One real gap found and fixed (F-1).
  - [~] 3. **Partially met.** Fails closed: proven [x] (`supply-failures.integration.test.ts`). "Reaches a person": **interim only** (the refused caller sees the 422 and the call is logged with its code; the scheduled recalculation reaches no person, only a warn line). No `OpsCase` exists: **H-1 stays open** on OD-W3-11 / FIX-OPSW-007 / Operations, marked by a `test.todo`. The reconciliation must not carry this criterion as closed.
  - [x] 4. Policy version tests: `supply-policy-versions.integration.test.ts`.
  - [x] 5. Failure classes: `supply-failures.integration.test.ts` (policy, scope, block, requirements, area, provider, store, commit failure on nine decisions, authorizer, database, retry, concurrency).
  - [x] 6. Invariant 4 end to end, one proof per decision class and the override: `supply-audit.integration.test.ts`.
- **Source changes (one):** `FIX-SUP-005 fix: confirmOnboardingStep applies the independence check` (`technician-commands.ts`, route error list, `openapi.yaml` and generated artefacts: two additive error codes on one operation). No route, event, permission, migration or contract was added.
- **Test-support changes:** `supply-api.ts` (real-port switch, background-check table, store fault), `identity-api.ts` (real Trust & Risk adapters when the compliance policy is declared; `riskClock`), new `supply-world.ts`.
- **Break-by-hand:** 14 of 14 caught (section 7).
- **Pre-flight (PostgreSQL 16 on localhost, scratch database `fixora_test_sup5`, Redis database 7):** `pnpm run lint` exit 0; `pnpm run typecheck` exit 0; `pnpm run format:check` clean; Supply domain unit 152, contract 19, integration 119 passed; `apps/api` unit 425, contract 7, integration 471 passed and 1 todo (all 58 files); `pnpm test:architecture` 27 (after removing a direct policy-table write from the first draft of the policy test); `contracts:validate` OK (129 operations, baseline compared). Not run: PostgreSQL 18, recovery and e2e (the lead's gate), a `/security-review` and the independent HIGH review.
- **Deliberate omissions:** no `OpsCase` or queue (H-1); consumer duplicate delivery, scan repeat and retention stay with FIX-SUP-004's tests; Home Intelligence (service area) and the evidence store stay as harness fakes; the step policies are undeclared (OD-W3-10), so the audit rows of gated steps carry the harness gate's policy name at version 1; no value of OD-W3-02, OD-W3-03, OD-W3-07 or OD-W3-11 is used or implied.

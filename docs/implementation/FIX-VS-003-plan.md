# FIX-VS-003 - Implementation Plan (Technician onboarding end-to-end)

**Requirement:** `docs/requirements/wave-3/FIX-VS-003.md` (Wave 3, sequence 21, P0; owner `marketplace-supply`). **Review tier: HIGH** (touches every sensitive path: partner authorization, credentials and insurance records, eligibility and activation, overrides).
**Branch:** `req/FIX-VS-003-technician-onboarding-e2e` from `main` `bd5185a4`, worktree `/Users/nawaz/projects/fixora-vs003`.
**Decision rule:** the owner removed the plan-approval gate; recommended options are adopted and recorded. No founder, legal or commercial value is set or invented. OD-W3-02 (per-trade credential list), OD-W3-03 (insurance minimums) and OD-W3-09 (retention) have no value: everything stays fail-closed on them, and the proof runs in that state with free-text fixture codes, exactly as FIX-CON-005 and FIX-CON-006 shipped.
**Delivery in two parts (as FIX-VS-001, requirement "Primary Flow"):** Part 1, the server-side path in CI (this plan, built now). Part 2, the browser and Staging proof (not started here): it needs the invitation-acceptance screen (FIX-CON-004 G-4), Staging identities and the OD-W3-01/-06 gates, none of which this lane may decide.

## 1. Understanding (facts read on `main` `bd5185a4`)

- Every operation the path needs exists and is routed: `createContractor`, `inviteToOrganization`, `acceptOrganizationInvitation`, `inviteTechnician`, `createTechnicianProfile`, `submitTechnicianProfile`, `submitTechnicianCredential`, `recordInsurance`, the evidence upload pair, `startCredentialVerification`, `verifyCredential`, `confirmOnboardingStep`, `confirmPaymentReadiness`, `approveTechnician`, `activateTechnician`, `getTechnicianEligibility`, `overrideEligibilityBlock`. **No new route, migration, contract, event, permission or ADR is needed.**
- The test composition `startIdentityApi` already gives the real pipeline, real routes, the real Customer & Identity `Authorizer` and the real Supply application, with switchable ports. `'real'` requirements (versioned technician compliance policy) and `'real'` blocks (Trust & Risk block feed) are used by the SUP-005 suites; the harness fakes remain for the service-area port (Home Intelligence), the evidence object store (memory) and the step gate (`gate: 'allow'`: the step policies are OD-W3-10, undefined).
- Eligibility reads the technician's **and** the contractor's credentials, so an insurance record (a `Credential` of kind `INSURANCE`) can be named in a requirement set exactly as a licence is.
- The existing suites prove each piece in isolation (organization journey, SUP-005 matrix/independence/policy versions, RISK-012 override route). None walks one person's onboarding from invitation to activation, then breaks it and recovers it by hand. That composition is this requirement.

## 2. "Set by the plan" decisions

| ID | Section | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One integration suite `apps/api/src/technician-onboarding.integration.test.ts` over `startIdentityApi` and the existing `SupplyWorld` fixtures; no new package, no new CI job (runs under `pnpm test:integration`) | A `tests/e2e` Playwright spec (needs a UI that does not exist); a new `tests/*` package (duplicate composition) |
| D-2 | Data Changes | **None.** No table, column, migration or seed. The suite writes through public routes; the only direct SQL is the fixture precedent (first platform-admin role assignment, a staff member's membership, one credential expiry moved into the past to prove invariant 3) | A seed for a "technician" policy (production data = inventing OD-W3-02) |
| D-3 | Real versus fake ports | Real: `Authorizer`, Identity memberships and invitations, Supply application, requirements (`'real'` fixture policy version authored and approved through Trust & Risk's own commands), block feed (`'real'`), override route and scope. Fake: service area, evidence store, step gate (OD-W3-10) | Real step gate (no step policy exists) |
| D-4 | Fixture policy | A versioned `technician.compliance` version whose required codes are two opaque fixture strings, one technician licence and one contractor insurance record, authored, validated, approved and activated through the real commands as `supply-policy-versions` does. The codes are free text; no trade, minimum or limit is implied. Before any version exists nobody is eligible and activation is refused (the fail-closed state, proved first) | Fake `{codes}` requirements (does not prove the real policy path) |
| D-5 | Manual fallback | Both halves: (a) an eligibility block (Trust & Risk) on an active technician removes eligibility; independent staff clear it through `overrideEligibilityBlock` (RISK-012), which records actor, reason and before/after; a contractor-affiliated person and a stale sign-in are refused. (b) An unreadable block feed answers `BLOCK_STATE_UNKNOWN`: not eligible, a person must act. `startCredentialVerification` has no independence check by design (SUP-005 F-2, pinned in `supply-independence.integration.test.ts`); only verify and reject decide, so the suite self-tests verify, not start. The review queue (OD-W3-11, Operations is Wave 8) is not built or claimed; the fallback evidence is the existing staff decision routes plus the override, as W3-C4 allows | Pulling FIX-OPSW-007 forward (out of scope) |
| D-6 | Invitation delivery | OD-W3-14 option A: the link comes from the first `inviteToOrganization` answer (returned once), the suite plays the inviter handing it over. The technician slot is not tied to the invitation (FIX-CON-004 G-3, an ADR-level gap): the proof states this and does not pretend otherwise | Building a Supply-to-Identity port (needs an ADR) |
| D-7 | Idempotency, concurrency | Every POST is idempotent by the pipeline; the suite proves (a) a replay of `activateTechnician` with the same key writes nothing more (one audit row, one outbox row), (b) a stale `expected_version` is `VERSION_CONFLICT` and nothing changes, via the fingerprint helper | Re-proving what SUP-002/-005 matrices cover |
| D-8 | Audit and observability | The suite asserts the decision rows carry the staff actor (never the company), the activation's audit row and outbox row carry the response's request and correlation identifiers and the staff actor, one outbox row per decisive transition (`technician_approved`, `technician_activated`), and that the invitation token appears in no log record, audit row or outbox row of the run | A new log line (not needed) |
| D-9 | Security | Real `Authorizer`: the contractor administrator is refused on every decision route (403) and a person who is the company's administrator **and** staff is refused with `SUPPLY_SELF_APPROVAL_REFUSED` (invariant 4); foreign-company and technician read/write refusals are covered by the supply-routes suite and the FIX-SUP-005 matrix and are not re-proved here; evidence stays private (the `listTechnicianCredentials` answer carries no object key; the evidence-request answer returns the signed upload address by design, so only the list answer is scanned) | |
| D-10 | Ops fallback | See D-5; plus a stale projection test: a credential whose expiry has passed, status still `VERIFIED`, removes eligibility while the account still says `ACTIVE` (invariant 3) | |
| D-11 | Status | Lead ruling after the first review: the requirement file is `IN PROGRESS`, not DONE. Part 2 (browser and Staging) is blocked on the invitation-acceptance screen (FIX-CON-004 G-4), Staging identities and OD-W3-01 / OD-W3-06, and the VS-001 and FUL-002 precedent is that a two-part requirement closes only when the live half lands. The AC split stays. The progress report is not touched | DONE with Part 2 open |

## 3. Test matrix (file `technician-onboarding.integration.test.ts`)

| Outline section 6 criterion / invariant | Test | Broken by hand |
| --- | --- | --- |
| A company is invited, invites a technician, the technician accepts and acts (R9 scope) | "journey" step 1 to 4 | Remove the technician's membership before profile creation: the named step fails |
| Credentials and insurance submitted as private objects; uploaded is not approved | journey step 5 | Skip the verify call: eligibility stays `CREDENTIAL_NOT_CURRENT` and the activation step fails |
| Fail-closed with no policy (OD-W3-02/-03 open) | journey step 6 | Activate a policy version before the check: the "no version" assertions fail |
| Eligibility computed from credentials, insurance, policy, area, block | journey step 7 to 9 | Test 13b (expire the insurance record while the licence stays current): drop the insurance code from the policy and 13b fails (run) |
| Invariant 4: the administrator cannot decide their own eligibility | journey step 8 and "self approval" test | Remove the independence check in the command (hand-run): the named test fails; restored |
| Decisions audited with actor, outbox rows | journey step 10 | |
| Override records actor, reason, before and after; contractor person and stale sign-in refused | "fallback" tests | Change the expected actor: fails |
| Unknown feed fails closed | "fallback" test | Test 12 asserts both the `reject` and the `'UNKNOWN'` answers of the block feed give `BLOCK_STATE_UNKNOWN`, not clear; further UNKNOWN coverage in `supply-failures.integration.test.ts` (block state UNKNOWN case) |
| Stale projection (expired credential, status VERIFIED) | "invariant 3" test | Move the expiry forward: fails |

Each "broken by hand" row is run once and recorded in section 5.

## 4. Open decisions register (nothing invented)

| ID | State here |
| --- | --- |
| OD-W3-01 classification | Part 2 and real people only |
| OD-W3-02, OD-W3-03 | No values; fixture codes only; fail-closed state proved |
| OD-W3-06 pilot ZIPs | No pilot value used (the fake service-area port, a non-pilot test ZIP) |
| OD-W3-09 retention | Open; nothing deleted |
| OD-W3-10 step content | Step gate fake; manual step confirmations |
| OD-W3-11 credential review path | Staff decision routes; no queue claimed |
| FIX-CON-004 G-3, G-4 | Slot-to-invitation tie and the acceptance screen stay open; Part 2 |

## 5. Completion

**Hand-break results** (production rule broken, domain rebuilt, suite run, rule restored and rebuilt):

| Rule broken | Tests that failed |
| --- | --- |
| `guards.ts`: contractor-scope term `decider.contractorIds.includes(subject.contractorId)` replaced by `false` | 9 tests: 5 (invariant 4 early steps), 6 to 9, 11, 12 and the later cascade |
| `override-rules.ts`: contractor term `actorContractorIds.some(...)` replaced by `false` | 10 and 11 |
| `eligibility.ts`: `credential.expiresAt.getTime() > now.getTime()` replaced by `true` | 13 |
| Fixture policy requires the licence only (insurance code dropped), after the fix round | 13b |

Not run by hand: "skip the verify call" (the activation step would fail on `CREDENTIAL_NOT_CURRENT`; not exercised separately).

**Negative controls added in the fix round:** 13b (expired insurance record removes eligibility with exactly `CREDENTIAL_NOT_CURRENT` while the licence stays current), test 12 second case (`'UNKNOWN'` block answer), the fingerprint before and after the stale `VERSION_CONFLICT`, request/correlation identifier and actor assertions on the activation rows, the token scan over audit and outbox rows, `expect(object).toBeDefined()` on the object-key scan. Fixture expiry changes run in one database transaction (disable guard trigger, update, enable).

**Suite:** `technician-onboarding.integration.test.ts` 15 tests pass on `fixora_test_vs3`; eslint, tsc and prettier clean.

**Battery** (`lane-battery.sh`, first run on commit `e674e4cc`, before the fix round which changes only the new test file and docs): lint, format:check, typecheck, test:architecture, test, build, bundles:check, contracts:validate, test:contract, events:validate, db:validate, test:integration (api 61 files, 514 passed, 1 todo; worker 55; ai-worker 60), test:integration:recovery, planning check and PG18 integration (same counts): exit 0 each. `pnpm test`: api 771, identity 201, trust-risk 813, supply 157, contractor-web 212, architecture 194, all passed. E2E: exit 0 — `@fixora/e2e-tests` 231 passed (5.4m), operations-web 53 passed.

**Open:** Part 2 as in D-11.

## 6. Part 2 addendum (written before the Part 2a build)

**Branch:** `req/FIX-VS-003-part-2` from `origin/main` `f9d24183`, worktree `fixora-vs3p2`. Review tier HIGH (the E2E composition now runs the real Supply and Trust & Risk compositions; the journey touches every sensitive path). No founder, legal or commercial value is set or invented. The requirement file stays `**Status:** IN PROGRESS` until the wave reconciliation; Part 2b's completion flips it later. No migration, route, contract, event, permission, matrix row, registry version or count change.

### 6.1 What changed since Part 1

The two blockers D-11 named are gone: the invitation-acceptance screen exists (#295; the unregistered-invitee registration path, FIX-CON-004 G-4, #339) and the interim contractor agreement is served outside production (OD-W3-01 interim, #341). What remains is the live half. It splits:

- **Part 2a (this build): the Playwright browser journey on the local stack.** Real API, real PostgreSQL, real Customer & Identity `Authorizer`, real Marketplace Supply, real Trust & Risk. The fixture sign-in provider stands in for the email code.
- **Part 2b (recorded, not built here): the same journey on Staging.** Gated on the owner sealing the Staging Stytch trio, the technician-web public token cue, and the Staging identities (already created: the `kfnawaz+fx*` trio, recorded in the requirement and the progress report).

### 6.2 Decisions

| ID | Topic | Decision | Alternatives rejected |
| --- | --- | --- | --- |
| P2-1 | Where it lives | `tests/e2e/src/specs/vs-003-onboarding.spec.ts`, one serial suite of ten steps in the `chromium` project (it drives two origins with absolute URLs); harness fixtures in `harness/supply-fixtures.ts`; no new package, no new CI job (it runs under `pnpm test:e2e`, in CI's e2e step) | A `tech-*` spec (that project is pinned to the technician origin); a second composition |
| P2-2 | The harness gap (H-D) | The E2E composition replaces `stubSupplyRoutes()` with the **bootstrap's own** Supply composition (`supplyApplicationOptions` and the same adapters over the decision pool: decider scope, step gate, service area, the versioned requirements reader, the block feed) and the real override scope (`composeOverrideScope`). Nothing is seeded by table writes: `seedContractorAdmin()` has a `platform-admin` principal (the control server's one existing seed) create the company with `createContractor`, issue the administrator's link with `inviteToOrganization`, and the administrator (a registered, email-verified account) accepts it with `acceptOrganizationInvitation`. The technician link is then issued **by the browser**, in the contractor app | Seeding membership rows (would bypass the path under proof); mocking the acceptance POST (the old convention, which H-D retires for this journey) |
| P2-3 | Test-only differences from production | Only these, each in `e2e-server.ts` and named in its comment: the evidence store is the loopback storage and the evidence limits are E2E data (the real limits are OD-SUP-002-01, unset); `organizationInvitationLifetimeMs` is an E2E value of one hour (the real value is `ORGANIZATION_INVITATION_LIFETIME_MS`, OD-W3-08: by grep the development and staging Railway manifests set 604800000, no production manifest exists and the bootstrap has no default); the agreement version is `interimAgreementVersion('development')`, the exact function production uses; the loopback storage's CORS now names the requesting origin when it is one of the listed app origins (the contractor app can upload) | Production defaults (would refuse the journey at its first step, which is what they should do in real environments) |
| P2-4 | Fail-closed defaults stay | With no control call the composition is fail-closed on every pending value: no policy version (`NO_ACTIVE_REQUIREMENTS`), the real step gate (`SUPPLY_STEP_GATE_UNDETERMINED`, OD-W3-10). The journey proves both refusals first, then uses the three control fixtures, each authored through the real commands or as the Part 1 suite's harness did: `POST /supply/fixture-policy {codes}` (create, validate, approve, activate a FIXTURE `technician.compliance` version through Trust & Risk's own commands; the codes are opaque free text, the same two as Part 1), `POST /supply/step-gate {allow}` (a fixture allow, as Part 1's `gate: 'allow'`), `POST /supply/blocks {token, technician_id}` (one staff block through `createEligibilityBlock`; the clear is the real override route). Codes are validated against `^[A-Z0-9_]{3,64}$` | A fixture policy installed by default (would hide the fail-closed state) |
| P2-5 | What is in the browser and what is not | In the browser: invite (contractor app), unregistered sign-in and one-click register-and-accept (technician app), interim agreement acceptance, technician licence and company insurance record with document uploads through signed links to the loopback store, and the technician detail screen's status and eligibility panel across every state. Real API calls from the spec, because no screen exists yet: the technician's own profile steps and every staff decision (verify, step confirmations, approve, activate, block override; Operations screens are Wave 8) | Mocking those hops (the point of Part 2a is that nothing is mocked) |
| P2-6 | Sign-in stand-in | The fixture provider's token field plays the email-code sign-in (the same stand-in every browser spec uses). The Stytch email-code path itself is Part 2b | Standing up the IdP simulator for the technician app (it exists only for the homeowner app) |
| P2-7 | Staff refusal | Pinned per call, recorded by running the suite: a single-factor non-staff caller gets `401 AUTH_MULTI_FACTOR_REQUIRED` (the second-factor check precedes the permission check on staff routes, SEC-004), and the SAME person renewed with a second factor reaches the real authoriser and gets `403 AUTH_FORBIDDEN`, so a broken permission check cannot hide behind the 401 | Accepting either code (a broken permission check would pass) |
| P2-8 | Correlation | One correlation id per hop, read from the response header the browser received (the contractor and technician apps) or the response `meta` (staff calls) and traced through the control server's read-only `GET /rows/by-correlation` to the exact audit actions and outbox event types it left (the seven hops of slot, invitation, registration, acceptance, agreement, credential and insurance, plus the replay's two, are checked in step 10; the first seven by exact multiset of audit actions and event types, the activation and override hops by contain-checks, as step 8 and 9 do). The secret is searched for in every one of those rows | Tracing across the worker (the composition has no worker or Redis; queue hops stay with Part 1 and Staging) |

## 7. Part 2a completion record

**Suite:** `vs-003-onboarding.spec.ts`, 10 tests, all pass in the `chromium` project against the E2E composition. What each step proves:

1. The administrator signs in to the contractor app and presses "Create invitation": a technician slot (`technician.invite`, event `technician_invited`) and a one-time link on the **technician app origin** are issued and shown once; the roster shows the technician as "Invited".
2. The invitee, who has no Fixora account, opens the link in a separate browser context, signs in on the page, and with one click: the acceptance is first refused (`403 API_ACTOR_NOT_REGISTERED`), the registration succeeds (`201`, its own idempotency key), and the acceptance succeeds (`200`) with the **same** key and secret. The membership holds exactly `technician`. The secret is in no request path and not in the address bar. A second person opening the same link reaches the single not-valid state.
3. The technician (real API) starts and submits a profile (`IDENTITY_PENDING`).
4. The administrator accepts agreement version `INTERIM-2026-11` on the company profile screen against the real route (`PENDING` to `ACCEPTED`, audit `contractor.agreement.accept`).
5. The administrator submits the technician's licence and the company's insurance record in the screens and uploads a PDF for each through signed links to the loopback private store (two objects stored); both show "Submitted", never verified.
6. Staff: the company's administrator is refused on a decision route (P2-7); the real step gate refuses the first step confirmation fail-closed (`422 SUPPLY_STEP_GATE_UNDETERMINED`, OD-W3-10); with the fixture gate, independent staff verify both records, confirm the five steps and approve.
7. Fail-closed on the pending value lists: the technician screen shows "Not eligible" with `NO_ACTIVE_REQUIREMENTS`; activation is refused (`422 SUPPLY_NOT_ELIGIBLE`); the status stays "Approved".
8. With a fixture policy version the only reason left is `TECHNICIAN_NOT_ACTIVE`; independent staff activate; one correlation id from the response leads to the `technician.activate` audit row and the `technician_activated` event; the screen shows "Active" and "Eligible".
9. Manual fallback: a staff block makes the screen "Not eligible" with `ELIGIBILITY_BLOCKED` while the account still says "Active"; the company administrator and the technician cannot clear it; independent staff clear it through the real override route and the screen returns to "Eligible".
10. One correlation id per hop (slot, invitation, registration, acceptance, agreement, credential, insurance) traces to its exact audit actions and event types, asserted by exact multiset for those seven (the activation hop is contain-checked in step 8, the override in step 9); the invitation secret is in none of those rows, nor in the replay context's two correlation ids (the refused first accept and the replayed accept), whose requests also carry it in no path or address bar.

**Hand-breaks** (production-side rule changed in `e2e-server.ts`, rebuilt, suite run, restored and rebuilt): agreement version source set to production's answer (`null`): step 4 fails (the agreement stays unavailable); block feed forced to `CLEAR`: step 9 fails. The fail-closed refusals of steps 6 and 7 are the default state of the composition and the suite fails if they are not refused.

**What this part does not prove:** the Stytch email code (fixture provider here), the real object store (R2), the worker and queues (no worker in the composition), any real person. Those are Part 2b.

### 7.1 Part 2b checklist (Staging; not built here)

Gates: the owner seals the Staging Stytch trio; the technician-web public token cue is given; the Staging identities exist (the `kfnawaz+fx*` trio). Nothing is switched on without those. The Staging run must cover:

1. The same ten steps with real identities: the administrator signs in by email code, the invitee signs in by the **Stytch email code** on the acceptance screen and registers-and-accepts on one click; the lifetime is the owner's 7 days (OD-W3-08) from the Staging environment variable, not the E2E hour.
2. Real R2 documents: the uploads reach the private bucket through signed links and the objects are private (no public read); the evidence limits are the real ones, or the screen says upload is not available (OD-SUP-002-01) and the run records which.
3. The flip of the hardcoded "Technician sign-in is not open in the live environments yet" copy in `apps/contractor/src/components/invite-technician.tsx` (FIX-CON-004 H-B) once technician sign-in is switched on.
4. Fail-closed on Staging as shipped: with no active technician compliance version, `NO_ACTIVE_REQUIREMENTS` and `SUPPLY_NOT_ELIGIBLE`; no step policy: `SUPPLY_STEP_GATE_UNDETERMINED`. Any fixture policy on Staging is authored through Trust & Risk's approval flow by two distinct staff, labelled as a fixture, with opaque codes and no real value (OD-W3-02, -03 stay unset), and deactivated afterwards.
5. Staff decisions as real staff accounts with second factor and a sign-in within 15 minutes (the Staging staff identity), through the decision routes; the manual fallback leg with a staff block cleared through the override route.
6. The queue hops Part 2a cannot reach (no worker, no Redis): the outbox events of the run reach their consumers (`technician_*`, `credential_*`, organization events) and are published; one correlation id traced through audit, outbox and worker logs per hop.
7. The agreement: `INTERIM-2026-11` is served on Staging (non-production) and accepted; production still reads `null` (assert by reading the agreement route on a production-class configuration in the Part 1 unit tests, not by touching production).
8. Cleanup: the synthetic company, technician and records are removed or marked; nothing real is retained (OD-W3-09 retention is unset: nothing is deleted by the run beyond what the owner approves for synthetic data, as OD-VS-001-03).
9. Fixture block placement on Staging (the manual fallback leg): the block is placed by one staff account and cleared by a second, independent staff account through the override route, and the block record is closed or removed in the cleanup.
10. Added by this build: the E2E composition's fixture-only differences (P2-3) must each be replaced by the real Staging setting; record the Staging value of each (invitation lifetime, evidence limits, agreement source) in the run evidence.

### 7.2 The staff script (built before the Part 2b run)

The Staging run's staff decisions (checklist items 5 and 9) go through `scripts/staff/staff-call.mjs`, the audited API client that OD-W2-05, OD-W3-11 and OD-W4-01 option A name; runbook `docs/runbooks/staff-script.md`. The Operations console has no onboarding or dispatch screens, so there is no browser path for these decisions.

| ID | Decision | Rejected |
| --- | --- | --- |
| S-1 | One generic client over the committed contract index (`contracts/generated/api/operations.json`): an operation is named by its id, so the script follows the contract and holds no route table of its own | One command per decision (a second copy of the routes that drifts) |
| S-2 | Allowed: every operation under `/api/v1/manage/`, every non-streaming read, and two named mutations (`inviteToOrganization`, `revokeOrganizationInvitation`). Every other mutation is refused. The script adds no permission; the API authorizes each call | An open client for any operation |
| S-3 | Development and Staging only, at the API host of `deploy/cloudflare/<environment>.json` of the script's own repository; no host option and no root option; a redirect is an error; a parameter cannot rewrite the path | A `--url` or `--root` option |
| S-4 | The session comes from `FIXORA_STAFF_SESSION` or a hidden prompt, never from an argument; it is never printed or recorded. The staff member signs in themselves; the script never signs in | Signing in from the script; a `--token` option |
| S-5 | The actor is named by the API (`GET /api/v1/me`) before the call; a mutation needs a typed `yes`; an `intent` line is written to a private local file before the request leaves (no record, no send) and an `outcome` line after, with key names and a hash of the body, never its values or the answer | Recording bodies or answers; recording only after the call |
| S-6 | No retry. With no answer the outcome is unknown and the operator repeats with the printed idempotency key | Automatic retries |

Tests: `scripts/staff/staff-call.test.mjs` (the allowed set against the real contract, the origin rule, the request, the record, the whole call against a scripted API with a canary session, and the command line).

Found while writing the run sequence, open for the Part 2b run: no API operation places a staff block (checklist item 9; the local journey uses its test control server), and the fixture policy bodies are written with the run sheet.

Review (tier HIGH, independent, on `d9567079`): one Blocker (a mutation could be sent with no record when the audit file was unwritable, and the script then reported a refusal), two Majors (no record of an interrupted call; `--root` worked as a host and contract option) and minors (dot-only parameters could move a call to another route, the wrong refusal code and an exported session in the runbook, the one-time invitation link unexplained, an unvalidated actor id). All fixed in the round: the intent and outcome lines, `--root` removed, the extra mutations pinned by id, method and path, a mutation without an idempotency key refused, dot-only parameters and any path rewrite refused, the actor id checked, and tests for each. Not changed: the body hash stays unsalted (stated in the runbook); raw mode is not restored on SIGTERM during the hidden prompt.

### 7.3 The onboarding step policies (built before the Part 2b run)

**Why.** The five step gates ask Trust & Risk for a policy by name, and no such policy was declared anywhere (FIX-SUP-002 hand-off H-7). In every real environment a technician therefore stopped at `IDENTITY_PENDING` for ever: Part 2b could prove only the refusal, and FIX-VS-004 Part 2 had no active technician to dispatch to. The local journeys passed on a fixture gate.

**What is decided and what is not.** Founder round 9 (OD-W3-10) decided that a named staff member's audited attestation satisfies **training and the sandbox test** for the pilot (the founder owes a training outline before the first real technician activates). FIX-SUP-003 decision D-4 allows "a person's attestation recorded as a governed policy". Whether a staff attestation may also satisfy the **identity, documents and approval** steps for real technicians has not been asked of the founder and is **open: OD-W3-15** (`docs/execution/wave-3/founder-decisions-needed.md`). This change decides nothing: it declares structure, and nothing opens until a policy version is approved and activated in an environment. Until OD-W3-15 is answered, identity, documents and approval versions are activated only for the synthetic Staging run and retired after it. Licences, insurance and skills are untouched: they stay the requirement set of `trust-risk.technician-compliance` (OD-W3-02 and OD-W3-03 pending, fail-closed), checked at activation.

| ID | Decision | Rejected |
| --- | --- | --- |
| SP-1 | Five policy definitions in `domains/marketplace-supply/src/policies/`, one per gated step, named `supply.onboarding.<step>.staff-attestation` (as the existing `supply.onboarding.payment-readiness.manual` names its rule), each with one boolean parameter `staffAttestationAccepted` and the reasons `STAFF_ATTESTATION_ACCEPTED` and `STAFF_ATTESTATION_NOT_ACCEPTED`. `STEP_POLICY_NAMES` points at them | The plain names `supply.onboarding.<step>`: a definition is frozen from its first merge, so the plain names stay free for a later rule with real content (an identity check, training modules); a code path with no policy at all |
| SP-2 | Structure only: code holds no default. A step opens in an environment only when a version of its policy is created, validated, approved and activated through Trust & Risk: by two people in Staging and Production; in Development the existing OD-0010-1 rule lets a sole administrator approve their own version. Retiring the version closes the step again | A default "accepted" in code or configuration |
| SP-3 | The context is the identifiers the adapter already sends (`technician_id`, `contractor_id`) and the step; each policy's schema names its own step only | A shared context schema |
| SP-4 | Declared by both deployables (`apps/api` and `apps/worker` `supply-policy-definitions.ts`, each pinned to the gated steps by a test) and by the E2E composition; frozen in `contracts/schemas/policy-definitions.json` with their context schemas | Declaring in the API only |
| SP-5 | Each module is self-contained (no shared helper) and its comments name no wave or decision, because every byte is frozen | A helper hashed into all five entries |

**Tests.** `domains/marketplace-supply/src/policies/onboarding-steps.test.ts` (names against `STEP_POLICY_NAMES`, owner, context, both outcomes with reasons); `supply-policy-definitions.test.ts` in both deployables; `apps/api/src/supply-step-policies.integration.test.ts` over the production step-gate adapter and the real Trust & Risk commands: declared with no active version is still `SUPPLY_STEP_GATE_UNDETERMINED`; an active version that does not accept refuses with `SUPPLY_STEP_GATE_NOT_SATISFIED`; one that accepts lets independent staff confirm that step while the next step stays closed; a retired version no longer opens its step; the approval gate follows the same rule. Changed pins: the declared-policy count of both bootstrap integration tests (6 to 11), the context-schema directory listing, and the policy names in three Supply tests.

**Review (tier HIGH, independent, on `72029162`).** Two Blockers (the context-schema listing test and the two declared-policy counts would have failed), one Major (the extension to identity, documents and approval was recorded as lead-adopted although the founder was never asked: now the open item OD-W3-15), and minors (Development's sole-administrator rule, the E2E composition, missing tests, stale comments, the cost of frozen text). All addressed in the round, including the rename to attestation-specific names and the removal of the shared helper.

**On Staging.** Nothing changes at deploy. For the Part 2b run two staff members author and approve one version per step through the staff script (`createPolicyVersion` with `{"scope": {}, "values": {"staffAttestationAccepted": true}}`, then `validatePolicyVersion`, `approvePolicyVersion` by the second person, `activatePolicyVersion`), and retire them afterwards.

### 7.4 The technician's own profile steps on Staging (found while writing the run sheet, 2026-11-22)

**The gap.** Journey step 3 (the technician starts a profile and submits it) has no screen in any application; Part 2a sent the two calls from the test as the technician. On Staging nobody could send them: the staff script allowed only staff routes, reads and two named staff mutations, and a staff-only session is refused on these routes (staff roles hold no technician-self permission). Without them a technician never reaches `IDENTITY_PENDING`, so the Staging run could not proceed past step 2.

**Set by the plan (lead, process).** `createTechnicianProfile` and `submitTechnicianProfile` join the script's pinned list (operation id, method and path, as the two before them). They are sent with the synthetic technician's own session; the script adds no permission and prints the actor it read from the API before sending. The first `expected_version` is read with a staff session (`getTechnician`; the technician cannot read the record before claiming it). `createTechnicianProfile` claims the invited slot for its sender, and any technician member of the same company could send it, so the run uses the one intended synthetic technician and checks the actor line; `submitTechnicianProfile` accepts only the technician who claimed it. Nothing else changes: no host option, no new route, no staff power.

**Recorded gap, not built here.** A real technician cannot start or submit a profile without a screen. No requirement on `main` names that screen. It must exist before any invited technician onboards; it is raised to the owner with this change and is not invented as a requirement here.

**The manual fallback leg (checklist items 5 and 9), restated.** No route places a staff block (`CreateEligibilityBlock` is route-less; in production the `CREDENTIAL_EXPIRED` consumer is its caller). The Staging run therefore uses a block the system creates itself: a third fixture record, outside the compliance fixture's required list, is submitted with the next UTC date as its expiry and verified; the hourly expiration scan expires it, Trust & Risk places the block, and a staff member clears it through `overrideEligibilityBlock`. The block appears up to one hour after 00:00 UTC, so this leg may complete after the main session; the run evidence records the times.

**Review record (tier LOW, one independent reviewer, 2026-11-22).** No Blocker. One Major, fixed: the documented sequence had the technician read the record with `getTechnician`, which a technician is refused; the sequence now takes the first version from a staff read. Minors fixed in the text: why a staff session is refused, and that only the submit, not the create, checks the sender's identity. Not changed: the script's variable and default record path keep the word "staff"; the runbook says so and asks for a separate record file.

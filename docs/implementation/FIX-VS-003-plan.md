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

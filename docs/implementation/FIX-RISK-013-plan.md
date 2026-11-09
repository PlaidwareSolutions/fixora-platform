# FIX-RISK-013 - Implementation Record (Trust & Risk: compliance decisions)

**Requirement:** `docs/requirements/wave-3/FIX-RISK-013.md` (Wave 3, sequence 07, P0; owner `trust-risk`; participating domain Marketplace Supply). Review tier **HIGH** (compliance decisions).
**Branch:** `req/FIX-RISK-013-compliance-decisions`, worktree `/Users/nawaz/projects/fixora-risk13`, from `origin/main` at `7d6dd6e1` (includes FIX-SUP-004 and FIX-RISK-010). No migration (D-1); the next free number would be `0036`.
**Decision rule:** the owner removed the per-requirement plan approval and auto-adopts recommended answers on process and mechanics. Every decision below is the recommended option and is marked **lead-adopted**. None sets a founder, legal or commercial value; every real value is absent and fails closed behind its register ID (OD-W3-02 required credentials, OD-W3-03 insurance minimums).
**Binding:** Trust & Risk specification sections 3, 5, 7, 8, 14, 17; ADR-0010 (versioned policy, PE-3 to PE-6 resolution, PE-13 fixed content, PE-17 and PE-25 code definitions and context schemas, PE-22 a failed evaluation yields no outcome, PE-23 no caching); ADR-0011 (T2 a facade never joins the caller's transaction, S3, S6 fail closed); ADR-0012 (R4 system actors); FIX-RISK-004 (the policy machinery: versions, effective windows, `EvaluatePolicy`); FIX-RISK-010 (the reader pattern, plan section 7.3 M-1: the decision pool); FIX-SUP-002 D2/D7 (`EligibilityRequirementsPort`, `NO_REQUIREMENTS`).

## 1. Check before building

| Source | Finding |
| --- | --- |
| Supply's requirement port | `EligibilityRequirementsPort.requirementsFor(TechnicianRef)` answers `EligibilityRequirements \| null` (`policyName`, integer `policyVersion`, `requiredCredentialCodes` (at least one), `requiredSkillIds`). Both deployables compose `NO_REQUIREMENTS` (always `null`). The pure check treats `null`, an unusable set and an empty credential list as `NO_ACTIVE_REQUIREMENTS`, so nobody is eligible. This requirement replaces the placeholder with a real read; it changes nothing in Supply's domain code |
| Policy machinery (FIX-RISK-004) | `EvaluatePolicy` already commits a decision row (`risk.policy_decisions`: policy name, `v<n>`, subject, inputs, outcome, reason codes, `evaluated_at`, actor, request/correlation ids) in its own transaction, audits a `deny`/`review`, and throws (no outcome, nothing recorded) when no version is active (`POLICY_UNRESOLVED` basis `NO_ACTIVE_VERSION`), when a version holds a governed placeholder (`POLICY_UNRESOLVED`), or when the source is unavailable. Version content is fixed once it leaves `DRAFT` (PE-13), so the values of the exact decided `v<n>` can be read afterwards without a race. `EVALUATE_SYSTEM_ACTOR_KEYS` is empty: "the requirement that adds the first system caller lists its key" (hand-off H-14) |
| Entity `ComplianceDecision` | Named in specification section 3 and in the manifest, with no table. A compliance decision is a `PolicyDecision` of the compliance policy (D-1) |
| OD-W3-02 / OD-W3-03 | Open, counsel and broker. The register already says "the requirement-set port answers `null` until FIX-RISK-013 defines how one is published". No credential code, trade, insurance type or limit exists, and none is written here |
| Parameter kinds | `platform/policy` kinds are `number`, `integer`, `boolean`, `string`, `string-list`; there is no map kind, so "a limit per insurance type" cannot be a parameter of this definition (D-3, hand-off H-2) |
| Definition freeze | `scripts/contracts/policy-definitions-history.test.mjs` refuses a change to a definition already on `origin/main`: parameters added later need a new definition name (hand-off H-2) |

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives | What adopting it permits |
| --- | --- | --- | --- | --- |
| D-1 | Where a compliance decision is recorded | In the existing `risk.policy_decisions` through `EvaluatePolicy` (ADR-0010 PE-22). A `ComplianceDecision` is a `PolicyDecision` of the compliance policy: policy name, version `v<n>`, subject (`technician`), inputs (scope and context), outcome, closed reason codes, the instant, the actor and the request ids are stored; a `deny` is also audited (`policy-decision.record`). **No new table, no migration, no new permission row.** **Lead-adopted** | A new `risk.compliance_decisions` table | AC "A decision records policy name, version, reason codes and time" without a parallel store |
| D-2 | The policy | Declared in code `domains/trust-risk/src/policies/technician-compliance.ts`: name `trust-risk.technician-compliance`, owner `trust-risk`, parameters `requiredCredentialCodes: string-list` and `requiredSkillIds: string-list`, reasons `REQUIREMENT_SET_PUBLISHED`, `REQUIREMENT_SET_EMPTY` and `REQUIREMENT_SET_INVALID`. The logic is structural: an empty credential list is `deny` / `REQUIREMENT_SET_EMPTY` (an empty set is never "nothing is required"; a trade with truly no credential is OD-W3-02, register addition adopted 2026-11-07), a blank or padded entry in either list is `deny` / `REQUIREMENT_SET_INVALID`, otherwise `allow` / `REQUIREMENT_SET_PUBLISHED`. It holds no code, no trade and no threshold: every value is a version parameter. Context schema: one property `subjectKind` (enum `technician`), no personal data (PE-25). Snapshot `contracts/schemas/policy-definitions.json` and `contracts/schemas/policy-context/trust-risk.technician-compliance.schema.json` are committed; both deployables append the entry to their `POLICY_DEFINITIONS` lists. **Lead-adopted** | One definition per trade | Requirement sets as data, versioned and effective-dated by the FIX-RISK-004 lifecycle; a founder value arrives as a new policy version, never as a code change |
| D-3 | What the shape cannot yet say | Insurance is a credential of kind `INSURANCE` in Supply, so a required insurance type is one more entry of `requiredCredentialCodes`. A **minimum coverage amount** has no field: Supply's requirement set has none, `platform/policy` has no map kind, and a number per type would invent OD-W3-03's shape. Recorded as hand-off H-2; adding it later is a new definition name (the history rule freezes this one). **Lead-adopted** | A `minimumCoverageCents` parameter | No invented insurance parameter |
| D-4 | Scope of the read | The reader evaluates at the **global scope** (`{ geography: {} }`, no trade), because Supply's port passes only a technician and a contractor and a trade scope would need a trade list (OD-W3-02). A version scoped to a trade or a geography is not resolved by this read; hand-off H-3. **Lead-adopted** | Pass a trade | No invented trade list |
| D-5 | The Supply-facing read `GetComplianceRequirements` | A Trust & Risk owned operation on its public `.` entry, in the FIX-RISK-010 reader style: `createComplianceRequirementsReader({ database, declared, logger, telemetry, serviceVersion })` returns `{ requirementsFor({ technicianId, contractorId }) }`. It never throws and runs on the `Database` it is given (the decision pool), never in the caller's transaction (ADR-0011 T2). Steps: (1) `EvaluatePolicy` for subject `{ technician, id }` at the global scope with a fresh operation id and the registered system actor of D-6; (2) only an `allow` continues; (3) the values of the decided version are read by its label through the version read repository, in a second short transaction; (4) the answer is `{ kind: 'REQUIREMENT_SET', policyName, policyVersion (integer), policyVersionLabel, requiredCredentialCodes, requiredSkillIds, decisionId }` or `{ kind: 'NO_REQUIREMENT_SET', reason }`. Supply reads no `risk` table. **Lead-adopted** | A facade method; Supply reads the version | Requirement sets as data from a versioned policy |
| D-6 | Fail closed | `reason` is a closed set: `NO_ACTIVE_POLICY` (no version applies), `POLICY_UNRESOLVED` (a version still holds a governed placeholder, or resolution was ambiguous), `EMPTY_REQUIREMENT_SET` (the decision denied), `DECISION_NOT_ALLOW`, `VALUES_INVALID` (the values are not two lists of non-blank strings), `INVALID_SUBJECT`, `POLICY_UNAVAILABLE` (any other failure). Every error, a `TypeError` included, becomes a `NO_REQUIREMENT_SET`; no path returns a set without an `allow` decision of an `ACTIVE` resolved version. A failed evaluation writes no decision row (PE-22: no outcome exists), so a no-policy answer is logged and counted by closed reason (`trust_risk.compliance_requirements`), not recorded. Supply maps `NO_REQUIREMENT_SET` to `null`, which the pure check turns into `NO_ACTIVE_REQUIREMENTS`: **no active policy never yields a pass**. **Lead-adopted** | Throw | AC "No active policy never yields a pass" |
| D-7 | The actor | One new registered system actor `trust-risk.compliance-requirements` (kind `automation`, owner FIX-RISK-013, since 13): registry version 12 to 13 in `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts` (append-only), and listed in `EVALUATE_SYSTEM_ACTOR_KEYS` (hand-off H-14 of FIX-RISK-002). The read is a machine read on behalf of Supply's evaluation, whatever user or job triggered it, so one actor serves the API and the worker. Consequence: `EvaluatePolicy` through the facade now also admits this actor id; no other domain holds it. **Lead-adopted** | Pass the caller's user | ADR-0012 R4 |
| D-8 | Events | **None.** Nothing consumes a requirement-set decision and one would be published per eligibility evaluation. The decision row is the record. If a consumer ever needs one, it is an additive event with its own classification (INTERNAL only if the payload is ids, enums and instants). **Lead-adopted** | `COMPLIANCE_DECISION_RECORDED` | Smaller surface, no outbox flood |
| D-9 | Cost per read | One decision row per evaluation (Supply recomputes eligibility from authoritative inputs on every read and each recalculation; PE-23 forbids caching a version). Accepted at pilot scale; retention of decisions is open (OD-0010-2) and listed (H-5). **Lead-adopted** | A cached requirement set | PE-23; correctness over volume |
| D-10 | Wiring | `SupplyCompositionDependencies` gains a required `requirements` port (no more `NO_REQUIREMENTS` in production composition). `apps/api/src/composition/supply.ts` and `apps/worker/src/supply-requirements.ts` hold the same mapping (one deployable may not import another's source, as for the block feed): `REQUIREMENT_SET` becomes `EligibilityRequirements`, everything else `null`, a rejection `null`. Both build the reader on the **decision pool** (`decisionDatabase`), the worker's reader never on the main pool whose transaction the recalculation holds (FIX-RISK-010 M-1, `apps/worker/src/bootstrap.ts`); a one-connection port test proves it. **Lead-adopted** | Compose on the main pool | No pool starvation |
| D-11 | Authorization | No route and no permission: the read is a machine call from Supply's evaluation, and the values are not exposed to any client. Authoring a version is already gated by the `policy-version.*` keys (FIX-RISK-005). No Identity seed, no census change. **Lead-adopted** | A staff read route | Smaller surface |
| D-12 | Specification and manifest | A dated amendment (2026-11-09, FIX-RISK-013) in `docs/04-domains/08-trust-risk.md`: the `ComplianceDecision` reading (D-1), the policy (D-2), **one bullet per added operation**: `GetComplianceRequirements`; the manifest lists it under queries. `node --test scripts/validate-workspace.domains.test.mjs` runs. The founder register gets the delivered state of OD-W3-02/03 (the machinery exists, no value). **Lead-adopted** | - | - |
| D-13 | Observability | A `trust_risk.compliance_requirements` warn log line per `NO_REQUIREMENT_SET` with the closed reason and error code; never a subject id, code list or credential. No new metric: the existing decision counter (`trust_risk.policy_decision.recorded{outcome}`), the evaluation-failure counter (`POLICY_UNRESOLVED` is the no-active-policy signal) and the `trust_risk.policy.placeholder_active` gauge cover the rest. **Lead-adopted** | A new counter | Fewer moving parts |

None of D-1 to D-13 is a Constitution section 31 trigger: no new technology, deployable, database, queue, vendor or cross-domain dependency. No ADR.

## 3. Acceptance criteria mapped to tests

| AC | Test (kind) |
| --- | --- |
| A decision records policy name, version, reason codes and time | `compliance-requirements.integration.test.ts`: with an ACTIVE version a call stores one `risk.policy_decisions` row with `policy_name`, `v<n>`, outcome `allow`, reason `REQUIREMENT_SET_PUBLISHED`, `evaluated_at`, the system actor; an empty list stores `deny` / `REQUIREMENT_SET_EMPTY` and an audit row; the returned set equals the version's values and carries name and integer version; a later version supersedes (new `v<n>` on the next read) |
| No active policy never yields a pass | same file: no version, `DRAFT`/`VALIDATED`/`APPROVED`, `RETIRED`, a window not yet open, a placeholder value, an empty list, a closed database, a bad id: each `NO_REQUIREMENT_SET`, no decision row for a failed evaluation; `compliance-requirements.test.ts` (unit, test doubles): every failure class maps to a closed reason and the reader never throws; Supply's `eligibility.test.ts`: `null` gives `NO_ACTIVE_REQUIREMENTS` and `eligible: false` even with every credential current; the adapter tests of both deployables |
| Supply composition | `apps/api/src/composition/supply-requirements.test.ts` and `apps/worker/src/supply-requirements.test.ts` (mapping, rejection is `null`), `apps/worker/src/supply-requirements.integration.test.ts` (a decision pool of one connection while the caller holds a main-pool transaction; a real ACTIVE version yields the set; no version yields `null`) |
| Policy definition | `policy-context-schemas.contract.test.ts` (lists the new file) and `pnpm test:architecture` (snapshot, purity, context schema file); `technician-compliance.test.ts` (logic, no value in code) |
| Actor | `command-support.test.ts` (`EVALUATE_SYSTEM_ACTOR_KEYS`), `actors.test.ts` (version 13, append-only); `evaluate-policy.integration.test.ts` keeps refusing any other system actor |
| Facade | `public-facade.test.ts` (the new export imports no `Transaction`) |
| Break by hand | Section 6 |

## 4. Files

New: `domains/trust-risk/src/policies/technician-compliance.ts` (+ test), `application/queries/compliance-requirements.ts` (+ unit and integration tests), `contracts/schemas/policy-context/trust-risk.technician-compliance.schema.json`, `apps/worker/src/supply-requirements.ts` (+ tests).
Changed: `domains/trust-risk` (`contracts/public.ts`, `command-support.ts` and its test, manifest, README), `contracts/schemas/policy-definitions.json`, `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts`, `apps/api/src/policy-definitions.ts`, `apps/worker/src/policy-definitions.ts`, `apps/api/src/composition/supply.ts`, `apps/api/src/bootstrap.ts`, `apps/worker/src/bootstrap.ts` and their tests, `docs/04-domains/08-trust-risk.md`, `docs/execution/wave-3/founder-decisions-needed.md`, `docs/requirements/wave-3/FIX-RISK-013.md`.
Shared files with other lanes: `platform/events/src/actors.ts`, `contracts/schemas/system-actors.json`, `contracts/schemas/policy-definitions.json`, `apps/worker/src/bootstrap.ts`, `apps/api/src/composition/supply.ts`, `apps/api/src/bootstrap.ts`.

## 5. Plan critique (before code)

1. **An `allow` is not eligibility.** It only publishes a requirement set; Supply still checks each credential is current (the pure check, unchanged).
2. **The decision row is written before the values are read.** A second transaction reads the values of the exact label; content is fixed after `DRAFT` (PE-13), and a version retired between the two reads is harmless (the decision was true at its instant).
3. **A decision per read** (D-9) can grow `risk.policy_decisions`; the retention classes are open (OD-0010-2).
4. **Frozen definition.** Adding a coverage amount later needs a new definition name (D-3); chosen over inventing a shape now.
5. **No trade scope** (D-4): a technician with several trades has one global set until OD-W3-02 names the trades.
6. **A pass needs four things at once:** an `ACTIVE` version resolved by PE-4, no placeholder, at least one credential, an `allow` decision recorded.

## 6. Break-by-hand table

Each key rule was broken once in the source, the named suite run (PostgreSQL 16 where the suite is an integration suite), and the change reverted (`git checkout`); every row failed as it must (ten of ten).

| # | Rule broken | Mutation | Named test that failed |
| --- | --- | --- | --- |
| BH-1 | An empty credential list is denied | the policy's empty check made `false` | `technician-compliance.test.ts`: a non-empty credential list publishes the set; an empty one is denied |
| BH-2 | Only an `allow` decision publishes a set | the reader's `outcome !== 'allow'` guard disabled | `compliance-requirements.integration.test.ts`: an empty credential list is a recorded deny with its reason code and an audit row |
| BH-3 | Any failure is "no requirement set", never a set | the catch returns a requirement set | `compliance-requirements.test.ts`: a database that refuses the transaction is NO_REQUIREMENT_SET, never a throw (and the synchronous-throw case) |
| BH-4 | The set carries the decided version number | `policyVersion` fixed to 1 | `compliance-requirements.integration.test.ts`: each read is evaluated again (no cache): two decisions, and a new version is seen at once |
| BH-5 | The read's system actor is listed for `EvaluatePolicy` | `EVALUATE_SYSTEM_ACTOR_KEYS` emptied | `command-support.test.ts`: lists only the requirement-set read for EvaluatePolicy in production |
| BH-6 | Supply gets `null` for anything but a set (api adapter) | a non-set mapped to `{}` | `supply-requirements.test.ts` (api): no active policy is null, never a pass; a pending policy is null |
| BH-7 | The worker reads on the decision pool | the reader built on the main `database` | `supply-requirements.test.ts` (worker): the bootstrap builds the reader on the decision pool and composes no placeholder |
| BH-8 | A rejection is `null` (worker adapter) | the catch returns requirements | `supply-requirements.test.ts` (worker): a rejection and a synchronous throw are null |
| BH-9 | A blank or padded entry is denied | the invalid-entry check made `false` | `technician-compliance.test.ts`: a blank or padded entry is denied as invalid, in either list |
| BH-10 | The values are those of the exact decided version | `findByLabel` asked for `v1` and the label guard removed | `compliance-requirements.integration.test.ts`: each read is evaluated again (no cache): two decisions, and a new version is seen at once |

## 7. As built

### 7.1 Deltas from the plan

- **Reader contract.** The request holds the technician id only: at the global scope the contractor plays no part (the adapters ignore `contractorId`).
- **Third policy reason.** `REQUIREMENT_SET_INVALID` was added during the build (a blank or padded entry is a recorded deny), so the reader's `VALUES_INVALID` is a second line of defence.
- **Reason name.** `POLICY_PENDING` of the plan is `POLICY_UNRESOLVED` in the code (a pending placeholder and an ambiguous resolution share the code `POLICY_UNRESOLVED` of the policy engine).
- **Production actor keys.** When a test registry is injected without `evaluateKeys`, no key is listed (the production key does not exist in a test registry).
- **Tests beyond the plan.** `bootstrap.test.ts` and `bootstrap.integration.test.ts` of both deployables (two declared policies), `policy-context-schemas.contract.test.ts` (the new schema file), and a lexical wiring test in each adapter suite.

### 7.1b Review round (HIGH: accepted with notes)

| Finding | What it got |
| --- | --- |
| m-1 | Value grammar mirrored locally (no Supply import): codes `^[A-Z][A-Z0-9_]{0,63}$`, skill ids lower-case uuids. The policy denies with `REQUIREMENT_SET_INVALID` and the reader revalidates (`VALUES_INVALID`). Tests at both layers: policy unit (lower-case code, non-uuid and upper-case-uuid skill), integration (recorded deny for each) and a permissive-policy integration test that reaches the reader's own check. The policy hash in the snapshot was regenerated. |
| m-2 | **Deviation from PE-22 stated:** Supply's port has no field for the decision id, and the port is not widened (scope). The adapters have no logger, so the reader (their only source) logs `decision_id` with `technician_id` at info on every published set (`trust_risk.compliance_requirements`), so an activation can be correlated. Hand-off H-7. |
| m-3 | `EvaluatePolicy` binds the compliance actor to its own policy: for any other declared policy it is `RISK_ACTOR_NOT_PERMITTED`. The facade test is a real refusal test (other policy refused; its own policy and a user actor pass the actor checks). |
| N-2 | The literal pin in `technician-compliance.test.ts` covers single-quoted strings only; template and number literals rest on the definition freeze and the sha snapshot. |
| N-3 | Section 8 corrected: the API test drives adapter plus reader against the real policy commands; the `null` to `NO_ACTIVE_REQUIREMENTS` step rests on Supply's unit tests. |
| N-4 | Operations note below (section 9). |
| N-6 | Not cheap: the label-mismatch guard (`version?.label !== decision.policyVersion`) and the `VALUES_INVALID` path after a missing version cannot be reached without stubbing the reader's internal `EvaluatePolicy`. Recorded as two unexercised defensive branches (the label guard and the `findByLabel` miss); both only ever return `POLICY_UNAVAILABLE`. |

### 7.2 Validation (pre-flight, owner decision 2026-11-08; PostgreSQL 16 on localhost, scratch database `fixora_test_risk13`, Redis database 9)

`pnpm lint` (85 tasks), `pnpm typecheck` (83), `pnpm format:check`, `pnpm test` (unit: 68 tasks, root node tests 1327 with 1326 passing and none failing), `pnpm test:contract` (39 tasks), `pnpm test:architecture` (31), `pnpm events:validate` (169 catalogued, 63 registered contracts), `pnpm db:validate` (54), `pnpm contracts:validate`, `node --test scripts/validate-workspace.domains.test.mjs` (27 of 27), `node --test "scripts/contracts/*.test.mjs"` (4 of 4); integration on PostgreSQL 16: `domains/trust-risk` (28 files, 495 tests), `apps/api` (52 files, 356 tests), `apps/worker` (6 files, 30 tests), `platform/database` (6 files, 54 tests), `domains/marketplace-supply` (13 files, 115 tests). The full CI battery on the exact head is the gate.

### 7.3 Fix round

(Placeholder for the HIGH review fix round.)

### 7.4 Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | The values: which credentials per trade (OD-W3-02) and which insurance types (OD-W3-03) arrive as an approved policy version of `trust-risk.technician-compliance`; until then the answer is `NO_ACTIVE_POLICY` and nobody is eligible | founder, counsel, broker |
| H-2 | A minimum insurance coverage per type has no field (D-3); adding one is a new definition name | OD-W3-03 |
| H-3 | Trade- and geography-scoped requirement sets (D-4): Supply's port needs a trade | OD-W3-02, FIX-SUP follow-up |
| H-4 | Automatic clearing of a block after a renewal needs this policy's rule (FIX-RISK-010 H-7) | FIX-RISK-012 |
| H-5 | Retention of `risk.policy_decisions` (one row per evaluation) | OD-0010-2, FIX-DATA-007 |
| H-7 | The compliance decision id is not carried into Supply (its port has no field); a Supply-side port or evidence field belongs to the requirement that next touches eligibility (FIX-SUP-005 or Wave 4). Until then the reader's info log correlates | FIX-SUP-005, Wave 4 |
| H-6 | Authoring the first real version needs the founder values and the two-person approval (ADR-0010 PE-19) | operations |

## 8. Completion record

**Status: complete on this branch; DONE only by the reconciliation after merge.**

- **A decision records policy name, version, reason codes and time: met.** Every evaluation of the technician compliance policy commits one `risk.policy_decisions` row with the policy name, `v<n>`, outcome, closed reason codes, `evaluated_at` and the system actor `trust-risk.compliance-requirements`; a `deny` is audited (`compliance-requirements.integration.test.ts`).
- **No active policy never yields a pass: met.** No version, a version that is only `DRAFT`/`VALIDATED`/`APPROVED`, a `RETIRED` one, a window not yet open or already closed, a governed placeholder, an empty list, a blank entry, a closed database, a read outside a unit of work and a malformed id each give `NO_REQUIREMENT_SET`; a failed evaluation commits no decision row; both adapters map everything but a set to `null`, which Supply reads as `NO_ACTIVE_REQUIREMENTS` (the API integration test drives the adapter and the reader against the real policy commands; the step from `null` to `NO_ACTIVE_REQUIREMENTS` rests on Supply's unit tests).
- **Requirement sets as data: met.** Supply receives name, version number, credential codes and skill ids from a versioned policy; `NO_REQUIREMENTS` is composed by neither deployable.
- **No value is invented.** The policy holds no credential, trade, insurance type or limit (a unit test pins the literals of the source). OD-W3-02 and OD-W3-03 stay open; with no approved version nobody is eligible.
- **Reviews:** independent HIGH review ACCEPTED WITH NOTES (no major; three minors and six notes, addressed in section 7.1b at `cb3776f7`, lead read passed — the mirrored grammar is byte-identical to Supply's `checks.ts` regexes). Security review clean, no findings.
- **Coverage:** pre-flight + CI gate (owner decision 2026-11-08).

## 9. Operations note

With no active policy (the expected state until OD-W3-02 and OD-W3-03 are answered) every eligibility read and every worker recalculation emits one warn line `trust_risk.compliance_requirements` (`reason: NO_ACTIVE_POLICY`) and one `POLICY_UNRESOLVED` evaluation failure count. This is expected noise, not an incident; alert on the reasons `POLICY_UNAVAILABLE` or `VALUES_INVALID` instead.

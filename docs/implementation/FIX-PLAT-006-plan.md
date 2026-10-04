# FIX-PLAT-006 - Implementation Record

**Requirement:** FIX-PLAT-006 - Policy engine foundation
**Wave / Sequence:** 0 - Platform Foundation / 16 of 41
**Branch:** `req/FIX-PLAT-006` (created from `main` commit `f7f656b`, equal to `origin/main`)
**Plan approved:** 2026-10-04, Phase 1 human-reviewed with the binding amendments of section 1.22
**Status:** VERIFIED AND APPROVED; requirement record DONE, merge pending. Implemented and verified
on 2026-10-04 with the requirement status kept READY; Phase 4 human review approved the completion
report on 2026-10-04 and the requirement record was then transitioned to DONE with all six
acceptance-criteria and all five Definition-of-Done boxes ticked (section 2.8), in the ID-first
implementation commit. The pull request and the merge to `main` are pending, and the co-founder
progress report is untouched; it marks the requirement DONE only after merge.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. The Master Requirements Catalog is not modified. Section 1 is the Phase 1
plan; section 2 will hold the Phase 2 implementation record after approval.

## 1. Proposed Plan (Phase 1, 2026-10-04)

### 1.1 Understanding

Give every domain one platform interface for evaluating versioned business policy and producing a
reproducible decision record, so that thresholds the founders have not decided are never written
into code. The sources agree on the mechanism and disagree on where the data lives:

- **One platform interface.** "Policies should be versioned in PostgreSQL and evaluated through
  one platform interface" (Initial Deployment Specification section 39); `PolicyPlatformModule`
  (section 6); `platform/policy/` (Repository & Workspace Specification section 2); "policy engine
  skeleton" (section 72); "Policy engine can evaluate a sample policy" (section 73).
- **Reproducible, versioned decisions.** "Policy decisions MUST be reproducible from the
  policy/version/context that produced them" (Constitution section 12.6); "historical decisions
  retain the exact policy version" (Trust & Risk section 6.1); a decision record retains
  `policy_name, policy_version, subject/context references, decision, reason_codes, evaluated_at`
  (every domain specification, section 14) or `policy_version, inputs, decision, reason_codes,
  evaluated_at` (Initial Deployment Specification section 39).
- **No invented thresholds.** "Policy thresholds MUST NOT be scattered as code constants";
  "Unapproved founder/legal/commercial thresholds MUST remain explicit unresolved decisions or
  governed placeholders" (Constitution section 13.5, 13.6); "Represent unresolved values as
  governed configuration/policy placeholders with explicit decision references" (Operating Manual
  section 6).
- **The data belongs to Trust & Risk.** `PolicyDefinition`, `PolicyVersion`, `PolicyScope`,
  `PolicyCondition` and `PolicyDecision` are authoritative entities of the `risk` schema, with their
  lifecycle (`DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED`), their commands
  (`EvaluatePolicy` among them), queries and events (Trust & Risk specification sections 1, 3, 5,
  7 to 9; Initial Deployment Specification section 10, whose `platform` table list has no policy
  table). "Other domains MUST NOT write `risk` tables directly", a platform package never imports a
  domain, and "policy engine consumes snapshots, not repositories" (Trust & Risk section 11).

So FIX-PLAT-006 delivers the mechanism and no data (decision D-2): a server-only package
`@fixora/platform-policy` with declared policies whose logic is code and whose values are version
data; a pure, deterministic evaluator over a caller-supplied version and context snapshot; governed
placeholders that name an open founder decision and make evaluation fail closed instead of
falling back to a number; a frozen decision record pinned to the exact version with its inputs and
reason codes; a `PolicySource` port that Trust & Risk implements from its `risk` tables in Wave 1;
stable `POLICY_*` errors; and a deterministic in-memory source for tests. No table, migration,
lifecycle, scope-resolution algorithm, administration, event or business policy is introduced.

### 1.2 Sources read

`CLAUDE.md`; Architecture Constitution (sections 2, 3, 10.5, 12, 13, 14, 17, 21, 23, 29, 31 to 34);
Claude Build System Reference (sections 13 to 16, 22); Claude Engineering Operating Manual (sections
4, 6, 8, 12 to 16, 20, 23, 24); Repository & Workspace Specification (sections 2, 6, 11); Initial
Deployment Specification (sections 4, 5.5, 5A, 6, 8 to 11, 30, 38, 39, 50, 51, 61, 67 to 69, 72, 73);
Day-4 Target Architecture (sections 3.3, 3.5, 3.10, 7.7, 15.4, 19.2, 25, 34.2, 36, 37, 69) and its
source-of-truth YAML; Data Architecture (sections 3, 4, 6, 7, 9, 11, 14); API & Contract
Specification (sections 6, 7, 18); Canonical Event Catalog and registry (policy events); Revised
Roadmap (section 4.6, ADR-010, phase C4); the Railway + Cloudflare Deployment Manifest (section 7);
Trust & Risk Domain Specification (all sections) and its manifest; section 14 and the policy
statements of every other domain specification; the management and operations application
specifications; Master Business Plan (preamble, sections 4.3, 4.4, 8.1, 8.13, 9, 13.1, the Founder
Decision Register); Holistic Business Capabilities 43, 44; the requirement and its prompt, the
execution sequence and manifest, the catalog entry; the FIX-DATA-002, FIX-DATA-003, FIX-PLAT-001,
FIX-PLAT-003, FIX-PLAT-005 and FIX-SEC-003 implementation records; the progress report and its
Appendix C; the sources and READMEs of `@fixora/platform-errors`, `@fixora/platform-config`,
`@fixora/platform-database`, `@fixora/platform-audit`, `@fixora/platform-auth`, `platform/README.md`
and the workspace snapshot test. No ADR exists; ADR-010 "Policy engine" is named by the Revised
Roadmap but has never been written.

### 1.3 Baseline verification (2026-10-04)

| Check                                       | Result                                                                                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `git checkout main && git pull --ff-only`   | already up to date                                                                                                                             |
| `git rev-parse HEAD` / `origin/main`        | both `f7f656b183b3eb807c5087f06e2bdad743803867` (merge of pull request #32, the FIX-SEC-003 reconciliation)                                   |
| working tree                                | clean; branch `req/FIX-PLAT-006` created                                                                                                       |
| `node scripts/progress-metrics.mjs`         | catalog 208; DONE 15, IN PROGRESS 0, NOT STARTED 193, BLOCKED 0; last completed FIX-SEC-003; next FIX-PLAT-006                                 |
| `node scripts/progress-metrics.mjs --check` | exit 1 with exactly the two inherited `PROGRESS_REPORT_STALE` findings (report cites `f1827c6`, `main` is `f7f656b`); the known reconciliation loop |

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-PLAT-006.md`)

| Field              | Value                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status             | READY                                                                                                                                                                                                                                                                                                         |
| Wave / sequence    | 0; 16 of 41; P0                                                                                                                                                                                                                                                                                               |
| Owner              | `platform/policy`                                                                                                                                                                                                                                                                                             |
| Dependencies       | FIX-DATA-003, FIX-SEC-003 (requirement, sequence and manifest agree; both DONE)                                                                                                                                                                                                                              |
| Required reading   | Trust & Risk Domain Specification                                                                                                                                                                                                                                                                             |
| Business objective | "Implement version-aware policy evaluation and decision records without hardcoded unresolved thresholds"                                                                                                                                                                                                     |
| Entities           | "No business aggregate is created merely by this foundation. Any platform record introduced is owned by the platform capability named above."                                                                                                                                                                |
| Policy decisions   | "Do not invent policy thresholds. Use version-aware policy/configuration interfaces when relevant."                                                                                                                                                                                                          |
| Data changes       | "Platform tables belong in `platform`; business schemas remain domain-owned."                                                                                                                                                                                                                                 |
| Acceptance         | AC-01 a sample policy decision records version and rationale; AC-02 Constitution satisfied; AC-03 a deliberate violation/failure is caught by automated validation/test; AC-04 applicable root checks green; AC-05 config/contracts/manifests/docs updated, no committed secret; AC-06 completion report |
| Definition of Done | acceptance criteria pass; applicable checks pass; contracts/manifests/environment examples current; security, observability and failure behaviour explicit; no hidden decision                                                                                                                              |
| Out of scope       | Wave 1+ journeys; production Railway; thirteen microservices; unapproved infrastructure; final commercial/risk thresholds                                                                                                                                                                                     |
| Prompt             | adds: "Do not invent commercial, payout, insurance, credential, safety, retention, launch-market or AI thresholds."                                                                                                                                                                                          |

### 1.5 Discrepancy table

| #   | Topic                       | Source A                                                                                                                               | Source B                                                                                                                                                        | Proposed interpretation                                                                                                                                                       | Human approval |
| --- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | Where policy data lives     | `platform/database/README.md`, FIX-DATA-002 and FIX-DATA-003 records: "policy decisions FIX-PLAT-006" as a `platform` table            | Initial Deployment Specification 8 and 10, Trust & Risk 1 and 3, the Trust & Risk manifest, Day-4 source of truth: all policy tables in `risk`, owned by Trust & Risk | the higher authority governs: no `platform` policy table; the platform provides the mechanism and a `PolicySource` port; Trust & Risk persists definitions, versions and decisions in Wave 1 | **yes (D-2)**  |
| 2   | Decision-record fields      | Domain specifications 14: `policy_name, policy_version, subject/context references, decision, reason_codes, evaluated_at`              | Initial Deployment Specification 39: `policy_version, inputs, decision, reason_codes, evaluated_at`; AC-01 "rationale" defined nowhere                           | the union: name, version, subject references, inputs snapshot, outcome, reason codes, evaluation time; "rationale" is the reason codes (P-3)                                  | **yes (D-5)**  |
| 3   | Scope hierarchy             | Trust & Risk 6.2: five levels                                                                                                          | Day-4 25.1: six; Revised Roadmap 4.6: seven; business plan and capabilities: other sets; no tie-breaking rule anywhere                                          | not implemented: the source resolves the effective version; the engine evaluates the version it is given (P-4)                                                               | **yes (D-6)**  |
| 4   | Outcome vocabulary          | Constitution 13: "permitted, required, blocked, or subject to conditions"                                                              | Trust & Risk 17: "Ambiguity routes to human review"; no enum anywhere                                                                                            | a closed set `allow`, `deny`, `review`; conditional outcomes deferred (P-6)                                                                                                    | **yes (D-4)**  |
| 5   | Unresolved thresholds       | Constitution 13.6, Operating Manual 6: placeholders with decision references                                                           | no source states what evaluation returns when it meets one                                                                                                      | a placeholder names its decision (for example `FD-09`); evaluation fails closed with `POLICY_UNRESOLVED`, never a default number (P-7)                                      | **yes (D-3)**  |
| 6   | Catalog metadata            | Catalog: owner `platform`, deps `-`                                                                                                    | Requirement: `platform/policy`, FIX-DATA-003, FIX-SEC-003                                                                                                        | follow the requirement; extend the Appendix C rows (P-1)                                                                                                                       | no (precedent) |
| 7   | Evaluation as a mutation    | Trust & Risk 7: `EvaluatePolicy` is a mutation (it persists a decision)                                                                | Initial Deployment Specification 39: evaluation through "one platform interface"                                                                                 | the platform evaluates and returns the record; persisting it is the Trust & Risk command's (P-12)                                                                             | no             |

### 1.6 Current-state inventory

| Area                          | State                                                                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform/policy/`            | does not exist; `platform/README.md` row "not yet created, FIX-PLAT-006"                                                                                                                  |
| `domains/trust-risk`          | skeleton; manifest transcribes the five policy entities, `EvaluatePolicy`, `GetEffectivePolicy`, `PolicyEffectiveDateActivation`, `POLICY_VERSION_ACTIVATED`/`RETIRED`; no table      |
| `@fixora/platform-errors`     | category `POLICY` exists; no `POLICY_*` code anywhere; reserved for FIX-PLAT-006 by FIX-PLAT-005                                                                                          |
| `@fixora/platform-audit`      | `recordAuditEvent(tx, input)`; twelve columns, no policy/version column (S-3)                                                                                                             |
| Migrations                    | `0001`, `0002`; the scanner accepts tables, functions, triggers and seed `INSERT`s; adding `0003` would change two database tests                                                         |
| Configuration                 | `platform/config` README: "Business policy thresholds and feature flags are not environment configuration"; `platform.configuration_values` has no owner (M10)                           |
| Events                        | `POLICY_VERSION_ACTIVATED`, `POLICY_VERSION_RETIRED` (owner `trust-risk`); no decision event                                                                                              |

### 1.7 Requirement dependency audit

| Kind                 | Value                                                                                                                                                         | Status      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Declared             | FIX-DATA-003, FIX-SEC-003                                                                                                                                     | DONE        |
| Implied, runtime     | `@fixora/platform-errors`, `@fixora/shared-types`                                                                                                             | DONE        |
| Declared but unused under D-2 | FIX-DATA-003 and FIX-SEC-003: no table and no audit write in this requirement; they remain correct as the transaction and audit conventions a Trust & Risk `EvaluatePolicy` command uses to persist and audit decisions (recorded, metadata unchanged) | DONE |
| Downstream           | FIX-RISK-001 to FIX-RISK-005 (Wave 1, the `risk` policy tables and the `PolicySource` implementation); every domain's policy hooks; FIX-MGMT-004/005 (Wave 8 administration) | not started |

### 1.8 Ownership and architecture analysis

| Question                | Answer                                                                                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning package          | new `@fixora/platform-policy` at the approved `platform/policy` (D-1)                                                                                                                                                              |
| Who owns policy data    | Trust & Risk: definitions, versions, scopes, conditions, decisions, lifecycle, effective dating, administration, events                                                                                                            |
| May import it           | domain application layers (declaring their policies, evaluating them), backend handlers, the future Trust & Risk `PolicySource` adapter                                                                                            |
| Must not import it      | browser-bound code (server-only; Constitution 17.3, Initial Deployment Specification 5A)                                                                                                                                           |
| It must not import      | any domain; `@fixora/platform-database` or `@fixora/platform-audit` (no persistence under D-2); any vendor or rule-engine library                                                                                                  |
| Dependency direction    | `platform-policy -> platform-errors -> shared-types`, `-> shared-types`                                                                                                                                                            |
| Code versus data        | a policy's logic is code, declared once by its owner; its values (thresholds, lists, flags) are version data from the source; no value is a code constant                                                                         |
| Speculative abstractions not introduced | a rule language or DSL, a scope-resolution algorithm, a version lifecycle, caching, simulation, rollback, conditional outcomes, a decision identifier, persistence, audit writes, events, a policy registry service, an external engine |

### 1.9 Findings and hand-off audit

Inherited owners are copied verbatim from Appendix C; nothing is reassigned or resolved in Phase 1.

| ID   | Finding                                                                                                                                                                                                                   | Current owner                            | FIX-PLAT-006 responsibility                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| P-1  | Catalog: owner `platform`, deps `-` (extends the catalog rows)                                                                                                                                                            | Requirements governance                  | recorded                                                                                                                        |
| P-2  | `platform/database/README.md` and the FIX-DATA-002/003 records assign a `platform` "policy decisions" table to FIX-PLAT-006, contrary to the `risk` ownership of the specifications                                     | none                                     | D-2; the database README sentence corrected only if D-10 is approved                                                            |
| P-3  | The decision-record fields differ between the domain specifications and the Initial Deployment Specification; AC-01's "rationale" is defined nowhere                                                                    | none                                     | D-5                                                                                                                             |
| P-4  | Five scope-hierarchy variants and no tie-breaking rule across dimensions                                                                                                                                                  | none                                     | not resolved; the source resolves scope                                                                                         |
| P-5  | Version-lifecycle gaps: "rollback" and "simulation" in the management application have no state or command; `APPROVED` has no approve command                                                                          | none                                     | not resolved; no lifecycle here                                                                                                 |
| P-6  | No outcome vocabulary; "subject to conditions" has no defined shape                                                                                                                                                       | none                                     | D-4                                                                                                                             |
| P-7  | No source states how evaluation treats an unresolved placeholder                                                                                                                                                          | none                                     | D-3                                                                                                                             |
| P-8  | The audit table has no policy/version column (extends S-3)                                                                                                                                                                | None recorded by FIX-SEC-003             | unchanged; no audit write here                                                                                                  |
| P-9  | No policy-decision event exists; the two policy events are Trust & Risk's                                                                                                                                                 | none                                     | no event                                                                                                                        |
| P-10 | The catalog names `platform` as the owner of the Wave 8 policy-administration requirements FIX-MGMT-004/005, while the management application names Trust & Risk                                                        | none                                     | recorded                                                                                                                        |
| P-11 | Where governed placeholders that are configuration rather than policy would live: `platform.configuration_values` has no owner (relates M10)                                                                             | Requirements process (M10)               | not used                                                                                                                        |
| P-12 | `EvaluatePolicy` is a Trust & Risk mutation while the Initial Deployment Specification describes one platform interface                                                                                                   | none                                     | the platform evaluates; the command persists                                                                                    |
| P-13 | Separation of duties for policy changes is stated without qualification in the business plan and as optional in the management application (relates Z-7)                                                                | none                                     | not resolved; no administration here                                                                                            |
| P-14 | ADR-010 "Policy engine" is named by the Revised Roadmap but does not exist                                                                                                                                                | none                                     | no ADR needed for D-2 (section 1.20); recorded                                                                                  |

### 1.10 Scope

**In scope**

- `@fixora/platform-policy`: `definePolicy`, the governed placeholder, `PolicyVersion` (version data),
  `PolicySource` port, `evaluatePolicy`, the frozen `PolicyDecisionRecord`, `assertPolicyAllows`,
  `POLICY_*` errors, and a deterministic `createInMemoryPolicySource` on a test-only entry (AC-01).
- Unit and negative tests, including the AC-01 sample policy evaluated under two versions and an
  unresolved placeholder that fails closed (AC-01, AC-03).
- Documentation: the package README, `platform/README.md`, the root README row, the database
  README sentence if D-10 is approved, this record (AC-05, AC-06).
- The workspace snapshot line and the lockfile importer.

**Out of scope**

- Any table, migration or persistence of policies, versions or decisions (Trust & Risk, Wave 1).
- The version lifecycle, effective-date activation, scope resolution, simulation, rollback,
  administration endpoints and screens (Trust & Risk; FIX-MGMT-004/005).
- Any business policy or threshold, including every Founder Decision Register value.
- Policy events and audit writes; caching of decisions; conditional outcomes; an external rule
  engine or DSL; configuration or environment variables.

### 1.11 Design: files

| Path                                                                                                     | Action | Purpose                                                                                                     |
| -------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| `platform/policy/package.json`, `tsconfig*.json`, `eslint.config.js`, `vitest.config.ts`, `README.md`    | create | `@fixora/platform-policy`, Node.js preset; entries `.` and `./testing`; deps `@fixora/platform-errors`, `@fixora/shared-types` |
| `platform/policy/src/definition.ts`                                                                      | create | `definePolicy`, `PolicyDefinition`, reason-code declarations                                                |
| `platform/policy/src/version.ts`                                                                         | create | `PolicyVersion`, `unresolved(decisionRef)` placeholder, `isUnresolved`, version validation                  |
| `platform/policy/src/source.ts`                                                                          | create | `PolicySource` port                                                                                         |
| `platform/policy/src/evaluate.ts`                                                                        | create | `evaluatePolicy`, `PolicyDecisionRecord`, `assertPolicyAllows`                                               |
| `platform/policy/src/errors.ts`                                                                          | create | the `POLICY_*` definitions and `POLICY_ERRORS`                                                              |
| `platform/policy/src/index.ts`, `src/testing.ts`                                                         | create | root entry; test-only `createInMemoryPolicySource`                                                          |
| `platform/policy/src/*.test.ts`                                                                          | create | section 1.15                                                                                                 |
| `scripts/validate-workspace.packages.test.mjs`                                                           | modify | one line, `'platform/policy'`, after `'platform/observability'` (D-9)                                       |
| `pnpm-lock.yaml`                                                                                         | modify | the new importer only                                                                                        |
| `platform/README.md`, `README.md`                                                                        | modify | the `policy/` row and a contract bullet; the layout row                                                      |
| `platform/database/README.md`                                                                            | modify | only if D-10: the hand-off sentence naming a `platform` policy-decisions table                              |
| `docs/requirements/wave-0/FIX-PLAT-006.md`, this record                                                  | modify | lifecycle (D-11); the record                                                                                 |

### 1.12 Design: public API

**`definePolicy({ name, owner, description, parameters, reasons, evaluate })`**

- Declared once by the domain or requirement that owns the policy. `name`: lowercase dotted
  segments (for example `fixture.sample-limit` in tests). `parameters`: the names and kinds of the
  values a version must supply (`number`, `integer`, `boolean`, `string`, `string-list`).
  `reasons`: the closed set of reason codes the policy may return. `evaluate(context, values)`: a
  pure function of the context snapshot and the version's resolved values, returning
  `{ outcome, reasons }`. The logic is code; every threshold is a parameter, never a constant.
- Returns a frozen definition; a mistaken declaration fails at module load with a `TypeError`.

**`PolicyVersion`** (version data, supplied by a source)

- `{ policy: string; version: string; values: Record<string, ParameterValue> }`, where a value is
  either a value of the declared kind or `unresolved('FD-09')`: a governed placeholder naming the
  open founder or legal decision it waits for. Effective dating, scope and lifecycle state are the
  source's concern and are not modelled here (D-6).

**`PolicySource`** (the port)

- `{ name; activeVersion(policy: string, scope: PolicyScopeRef, at: Date): Promise<PolicyVersion | undefined> }`,
  where `PolicyScopeRef` is an opaque, caller-supplied JSON object (market, trade and so on) that
  the source interprets. Trust & Risk implements it from `risk.policy_versions` and
  `risk.policy_scopes` with FIX-RISK-001; no implementation ships here except the in-memory test
  source.

**`evaluatePolicy({ policy, scope, subject, context }, { source, clock? }): Promise<PolicyDecisionRecord>`**

1. argument validation (`TypeError`): a definition from `definePolicy`, JSON context and scope
   within size bounds, subject references `{ type, id }`;
2. `source.activeVersion(...)`: a thrown `AppError` passes through; any other throw or a malformed
   version is `POLICY_SOURCE_UNAVAILABLE`; `undefined` is `POLICY_UNRESOLVED` (no active version);
3. version checking: wrong policy name, a missing or wrongly typed parameter, or an unknown
   parameter is `POLICY_SOURCE_UNAVAILABLE` (a source fault, fail closed);
4. any `unresolved(...)` value among the parameters is `POLICY_UNRESOLVED`, naming the decision
   reference in the internal cause only; never a default;
5. `definition.evaluate(context, values)`: a throw is a programming error and propagates; a
   result that is not a declared outcome with declared reasons is a `TypeError`;
6. returns a frozen `PolicyDecisionRecord`.

**`PolicyDecisionRecord`** (AC-01; D-5)

- `{ policyName, policyVersion, subject, inputs: { scope, context }, outcome, reasonCodes, evaluatedAt }`:
  everything needed to reproduce the decision (Constitution 12.6). Built here, persisted by the
  owning command (Trust & Risk `EvaluatePolicy`), not by this package.

**`assertPolicyAllows(record)`**

- `allow` returns; `deny` throws `POLICY_BLOCKED` (403); `review` throws `POLICY_REVIEW_REQUIRED`.
  Errors carry no details; the reason codes stay on the record for the server side.

### 1.13 Design: errors (D-7)

| Code                        | Category   | Status | Retryable | Meaning                                                                                       |
| --------------------------- | ---------- | ------ | --------- | --------------------------------------------------------------------------------------------- |
| `POLICY_BLOCKED`            | `POLICY`   | 403    | no        | the active policy denies the action (the Day-4 section 15.4 example name)                     |
| `POLICY_REVIEW_REQUIRED`    | `POLICY`   | 403    | no        | the policy routes the action to human review (Trust & Risk 17)                                |
| `POLICY_UNRESOLVED`         | `POLICY`   | 403    | no        | no active version, or a governed placeholder awaits a founder or legal decision; fails closed |
| `POLICY_SOURCE_UNAVAILABLE` | `INTERNAL` | 503    | yes       | the source failed or returned something that is not a valid version (the `AUTH_AUTHORIZER_UNAVAILABLE` and `DATABASE_UNAVAILABLE` precedent) |

### 1.14 Design: observability and security

No log line, metric, event or audit write (D-8). The decision record carries what an audit entry
or a Trust & Risk decision row needs; recording a policy-driven block in audit is the owning
domain's call through `@fixora/platform-audit`. Context snapshots are caller data: the package
bounds their size and documents that they must carry references and facts, never secrets or
unnecessary personal data. Decisions are not cached (Initial Deployment Specification 5A,
Constitution 17.5): every call asks the source.

### 1.15 Test matrix

| Evidence                 | Proves                                                                                                                                                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `definition.test.ts`     | declaration rules; frozen definitions; parameter kinds; closed reason codes                                                                                                                                                                                                     |
| `version.test.ts`        | placeholders and their decision references; version validation against the definition                                                                                                                                                                                           |
| `evaluate.test.ts`       | **AC-01**: a test-only sample policy whose limit is a version parameter evaluated under version `v1` and `v2` yields frozen records pinned to each version with their reason codes and inputs; the same input reproduces the same record; **AC-03 / fail closed**: an unresolved placeholder, no active version, a source throw, a classified source error, a malformed or mismatched version, an undeclared outcome or reason; no caching; no leak of context in errors |
| `errors.test.ts`         | the four definitions; catalog composition with every existing error set without a duplicate                                                                                                                                                                                     |
| `testing.test.ts`        | the in-memory source: deterministic, scope-keyed, unknown policy undefined, unavailable mode                                                                                                                                                                                     |
| `index.test.ts`          | export surface; runtime dependencies; Node.js preset; the test source only on `./testing`                                                                                                                                                                                        |
| `pnpm test:architecture` | the new package passes every rule                                                                                                                                                                                                                                                |
| Integration, contract, E2E | not applicable under D-2: no database, HTTP, event or cross-process boundary                                                                                                                                                                                                  |

AC/DoD mapping: AC-01 `evaluate.test.ts`; AC-02 section 1.20 and the architecture suite; AC-03 the
fail-closed tests and a deliberate fail-open probe in Phase 2; AC-04 the root checks; AC-05 the
READMEs, no configuration or contract affected, no secret; AC-06 section 2. DoD: as the rows above;
integration not applicable and stated as such.

### 1.16 Security, privacy and failure analysis

| Risk                              | Control                                                                                                       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| An invented or defaulted threshold | values come only from the version; a placeholder fails closed; no default parameter exists                 |
| Fail-open on a missing version    | `POLICY_UNRESOLVED`, never `allow`                                                                            |
| Fail-open on a source fault       | `POLICY_SOURCE_UNAVAILABLE`; a classified `AppError` passes through                                           |
| Irreproducible decisions          | the record pins name, version, inputs, outcome, reasons and time                                              |
| Stale decisions                   | no cache; each call asks the source                                                                           |
| Data leakage                      | errors carry no details or context; size-bounded snapshots; documented content rules                         |
| Browser exposure                  | Node.js preset; `ARCH_BROWSER_SERVER_IMPORT`                                                                  |

### 1.17 Change impact

New workspace package (lockfile importer, workspace snapshot line); READMEs. No migration, table,
configuration, environment variable, Turbo change, endpoint, event, CI, Railway or Cloudflare
change. Progress report untouched on the branch.

### 1.18 Expected untouched paths

Every other package's source and tests; `platform/database/migrations` and the database tests;
`platform/audit`; `platform/auth`; `domains/**`; `contracts/**`; `tests/architecture/**`;
`turbo.json`; `pnpm-workspace.yaml`; root `package.json`; every `.env.example`; `docs/progress/**`;
`docs/06-build/**`; `docs/execution/**`; `docs/adr/**`.

### 1.19 Open decisions requiring human approval

| #    | Decision                                                                                                                                                                                                                                                                                         | Recommendation                                                                                                                                                                                                                                  |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1  | New server-only package `@fixora/platform-policy` at the approved `platform/policy`                                                                                                                                                                                                             | approve                                                                                                                                                                                                                                         |
| D-2  | **Where policy data lives.** (a) mechanism and `PolicySource` port only; Trust & Risk persists definitions, versions and decisions in `risk` with FIX-RISK-001; no table here; (b) add a `platform.policy_decisions` table by migration `0003`, which contradicts the `risk` ownership of the specifications and needs an ADR; (c) write `risk` tables from the platform, which violates domain ownership | (a): it follows the higher authorities, needs no ADR and leaves the Wave 1 domain work unblocked; (b) only with an ADR; (c) not acceptable                                                                                                     |
| D-3  | An unresolved threshold is a governed placeholder `unresolved('<decision reference>')`; evaluation that meets one fails closed with `POLICY_UNRESOLVED`; there is no default value anywhere                                                                                                      | approve                                                                                                                                                                                                                                         |
| D-4  | Closed outcome set `allow`, `deny`, `review`; "subject to conditions" deferred to the first policy that needs it                                                                                                                                                                                | approve                                                                                                                                                                                                                                         |
| D-5  | Decision record: `policyName`, `policyVersion`, `subject`, `inputs` (`scope`, `context`), `outcome`, `reasonCodes`, `evaluatedAt`; AC-01's "rationale" is the declared reason codes; no decision identifier                                                                                   | approve: the union of the two specification lists                                                                                                                                                                                              |
| D-6  | No scope-resolution algorithm, effective dating or lifecycle: the source returns the active version for an opaque scope and a time                                                                                                                                                              | approve: the hierarchy variants and tie-breaking are unresolved (P-4) and belong to Trust & Risk                                                                                                                                              |
| D-7  | Four errors: `POLICY_BLOCKED`, `POLICY_REVIEW_REQUIRED`, `POLICY_UNRESOLVED` (`POLICY`, 403, not retryable) and `POLICY_SOURCE_UNAVAILABLE` (`INTERNAL`, 503, retryable); a classified source error passes through                                                                              | approve; the 403 for review and unresolved follows "policy denied" of API & Contract Specification 7                                                                                                                                         |
| D-8  | No logging, metrics, caching, events or audit writes in the package                                                                                                                                                                                                                              | approve (FIX-PLAT-005 precedent)                                                                                                                                                                                                                |
| D-9  | Add `'platform/policy'` to `scripts/validate-workspace.packages.test.mjs`                                                                                                                                                                                                                         | approve (precedent)                                                                                                                                                                                                                             |
| D-10 | Correct the one sentence of `platform/database/README.md` that lists "policy decisions FIX-PLAT-006" among the `platform` tables, to say policy tables are Trust & Risk's (`risk`); alternative: leave it and record P-2 only                                                                    | correct it: the sentence becomes factually wrong once D-2 (a) is approved; implementation records are not touched                                                                                                                            |
| D-11 | Lifecycle: READY through Phases 1 to 3; DONE and the boxes only after Phase 4 approval, in the ID-first commit `FIX-PLAT-006 implement policy engine foundation`; progress report untouched                                                                                                     | approve (precedent)                                                                                                                                                                                                                             |
| D-12 | No ADR under D-2 (a); D-2 (b) would need one                                                                                                                                                                                                                                                      | approve                                                                                                                                                                                                                                         |

### 1.20 Architecture gate (prompt Phase 1 items)

| Item                    | Answer                                                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files/packages          | section 1.11                                                                                                                                                                 |
| Owner/boundary          | `platform/policy` for the mechanism; Trust & Risk for every piece of policy data                                                                                            |
| Data/migrations         | none under D-2 (a)                                                                                                                                                           |
| HTTP/OpenAPI            | none                                                                                                                                                                         |
| Events/jobs             | none                                                                                                                                                                         |
| Auth/authz/policy       | policy only, after authorisation; no threshold; unresolved values fail closed                                                                                               |
| Idempotency/concurrency | evaluation is pure given its inputs; nothing is written; stale-update protection belongs to the persisting command (Constitution 10.5)                                     |
| Audit/observability     | no write here; the record carries what audit needs                                                                                                                           |
| Failure behaviour       | fail closed: missing version and placeholders are `POLICY_UNRESOLVED`, source faults `POLICY_SOURCE_UNAVAILABLE`; deny and review throw only through `assertPolicyAllows`   |
| Tests                   | section 1.15                                                                                                                                                                 |
| Environment/deployment  | none                                                                                                                                                                         |
| ADR/open decisions      | no ADR under D-2 (a); D-1 to D-12                                                                                                                                            |
| Constitution check      | 3 and 30 (no domain data or import), 12.6 (reproducible records), 13 (policy distinct from configuration and flags; no constants; placeholders), 23 (fail closed), 33 (no invented thresholds) |

### 1.21 Phase 1 validation (2026-10-04)

Only this record was created. `git status --short` shows it as the single untracked file;
`git diff --check` is empty; `pnpm format:check` passes; `pnpm secrets:scan` passes over 739
indexed files and the scanner's `scanContent` over this untracked record finds nothing (SEC-15);
`node scripts/progress-metrics.mjs` reports DONE 15, IN PROGRESS 0, NOT STARTED 193, BLOCKED 0,
next FIX-PLAT-006; `--check` reports exactly the two inherited `PROGRESS_REPORT_STALE` findings.
The requirement record stays READY. Nothing is staged, committed or pushed; no pull request.

### 1.22 Approved amendments (review of 2026-10-04)

| #     | Amendment                                                                                                                                                                                                                                                 |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AM-1  | D-2 option (a): `@fixora/platform-policy` provides the evaluation mechanism and the `PolicySource` port; Trust & Risk owns the policy data in `risk` and implements the source in Wave 1 (FIX-RISK-001); no `platform.policy_decisions`, no `0003` migration, no platform write to `risk`, no ADR; FIX-DATA-003 and FIX-SEC-003 remain dependency conventions, not exercised here |
| AM-2  | D-3 to D-12 approved as proposed; D-10 corrects only the one inaccurate `platform/database/README.md` sentence; historical implementation records are not rewritten                                                                                    |
| AM-3  | `evaluatePolicy` stays pure and deterministic: it evaluates the version the `PolicySource` supplies and never reads repositories or persistence itself                                                                                                  |
| AM-4  | Thresholds remain version parameters; no fallback or default value exists for an unresolved decision; `unresolved('FD-09')` fails closed as `POLICY_UNRESOLVED` and is never converted to a deny with an invented threshold                           |
| AM-5  | The decision record is sufficient to reproduce the decision: policy, version, subject, inputs, outcome, reason codes and evaluation time                                                                                                                 |
| AM-6  | `assertPolicyAllows` rejects both `deny` and `review`                                                                                                                                                                                                    |
| AM-7  | An `AppError` thrown by the source passes through unchanged; malformed or unexpected source behaviour fails closed as specified                                                                                                                         |
| AM-8  | Scope resolution, lifecycle, effective dating, caching, logging, events and audit writes stay out; the package is server-only; the deterministic in-memory source is exposed only through `./testing`                                                 |
| AM-9  | The Phase 2 fail-open probe is retained in the record and shows that unresolved or malformed policy state cannot become an `allow`                                                                                                                      |
| AM-10 | P-3, P-4, P-5, P-11, P-13 and P-14 are not resolved by invented governance semantics; P-1 to P-14 stay recorded with inherited owners unchanged and no new owner; requirement READY; progress report untouched; no commit; stop after Phase 2           |

## 2. Phase 2 Implementation Record (2026-10-04)

Implemented on `req/FIX-PLAT-006` from `main` `f7f656b` under section 1.22. Verification ran on
Windows with LF checkouts, pnpm 12.6.0 and Node v24.21.0.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/policy/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | `@fixora/platform-policy`: Node.js preset; entries `.` and `./testing`; runtime deps `@fixora/platform-errors`, `@fixora/shared-types` only |
| `src/definition.ts` | `definePolicy`, `isPolicyDefinition`, `POLICY_OUTCOMES` (`allow`, `deny`, `review`), `PARAMETER_KINDS`, the definition and evaluation types |
| `src/version.ts` | `unresolved`, `isUnresolved`, `PolicyVersion`, internal `readVersion` |
| `src/source.ts` | the `PolicySource` port and `PolicyScope` |
| `src/json.ts` | internal frozen JSON copy and size bound `MAX_POLICY_SNAPSHOT_BYTES` |
| `src/evaluate.ts` | `evaluatePolicy`, `PolicyDecisionRecord`, `isPolicyDecisionRecord`, `assertPolicyAllows` |
| `src/errors.ts` | `POLICY_BLOCKED`, `POLICY_REVIEW_REQUIRED`, `POLICY_UNRESOLVED`, `POLICY_SOURCE_UNAVAILABLE`, `POLICY_ERRORS` |
| `src/index.ts`, `src/testing.ts` | root entry (16 runtime exports); test-only `createInMemoryPolicySource` |
| `src/*.test.ts` (six files) | 41 tests (section 2.4) |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/database/README.md` | D-10: the one sentence listing "policy decisions FIX-PLAT-006" among the `platform` tables now says policy tables are Trust & Risk's in `risk` (FIX-RISK-001) and FIX-PLAT-006 provides the mechanism only; the neighbouring FIX-DATA-003 bullet, which records that requirement's own hand-off, is left as written (AM-2) |
| `scripts/validate-workspace.packages.test.mjs` | one line, `'platform/policy'`, after `'platform/observability'` (D-9) |
| `pnpm-lock.yaml` | the `platform/policy` importer only (+31 lines) |
| `platform/README.md` | the `policy/` row and a "Policy through `@fixora/platform-policy`" contract bullet |
| `README.md` | the `platform/` layout row adds FIX-PLAT-006 |

Untouched: migrations (still `0001`, `0002`) and every database test; `platform/audit`,
`platform/auth`; `domains/**`; the architecture suite; `turbo.json`; every environment template;
the requirement record (READY); historical implementation records; the progress report and
tooling.

### 2.3 Design as built

As section 1.12 with the amendments of section 1.22. `evaluatePolicy` validates its arguments,
copies scope and context into deeply frozen, size-bounded JSON, asks the source once at the
evaluation time, reads the version strictly against the declaration (exactly the declared
parameters, each of its kind, or a placeholder), fails closed on any placeholder or missing
version, runs the policy logic on frozen copies, checks the result against the declared outcomes
and reason codes, and returns a deeply frozen record. Generic typing keeps a policy's specific
parameter types at the call site.

### 2.4 Tests and the fail-open probe

`@fixora/platform-policy`: 6 files, 41 tests, all passing: `evaluate.test.ts` 19 (AC-01: the
sample policy under `v1` and `v2` pins each version and its reason codes; reproducibility; copies;
evaluation time; fail closed on a placeholder, a stored placeholder, no version, another scope, a
source `AppError` passed through, three non-application throws, thirteen malformed or mismatched
versions, undeclared outcomes or reasons, a throwing policy; frozen inputs; argument validation
before any lookup; no caching; `assertPolicyAllows` for allow, deny and review and refusal of a
forged record), `definition.test.ts` 4, `version.test.ts` 6, `errors.test.ts` 3,
`testing.test.ts` 4, `index.test.ts` 5. No integration, contract or E2E test applies.

Fail-open probe (AM-9), each edit restored and proven byte-identical by SHA-256: making a
placeholder resolve to a default value of 0 failed 3 tests; making a malformed source answer an
`allow` failed 1 test. Neither unresolved nor malformed policy state can become an `allow` without
a test failing.

### 2.5 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm install` | lockfile gains the `platform/policy` importer only |
| `pnpm lint` | passed: validator 34 rules / 40 packages / 0 findings; `secrets:scan` OK (739 indexed files); 47 tasks |
| untracked/modified secret check | `scanContent` over the 26 untracked or modified files: 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 45 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 778 package tests, 777 passing; `@fixora/platform-policy` 41 of 41; the one failure is the pre-existing Windows-only `resolve.test.ts` |
| `pnpm test:architecture` | passed, 13 of 13 |
| `pnpm exec turbo run build --force` | passed, 38 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: 2 migrations, unchanged |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` / `--check` | DONE 15, next FIX-PLAT-006; exactly the two inherited `PROGRESS_REPORT_STALE` findings |

### 2.6 Lifecycle and git state

Requirement record READY; 0 of 11 boxes ticked. Branch `req/FIX-PLAT-006` at `f7f656b`, no commit.
Modified: five tracked files (54 insertions, 12 deletions). Untracked: `platform/policy/` (20
files) and this record. Nothing staged, committed or pushed; no pull request. Stopped before
Phase 3.

### 2.7 Phase 3 verification (2026-10-04)

Phase 2 was approved without changes. Under D-2 (a) there is no database, HTTP or event
boundary, so no integration environment was used. The checks below were run afresh rather than
copied from Phase 2.

**Recorded inconsistency (P-15).** The FIX-DATA-003 bullet of `platform/database/README.md` still
lists "policy tables ... FIX-PLAT-006's", a historical statement of that requirement's hand-off; as
the review directed, it is left unchanged and recorded here as an existing inconsistency with the
corrected `platform` table sentence below it. No owner recorded.

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed |
| `pnpm lint` | passed: validator 34 rules / 40 packages / 0 findings; `secrets:scan` OK (739 indexed files); 47 tasks |
| untracked/modified secret check | `scanContent` over the 26 untracked or modified files: 0 findings |
| `pnpm format:check` | passed |
| `pnpm exec turbo run typecheck --force` | passed, 45 tasks |
| `pnpm workspace:test` | passed, 255 of 255 |
| `pnpm exec turbo run test --force --continue` | 778 package tests, 777 passing; `@fixora/platform-policy` 41 of 41; the one failure is the pre-existing Windows-only `resolve.test.ts` |
| `pnpm test:architecture` | passed, 13 of 13 |
| `pnpm exec turbo run build --force` | passed, 38 tasks |
| `pnpm bundles:check` | passed: 5 web clients, 45 files |
| `pnpm db:validate` | passed: 2 migrations, unchanged |
| `pnpm test:integration` (root, no `DATABASE_URL`) | `@fixora/platform-policy` defines no integration task; the audit and database suites fail closed by design, as before |
| `pnpm test:contract`, `pnpm test:e2e` | no package defines either task |
| `pnpm contracts:validate`, `pnpm events:validate` | do not exist yet (`Command not found`) |
| boundary search of `platform/policy/src` (non-test) | no import of `pg`, `@fixora/platform-database`, `-audit`, `-config`, `-observability` or any domain; no `process.env`, `console`, timer or randomness |
| `git diff --check` | clean |
| `node scripts/progress-metrics.mjs` / `--check` | DONE 15, next FIX-PLAT-006; exactly the two inherited `PROGRESS_REPORT_STALE` findings |

**AC-01 evidence (version pinning and reproducibility).** The verbose run of `evaluate.test.ts`
passes 19 of 19, including: the record pins the policy, exact version, subject, inputs, outcome,
reason codes and time; the same input under `v1` and `v2` yields records pinned to each version
with the threshold living in the version; the same version, inputs and clock reproduce an equal
record; the record is a copy; the version is asked for at the evaluation time.

**AC-03 evidence (fail closed).** In the same run: a placeholder and a stored placeholder are
`POLICY_UNRESOLVED`; no version and another scope are `POLICY_UNRESOLVED`; a source `AppError`
passes through; other throws and thirteen malformed or mismatched versions are
`POLICY_SOURCE_UNAVAILABLE`; undeclared outcomes or reasons are a `TypeError`; frozen inputs; no
caching; `assertPolicyAllows` refuses `deny` and `review` and a forged record. The two fail-open
probes were re-run afresh: a placeholder resolving to a default `0` failed 3 tests; a malformed
source answer becoming `allow` failed 1 test; both files were restored and proven byte-identical by
SHA-256, after which 41 of 41 passed.

**Consumer check.** A scratch script outside the repository imported the built
`platform/policy/dist` as a consumer would and passed 12 of 12 checks: version pinning under `v1`
(deny) and `v2` (allow), reproduction from the record, frozen and recognised records, the clock
time, placeholder and missing version as `POLICY_UNRESOLVED`, a malformed version and a source
throw as `POLICY_SOURCE_UNAVAILABLE`, `assertPolicyAllows` returning an allow and refusing a deny
with `POLICY_BLOCKED`, and the test source absent from the root entry.

Acceptance-criteria evidence: AC-01 as above; AC-02 the architecture suite and the gate of section
1.20, the boundary search; AC-03 as above; AC-04 the checks above with the pre-existing Windows
failure stated; AC-05 the READMEs, no configuration, contract, manifest or secret affected; AC-06
this record. Final scope unchanged: five tracked files modified (54 insertions, 12 deletions),
`platform/policy/` (20 files) and this record. Requirement READY, 0 of 11 boxes. Nothing staged,
committed or pushed; no pull request.

### 2.8 Phase 4 approval and lifecycle finalization (2026-10-04)

- Phase 4 human review approved the implementation on 2026-10-04: AC-01 to AC-06 and the
  Definition of Done satisfied under D-2 option (a), with no integration environment required; the
  pre-existing Windows-only `resolve.test.ts` failure and the inherited progress-check findings
  preserved as documented.
- Lifecycle finalization changed exactly two files: `docs/requirements/wave-0/FIX-PLAT-006.md`
  (status DONE, without trailing whitespace; 6 of 6 acceptance-criteria and 5 of 5
  Definition-of-Done boxes ticked) and this record. No implementation, test, package API,
  dependency, tooling or other documentation file changed.
- Findings P-1 to P-15 stand as recorded; none was reassigned or resolved, and no owner was
  invented. The policy data, its lifecycle, scope resolution and persistence remain Trust & Risk's
  (FIX-RISK-001).
- Commit: `FIX-PLAT-006 implement policy engine foundation`, ID-first per Operating Manual section
  15. The progress report and progress tooling are untouched; the report is reconciled after merge
  (Operating Manual section 24).

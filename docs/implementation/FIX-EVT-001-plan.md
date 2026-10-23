# FIX-EVT-001 - Implementation Record

**Requirement:** FIX-EVT-001 - Canonical event registry and schema validation
**Wave / Sequence:** 0 - Platform Foundation / 19 of 41
**Branch:** `req/FIX-EVT-001` (worktree; refreshed by the controller to `a3676cf`, "Merge pull request
#55 from PlaidwareSolutions/docs/reconcile-after-automation-risk-policy"; the controller records the
full trusted-main SHA)
**Status:** PHASE 1 PLAN, REVISION 4. The binding founder decisions **D3** (2026-10-22) and **D4**
(2026-10-23) are applied throughout (section 1.0.1). The naming, envelope and registration
questions are closed by D3; the dependency question (former OD-1) is closed by D4, which authorizes
Ajv **8.20.0**, pinned exactly, for `@fixora/platform-events` only. No founder decision remains
open. D4 separately authorizes Phase 2 for the HIGH RISK categories of section 1.0.4, within the
reviewed revision 3 scope, once the controller completes its review and approval checks. The
requirement record stays READY; nothing is implemented yet, no test is added or changed, and the
co-founder progress report is untouched.

This record exists because the Repository & Workspace Specification section 11 places
implementation plans at `docs/implementation/<requirement-id>-plan.md`. It does not override
architecture authority. Section 1 is the Phase 1 plan; section 2 will hold the Phase 2
implementation record and section 3 the Phase 3 verification and completion report, after
approval.

## Revision history

| Revision | Date | Change |
| --- | --- | --- |
| 1 | 2026-10-21 | Initial Phase 1 plan |
| 2 | 2026-10-21 | Independent review (Codex) recommended **blocked** (naming, envelope, staged registration / AC-01). No founder decision was supplied; every engineer-chosen interpretation was withdrawn and recorded as an open founder decision |
| 3 | 2026-10-23 | Independent review of revision 2 (Codex) recommended **blocked** (three major findings needing founder decisions, one minor). Founder decision D3 (2026-10-22) answers all of them. Revision 3 applies D3 concretely: owner-derived names from the existing registry, flat-actor envelope v1 with UUID correlation/causation and UUID-or-null `market_id`, a two-level registry (161-identity documentation catalog plus a schema-backed contracts registry), one genuine registered business event (`CONSENT_GRANTED`) with real-tree positive and negative CI evidence, and the authorized specification reconciliation. Every alternative D3 rules out is deleted. Governing documents were re-read at `a3676cf` (new: Automation Risk Policy); the `yaml` and `ajv-formats` dependencies are dropped, `ajv` is isolated as OD-1 |
| 4 | 2026-10-23 | Independent review of revision 3 (Codex, blob `0ec2c232dc31501300c0708e3c8b9d7a063fd03c`) recommended **blocked** on one major finding: the Ajv dependency needed founder authorization (OD-1). Founder decision D4 (2026-10-23) approves Ajv 8.20.0 for `@fixora/platform-events` only and separately authorizes Phase 2. Revision 4 applies D4 only: OD-1 closed; exact pin `8.20.0`; the in-repository subset-evaluator alternative deleted; evaluator configuration and security safeguards made concrete (section 1.13.5); dependency licensing, compatibility, security-review and actual-test-result evidence added to Phase 2/3 (sections 1.13.5, 1.18, 1.19); Phase 2 authorization recorded (section 1.0.4). **No design, scope, file-set or acceptance change** relative to revision 3 apart from these D4 applications |

## 1. Proposed Plan (Phase 1, 2026-10-23, revision 4)

### 1.0 Founder decisions applied, review disposition, open items and authorization

#### 1.0.1 Founder decisions applied

D3 and D4 are the founder's final answers. D3 replaces the earlier, truncated D1 and D2 decisions;
D1 and D2 are not applied separately. D3 and D4 rank first in the `CLAUDE.md` authority order. The
tables map each part of each decision to the exact plan change.

| Decision part | Decision (summary of the founder's text) | Plan change |
| --- | --- | --- |
| D3 / D-3 event naming | The existing `canonical-event-registry.yaml` identifiers are authoritative; keep owner-derived names such as `fixora.service_execution.work_completed`; enumerate the domain segments; reconcile contradictory examples, registry rules and tests; never silently rename a public contract | Section 1.12.1: the naming rule `fixora.<segment>.<fact>` with `<segment>` = owning domain slug with `-` replaced by `_` and `<fact>` = the constant in lower case; the 13 segments are enumerated; all 161 existing identifiers were checked against the rule in this revision and satisfy it, so nothing is renamed. Section 1.16: the Catalog section 3 and 4 examples, Initial Deployment Specification section 14 example, Revised Roadmap section 4.3 examples and the `platform/observability` test literal are reconciled. Section 1.18: positive and negative naming tests. The short-domain-name option and the "founder-approved short-name table" are deleted |
| D3 / D-4 and D-5 envelope | Flat `actor_type` / `actor_id` (Day-4 13.1 names); one canonical wire format; `market_id` a UUID for market-scoped events and `null` only without market context; correlation and causation identifiers, when supplied, are UUIDs; specify presence, nullability, propagation ownership and alignment with the observability code; reconcile specifications, public types, schemas and positive/negative tests | Section 1.13: the concrete envelope v1 schema (closed top level, so the nested `actor` form is rejected), the presence/nullability table, the correlation propagation ownership and hand-offs H-1 to H-4, and the alignment with `platform/observability` (no change to that package). `@fixora/event-types` mirrors the schema. Section 1.16 reconciles Catalog section 3 and Initial Deployment Specification section 14. Section 1.18 lists the positive and negative envelope tests. The nested-actor and non-null-`market_id` options and the "wider correlation grammar" option are deleted |
| D3 / D-2, D-2b, D-6, D-9 registration | Two-level registry: the documentation catalog keeps all 161 identities; the schema-backed contracts registry holds only genuinely registered events with complete metadata, source-supported payload schema, canonical examples and tests; catalog entries without a schema are PENDING; at least one genuine source-supported business payload schema with real-tree positive and negative CI validation; no invented schemas for all 161, no fixture-only claim; validate every catalog identity and enforce that registered identities are a valid subset; do not require all 161 in the contracts registry | Section 1.12: the two levels, their rules and the derived REGISTERED / PENDING status; the bidirectional 161-identity equality of revision 2 is replaced by catalog validation plus a subset check. Section 1.14: `CONSENT_GRANTED` v1 is the one registered event, with its source trace. Section 1.18: the real-tree contract test and the AC-01 mapping are concrete. D-9 is resolved: the workspace validator keeps reading the documentation catalog and is not repointed; the 13 manifest comments stay as they are. Staging options (a) to (d) of revision 2 are deleted |
| D3 / acceptance interpretation | Narrowly scoped updates to the canonical catalog and to the FIX-EVT-001 acceptance interpretation are authorized to document the staging model; a material contradiction with the intended acceptance criteria is presented to the founder rather than claimed as compliance | Section 1.16 item R-3: one paragraph in Catalog section 24. Section 1.18: the AC-01 interpretation, recorded in this record; the requirement file text is not edited. The conflict analysis found no material contradiction (section 1.18, "AC-01 interpretation") |
| D3 / implementation | Use existing package ownership boundaries, libraries, error conventions and CI mechanisms; identify any new dependency or incompatible API for separate authorization | Section 1.8 and 1.15: package placement, `defineError` error convention, the existing PR workflow steps (`pnpm test:contract`, `pnpm test:architecture`) as the CI mechanism, no `.github` change. The `yaml` dependency is replaced by a port of the existing YAML subset reader; `ajv-formats` is replaced by two formats registered in code; `ajv` remained necessary, was identified for separate authorization as OD-1 and is authorized by D4 (rows below). No incompatible API change: every public API touched is new or currently empty |
| D3 / FD-14 | Retention may remain a governed placeholder | `retention_class: 'unresolved:FD-14'` in every registered entry, enforced by the registry schema; FD-14 stays OPEN |
| D3 / governance | No unapproved material architecture change; Phase 2 approval follows the current governance policy | Section 1.0.4 (HIGH RISK categories, now authorized by D4 / Phase 2); section 1.17 (ADR assessment) |
| D4 / OD-1 Ajv dependency | APPROVED: Ajv **8.20.0** as the JSON Schema evaluator for `@fixora/platform-events` only; pinned exactly; the schema draft of the reviewed plan; strict validation and appropriate security safeguards; no dynamic loading or compiling of untrusted remote schemas; record licensing, compatibility, security review and actual validation test results | Section 1.11: `pnpm-workspace.yaml` catalog entry `ajv: 8.20.0` (exact, no range) and `@fixora/platform-events` as its only direct user. Section 1.13.5: JSON Schema 2020-12 through `ajv/dist/2020`, `strict: true`, the full option set and safeguards, schemas compiled only from reviewed repository files at load, no `loadSchema`, no remote `$ref`, no `$data`. Sections 1.13.5, 1.18 and 1.19: the dependency evidence (license of `ajv` and every transitive package, Node.js/TypeScript/ESM compatibility, advisory and install-script review, actual test results) recorded in sections 2 and 3. Section 1.21: OD-1 moved to resolved decisions; the in-repository subset-evaluator alternative is deleted |
| D4 / Phase 2 implementation | SEPARATELY APPROVED: implement FIX-EVT-001 under reviewed plan revision 3 (blob `0ec2c232dc31501300c0708e3c8b9d7a063fd03c`) incorporating D3 and the Ajv authorization, after the controller's review and approval checks; routine implementation details and ordinary corrections need no further founder authorization; any new material architecture change, additional dependency, change of requirement intent or new high-risk decision is escalated; implementation only, no production deployment, no bypass of quality gates | Section 1.0.4: Phase 2 authorized for the four named HIGH RISK categories; independent Codex implementation review, verification, AC checks and risk-based approvals continue; merge follows the Automation Risk Policy. Revision 4 changes nothing in the revision 3 design, scope or file set beyond applying D4 (revision history), so the authorized scope is unchanged. Section 1.21: escalation triggers listed. No deployment step anywhere in the plan |

Where D3 overrides a higher-ranked source than the Catalog, the source is named here and reconciled
in section 1.16; D3 is applied everywhere else.

| Topic | Source D3 overrides or aligns | Effect |
| --- | --- | --- |
| `event_type` values | Initial Deployment Specification section 14 (rank 5) example `fixora.service.work_completed`; Catalog sections 3 and 4 (rank 8) short-segment examples | D3 (rank 1) prevails; examples reconciled (R-1, R-2, R-4). Day-4 (rank 3) fixes no `event_type` value, so there is no conflict with it |
| Actor fields | Initial Deployment Specification section 14 (rank 5) and Catalog section 3 (rank 8) nested `actor` | D3 adopts Day-4 13.1 (rank 3), the highest-ranked source; the lower sources are reconciled (R-1, R-4) |
| `market_id` nullability | Initial Deployment Specification section 14 (rank 5) `"uuid"` | D3 (rank 1) prevails; reconciled to `"uuid|null"` (R-4). Catalog section 3 already agrees |
| Correlation / causation | none: Initial Deployment Specification 14 and Catalog 3 already specify UUIDs | The FIX-PLAT-002 code accepts wider identifiers but has no authority over the event standard; alignment is by hand-off (section 1.13.3) |
| Registry content | Catalog section 24 (rank 8) "each registry entry includes ..." | Every contracts-registry entry includes all eight fields; the documentation catalog is documented as a separate level in Catalog section 24 (R-3), as D3 authorizes |

#### 1.0.2 Review disposition

Codex review of revision 3 (blob `0ec2c232dc31501300c0708e3c8b9d7a063fd03c`):

| Finding | Severity | Disposition in revision 4 |
| --- | --- | --- |
| The JSON Schema evaluator introduces Ajv as a new direct third-party dependency; D3 reserves new dependencies for separate authorization, not supplied | major | Resolved by D4 / OD-1. Ajv 8.20.0 is authorized for `@fixora/platform-events` only and pinned exactly (section 1.11); the evaluator configuration and safeguards are concrete (section 1.13.5); the dependency review and actual validation results are required Phase 2/3 evidence (sections 1.13.5, 1.18, 1.19) |
| Founder decision noted by reviewer: OD-1 (authorize Ajv 8 or select an alternative) | decision | Answered by D4: Ajv 8.20.0 approved; the alternative is deleted |
| Founder decision noted by reviewer: separately authorize Phase 2 after OD-1 | decision | Answered by D4: Phase 2 separately approved (section 1.0.4) |
| Reviewer confirmations (D3 applied concretely, ownership and dependencies respected, every AC mapped to evidence, 161 identities satisfy the naming rule and match the Catalog table) | note | Unchanged; revision 4 does not alter those parts |

Codex review of revision 2 (disposed in revision 3, kept for traceability):

| Finding | Severity | Disposition in revision 3 |
| --- | --- | --- |
| Canonical event names unset; prose short segments vs owner-derived registry segments | major | Resolved by D3 / D-3. Section 1.12.1 fixes the rule and enumerates the 13 segments; section 1.16 reconciles every contradicting example found by a repository search (two architecture documents, the Catalog, one test literal); section 1.18 adds naming tests that reject the prose short names |
| Envelope wire contract unresolved (flat vs nested actor, `market_id`, metadata, correlation format and propagation) | major | Resolved by D3 / D-4, D-5. Section 1.13 gives the concrete schema, the presence/nullability table, UUID rules preserved as documented, the propagation owners and hand-offs, and concrete positive/negative tests; no conditional case remains |
| AC-01 conditional; no real registered payload schema and canonical example | major | Resolved by D3 / registration. `CONSENT_GRANTED` v1 (section 1.14) is registered with all Catalog 24 metadata and canonical examples; the real-tree contract test validates them and real-tree-derived negatives in the existing CI workflow (section 1.18); PENDING identities are explicitly not validated as business contracts |
| Two-registry option inconsistent with bidirectional 161-identity equality, the 161-identity contract test and the unconditional validator repoint | minor | Resolved. Identity equality is replaced by catalog validation plus the subset check (EVT_REGISTRY_NOT_IN_CATALOG); the contract test expects 161 catalog identities and asserts the contracts registry is a subset, not 161 entries; the workspace validator is not repointed and keeps validating manifests against the documentation catalog |
| Founder decisions noted by the reviewer (D-3; D-4/D-5; D-2/D-2b/D-6; architecture-document changes or ADR and the package, library, error and CI design) | decision | Answered by D3 and applied (section 1.0.1). The item D3 sent to separate authorization (the new dependency, OD-1) is answered by D4 |
| FD-14 is a valid governed placeholder | note | Unchanged |

#### 1.0.3 Open items

No open founder decision remains (OD-1 is resolved by D4).

| ID | Item | Blocks |
| --- | --- | --- |
| O-1 to O-6 | Non-blocking open items recorded for their owners (section 1.21): actor-type vocabulary, system actor identity, per-event market scope enforcement, consent vocabularies, FD-14, FD-01 | nothing in FIX-EVT-001 |

#### 1.0.4 Risk classification and Phase 2 authorization

Under the Automation Risk Policy (section 4) this work is HIGH RISK in four named categories:
(1) a new architecture contract (envelope v1, the contracts registry, the `CONSENT_GRANTED` v1
payload contract); (2) edits to architecture documents (Catalog, Initial Deployment Specification,
Revised Roadmap), whose content D3 authorizes; (3) a new third-party dependency (Ajv 8.20.0);
(4) a new architecture suite rule (`ARCH_EVENT_CONTRACTS_INVALID`), which is a new check and not a
classification or exception, recorded here so the reviewer can confirm the category.

**Authorization.** D4 approves the dependency (category 3) and separately approves Phase 2
implementation of FIX-EVT-001 within the reviewed plan scope incorporating D3, which covers
categories 1, 2 and 4 as named in that plan. Per Automation Risk Policy section 4, this approval
covers only these categories for FIX-EVT-001. Phase 2 starts after the controller completes its
required review and approval checks on this revision. The approval does not extend to:

- an additional dependency, including any transitive package beyond what `ajv@8.20.0` itself
  resolves to in the lockfile, or a different Ajv version;
- a new material architecture change, a change to requirement intent or any other new HIGH RISK
  category; any of these found during Phase 2 stops the affected step and is escalated to the
  founder;
- deployment, or bypassing any quality gate.

Independent Codex implementation review, Phase 3 verification, acceptance-criteria checks and the
risk-based approvals continue. Because the work is HIGH RISK, approval to mark DONE and to merge
follows the Automation Risk Policy for HIGH RISK work (founder), not the LOW RISK automatic path;
D4 authorizes implementation only. Nothing in this plan is LOW RISK automatic work.

### 1.1 Understanding

Give Fixora one machine-readable registry of canonical events, one versioned envelope schema every
event satisfies, and tooling that proves in CI and in producer tests that an event is registered,
carries a supported version and conforms to its schemas. Per D3 the registry has two levels:

- the **documentation catalog** `docs/05-platform/canonical-event-registry.yaml` keeps all 161
  canonical identities (constant, `event_type`, owner, version); an identity without a payload
  contract is **PENDING**: cataloged, owned, not validated, not publishable;
- the **contracts registry** `contracts/events/registry.yaml` (Catalog section 24) lists only
  **REGISTERED** events, each with every Catalog 24 field, a source-supported payload schema,
  canonical examples and tests. It starts with exactly one event, `CONSENT_GRANTED` v1.

The sources support the principles: "Canonical events are business contracts"; "Event schemas MUST
be versioned"; CI rejects "unregistered canonical event contracts" (Constitution 6 and 30;
Repository & Workspace Specification 14); "Producer tests MUST validate emitted events against
registered schema"; "Unknown event version is not silently interpreted as an older version"
(Catalog 25).

FIX-EVT-001 delivers: the contracts tree (registry, registry schema, envelope v1 schema, the
`CONSENT_GRANTED` v1 payload schema and canonical examples); envelope types in
`@fixora/event-types`; the server-only package `@fixora/platform-events` that loads and checks both
registry levels and validates candidate events; the root command `pnpm events:validate`; an
architecture-suite rule; and the authorized specification reconciliation. No outbox, dispatcher,
consumer inbox, table, migration, endpoint, environment variable or job is introduced (FIX-EVT-002
to FIX-EVT-004 own those). No payload schema is written for the other 160 identities.

### 1.2 Sources read (re-read at `a3676cf`)

`CLAUDE.md` (authority order); Architecture Constitution (especially 3, 6, 7, 10, 14, 20, 23, 29 to
33); Claude Engineering Operating Manual (2 to 6, 9, 12 to 16, 20, 22 to 24); **Automation Risk
Policy** (new since revision 2; sections 1 to 9); Claude Build System Reference (2, 5, 12, 13, 17,
18); `engineering/control/review-policy.md`; Canonical Event Architecture & Catalog (all sections)
and `docs/05-platform/canonical-event-registry.yaml` (all 161 entries); Repository & Workspace
Specification (2, 3, 6, 9 to 11, 14); Day-4 Target Architecture 13.1 and 13.2; Initial Deployment
Specification 13 and 14; Revised Product & Architecture Roadmap 4.3; Data Architecture 5, 6, 9 and
12; Domain 1 Customer & Identity specification (sections 3, 5, 6, 9, 18); FIX-PLAT-008 ADR and
`docs/adr/README.md`; the requirement and its prompt; the Wave 0 execution sequence and manifest;
FIX-EVT-002/003/004 headers; the FIX-REPO-004, FIX-PLAT-007 and FIX-PLAT-008 records; the
progress report and founder-decision register; the three prior Codex reviews, D3 and D4. Code inspected:
`scripts/validate-workspace.mjs` (`EVENT_REGISTRY_PATH`, `readEventRegistry`,
`REQUIRED_ROOT_SCRIPTS`), `scripts/manifest-yaml.mjs`, `scripts/test-support/workspace-fixture.mjs`,
`packages/event-types`, `packages/validation`, `platform/errors` (`defineError`, taxonomy),
`platform/observability/src/context.ts` and `flow.test.ts`, `platform/audit` (record actor shape),
`tests/architecture` (README, provider-boundary rules), `domains/*/manifest.yaml`, root
`package.json`, `turbo.json`, `pnpm-workspace.yaml`, `.prettierignore`,
`.github/workflows/provider-boundary-checks.yml`.

### 1.3 Baseline

The worktree is on `req/FIX-EVT-001` at `a3676cf` with only this record added. This session has no
shell; baseline command results are recorded by the controller. Nothing in this plan claims a
passing result. Two facts were established in this revision with read-only searches: (1) all 161
`event_type` values in the documentation catalog have the segment derived from their own `owner`
(a multiline search over every owner/segment pair matched 161 of 161 entries) and a fact segment
equal to the lower-cased constant (all 161 constant/`event_type` pairs listed and compared); (2) the
only repository occurrences of non-registry event names are the four documents and one test listed
in section 1.16.

### 1.4 The authoritative requirement (`docs/requirements/wave-0/FIX-EVT-001.md`)

| Field | Value |
| --- | --- |
| Status | READY |
| Wave / sequence | 0; 19 of 41; P0 |
| Owner | `events` |
| Dependencies | FIX-REPO-003 (DONE on main) |
| Required reading | Canonical Event Architecture & Catalog |
| Business objective | "Create event registry, envelope schema and validation tooling" |
| Rules | "Use only registered canonical events with the standard envelope"; "If a library/vendor is not fixed, prefer an interface and test fake. Make a concrete selection only when Wave 0 is explicitly responsible for it"; "If a choice materially constrains future architecture, document it through ADR"; "Do not hardcode unresolved founder/legal/commercial thresholds" |
| Acceptance | AC-01 registered event/envelope examples validate in CI; AC-02 Constitution satisfied; AC-03 a deliberate violation is caught; AC-04 root checks green; AC-05 config/contracts/manifests/docs updated, no secret; AC-06 completion report |
| Out of scope | Wave 1+ journeys; production Railway; thirteen microservices; unapproved infrastructure; final commercial/risk thresholds |

### 1.5 Discrepancy table (resolved)

Ranks are the `CLAUDE.md` order: (1) founder decision, (3) Day-4, (5) Initial Deployment
Specification, (8) `docs/05-platform/`, (11) requirement.

| # | Topic | Sources | Resolution |
| --- | --- | --- | --- |
| 1 | `event_type` segment | (5) `fixora.service.work_completed`; (8) Catalog 3/4 short segments; (8) registry YAML owner-derived segments for all 161; Revised Roadmap 4.3 a third, dotted scheme with `.v1` suffixes | **D3 / D-3**: registry identifiers; rule in 1.12.1; examples reconciled (1.16) |
| 2 | Actor fields | (3) flat `actor_type`, `actor_id`; (5), (8) nested `actor` | **D3 / D-4**: flat, Day-4 names; one wire format (1.13) |
| 3 | `market_id` | (3) no type; (5) `"uuid"`; (8) `"uuid|null"` | **D3 / D-4**: UUID, or `null` only without market context (1.13) |
| 4 | `metadata` | (3) listed, no shape; (5) `{}`; (8) `{producer, schema}` | Catalog 3 is the only source that specifies content and Initial Deployment Specification 14's `{}` is an unspecified placeholder, not a competing shape; D3's "one canonical wire format" fixes it as required and closed `{producer, schema}` (1.13); Initial Deployment Specification 14 reconciled (R-4) |
| 5 | Correlation / causation | (5), (8) UUID and UUID-or-null; FIX-PLAT-002 code accepts any non-blank identifier up to 256 characters | **D3 / D-5**: UUID when supplied; presence, nullability and propagation in 1.13.2 and 1.13.3 |
| 6 | Timestamps | (5), (8) `"ISO-8601"` | JSON Schema `date-time` (the RFC 3339 profile of ISO-8601 that JSON Schema, the approved contract format, defines); offset required, UTC not mandated, no ordering rule (1.13) |
| 7 | Registry content, AC-01 | (8) Catalog 24 fields; Catalog 30; (11) AC-01 | **D3 / registration**: two levels (1.12); one registered event (1.14); AC-01 interpretation (1.18) |
| 8 | Classification | (8) Catalog 24 `pii_classification`, no vocabulary; Data Architecture 9 `PUBLIC`/`INTERNAL`/`CONFIDENTIAL`/`RESTRICTED` "drives logging, caching, export, retention and access" | D3 requires complete, source-supported metadata; Data Architecture 9 is the only classification vocabulary in the sources and is used (1.12.2) |
| 9 | Retention | (8) Catalog 24 `retention_class`; FD-14 OPEN | **D3 / FD-14**: `unresolved:FD-14` |
| 10 | Registry location | workspace validator reads the docs YAML (FIX-REPO-004 D6, "transitional"); Catalog 24 `contracts/events/registry.yaml` | **D3 / D-9**: both exist with distinct roles; the validator keeps the docs catalog; its "transitional" comment is corrected (1.11) |
| 11 | Required reading | requirement: Catalog; prompt: also Constitution, Build System Reference, Workspace Specification, Operating Manual | union read |

### 1.6 Current-state inventory

| Area | State |
| --- | --- |
| `contracts/` | only `README.md`, which names FIX-EVT-001 as the owner of `events/` |
| `docs/05-platform/canonical-event-registry.yaml` | `version: 1`; 161 entries `{constant, event_type, owner, version: 1, classification: business_fact}`; the Catalog section 11 table has the same 161 rows |
| `scripts/validate-workspace.mjs` | `EVENT_REGISTRY_PATH` = the docs YAML, comment "Transitional: FIX-EVT-001 creates `contracts/events/registry.yaml` and repoints this constant"; reads `constant` and `owner`; rejects duplicate constants; `REQUIRED_ROOT_SCRIPTS` comment says `events:validate` is added by its owner |
| Domain manifests | 13 `publishes`/`consumes` lists of constants checked against the docs YAML; comment line 6 names the docs path (stays correct) |
| `domains/README.md` lines 101-102 | says the docs YAML is used "until FIX-EVT-001 creates `contracts/events/registry.yaml` and repoints" (must be corrected) |
| `@fixora/event-types` | skeleton, browser-safe library preset, empty export |
| `platform/events/` | does not exist; `platform/README.md` row "not yet created, FIX-EVT-001" |
| `platform/observability` | `CorrelationIds` / `LogContext` type identifiers as `string`; `createRequestContext` generates missing identifiers with `randomUUID` and accepts supplied non-blank identifiers up to 256 characters; `flow.test.ts:70` logs `event_type: 'fixora.service.scope_change_approved'` |
| `platform/audit` | audit records carry `actor: { type, id }`: a separate audit contract, unaffected by the event envelope |
| JSON Schema / YAML libraries | none in the pnpm catalog (eslint brings `ajv@6` transitively; it does not support 2020-12, is not a direct dependency and is not used). Phase 2 adds `ajv@8.20.0` (D4) as a separate, directly declared package; the transitive `ajv@6` is unaffected |
| Root commands, Turbo | `events:validate` absent; `test:contract` exists, runs no task, cached with `dependsOn: ["^build"]` |
| CI | `.github/workflows/provider-boundary-checks.yml` runs, on every pull request, `pnpm lint`, `typecheck`, `test:architecture`, `test`, `test:integration`, `test:contract`, `build`, `db:validate`, `bundles:check` |

### 1.7 Dependency audit

| Kind | Value | Status |
| --- | --- | --- |
| Declared | FIX-REPO-003 | DONE |
| Implied, used | FIX-REPO-004 (catalog, manifests, YAML subset reader), FIX-REPO-005 (architecture suite), FIX-PLAT-003 (`defineError`), FIX-PLAT-008 (library-classification scope) | DONE |
| Aligned with, unchanged | FIX-PLAT-002 (correlation context; section 1.13.3) | DONE |
| Downstream hand-offs | FIX-API-001 (H-1), FIX-EVT-002 (H-2), FIX-EVT-004 (H-3), FIX-EVT-003, FIX-OBS-003, every domain requirement that registers a payload schema | not started |

### 1.8 Ownership and architecture analysis

| Question | Answer |
| --- | --- |
| Owning capability | `events` (platform). Contracts as data in `contracts/events/` (no `package.json`); mechanism in new `platform/events` (`@fixora/platform-events`, Node.js preset), the directory Workspace Specification 2 and `platform/README.md` assign to FIX-EVT-001; envelope types in `@fixora/event-types` |
| Who owns an event's meaning | the registry `owner` domain. `CONSENT_GRANTED` v1 is written here under D3 from Customer & Identity sources only; later changes follow Catalog 5 and belong to the Customer & Identity requirements |
| May import `@fixora/platform-events` | backend code and tests (producer tests, FIX-EVT-002 outbox, FIX-EVT-004 consumers); server-only |
| May import `@fixora/event-types` | anything, browser included (types only) |
| `platform/events` must not import | any domain; `@fixora/platform-database`, `-auth`, `-policy`, `-config`, `-feature-flags`, `-observability`; any vendor SDK |
| Not introduced | outbox, dispatcher, inbox, queue, table, migration, endpoint, publication, generated per-event TypeScript types, a registry service |

`platform/events` is not added to the FIX-PLAT-008 scoped external-import roots (that selection is
literal and broadening it is a separate architecture decision); the `ajv` owner, reason, authorizing
decision (D4), pinned version and tests are recorded in the package README per ADR policy 6.

### 1.9 Findings and hand-offs

| ID | Finding | Disposition |
| --- | --- | --- |
| F-1 | Contradicting `event_type` examples in four documents and one test | reconciled (section 1.16) |
| F-2 | Nested actor and non-null `market_id` in lower-ranked documents | reconciled (section 1.16) |
| F-3 | Supplied inbound correlation/request identifiers may be non-UUID | hand-off H-1 (FIX-API-001); the event contract is not widened |
| F-4 | Data Architecture 12 outbox minimum has no actor columns, and envelope `metadata` is closed | hand-off H-2 (FIX-EVT-002 decides storage of `actor_type`/`actor_id`; the dispatched envelope is v1) |
| F-5 | No system actor identity for events produced by jobs and workers | open item O-2; `actor_id` stays a required UUID as both detailed specifications state |
| F-6 | The workspace validator rejects a duplicate `constant`, so the first v2 needs a `(constant, version)` key | recorded; owned by the requirement that introduces the first v2 |
| F-7 | `SERVICE_REQUEST_CANCELLED` is consumed by a specification and cataloged nowhere (FIX-REPO-004 D7) | not added |
| F-8 | Catalog 31 "event platform ready" spans FIX-EVT-001 to 004 and every domain's schemas | recorded; not claimed |
| F-9 | Catalog 12 to 23 give payload minimums per family; only the consent list (Catalog 12) is specific enough to write a schema without inventing fields | why `CONSENT_GRANTED` is the registered event (section 1.14) |
| F-10 | How `fixora-api` and `fixora-worker` locate `contracts/events` and the catalog at runtime is undecided | FIX-EVT-002; the loader takes both paths as arguments |
| F-11 | A lint for secret-like payload property names would help reviewers | follow-up, not implemented |
| F-12 | Generated payload types and constants for producers are unspecified | not implemented |
| F-13 | Per-event market scope cannot be machine-enforced without a field Catalog 24 does not list | open item O-3 |

### 1.10 Scope

**In scope:** `@fixora/platform-events`; the contracts tree; `@fixora/event-types` envelope types;
root `events:validate` and its Turbo task; the architecture-suite rule; the workspace validator
comment and required-script change; the specification reconciliation R-1 to R-5 (section 1.16);
READMEs; this record.

**Out of scope:** payload schemas for the 160 PENDING identities; any business field, vocabulary,
description or classification not traced to a source in section 1.14; outbox, dispatcher, inbox,
metrics (FIX-EVT-002 to 004, FIX-OBS-003); `contracts:validate` and OpenAPI (FIX-API-002); a
`tests/contract` workspace package; changes to `.github/**`, the requirement record, domain
`src/**`, manifest fields and `platform/observability` source; a v2 mechanism beyond rejecting
unsupported versions (F-6).

### 1.11 Design: files (complete path set)

A further file needs a recorded scope adjustment first. "D4" marks the parts that carry the
authorized Ajv dependency.

| Path | Action | Purpose |
| --- | --- | --- |
| `platform/events/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.contract.config.ts`, `README.md` | create | `@fixora/platform-events`, Node.js preset; entries `.` and `./testing`; scripts `build`, `typecheck`, `lint`, `test`, `test:contract`, `events:validate` (`node dist/cli.js validate`); dependencies `@fixora/event-types`, `@fixora/platform-errors`, `@fixora/shared-types` (`workspace:*`) and `ajv` (`catalog:`, resolving to exactly `8.20.0`; D4) |
| `platform/events/src/yaml-subset.ts` | create | TypeScript port of `scripts/manifest-yaml.mjs` (same subset, same fail-closed rejections), so no `yaml` dependency is added; its tests replay the subset cases of `scripts/manifest-yaml.test.mjs` |
| `platform/events/src/catalog.ts`, `registry.ts`, `schema.ts`, `load.ts`, `check.ts`, `validate.ts`, `errors.ts`, `cli.ts`, `index.ts`, `testing.ts` | create | sections 1.12 to 1.15; `schema.ts` is the only module that imports Ajv and holds its configuration and the two formats (section 1.13.5; D4) |
| `platform/events/src/*.test.ts`, `src/test-support/fixtures/**` | create | section 1.18; fixture names are visibly test-only (`fixora.fixture.*`) |
| `platform/events/src/contract/repository.contract.test.ts` | create | the real tree (section 1.18) |
| `package.json` (root) | modify | `"events:validate": "turbo run events:validate"` |
| `turbo.json` | modify | `events:validate` task `dependsOn: ["build"]`, `cache: false`; `test:contract` gains `cache: false` because its inputs (`contracts/events/**`, the documentation catalog, the Catalog table) are outside the package (no task uses `test:contract` today) |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml` | modify (D4) | catalog entry `ajv: 8.20.0` (exact version, no `^` or `~`), with a comment naming FIX-EVT-001, decision D4 and `@fixora/platform-events` as its only user; the lockfile records `ajv@8.20.0` with its integrity hash and transitive packages |
| `tests/architecture/src/lib/rules/event-contracts.ts`, `.test.ts`; `rules/index.ts`; `src/lib/violation.ts`, `violation.test.ts`; `src/suite/architecture.test.ts`; `package.json`; `README.md` | create / modify | `ARCH_EVENT_CONTRACTS_INVALID`: runs `platform/events/dist/cli.js validate --json` through its command-line contract, as `ARCH_WORKSPACE_INVALID` runs the workspace validator; `@fixora/platform-events` added as a `workspace:*` devDependency so `^build` builds it; README "Not covered here" line updated |
| `contracts/events/README.md` | create | the two levels, entry fields, how a domain registers an event (moving it from PENDING to REGISTERED), placeholders, commands |
| `contracts/events/registry.yaml`, `registry.schema.json` | create | section 1.12.2 |
| `contracts/events/envelope.v1.schema.json` | create | section 1.13 |
| `contracts/events/customer-identity/consent_granted.v1.schema.json`, `consent_granted.v1.examples.json` | create | section 1.14 |
| `packages/event-types/src/index.ts`, `README.md` | modify | `EventEnvelope`, `EventMetadata` types (section 1.13.4) |
| `scripts/validate-workspace.mjs` | modify | `EVENT_REGISTRY_PATH` comment: the documentation catalog is the permanent identity source for manifests (D3), not transitional; `events:validate` added to `REQUIRED_ROOT_SCRIPTS` and the list comment updated. No logic change to the registry check |
| `scripts/test-support/workspace-fixture.mjs`, `scripts/validate-workspace*.test.mjs` | modify | fixture root gains the `events:validate` script; a test that its absence fails |
| `domains/README.md` | modify | lines 101-102: the two-level model replaces "until FIX-EVT-001 ... repoints" |
| `docs/05-platform/canonical-event-catalog.md` | modify | R-1, R-2, R-3 (section 1.16) |
| `docs/02-architecture/initial-deployment-specification.md` | modify | R-4 |
| `docs/02-architecture/revised-roadmap.md` | modify | R-5 |
| `platform/observability/src/flow.test.ts` | modify | line 70 literal only: `fixora.service_execution.scope_change_approved` (R-6); no source change |
| `platform/README.md`, `packages/README.md`, `contracts/README.md`, `tests/README.md`, `README.md` | modify | package rows, events contract bullet, command table (`events:validate`, `test:contract`) |
| `docs/implementation/FIX-EVT-001-plan.md` | modify | Phase 2 and 3 records |

Not changed: `docs/05-platform/canonical-event-registry.yaml` (already conforms), the 13
`domains/*/manifest.yaml`, `domains/*/src/contracts/events.ts`.

### 1.12 Design: two-level registry

#### 1.12.1 Naming rule and segments (D3 / D-3)

`event_type` = `fixora.<segment>.<fact>`, where `<segment>` is the owning domain directory with `-`
replaced by `_`, and `<fact>` is the constant in lower case (the past-tense fact of Catalog 2).
No version suffix and no further dots. Grammar: `^fixora\.[a-z][a-z0-9]*(_[a-z0-9]+)*\.[a-z][a-z0-9]*(_[a-z0-9]+)*$`.

| Owner (domain directory) | Segment | Catalog identities |
| --- | --- | --- |
| `customer-identity` | `customer_identity` | 15 |
| `home-intelligence` | `home_intelligence` | 14 |
| `diagnosis-ai` | `diagnosis_ai` | 14 |
| `marketplace-supply` | `marketplace_supply` | 14 |
| `marketplace-fulfillment` | `marketplace_fulfillment` | 14 |
| `service-execution` | `service_execution` | 15 |
| `commerce` | `commerce` | 17 |
| `trust-risk` | `trust_risk` | 13 |
| `engagement` | `engagement` | 11 |
| `growth` | `growth` | 10 |
| `operations` | `operations` | 9 |
| `intelligence` | `intelligence` | 7 |
| `ecosystem` | `ecosystem` | 8 |

Total 161. The counts are those of Catalog section 11; the contract test asserts them through the
catalog/table equality below, not through hardcoded numbers. The rule is derived from the existing
identifiers and they all satisfy it (section 1.3), so it renames nothing; an identifier that
violated it would be a finding, never an automatic rename.

#### 1.12.2 Rules

**Level 1, documentation catalog** (`docs/05-platform/canonical-event-registry.yaml`), checked by
`@fixora/platform-events` (`EVT_CATALOG_INVALID`) in addition to the workspace validator's existing
manifest checks:

- top level `version: 1` and a non-empty `events` list; each entry has exactly the keys
  `constant`, `event_type`, `owner`, `version`, `classification`;
- `constant` matches `^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$`; `owner` is a domain directory that carries a
  `manifest.yaml` (read, not duplicated); `version` is an integer ≥ 1; `classification` is
  `business_fact` (the only value in use; Catalog 11 "Business fact");
- `event_type` equals the value the naming rule derives from `owner` and `constant`;
- `(constant, version)` and `(event_type, version)` are unique.

**Level 2, contracts registry** (`contracts/events/registry.yaml`), validated against
`registry.schema.json` (`EVT_REGISTRY_INVALID`) and cross-checked:

- top level `version: 1` and an `events` list; each entry has exactly the eight Catalog 24 fields,
  all required and non-empty: `event_type`, `constant`, `owner`, `version`, `schema_path`,
  `description`, `pii_classification`, `retention_class`;
- `pii_classification` ∈ {`PUBLIC`, `INTERNAL`, `CONFIDENTIAL`, `RESTRICTED`} (Data Architecture 9);
- `retention_class` is exactly `unresolved:FD-14` while FD-14 is OPEN (governed placeholder,
  Operating Manual 6); deciding FD-14 later changes the registry schema, not this rule's intent;
- `schema_path` equals `<owner>/<fact>.v<version>.schema.json`, relative to `contracts/events`;
- **subset**: the identity `(constant, event_type, owner, version)` of every entry equals an entry
  of the documentation catalog (`EVT_REGISTRY_NOT_IN_CATALOG`). The reverse is not required;
- `(event_type, version)` and `(constant, version)` are unique;
- the schema at `schema_path` exists, compiles under strict JSON Schema 2020-12, has
  `$id = urn:fixora:events:<event_type>:v<version>`, `type: "object"` and
  `additionalProperties: false` (`EVT_SCHEMA_INVALID`);
- the sibling `<fact>.v<version>.examples.json` exists and holds at least one example; each is a
  full envelope that passes `validateEvent` (`EVT_EXAMPLE_INVALID`);
- every `*.schema.json` or `*.examples.json` under `contracts/events/<owner>/` belongs to exactly one
  entry: **an unregistered event contract fails** (Constitution 30) (`EVT_SCHEMA_UNREGISTERED`);
- no remote or cross-file `$ref` in payload schemas; loading never fetches (`EVT_SCHEMA_INVALID`).

**Status** is derived, never stored: an identity is REGISTERED when it appears in the contracts
registry and PENDING otherwise. No status field is added to either file, so the two levels cannot
disagree about it. `events:validate` prints the counts (today: 161 cataloged, 1 registered, 160
pending).

The workspace validator keeps checking manifests against level 1; a manifest may publish a PENDING
event (all 161 remain owned and named), and publication of a PENDING event at runtime fails
validation (section 1.15).

### 1.13 Design: envelope v1 (D3 / D-4, D-5)

#### 1.13.1 Schema

`contracts/events/envelope.v1.schema.json`, `$id` `urn:fixora:events:envelope:v1`, JSON Schema
2020-12, `type: "object"`, `additionalProperties: false`, every field below required. The closed top
level is what makes the format single: the nested `actor` object, or any other extra field, is
rejected, and a new top-level field needs envelope v2.

| Field | Type and constraint | Nullable | Source |
| --- | --- | --- | --- |
| `event_id` | string, `format: uuid` | no | IDS 14, Catalog 3 |
| `event_type` | string, naming grammar (1.12.1) | no | D3 / D-3 |
| `event_version` | integer ≥ 1 | no | Catalog 5 |
| `aggregate_type` | string containing a non-space character; no vocabulary or case pattern | no | Catalog 3 (`WorkOrder` example) |
| `aggregate_id` | string, `format: uuid` | no | IDS 14, Catalog 3 |
| `occurred_at`, `recorded_at` | string, `format: date-time` (RFC 3339; offset required) | no | IDS 14, Catalog 3 "ISO-8601" |
| `actor_type` | string containing a non-space character; vocabulary open (O-1) | no | D3, Day-4 13.1 |
| `actor_id` | string, `format: uuid` | no (O-2) | D3, Day-4 13.1; IDS 14 and Catalog 3 `"uuid"` |
| `market_id` | `type: ["string", "null"]`, `format: uuid` | yes: `null` only when the event has no market context | D3 |
| `correlation_id` | string, `format: uuid` | no | D3; IDS 14, Catalog 3 |
| `causation_id` | `type: ["string", "null"]`, `format: uuid` | yes: `null` when the direct cause is not known | D3; Catalog 9 "where known"; IDS 14, Catalog 3 |
| `payload` | object; checked against the registered payload schema | no | Catalog 3, 10 |
| `metadata` | object, `additionalProperties: false`, required `producer` (domain directory grammar `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`) and `schema` (string) | no | Catalog 3 |

Cross-field rules the schema cannot express, enforced by the validator (`EVENT_METADATA_MISMATCH`):
`metadata.producer` equals the registry `owner`; `metadata.schema` equals
`<event_type>.v<event_version>`.

Formats: `uuid` is the RFC 9562 textual form (8-4-4-4-12 hexadecimal, either case, as JSON Schema's
`uuid` format); `date-time` is RFC 3339 `date-time` with a valid calendar date. Both are registered
in `schema.ts`; an unknown format fails compilation (strict mode), so a schema can never silently
skip a format check. The evaluator and its configuration are in section 1.13.5.

#### 1.13.2 Presence and nullability

All fourteen keys are always present. `correlation_id` is never null: every event belongs to a
journey. `causation_id` is present and is either a UUID or `null`; it is never omitted and never a
non-UUID identifier. `market_id` is present and is either a UUID or `null`. Which events are
market-scoped is a property of each event's meaning; the envelope schema enforces the format, the
owning domain's producer tests enforce the scope (Catalog 25), and machine enforcement per event is
open item O-3.

#### 1.13.3 Correlation propagation: ownership and alignment

| Step | Owner | Rule |
| --- | --- | --- |
| Envelope contract and validation | FIX-EVT-001 | the rules above; `validateEvent` rejects a non-UUID `correlation_id` or `causation_id` (`EVENT_ENVELOPE_INVALID`) |
| Unit-of-work context | FIX-PLAT-002 (DONE, unchanged) | `LogContext` carries the pair; `continueCorrelation` derives a child context; generated identifiers come from `randomUUID` and are already UUIDs |
| Inbound HTTP identifiers (H-1) | FIX-API-001 | `createRequestContext` accepts a supplied non-blank identifier up to 256 characters as-is and names inbound policy as FIX-API-001's decision. Hand-off: work that can produce events must run under a UUID `correlation_id`, and a request identifier used as `causation_id` must be a UUID; FIX-API-001 decides how supplied non-UUID values are treated (for example regenerated and reported through the existing `rejected` list) |
| Event creation and outbox append (H-2) | FIX-EVT-002 | copies `correlation_id` from the unit-of-work context and sets `causation_id` to the UUID of the direct cause or `null`; calls `assertValidEvent`, which fails closed with `EVENT_CONTRACT_VIOLATION`; never mints a replacement correlation silently (that would break the journey); stores `actor_type`/`actor_id` (F-4) and the job pair for dispatch |
| Consumer follow-up events (H-3) | FIX-EVT-004 | keeps `correlation_id`; sets `causation_id` to the consumed `event_id` (a UUID) |
| Audit records (H-4) | `platform/audit` owner | the audit record's nested `actor {type, id}` is a separate contract and stays; producers map it to the flat event fields |

Alignment with the existing observability code: no change to `platform/observability`. Its
`string`-typed identifiers are a supertype of the envelope's UUID strings, its generated identifiers
are UUIDs, and the only incompatibility (supplied non-UUID inbound identifiers) is handed to
FIX-API-001 and caught fail-closed by the validator meanwhile. `platform/events` does not import
`platform/observability`.

#### 1.13.4 Public types (`@fixora/event-types`)

```ts
export interface EventMetadata {
  readonly producer: string;
  readonly schema: string;
}
export interface EventEnvelope<TPayload extends object = Readonly<Record<string, unknown>>> {
  readonly event_id: string;
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  readonly occurred_at: string;
  readonly recorded_at: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly market_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly payload: TPayload;
  readonly metadata: EventMetadata;
}
```

Type-only and browser-safe. A test in `platform/events` keeps the type keys equal to the schema's
`required` list and `properties` keys, so the type and the schema cannot drift.

#### 1.13.5 JSON Schema evaluator (D4)

**Selection.** Ajv **8.20.0**, the version D4 authorizes, pinned exactly (section 1.11), a direct
dependency of `@fixora/platform-events` only. Draft: JSON Schema **2020-12**, the draft this plan
uses for every contract file, through the `Ajv2020` class of `ajv/dist/2020`. Only `schema.ts`
imports it; no other workspace package declares or imports `ajv`, and `index.test.ts` asserts that
the package's declared dependencies are exactly those of section 1.11.

**Configuration** (one factory in `schema.ts`, used for every compile):

| Option | Value | Reason |
| --- | --- | --- |
| `strict` | `true` | strict validation (D4): unknown keywords, unknown formats, ambiguous types and ignored keywords fail compilation |
| `allowUnionTypes` | `true` | the two nullable envelope fields use `type: ["string", "null"]`; the only relaxation of strict mode |
| `allErrors` | `true` | every issue is reported in one pass (section 1.15); inputs are producer-built server-side events, and the issue list is bounded by the size of the trusted schemas |
| `validateSchema` | `true` | every contract schema is validated against the bundled 2020-12 meta-schema before it is compiled |
| `validateFormats` | `true` | formats are always checked; only the two formats registered in code exist |
| `$data` | `false` | no data-driven schema values |
| `loadSchema` | not set | `compileAsync` is never used; nothing is fetched |
| `addUsedSchema` | `false` | compiled schemas are not implicitly added to a shared instance |
| `code.esm`, `code.source` | defaults | no standalone code generation in this requirement |

**Security safeguards** (D4 "do not load or compile untrusted remote schemas dynamically"):

- schemas are compiled only at `loadEventContracts` time and only from reviewed files read under the
  given `contractsRoot`; the path set is fixed by the registry (`schema_path`) plus the envelope,
  so no caller can supply a schema at validation time and no path outside the root is read
  (`..` segments, absolute paths and symbolic links leaving the root are `EVT_SCHEMA_INVALID`);
- any `$ref` other than a same-document JSON pointer (`#...`) is rejected before compilation, so
  remote and cross-file references never reach Ajv; Ajv receives no network-capable loader;
- `$id` is checked against the expected `urn:fixora:events:...` value before compilation, so an
  `http(s)` identifier cannot be introduced;
- the Ajv instance is private to the frozen `EventContracts`; no API exposes `addSchema`,
  `addKeyword`, `addFormat` or `compile`;
- payload schema `pattern` keywords are reviewed contract content; the contracts in this
  requirement use only anchored patterns without nested quantifiers (the naming grammar and the
  `producer` slug), and Ajv's default `unicodeRegExp: true` is kept;
- error objects from Ajv are mapped to `{ code, path, keyword }`; Ajv's `params`, `data` and
  `message` fields are discarded, so values never leak (section 1.15).

Negative tests for the safeguards are part of `check.test.ts` and `schema.test.ts` (section 1.18).

**Dependency evidence recorded in Phase 2 (section 2) and confirmed in Phase 3 (section 3).**
These are recorded from the installed tree, not asserted in advance:

| Evidence | Source |
| --- | --- |
| Exact resolved version `ajv@8.20.0` and integrity hash | `pnpm-lock.yaml`; `pnpm why ajv` (also shows the unrelated transitive `ajv@6` from eslint) |
| Licensing of `ajv` and every transitive package it brings | each installed package's `package.json` `license` field and `LICENSE` file, listed by name and version; any license other than a permissive OSI license (MIT, ISC, BSD, Apache-2.0) stops the step for the founder |
| Transitive package set | the lockfile `ajv@8.20.0` dependency list; any package beyond that set is an additional dependency and is escalated (section 1.0.4) |
| Install scripts | none expected; any `preinstall`/`install`/`postinstall` in the added packages is reported and stops the step |
| Compatibility | `ajv@8.20.0`'s declared `engines` against the repository's Node.js range (root `package.json` `engines.node` `>=24.21.0 <25`, `devEngines` 24.21.0); TypeScript resolution of `ajv/dist/2020` under the package's Node.js preset; the package build and `pnpm typecheck` |
| Security review | `pnpm audit --prod` output for the added packages and a check of published advisories for `ajv@8.20.0`; any open advisory affecting the used features stops the step for the founder |
| Actual validation test results | the `pnpm test`, `pnpm test:contract`, `pnpm test:architecture` and `pnpm events:validate` output counts and exit codes, recorded as run, never assumed |

### 1.14 Design: the registered event `CONSENT_GRANTED` v1

Chosen because Catalog 12 is the only payload minimum that names a field list for a specific event
family (F-9), and because the Customer & Identity specification defines the consent state machine
the event records. Every field traces to a source; nothing else is added.

Registry entry:

```yaml
- event_type: fixora.customer_identity.consent_granted
  constant: CONSENT_GRANTED
  owner: customer-identity
  version: 1
  schema_path: customer-identity/consent_granted.v1.schema.json
  description: 'A consent of a given type and scope became GRANTED (Customer & Identity consent state machine NOT_GRANTED -> GRANTED -> WITHDRAWN; each change appends history).'
  pii_classification: CONFIDENTIAL
  retention_class: 'unresolved:FD-14'
```

Payload schema (`$id` `urn:fixora:events:fixora.customer_identity.consent_granted:v1`, `type:
"object"`, `additionalProperties: false`):

| Field | Required | Type | Source |
| --- | --- | --- | --- |
| `user_id` | yes | string, `format: uuid` | Catalog 12 "Identity/access events SHOULD include subject/user/household/resource references"; Customer & Identity 3 (`Consent` and `User` are identity entities); Data Architecture 5 (UUID internal IDs) |
| `consent_type` | yes | string with a non-space character; vocabulary not defined (O-4) | Catalog 12 |
| `scope` | yes | string with a non-space character; vocabulary not defined (O-4) | Catalog 12 |
| `status` | yes | `const: "GRANTED"` | Catalog 12 `status`; Customer & Identity 5 consent states |
| `policy_or_terms_version` | no | string with a non-space character | Catalog 12 "where applicable" |
| `effective_at` | yes | string, `format: date-time` | Catalog 12; Data Architecture 6 business timestamps |

The closed payload keeps the event a stated fact rather than a row dump (Catalog 10) and carries no
contact data or credentials. Additive optional fields may be added later at v1 (Catalog 5) by the
Customer & Identity requirements; removing or retyping a field needs v2 (Catalog 5, 26).

Classification: `CONFIDENTIAL`, because the payload is personal data about a customer (Customer &
Identity 18 "PII and access-control data are sensitive"; Data Architecture 9 places customer data at
CONFIDENTIAL and reserves RESTRICTED for credentials, claims evidence, sensitive media and secrets).
This is the engineer's source-derived assignment under D3's "complete required metadata" direction,
for the reviewer to verify.

Canonical examples (`consent_granted.v1.examples.json`, shape `{ "examples": [{ "name",
"description", "event" }] }`): two full envelopes with fixed fake UUIDs, `aggregate_type: "Consent"`,
`actor_type: "homeowner"` (the Catalog 3 example value), a UUID `market_id`, and
`metadata: { producer: "customer-identity", schema: "fixora.customer_identity.consent_granted.v1" }`.
Example 1 has `causation_id: null` and no `policy_or_terms_version`; example 2 has a UUID
`causation_id` and a `policy_or_terms_version`. `consent_type` and `scope` use the values
`illustrative-consent-type` and `illustrative-scope`, and each example's `description` states that
no vocabulary is defined, so the examples cannot be read as approving one.

### 1.15 Design: validation API (`@fixora/platform-events`)

- `loadEventContracts({ contractsRoot, catalogPath, domainsRoot }): Promise<EventContracts>` reads
  both levels, the envelope and every payload schema once, runs every section 1.12 rule, compiles
  every validator and returns a frozen object. Any finding throws `EventContractsError` with all
  findings: a broken contract tree is never partly usable.
- `createEventValidator(contracts).validateEvent(candidate: unknown): EventValidationResult` is pure
  and synchronous and never throws (non-objects, proxies, `__proto__` keys included). It returns
  `{ ok: true, event }` (frozen deep copy typed `EventEnvelope`) or `{ ok: false, issues }`, each
  issue `{ code, path, keyword }` with a JSON pointer and **never the offending value**. Order:
  1. envelope schema: `EVENT_ENVELOPE_INVALID`;
  2. `event_type` not in the catalog: `EVENT_TYPE_UNREGISTERED`; in the catalog but not in the
     contracts registry: `EVENT_TYPE_PENDING`;
  3. registered type, unregistered version: `EVENT_VERSION_UNSUPPORTED` (never interpreted as
     another version);
  4. metadata cross-checks: `EVENT_METADATA_MISMATCH`;
  5. payload schema: `EVENT_PAYLOAD_INVALID`.
- `assertValidEvent(validator, candidate)` returns the event or throws an `AppError` with the
  definition `EVENT_CONTRACT_VIOLATION` (`defineError`: category `INTERNAL`, not retryable, owner
  FIX-EVT-001; an invalid event is a producer defect), carrying issue codes and paths only.
  `EVENT_*` issue codes and `EVT_*` finding codes are result codes, not `AppError` codes.
- `./testing`: `createFixtureEventContracts(...)` builds an in-memory tree for producer tests of
  later requirements; unreachable from runtime code (`ARCH_TESTING_ENTRY_IN_RUNTIME`).
- CLI `node dist/cli.js validate [--root <repository>] [--json]`: exit 0 clean, 1 findings, 2 usage
  or unreadable input; findings carry code, path and message, never file contents beyond the path.

Whether the outbox calls the validator at runtime and how results are counted (Catalog 29 "unknown
version count") belongs to FIX-EVT-002 and FIX-OBS-003.

### 1.16 Specification reconciliation (authorized by D3)

Each edit is the minimum that removes the contradiction; nothing else in these documents changes.

| ID | File and section | Edit |
| --- | --- | --- |
| R-1 | Catalog section 3 | `event_type` → `fixora.service_execution.scope_change_approved`; `"actor": {...}` → `"actor_type": "homeowner"`, `"actor_id": "uuid"`; `metadata.schema` → `fixora.service_execution.scope_change_approved.v1`; one sentence: the normative schema is `contracts/events/envelope.v1.schema.json` |
| R-2 | Catalog section 4 | define `<domain>` as the owning domain slug with `-` replaced by `_` and `<past_tense_fact>` as the constant in lower case; examples → `fixora.customer_identity.consent_granted`, `fixora.marketplace_fulfillment.technician_assigned`, `fixora.service_execution.work_completed`, `fixora.commerce.payment_captured` |
| R-3 | Catalog section 24 | one paragraph: the documentation catalog `docs/05-platform/canonical-event-registry.yaml` lists every canonical identity; `contracts/events/registry.yaml` lists the REGISTERED events, each with all fields above, a payload schema, canonical examples and tests; a cataloged event without them is PENDING, is not validated as a business contract and is not publishable; `retention_class` is `unresolved:FD-14` until FD-14 is decided |
| R-4 | Initial Deployment Specification section 14 | `event_type` → `fixora.service_execution.work_completed`; `actor` → `"actor_type": "technician"`, `"actor_id": "uuid"`; `market_id` → `"uuid|null"`; `metadata` → `{ "producer": "service-execution", "schema": "fixora.service_execution.work_completed.v1" }` |
| R-5 | Revised Roadmap section 4.3 | examples → the four cataloged identifiers `fixora.home_intelligence.property_created`, `fixora.diagnosis_ai.ai_analysis_completed`, `fixora.marketplace_fulfillment.job_accepted`, `fixora.commerce.payment_captured`; `fixora.service.scope.changed.v1` and `fixora.home.equipment.replaced.v1` are removed because no cataloged identity has that meaning and none is invented; the envelope list gains `recorded_at` and replaces `actor` with `actor_type`, `actor_id`, matching Day-4 13.1 |
| R-6 | `platform/observability/src/flow.test.ts:70` | test literal → `fixora.service_execution.scope_change_approved` |

Day-4 13.1 already lists the decided fields and is not edited. `docs/05-platform/canonical-event-registry.yaml` already conforms and is not edited.

### 1.17 Architecture gate (Operating Manual 3; prompt Phase 1 items)

| Item | Answer |
| --- | --- |
| Files/packages | section 1.11 |
| Owner / boundary | platform `events`; event meaning owned by the registry `owner` |
| Data / migrations | none |
| HTTP / OpenAPI | none |
| Events / jobs | none published or consumed; envelope v1, the registry and `CONSENT_GRANTED` v1 are defined; no new canonical identity is added; no job |
| Auth / authz / policy | no HTTP or privileged surface; no threshold; retention a governed placeholder |
| Idempotency / concurrency | loading and validating are pure and repeatable; contracts immutable after load |
| Audit / observability | contract changes are reviewed commits, not runtime configuration; no logging in the library; stable result codes for FIX-EVT-002/FIX-OBS-003 |
| Failure | fail closed: missing, unreadable or inconsistent contracts stop the load, the CLI and CI; unregistered, PENDING and unknown-version events are invalid |
| Environment / deployment | none |
| Tests | section 1.18 |
| ADR | **No ADR proposed.** No event has been published or consumed, so no public contract breaks (Operating Manual 5 "breaking public contract strategy" is not triggered); the actor shape adopts Day-4 13.1 and the names adopt the existing machine-readable registry, so the edits bring lower-ranked documents into line with higher-ranked sources and a founder decision; the two-level registry stages registration inside Catalog 24's own registry location; JSON Schema is the approved contract format (Workspace Specification 3); no deployable, database, queue or ownership change. If the reviewer disagrees, that is an unresolved disagreement for the founder (Automation Risk Policy 4), not an engineer decision |
| Open decisions | no open founder decision (OD-1 resolved by D4); non-blocking O-1 to O-6 (section 1.21) |
| Constitution check | 3 and 30 (no domain import; unregistered contracts rejected); 6 (versioned contracts; no global ordering or exactly-once assumed); 7.1 (no new store); 14 (no vendor SDK; library recorded); 20.7 (issues never echo values); 23 (fail closed); 31 (contract choices made by the founder, D3); 33 (FD-14 not decided) |

### 1.18 Tests, CI evidence and AC/DoD mapping

| Evidence | Proves |
| --- | --- |
| `yaml-subset.test.ts` | the port accepts and rejects exactly what `scripts/manifest-yaml.mjs` does (cases replayed) |
| `catalog.test.ts` | on fixtures: every `EVT_CATALOG_INVALID` cause (missing or extra key, bad constant, unknown owner, version 0, wrong classification, duplicate identity). Naming: the derived name passes; `fixora.service.work_completed`, `fixora.identity.consent_granted` (prose short segments), `fixora.customer_identity.consent_granted.v1`, `fixora.home.equipment.replaced` and a mismatched fact segment fail |
| `registry.test.ts`, `check.test.ts` | every `EVT_REGISTRY_INVALID` cause (missing field, unknown classification, retention other than `unresolved:FD-14`, bad `schema_path`, duplicate); `EVT_REGISTRY_NOT_IN_CATALOG` (an entry whose owner, `event_type` or version differs from the catalog); a contracts registry that is a strict subset passes; orphan schema and orphan examples (`EVT_SCHEMA_UNREGISTERED`); bad `$id`, open `additionalProperties`, remote `$ref`, unknown format (`EVT_SCHEMA_INVALID`); missing or failing examples (`EVT_EXAMPLE_INVALID`) |
| `envelope.test.ts` | against the real `envelope.v1.schema.json`: each of the 14 fields missing, mistyped or malformed is `EVENT_ENVELOPE_INVALID` with the right pointer; nested `actor: {type, id}` fails (extra key and missing `actor_type`/`actor_id`); an unknown top-level key fails; `market_id` UUID passes, `null` passes, `""` and a non-UUID fail; `correlation_id` `null`, missing, `""` and a 256-character non-UUID identifier fail; `causation_id` UUID and `null` pass, missing and non-UUID fail; `actor_id` null fails; a timestamp without offset fails; extra metadata key fails |
| `schema.test.ts` | the Ajv factory (D4): built from `ajv/dist/2020` with the section 1.13.5 options; an unknown keyword, an unknown format and a schema failing the 2020-12 meta-schema fail compilation; a remote `$ref` (`https://...`), a cross-file `$ref` and a `$id` other than the expected URN are rejected before compilation, and the test proves no network or file access outside the root occurs (the loader is given no `loadSchema`; a `schema_path` with `..` or leaving the root through a symbolic link fails); Ajv `params`/`data`/`message` never appear in mapped issues |
| `validate.test.ts` | on fixtures: every issue code reached in order; PENDING vs unregistered distinguished; unknown version not interpreted; producer/schema mismatch; hostile inputs return issues without throwing; serialised issues contain no payload value (a secret-like marker is planted) |
| `load.test.ts`, `cli.test.ts` | any finding throws `EventContractsError`; frozen results; exit codes 0, 1, 2 and `--json` |
| `errors.test.ts`, `index.test.ts` | `EVENT_CONTRACT_VIOLATION` definition; exports; runtime dependencies are exactly `@fixora/event-types`, `@fixora/platform-errors`, `@fixora/shared-types` and `ajv` (no domain, database, auth, policy, config, observability); Node.js preset; `EventEnvelope` keys equal the schema's keys |
| Dependency review (D4) | the section 1.13.5 evidence table, recorded in section 2 and confirmed in section 3: exact `ajv@8.20.0` in the lockfile, licenses, transitive set, install scripts, compatibility, audit/advisories, and the actual test results |
| `src/contract/repository.contract.test.ts` (`pnpm test:contract`) | **the real tree**: the catalog loads with 161 identities and equals the Catalog section 11 table (constant, owner, version) row for row; the contracts registry is a valid subset; both `CONSENT_GRANTED` canonical examples pass `validateEvent`; **real-tree negatives**, each derived from the real canonical example and failing with the stated code: nested `actor` (`EVENT_ENVELOPE_INVALID`), non-UUID `correlation_id` (`EVENT_ENVELOPE_INVALID`), `status: "WITHDRAWN"` (`EVENT_PAYLOAD_INVALID`), missing `effective_at` (`EVENT_PAYLOAD_INVALID`), an undeclared payload key (`EVENT_PAYLOAD_INVALID`), `event_version: 2` (`EVENT_VERSION_UNSUPPORTED`), `fixora.customer_identity.consent_withdrawn` (`EVENT_TYPE_PENDING`), `fixora.identity.consent_granted` (`EVENT_TYPE_UNREGISTERED`), `metadata.producer: "service-execution"` (`EVENT_METADATA_MISMATCH`); no unregistered contract file |
| `tests/architecture` rule test and suite (`pnpm test:architecture`) | `ARCH_EVENT_CONTRACTS_INVALID` reports a fixture with an orphan schema and a fixture whose registry entry is absent from the catalog; the real repository passes |
| `pnpm events:validate` | the same checks as a root command (Phase 3, run by the controller) |
| `scripts/validate-workspace*.test.mjs` | `events:validate` is required; manifests still checked against the documentation catalog |

CI: `pnpm test:contract` and `pnpm test:architecture` are already steps of
`.github/workflows/provider-boundary-checks.yml`, which runs on every pull request, so the real-tree
positive and negative cases run in CI without a workflow change. Integration and E2E: not applicable
(no infrastructure boundary or deployable flow).

Fail-open probes in Phase 2 (each edit restored and proven byte-identical by SHA-256): accepting an
unregistered `event_type`; accepting a PENDING `event_type`; falling back to another version;
skipping the subset check; skipping the orphan-schema check; accepting the nested actor (opening the
top level); turning off Ajv `strict` (D4); skipping the pre-compilation `$ref` check (D4). Each must
fail at least one test.

**AC-01 interpretation (D3).** "Registered event/envelope examples validate in CI" is read as: the
canonical examples of every event in the schema-backed contracts registry, which are full envelope
v1 instances, validate against the envelope and their registered payload schema in CI on the real
tree, and real-tree violations are rejected. PENDING catalog identities are not registered events
and are not claimed as validated. Conflict check against the intended acceptance criteria: the
requirement's objective ("Create event registry, envelope schema and validation tooling") and rule
("Use only registered canonical events with the standard envelope") are met in this reading; the
broader statements that every domain's events are registered (domain DoD item 6, Catalog 31) belong
to the domain foundation requirements and to FIX-EVT-001 to 004 together, not to FIX-EVT-001's
AC-01. No material contradiction was found, so nothing is presented to the founder as a conflict;
the requirement file text is not edited.

| Criterion | Demonstrated by |
| --- | --- |
| AC-01 | `repository.contract.test.ts` under `pnpm test:contract` in the PR workflow (positive and real-tree negative cases); `pnpm events:validate` in Phase 3 |
| AC-02 | section 1.17; `pnpm test:architecture` with the new rule; dependency assertions in `index.test.ts` |
| AC-03 | the real-tree negatives, the fixture negatives, the naming negatives and the fail-open probes |
| AC-04 | Phase 3 root checks (section 1.19) |
| AC-05 | `contracts/events/**`, root command, Turbo task, catalog pin `ajv: 8.20.0` (D4) with its dependency review, READMEs, Catalog/IDS/Roadmap reconciliation; no environment change; `pnpm secrets:scan` and a scan of new or modified files |
| AC-06 | section 3 completion report |
| DoD | the rows above plus sections 1.17 and 1.20; "no hidden decision": every open item is in section 1.21 |

### 1.19 Repository checks (Phase 3, run by the controller)

`pnpm install --frozen-lockfile`; `pnpm lint` (workspace validator, `secrets:scan`); `pnpm
format:check`; `pnpm typecheck`; `pnpm test`; `pnpm test:architecture`; `pnpm test:integration`
(no new suite; existing database suites need `DATABASE_URL`); `pnpm test:contract`; `pnpm
db:validate` (unchanged); `pnpm events:validate` (new); `pnpm contracts:validate` (does not exist;
FIX-API-002); `pnpm build`; `pnpm bundles:check`; `git diff --check`; `node
scripts/progress-metrics.mjs` and `--check`. Dependency review (D4, section 1.13.5): `pnpm why ajv`,
`pnpm audit --prod`, and the license and install-script listing of the added packages. A command
that does not exist is reported as such; no result is assumed.

### 1.20 Security, privacy and failure analysis

| Risk | Control |
| --- | --- |
| Sensitive payload content in errors or logs | issues carry code, pointer and keyword only; generic `AppError` message; no logging in the library |
| Schema-driven code execution or fetch | schemas are reviewed repository files compiled once at load; Ajv strict mode and meta-schema validation; no `loadSchema`, no `$data`, no remote or cross-file `$ref`, URN `$id` only; no API accepts a schema at runtime; files read only under the given roots (section 1.13.5) |
| Malformed or hostile input | the validator never throws; deep copy on success; `__proto__` and proxies tested |
| Silent version reinterpretation | exact `(event_type, version)` lookup; `EVENT_VERSION_UNSUPPORTED` |
| Publishing an event without a payload contract | PENDING events fail with `EVENT_TYPE_PENDING` |
| Two registry levels drifting | the subset check; status derived, never stored; manifests checked against the catalog |
| Personal data in the registered event | `CONFIDENTIAL`; references and consent facts only, no contact data; examples use fake UUIDs and illustrative values |
| Browser exposure | `platform/events` uses the Node.js preset (`ARCH_BROWSER_SERVER_IMPORT`); `@fixora/event-types` is type-only |
| Supply chain (D4) | one direct dependency, `ajv@8.20.0`, pinned exactly through the catalog and lockfile integrity hash; used only in `platform/events`; licenses, transitive set, install scripts and advisories reviewed and recorded (section 1.13.5); any finding outside the authorization stops the step for the founder |
| Secrets | none introduced |

### 1.21 Open decisions and open items

#### Open founder decisions

None.

#### Resolved founder decisions

| # | Decision | Resolution |
| --- | --- | --- |
| OD-1 | New third-party dependency `ajv` for `@fixora/platform-events` | **D4 (2026-10-23): APPROVED**, Ajv 8.20.0, pinned exactly, JSON Schema 2020-12, strict validation and security safeguards, no dynamic remote schemas; applied in sections 1.11, 1.13.5, 1.18, 1.19, 1.20. `yaml` and `ajv-formats` stay out of the plan (YAML subset port; two formats registered in code) |
| Phase 2 | Authorization of implementation | **D4 (2026-10-23): APPROVED** within the reviewed scope; section 1.0.4 |

#### Escalation triggers during Phase 2 (D4)

Phase 2 stops the affected step and escalates to the founder, instead of deciding, if it finds: a
need for any dependency other than `ajv@8.20.0` and its own lockfile-resolved transitive set; a
licensing, install-script or advisory finding under section 1.13.5; a material architecture
change; a change of requirement intent or acceptance criteria; any other new HIGH RISK category.

#### Open items (non-blocking; not decided here)

| # | Item | Owner |
| --- | --- | --- |
| O-1 | Actor-type vocabulary (`actor_type` is a free non-blank string) | Customer & Identity |
| O-2 | System actor identity for jobs and workers; relaxing `actor_id` would be an envelope change needing a founder decision | FIX-ID requirements / FIX-EVT-002 |
| O-3 | Machine enforcement of per-event market scope (needs a registry field Catalog 24 does not list) | founder, when proposed; meanwhile owning-domain producer tests |
| O-4 | `consent_type` and `scope` vocabularies | Customer & Identity |
| O-5 | FD-14 retention (placeholder `unresolved:FD-14`) | founder register |
| O-6 | FD-01 launch markets (relevant to which events carry a `market_id`) | founder register |

Hand-offs H-1 to H-4 are in section 1.13.3.

### 1.22 Expected untouched paths

`docs/05-platform/**` other than the three Catalog sections in R-1 to R-3; every other architecture
and governance document; `docs/05-platform/canonical-event-registry.yaml`; the requirement record;
`docs/progress/**`; `docs/adr/**`; domain `src/**` and every manifest; `platform/database/**`;
`platform/observability` source (only the R-6 test literal changes); every other platform package;
`apps/**` and every `.env.example`; `.github/**`.

### 1.23 Phase 1 validation

Only this record was changed in revision 4 (as in revision 3). No command could be run in this
session (no shell); the read-only searches in section 1.3 were made with the file-search tools, and
revision 4 additionally read the Automation Risk Policy section 4 and the root `package.json`
Node.js engine range. The controller records `git
status`, `pnpm format:check` (`docs/` is Prettier-ignored), `pnpm secrets:scan` and progress-metric
results. Nothing is staged, committed or pushed by this session.

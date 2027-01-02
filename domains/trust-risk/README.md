# @fixora/domain-trust-risk

Trust & Risk domain module. Owning PostgreSQL schema: `risk`. Specification:
[docs/04-domains/08-trust-risk.md](../../docs/04-domains/08-trust-risk.md).

> Own versioned policy, risk findings, incidents, complaints, claims, eligibility blocks, fraud signals, compliance decisions and manual overrides.

## Status

Skeleton created by FIX-REPO-004. FIX-RISK-001 (Trust & Risk: schema, aggregate and repository
foundation; record `docs/implementation/FIX-RISK-001-plan.md`) adds the first tables, in migration
`0010_risk-policy-foundation.sql` of `platform/database/migrations/`, and the domain model in
`src/domain/`:

- `value-objects/policy-scope.ts`: `PolicyScope`, the version scope of ADR-0010 PE-2 (Country,
  State, Market, Service Region; no trade node), refused with `POLICY_SCOPE_INVALID` and a
  `details.reason` code, never a value (D3). `actor-reference.ts` checks every stored actor with
  `actorViolation` of `@fixora/platform-events` (`user` or registered `system` only, D10);
  `identifiers.ts` holds the grammars the `risk` checks restate.
- `aggregates/`: Policy definition, Policy version (scope, values with governed placeholders kept
  as themselves, window, `v<n>` label, PE-12 state), Policy decision (the FIX-PLAT-006 D-5 record
  plus its identifiers; each snapshot within `MAX_POLICY_SNAPSHOT_BYTES`) and Retention hold
  (`legal` or `claim`, reason 1 to 1,000 characters, no expiry), each with a factory that checks
  its input before any statement, and the four repository interfaces beside them, in the
  FIX-ID-001 layout (`REPO_DOMAIN_LAYOUT` has no `domain/repositories/` leaf).
- `errors/risk-errors.ts`: `POLICY_SCOPE_INVALID` and `RISK_WRITE_REJECTED` (owner FIX-RISK-001)
  and the lifecycle, invariant and not-found codes of FIX-RISK-003 (its D3), each definition with
  its own `owner`; `risk-errors.contract.test.ts` pins every code's category, status and
  retryability (`pnpm --filter @fixora/domain-trust-risk test:contract`).
- `state-machines/` (FIX-RISK-003 D1 to D12): pure functions, the clock `at` an input, nothing
  read or written. `policy-version-state-machine.ts` holds the PE-12 table as frozen data (any
  other pair `POLICY_VERSION_TRANSITION_INVALID`); `policy-version-transitions.ts` the create
  guard, `editDraft`, `rollbackDraft`, `validate`, `approve`, `activate`, `retire` and `abandon`,
  each returning the ordered `PolicyVersionChanges` and a `TransitionRecord` for the audit row;
  `policy-values.ts` (PE-15, `readVersion` of `@fixora/platform-policy` as the authority),
  `separation-of-duties.ts` (PE-19 with the OD-0010-1 Development exception),
  `effective-window.ts` (PE-16 window and predecessor close), `scope-conflict.ts` (PE-7(a) and
  (b)), `retention-hold-state-machine.ts` (`ACTIVE -> RELEASED`, terminal, no expiry),
  `transition-reason.ts` and `actor-permissions.ts` (a `user` for every operation; retire also a
  listed system actor, none by default).
- `state-machines/policy-version-lifecycle.ts` and `retention-hold-lifecycle.ts` (FIX-RISK-003
  D9, D14, D15): the persistence of each transition, described under "Lifecycles" below, and
  `lifecycle-metrics.ts` (the refusal counter and log line).

### Lifecycles (FIX-RISK-003)

`createPolicyVersionLifecycle({ definitions, versions, logger, telemetry, systemActors?,
retireSystemActors? })` and `createRetentionHoldLifecycle({ holds, logger, telemetry,
systemActors? })` return the operations FIX-RISK-002's commands call, each inside the caller's
`Transaction`. They take the repositories as arguments, typed by the domain interfaces, and import
no infrastructure module, so only a module that imports the PostgreSQL write repository can change
a version's state (ADR-0010 PE-12; hand-off H-6). They write no audit row, outbox event,
permission or idempotency key (FIX-RISK-002, FIX-RISK-005).

- Policy version: `createDraft`, `rollback`, `editDraft`, `validate`, `approve`, `activate`,
  `retire`, `abandon`. Each checks the actor first (`RISK_ACTOR_NOT_PERMITTED` before any
  statement), loads (`POLICY_VERSION_NOT_FOUND`) and refuses a loaded version different from the
  expected one with the platform `VERSION_CONFLICT` before any write. `activate` and `retire` then
  run `serialiseLifecycle`, reload the target, check the expected version again and read the
  policy's `ACTIVE` versions, so two concurrent transitions of one version end in
  `VERSION_CONFLICT` and two of one policy serialise (under REPEATABLE READ the later one is the
  retryable `DATABASE_SERIALIZATION_FAILURE`). The pure transition then decides and its writes are
  applied in order (an activation's predecessor close first, in the same transaction). Each
  returns the saved target and the frozen `TransitionRecord` for the audit row. `createDraft`
  needs the name among the declared code definitions (`POLICY_NOT_DECLARED`) and a registered
  definition row (`POLICY_DEFINITION_NOT_FOUND`).
- Separation of duties (PE-19): the creator is the only author of a version's values. Only the
  creator edits a draft, and only the creator rolls back a version that was never approved;
  anyone else is `RISK_ACTOR_NOT_PERMITTED` (`actorType: 'user'`). So the approver, who must
  differ from the creator outside the Development exception, never approves values it wrote. An
  approved version may be rolled back by any `user`, who becomes the new draft's creator.
- Retention hold: `place` and `release` only. `RELEASED` is terminal (a second release is
  `RETENTION_HOLD_TRANSITION_INVALID`), both need a `user` and a reason, and no hold expires. A
  release stamped before the placement (clock skew between instances) is recorded at the
  placement instant, so `retention_holds_released_at_check` never refuses it.
- Codes (D3): `POLICY_VERSION_TRANSITION_INVALID`, `POLICY_VERSION_IMMUTABLE`,
  `POLICY_VERSION_VALUES_INVALID`, `POLICY_APPROVAL_SEPARATION_REQUIRED`,
  `POLICY_EFFECTIVE_WINDOW_INVALID`, `POLICY_SCOPE_CONFLICT`, `RISK_TRANSITION_REASON_REQUIRED`,
  `RISK_ACTOR_NOT_PERMITTED`, `POLICY_NOT_DECLARED`, `POLICY_DEFINITION_NOT_FOUND`,
  `POLICY_VERSION_NOT_FOUND`, `POLICY_DECISION_NOT_FOUND` (raised by FIX-RISK-002),
  `RETENTION_HOLD_NOT_FOUND` and `RETENTION_HOLD_TRANSITION_INVALID`. Their `details` carry only
  closed-set codes, declared parameter names, counts and `v<n>` labels.
- Dropping a parameter from a draft (FIX-RISK-001 hand-off H-2): `editDraft` changes or adds
  values and never deletes one, because no value row is ever deleted. A draft that holds a
  parameter the code definition does not declare fails validation (`extra-parameter`); abandon it
  and create a new draft without that parameter.
- Observability (D15): every refusal (a non-retryable `AppError`) is logged once at `warn` with
  `error_code`, `operation`, `policy_name` and `policy_version_id` (holds: `hold_id`,
  `hold_kind`), never a value, reason, subject or caller-supplied name, and counted on
  `trust_risk.policy_transition.refused` (labels `operation`, `error_code`). Serialization and
  availability failures are not refusals and are not counted.

The PostgreSQL repositories are in `src/infrastructure/repositories/` (D5, D8, D9, D11), every
method on the caller's `Transaction`, every table named `risk.<table>` (the transaction runs with an
empty `search_path`), every value bound, nothing logged:

- `policyDefinitionRepository`: `register` (`ON CONFLICT (name) DO NOTHING`; `registered` or
  `already-registered` with the stored row), `findByName`, and `list` (FIX-RISK-002 D9; by name
  `COLLATE "C"`, the order of a JavaScript sort whatever the database collation).
- `policyVersionReadRepository` (`policy-version-read-repository.ts`, FIX-RISK-002 D9): the
  `SELECT` statements only: `load`, `findByLabel`, `listByPolicyAndState` (the resolution read),
  `listByPolicy` (every state, by number) and `listActiveWithPlaceholders(at)` (the `ACTIVE`
  versions in force at `at` that hold a governed placeholder, by policy name `COLLATE "C"`). Queries,
  the `PolicySource` adapter and `EvaluatePolicy` import this module, never the write repository
  (ADR-0010 PE-12).
- `policyVersionRepository`: `createDraft` allocates `v<n>` from the definition row's counter
  (an `UPDATE` of `last_version_number + 1` with `RETURNING`), so creates for one policy serialise
  and every scope shares one sequence, then inserts the version and its values in one statement
  (`jsonb_each`); `replaceDraftConditions` upserts values (never deletes one) after a versioned
  touch of the row that applies only to a `DRAFT`, so a version that has left `DRAFT` is refused
  even with no value given; the reads of `policyVersionReadRepository`, which it builds on (its
  exports and behaviour unchanged by the FIX-RISK-002 split); `save` writes only state, window, approval and lifecycle timestamps through
  `versionedUpdate`, and reports the exclusive-activation guard as `POLICY_SCOPE_CONFLICT`
  (`details.rule` `exclusive-scope`, the database error on `cause`; FIX-RISK-003 D9);
  `serialiseLifecycle` sends exactly the activation-guard bump
  (`SET activation_guard = activation_guard + 1`) on the definition row, so activations and
  retirements of one policy serialise.
- `policyDecisionRepository`: `append` (`ON CONFLICT DO NOTHING` with both unique indexes as
  arbiters, so a concurrent repeat carrying the caller's decision id also waits and reads the
  stored decision; `recorded` or `already-recorded`, PE-22), `load`, `findByOperationId`
  (FIX-RISK-002 D9, the `EvaluatePolicy` repeat lookup); policy name and `v<n>` by join.
- `retentionHoldRepository`: `place` (no `placedAt`: the database time at the millisecond),
  `load`, `save` through `versionedUpdate`, `isHeld` (at least one `ACTIVE` hold names the subject)
  and `listActiveBySubject`.
- Each repository that writes an actor is also built by a factory (`createPolicyVersionRepository`,
  `createPolicyDecisionRepository`, `createRetentionHoldRepository`) taking the system-actor
  registry; the exported instances use `SYSTEM_ACTORS`. Every written actor is checked with
  `actorViolation` at the write boundary (ADR-0012 R3 to R5), whether or not the caller went
  through an aggregate factory; the suites build theirs with a test registry.
- `sql.ts`: `translateWriteFailure` (a constraint violation or refused statement, a `risk` guard
  trigger included, becomes `RISK_WRITE_REJECTED` with the database error on `cause`; serialization
  and availability failures pass through unchanged and stay retryable) and
  `isExclusiveActivationConflict`, true for a `POLICY_SCOPE_CONFLICT`, `RISK_WRITE_REJECTED` or
  `DATABASE_CONSTRAINT_VIOLATION` whose cause names `policy_versions_exclusive_active` (PE-7(a),
  D7). The lifecycle guards of migration `0013` (FIX-RISK-003 D13: legal PE-12 state pairs only,
  an approval on every `APPROVED` or `ACTIVE` version, a `RELEASED` hold never reopened) surface as
  `RISK_WRITE_REJECTED` with their constraint name on `cause`. A stale save is the
  platform `VERSION_CONFLICT`; an absent row is `undefined` from `load`, `findByName` and
  `findByLabel` (the not-found codes are FIX-RISK-003's), and a save of an id that was never stored
  is `RISK_WRITE_REJECTED`.

Tests: `pnpm --filter @fixora/domain-trust-risk test` (unit, hermetic) and `test:integration` (the
repository suites against the dedicated database named by `DATABASE_URL`, in the FIX-ID-001
pattern of `domains/README.md` "Repository tests": `schema`, the four repositories,
`exclusive-activation`, which races two activations behind a barrier at READ COMMITTED and
REPEATABLE READ, and `lifecycle-guards` (FIX-RISK-003 D9 and D13: every state pair of PE-12, the
approval check, the terminal release, the trigger order and `serialiseLifecycle`)), and the
FIX-RISK-003 lifecycle suites `policy-version-lifecycle`, `retention-hold-lifecycle` and
`lifecycle-concurrency` (the lifecycles over the real repositories, with the AC-06 fault injected
after the predecessor write and the AC-09 races behind a barrier).
`lifecycle.test-support.ts` builds the lifecycles with a memory log sink and telemetry exporter.
`risk.test-support.ts` is a domain-local copy of the generic helpers of
`customer-identity`'s `identity.test-support.ts`; `policy-fixtures.test-support.ts` builds policies
and versions through the repositories.

### Application layer (FIX-RISK-002)

FIX-RISK-002 (record `docs/implementation/FIX-RISK-002-plan.md`) builds the application layer in
three parts. Part A, the policy source and its foundations:

- `domain/value-objects/subject-path.ts`: `assertSubjectPath`, the ADR-0010 PE-3 subject path
  (every ancestor of the deepest geography level present, the level formats of `PolicyScope`, a
  trade as an identifier); anything else is a `TypeError` raised before any statement (D8).
- `domain/state-machines/policy-resolution.ts`: the pure resolver (D8). `resolveCandidates`
  applies PE-4 (state `ACTIVE`, `effective_from <= at < effective_to`, every node absent or equal
  to the subject's with its stored ancestors; a matching node under a moved ancestor fails
  closed), PE-5 (one candidate whose (geography depth, trade depth) rank is at least every other's;
  otherwise `ambiguous`, never "first row wins") and PE-6 (the winner's values whole).
  `resolveEffectiveVersion` turns a moved ancestor or an ambiguity into `POLICY_UNRESOLVED` with an
  internal cause naming the `v<n>` labels and one `error` line (`trust-risk policy resolution
fault`: `policy_name`, `fault`, `versions`). Trade candidates exist only in its unit table
  (PE-2 refuses stored trade scopes; FIX-RISK-003 H-7).
- `application/queries/policy-source.ts`: `createTrustRiskPolicySource({ logger, telemetry,
declared?, read? })`, the production `PolicySource` of `@fixora/platform-policy` (D8), in two
  forms: `forDatabase(database)` opens one read transaction per call (the port, and what the
  contract suite drives), `forTransaction(tx)` reads in a transaction the caller holds
  (`EvaluatePolicy`). The path check runs first and is never mapped; any read failure other than
  the resolver's `POLICY_UNRESOLVED`, a `DATABASE_*` code included, is rethrown as
  `POLICY_SOURCE_UNAVAILABLE` with the cause kept; nothing is cached (PE-23). Lookups are counted on
  `trust_risk.policy_source.lookup` (`result`: `found`, `none`, `conflict`, `error`).
- `domain/value-objects/policy-context-schema.ts` (D14, PE-25): the closed policy-context schema
  subset (identifiers, enumerations, numbers, booleans, dates, lists of these and nested objects;
  `additionalProperties: false`; no free-text string; no property name holding `name`, `email`,
  `phone` or `address`), `policyContextSchemaFaults`, `readPolicyContextSchema` and
  `checkPolicyContext` (`POLICY_CONTEXT_INVALID` with a closed `details.violation`, no value).
- `domain/value-objects/declared-policies.ts` (D7, PE-17): `createDeclaredPolicies(entries)`, the
  intake of `{ definition, contextSchema }` entries a composition root collects; a definition not
  from `definePolicy`, a repeated name or a schema outside the subset is a `TypeError`.
- Codes (D18, owner FIX-RISK-002): `POLICY_CONTEXT_INVALID` (VALIDATION 422) and
  `POLICY_DECISION_OPERATION_MISMATCH` (CONFLICT 409); `RISK_TRANSITION_REASON_REQUIRED` gains
  `details.reason` `fixed-reason-required` (`fixedTransitionReason`, FIX-RISK-003 H-5).
- Tests: the unit tables of the resolver, the path, the schema and the intake, the adapter over
  read doubles, and `policy-source.integration.test.ts` (geography resolution over committed rows
  created only through the lifecycle units, PE-21, and the port-level contract cases of
  `@fixora/platform-policy/testing` against the adapter, AC-08) and
  `policy-version-read-repository.integration.test.ts`.

Part B, the commands, the queries and the facade:

- `application/commands/permissions.ts` (D3; ADR-0010 PE-18; ADR-0012 R11, R12, R16, R17): ten
  permissions declared with `definePermission` (owner `trust-risk`, intended holder
  `platform_admin`): `policy-version.create`, `.validate`, `.approve`, `.activate`, `.retire`
  (retire also abandons), `policy-version.read` (`GetEffectivePolicy`, `ListPolicies`,
  `ListPolicyVersions`), `policy-decision.read`, `retention-hold.place`, `.release` and `.read`.
  `PERMISSION_TABLE` holds each key's resource type (`policy_version`, `policy_decision`,
  `retention_hold`, or none where the request names no existing resource, R17), its holder and its
  operations; a unit test holds every descriptor equal to it. The `identity.permissions` rows are
  FIX-RISK-005's (H-9).
- `application/commands/command-support.ts` (D2, D5, D19): every command and query is a frozen
  descriptor `{ name, permission, resource(input), handle(tx, input) }` that runs inside the
  route's transaction; the route authorizes with `permission` and `resource` (ADR-0011 S5). One
  `trust_risk.command` line per outcome (`domain=trust-risk`, `operation`, `result` `ok` /
  `refused` / `failed`, `error_code`, and `policy_name`, version or hold id where known; never a
  value, context, subject or reason) and the counter `trust_risk.command.failed` (`command`,
  `error_code`). The audit writer (`recordAuditEvent` by default), the clock and a test-only
  `systemActors: { registry, keys, evaluateKeys? }` are injected.
- Lifecycle commands (D4, D5), one module each, calling the FIX-RISK-003 lifecycle and writing one
  audit row in the same transaction (action = the permission key, resource the version, the reason
  where required, `before`/`after` summaries `{ state, operation, policyName, policyVersion }`):
  `CreatePolicyVersion` (actor, declared name, scope and values checked before any write; the
  declared definition registered on first use, never re-owned: `RISK_WRITE_REJECTED`),
  `ValidatePolicyVersion` (the code definition from the declared set; the placeholders' decision
  references in `after`), `ApprovePolicyVersion` (`environment` and `approverIsSoleHolder` as route
  input; `selfApproval: true` only for the OD-0010-1 Development self-approval),
  `ActivatePolicyVersion` (the window and the closed predecessor's `v<n>` in `after`) and
  `RetirePolicyVersion` (`retire` for `ACTIVE`, `abandon` for a never-`ACTIVE` version; a system
  actor only when listed in `RETIRE_SYSTEM_ACTOR_KEYS`, empty until FIX-RISK-004, and only with
  `EFFECTIVE_WINDOW_CLOSED`, else `fixed-reason-required`, H-5). Each imports the PostgreSQL write
  repository itself (ADR-0010 PE-12; D16).
- Hold commands (D6, FD-14 F-6): `PlaceRetentionHold` and `ReleaseRetentionHold`, a `user` with a
  reason, audited with `{ state, kind }` summaries and the reason. A subject id has one spelling
  everywhere (`subjectReference`): a uuid-shaped id is lower-cased and an id with surrounding
  whitespace is a `TypeError`, so a hold and the hold query always match.
- `EvaluatePolicy` (`application/commands/evaluate-policy.ts`, D10; PE-22, PE-25; ADR-0011 S3):
  request checks before any statement (`POLICY_NOT_DECLARED`, `TypeError`s, `POLICY_CONTEXT_INVALID`;
  `application/queries/evaluation-request.ts`), then one transaction of its own: a repeated
  operation id answers from the stored decision when the policy, subject, scope and context match
  (`domain/value-objects/canonical-json.ts`, since `jsonb` reorders keys) and is
  `POLICY_DECISION_OPERATION_MISMATCH` otherwise; else `evaluatePolicy` over the
  transaction-bound adapter with the clock read once, the decision appended with
  `service_version` and the unit of work's request, correlation and causation ids, an audit row
  `policy-decision.record` for `deny` and `review`, commit. Counters
  `trust_risk.policy_decision.recorded` (`outcome`) and `trust_risk.policy_evaluation.failed`
  (`error_code`). A `system` actor is admitted only when listed in `EVALUATE_SYSTEM_ACTOR_KEYS`
  (ADR-0012; two of them are limited to named policies in `evaluate-policy.ts`, and the requirement-set read to its own), else `RISK_ACTOR_NOT_PERMITTED` before any statement (H-14).
- Queries (`application/queries/`, D11): `GetEffectivePolicy` (path check before any read, the
  resolver, `{ effective: null }` when none applies, values whole with placeholders as
  references), `GetPolicyDecision` (`POLICY_DECISION_NOT_FOUND`), `ListPolicies` (declared and
  registered policies by name in byte order, with their `ACTIVE` labels and, since FIX-MGMT-004
  D-2, each declared policy's parameter kinds by name, `null` when not declared here; structure,
  never a value), `ListPolicyVersions`
  (every state, by number, no values), `GetRetentionHolds` (`held` and the `ACTIVE` holds without
  reasons or actors; any failure throws; the answer is a snapshot with no check-then-act guarantee
  against a hold placed after it returns, OD-RISK-002-04 and H-15) `listActivePolicyValues` (the versions in force of an allowlisted policy, G-SVC-006-1) and `previewPolicy` (the evaluation without persistence;
  on the facade since FIX-FUL-007: its first caller is Fulfillment's visit allowance; behind the staff route `previewPolicy` with `policy.preview` since FIX-RISK-014, which closes the permission half of H-12; it evaluates the version in force, never a draft, G-RISK-014-1). `ListPolicyVersions` is the staff route `listPolicyVersions` (FIX-RISK-014). `policy-health.ts`: `countPoliciesWithActivePlaceholder` and the
  sampler of the gauge `trust_risk.policy.placeholder_active` (D19).
- `contracts/public.ts` (D7, D12, D19): `createTrustRiskFacade({ database, declared, logger,
telemetry, serviceVersion, clock?, systemActors? })` returning `{ evaluatePolicy,
getRetentionHolds }`, each in its own transaction on the given `Database`, never the caller's
  (ADR-0011 T2); `createDeclaredPolicies`; `samplePolicyHealth`. It imports no `Transaction` and
  re-exports no module that does (`public-facade.test.ts`, AC-12). The commands, queries and
  permissions are not exported in Wave 1 (FIX-RISK-005, H-8).
- Tests: unit tests of the permissions table, the runtime, the canonical comparison, the queries
  over read doubles and the facade; integration suites `policy-commands`, `evaluate-policy`,
  `retention-hold-commands` and `policy-queries` (versions only through the commands, PE-21;
  fixture policies declared in the test files).

Part C, the wiring, the four ADR-0010 checks and the documents:

- Composition roots (D7, D19): `apps/api/src/policy-definitions.ts` and
  `apps/worker/src/policy-definitions.ts` list the declared code policies (empty in Wave 1); each
  bootstrap passes them through `createDeclaredPolicies` before anything opens, so an invalid entry
  stops the deployable, and logs the count (`declared_policies`). The worker samples
  `samplePolicyHealth` at its dispatch poll interval, one sample at a time, drained before close.
- Checks of which FIX-RISK-002 is the single owner (ADR-0010 Verification): `ARCH_POLICY_PURITY`
  (PE-23), `ARCH_POLICY_VERSION_WRITE_IMPORT` (PE-12: only the five lifecycle command modules, the
  module itself and test files import `infrastructure/repositories/policy-version-repository`) and
  `ARCH_POLICY_DEFINITION_SNAPSHOT` (PE-17, PE-25) in `pnpm test:architecture`;
  `scripts/contracts/policy-definitions-history.test.mjs` (a snapshot entry on `origin/main` never
  changes or disappears) and `src/domain/value-objects/policy-context-schemas.contract.test.ts`
  (the PE-25 shape of every file under `contracts/schemas/policy-context/`, vacuous until a policy
  is declared). See `tests/architecture/README.md` and `contracts/README.md`.
- `src/policies/`: where a domain declares a code policy (ADR-0010 PE-17), flat `.ts` modules
  admitted by the workspace validator; none exists in Wave 1.

#### Permissions (ADR-0010 PE-18; ADR-0012 R11, R12, R16, R17)

Declared in `application/commands/permissions.ts` (`PERMISSION_TABLE`), owner `trust-risk`. The
`identity.permissions` rows and their `platform_admin` links are FIX-RISK-005's (H-9). The facade
operations declare none: the caller is another domain whose own route authorized its action.
`PreviewPolicy` declares `policy.preview` (no resource type, `platform_admin`, migration `0085`) for its
staff route (FIX-RISK-014 D-9); its facade callers are not authorised on it. The later keys are listed
in each section below.

| Key                       | Resource type     | Intended holder  | Operations                                                 |
| ------------------------- | ----------------- | ---------------- | ---------------------------------------------------------- |
| `policy-version.create`   | none              | `platform_admin` | `CreatePolicyVersion`                                      |
| `policy-version.validate` | `policy_version`  | `platform_admin` | `ValidatePolicyVersion`                                    |
| `policy-version.approve`  | `policy_version`  | `platform_admin` | `ApprovePolicyVersion`                                     |
| `policy-version.activate` | `policy_version`  | `platform_admin` | `ActivatePolicyVersion`                                    |
| `policy-version.retire`   | `policy_version`  | `platform_admin` | `RetirePolicyVersion` (retire and abandon)                 |
| `policy-version.read`     | none              | `platform_admin` | `GetEffectivePolicy`, `ListPolicies`, `ListPolicyVersions` |
| `policy-decision.read`    | `policy_decision` | `platform_admin` | `GetPolicyDecision`                                        |
| `retention-hold.place`    | none              | `platform_admin` | `PlaceRetentionHold`                                       |
| `retention-hold.release`  | `retention_hold`  | `platform_admin` | `ReleaseRetentionHold`                                     |
| `retention-hold.read`     | none              | `platform_admin` | `GetRetentionHolds`                                        |

"None" means the request names no existing resource (create, place) or reads a catalogue, which
R17 cannot bind to one. Listing `platform_admin` for the hold permissions does not decide FD-14
F-6 (who may place or release a hold).

#### Codes and observability

- Codes the application layer raises: FIX-RISK-001 and FIX-RISK-003 codes (`RISK_ERRORS`),
  `POLICY_CONTEXT_INVALID` and `POLICY_DECISION_OPERATION_MISMATCH` (owner FIX-RISK-002),
  `POLICY_UNRESOLVED` and `POLICY_SOURCE_UNAVAILABLE` of `@fixora/platform-policy`, the platform
  `VERSION_CONFLICT` and `DATABASE_*` codes. `risk-errors.contract.test.ts` pins every domain code.
- Logs: `trust_risk.command` (one line per command and query outcome), the FIX-RISK-003 refusal
  line, the resolver's `trust-risk policy resolution fault` and `trust-risk policy health sample
failed`; never a value, context, subject, hold reason or personal data.
- Metrics (closed labels, no policy name): `trust_risk.command.failed` (`command`, `error_code`),
  `trust_risk.policy_decision.recorded` (`outcome`), `trust_risk.policy_evaluation.failed`
  (`error_code`), `trust_risk.policy_source.lookup` (`result`) and the gauge
  `trust_risk.policy.placeholder_active`; every recorder swallows a telemetry fault.
- Correlation: the unit of work's request, correlation and causation identifiers on decision and
  audit rows.

No route is added (FIX-RISK-005). `manifest.yaml` is unchanged until the
owner's specification amendment (OD-RISK-002-01): its `owns.entities` line
follows the specification section 3 amendment for `RetentionHold` (PR #160). No policy definition,
version, value or decision is created by this domain: every evaluation of a policy no one has
activated fails closed with `POLICY_UNRESOLVED`.

### Events and the effective-date job (FIX-RISK-004)

- **Published.** `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED` v1 are registered
  (`contracts/events/trust-risk/`; constants and payload types in `src/contracts/events.ts`).
  `ActivatePolicyVersion` and `RetirePolicyVersion` take a required `outbox` and append their event
  with `outbox.append` after the state change and the audit row, in the same transaction (ADR-0010
  PE-20); a failed append or a payload the contracts refuse rolls all three back. The payload holds
  the version id, policy name, `v<n>`, the exact scope (every level, `null` when absent), the
  window, and either the predecessor whose window the activation closed or how the version was
  retired (`command`, `effective_window_closed`); never a value, reason text or person. The envelope
  carries the transition's actor (`user` or the job's `system` actor), the unit of work's
  correlation and the scope's market, else `null`. Abandoning a never-`ACTIVE` version writes no
  event (decision D3). Builders: `src/application/commands/policy-version-events.ts`.
- **The job.** `PolicyEffectiveDateActivation` (`policy-effective-date-activation.ts`, exported as
  `createPolicyEffectiveDateJob`) runs on the FIX-DATA-007 scheduler of `fixora-worker`. Each run
  retires at most 100 `ACTIVE` versions whose `effective_to` has passed, one transaction each,
  through `RetirePolicyVersion` as the registered system actor
  `trust-risk.policy-effective-date-activation` with `EFFECTIVE_WINDOW_CLOSED`. That actor is the only
  one `RetirePolicyVersion` accepts (`RETIRE_SYSTEM_ACTOR_KEYS`), and only for a version whose window
  has closed (`RISK_ACTOR_NOT_PERMITTED` otherwise). A version another path retired first is skipped;
  a failure rolls back that version only, is logged at `error` with its id and counted, and the run
  goes on. Housekeeping only: resolution reads the window (PE-4), so correctness never waits for it.
- **Consumed.** None in Wave 1. The five events of specification section 10 (`SAFETY_ESCALATED`,
  `WORK_COMPLETED`, `PAYMENT_CAPTURED`, `CREDENTIAL_EXPIRED`, `REVIEW_SUBMITTED`) are published by
  later waves, whose requirements add the consumers; `USER_REGISTERED` is not consumed because the
  founder decided on 2026-11-02 that registration is not risk-screened in Wave 1 (ADR-0011
  OD-0011-1). `manifest.yaml` keeps `consumes` equal to section 10, as the workspace validator
  requires, with a comment saying the same.
- **Observability.** `trust_risk.policy_version.retired` (`path`: `window`, counted by the job after
  each commit; `path=command` is counted by the FIX-RISK-005 route after its commit, never inside the
  command's transaction, hand-off H-3),
  `trust_risk.policy_effective_date.failed` (`error_code`), the business-health gauge
  `trust_risk.policy_version.window_closed_active` (zero after a healthy run), one
  `policy effective-date run finished` line per run; the scheduler records duration and outcome.

### Authoring routes (FIX-RISK-005)

- **Composition-root entry.** `@fixora/domain-trust-risk/application` (`src/contracts/application.ts`,
  decision D1, closing FIX-RISK-002 hand-off H-8) is imported only by `apps/*`: `createTrustRiskApplication`
  with the request-pool database, the declared policies, the logger, the telemetry and a required
  outbox returns `commands` (the seven lifecycle and hold commands, each `(tx, input)` in the route's
  transaction), `queries` (`listPolicies`, `getPolicyVersion`, `getPolicyDecision`,
  `getRetentionHolds`, each on its own transaction), the closed request readers `requests` and
  `observations.retiredByCommand`. Responses use the API contract's snake_case names
  (`src/application/queries/responses.ts`); the retire response says whether it retired or abandoned
  (`operation`).
- **`GetPolicyVersion`** (`src/application/queries/get-policy-version.ts`; specification section 8 as
  amended by PR #187): one version's state, stored scope path, window and own values, placeholders kept
  as `{ kind: 'unresolved', decision }`, never an actor id.
- **The audited hold read.** The administrator's `getRetentionHolds` writes one audit row
  (`retention-hold.read`, the subject reference, `after { held, count }`) in its own transaction;
  the answer has no reason or placing actor.
- **New codes.** `RISK_REQUEST_INVALID` (VALIDATION 400; `details.fields` names fields, never values)
  from the request readers of `src/application/commands/request-bodies.ts`, and
  `RISK_INPUT_SOURCE_UNAVAILABLE` (INTERNAL 503, retryable; `details.source` `geography` or
  `sole-holder`) when a fact the route reads as command input cannot be read. `POLICY_SCOPE_INVALID`
  gains the `details.reason` `unknown-node` (the route found no Market or Service Region of that id
  and level). Trust & Risk declares no port: the route reads both facts (ADR-0011 S4).
- **Subject of a new hold (amendment of 2027-01-02).** The place route takes a `user` or a `property` by
  uuid and asks the owning domain if it exists: `RETENTION_HOLD_SUBJECT_UNKNOWN` (VALIDATION 422).
- **Rows.** The ten permissions land in the Customer & Identity migration `0020_identity-risk-permissions.sql`,
  held by `platform_admin` only; who may place or release a hold beyond that is open (FD-14 F-6).

### Eligibility blocks (FIX-RISK-010)

- **What a block is.** `risk.eligibility_blocks` (migration `0034_risk-eligibility-blocks.sql`): a plain
  subject reference (`technician` or `contractor`, no foreign key), a closed reason code
  (`CREDENTIAL_EXPIRED`, `INSURANCE_EXPIRED`, `MANUAL_STAFF_BLOCK`), the source event and cause, a status
  (`ACTIVE`, `CLEARED`; `EXPIRED` is in the closed set and never written), the actors and a closed clear
  reason (`CREDENTIAL_RENEWED`, `ISSUED_IN_ERROR`, `MANUAL_STAFF_CLEAR`). No free text, no credential code, **no
  duration**: none is decided (plan D-5), so a block lasts until a person clears it and the
  `EligibilityBlockExpiration` job is not built. Content is fixed after insert; only `ACTIVE -> CLEARED`;
  never deleted.
- **Commands** (`create-eligibility-block.ts`, `clear-eligibility-block.ts`; route-less until FIX-RISK-014):
  audit `risk.eligibility-block.create` / `.clear`, event after the audit row, nothing on a replay. A person
  may only use `MANUAL_STAFF_BLOCK`, only the system actor `trust-risk.credential-expired` may use a
  credential code, and no system actor clears.
- **Consumer** `trust-risk.credential-expired` (`credential-expired-consumer.ts`): one block per event on the
  technician (or the contractor for company-held credentials), reading four fields and no credential code.
- **The block query Supply reads**: `createEligibilityBlockStateReader` from the public entry answers
  `CLEAR`, `BLOCKED` or `UNKNOWN` (never throws; only `CLEAR` passes, `isBlockClear`), in a transaction of its
  own. `fixora-api` and `fixora-worker` compose Supply's `EligibilityBlockPort` over it. A block outranks any
  ranking: ask before reading any ranking input, and again on every evaluation.
- **The open-claim query Commerce reads (G-COM-004-3)**: `createOpenClaimStateReader` from the public entry
  answers `NONE`, `OPEN` or `UNKNOWN` for one work order (never throws; only `NONE` lets a payout through).
- **Staff routes (FIX-RISK-014).** `POST /api/v1/manage/eligibility-blocks` (`createEligibilityBlock`) is a
  staff power action (a sign-in within 15 minutes, OD-W8-24 A) that creates a `MANUAL_STAFF_BLOCK` on a
  technician or contractor Supply knows (read on the decision pool by `apps/api/src/composition/block-subject.ts`;
  unknown is `ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN`) with **a person's reason**, required for every `user` and
  written to the audit row only (never the block, event, answer or a log). A replay by operation id compares
  the creating actor (`RISK_WRITE_REJECTED` otherwise). A subject has at most one `ACTIVE` manual staff block (partial unique index of migration `0086`; a second create is `ELIGIBILITY_BLOCK_ALREADY_ACTIVE`, 409). `GET /api/v1/manage/eligibility-blocks` and
  `GET /api/v1/manage/manual-overrides` (`?subject_type=&subject_id=`) are the audited staff reads. Clearing
  stays the override.
- **Staff read** `GetEligibilityBlocks` (`application` entry, audited with a count). Permissions
  `risk.eligibility-block.create`, `.clear` (resource type `eligibility_block`) and `.read`, held by
  `platform_admin` only (`0035_identity-eligibility-block-permissions.sql`).
- **Events** `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED` v1, `INTERNAL` (plan D-12).

### Incidents (FIX-RISK-007)

- **What an incident is.** `risk.incidents` (migration `0068_risk-incidents.sql`): a safety or loss event
  during service, opened by a staff member (OD-W5-14): the work order and its service request as plain
  references (Service Execution ids, no foreign key), a reason code, the `trust-risk.incident-reasons`
  version that listed it, the time it occurred, the status `OPEN`, the opener and the operation id. No
  free text, no severity, no party id, no media or evidence. Born `OPEN`; never updated (no transition
  exists, OD-RISK-007-02); never deleted. Retention class `risk-incident` is deferred (OD-RISK-007-01).
- **The reason list** is the value of a version of the declared policy `trust-risk.incident-reasons`
  (`policies/incident-reasons.ts`, one `string-list` parameter): the founder and counsel approve it, the
  owner activates it. No code exists in code. With no ACTIVE version, a placeholder, an empty or malformed
  list, every open is `INCIDENT_REASONS_NOT_APPROVED`: fail closed.
- **Command** `OpenIncident` (`open-incident.ts`): a person only (any system actor is
  `RISK_ACTOR_NOT_PERMITTED`), the reason on the list in force (`INCIDENT_REASON_NOT_LISTED`), not in the
  future (`INCIDENT_OCCURRED_AT_INVALID`); audit `risk.incident.open` and `INCIDENT_OPENED` (v1,
  `CONFIDENTIAL`) in the caller's transaction; idempotent by operation id. It calls no other command or
  domain: no block, override, hold, finding or notification follows.
- **Routes** `POST /api/v1/manage/incidents` (`openIncident`; the route reads the work order from Service
  Execution's facade on the decision pool and passes the two ids as input), `GET /api/v1/manage/incidents/{incidentId}`
  (`getIncident`) and `GET /api/v1/manage/incidents?work_order_id=` (`listIncidents`), both reads audited.
  Permissions `risk.incident.open` and `risk.incident.read`, `platform_admin` only
  (`0069_identity-incident-permissions.sql`).

### Complaints (FIX-RISK-008)

- **What a complaint is.** `risk.complaints` (migration `0075_risk-complaints.sql`): a complaint about a job, the technician on it or the contractor on it
  (`subject_kind`), opened by a staff member (OD-W6-15 placeholder): the work order and its service
  request as plain references, the category code and the `trust-risk.complaint-categories` version that
  listed it, the status, the opener and the operation id. No free text, no severity, no party id, no
  media or evidence. `risk.complaint_transitions` holds one append-only row per step (the actor and the
  operation id). Content never changes; the status moves one step forward (database guard); nothing is
  deleted. Retention classes `risk-complaint` and `risk-complaint-transition` are deferred (OD-RISK-008-03).
- **The category list** is the value of a version of the declared policy `trust-risk.complaint-categories`
  (`policies/complaint-categories.ts`, one `string-list` parameter), read by `readCategoryList`: the
  founder and counsel approve it, the owner activates it. No code exists in code. With no approved list
  every open is `COMPLAINT_CATEGORIES_NOT_APPROVED`: fail closed.
- **State machine** (`domain/state-machines/complaint-state-machine.ts`, specification section 5):
  `OPEN -> TRIAGED -> INVESTIGATING -> RESOLUTION_PENDING -> RESOLVED -> CLOSED`, one command per step
  (`TriageComplaint`, `StartComplaintInvestigation`, `ProposeComplaintResolution`, `ResolveComplaint`,
  `CloseComplaint`; `advance-complaint.ts`). A step carries no content (OD-RISK-008-02); it checks the
  actor, the operation id (replay), the complaint (`COMPLAINT_NOT_FOUND`), the expected version
  (`VERSION_CONFLICT`) and the state (`COMPLAINT_TRANSITION_INVALID`) before any write.
- **Commands** `OpenComplaint` (`open-complaint.ts`) and the five steps: a person only, idempotent by
  operation id, audited (`risk.complaint.open`, `risk.complaint.<step>`); `COMPLAINT_OPENED` with the
  open and `COMPLAINT_RESOLVED` with the resolution (v1, `CONFIDENTIAL`) in the caller's transaction.
  None calls another command or domain: no block, override, hold, finding, payout effect or notification
  follows (FD-09).
- **Routes** `POST /api/v1/manage/complaints` (`openComplaint`; the route reads the work order through the
  incident route's Service Execution reader), `POST /api/v1/manage/complaints/{complaintId}/{triage,
investigate, propose-resolution, resolve, close}` (version-checked), `GET
/api/v1/manage/complaints/{complaintId}` and `GET /api/v1/manage/complaints?work_order_id=`, both reads
  audited. Permissions `risk.complaint.open`, `risk.complaint.advance` and `risk.complaint.read`,
  `platform_admin` only (`0076_identity-complaint-permissions.sql`).

### Claims (FIX-RISK-009)

- **What a claim is.** `risk.claims`, `risk.claim_evidence` and `risk.claim_transitions` (migration
  `0078_risk-claims.sql`): a claim of damage, injury or defective work opened by a staff member on a work
  order (plain references, no foreign key), optionally naming an incident of this schema; its evidence
  references (a work order or an incident by id, never a copy) and its steps. No free text, category,
  amount or party id (OD-W6-16). The machine of section 5, one step at a time, guarded by the schema;
  never deleted. Retention classes `risk-claim`, `risk-claim-evidence`, `risk-claim-transition` are
  deferred (OD-W6-14).
- **The outcome list** is the value of a version of the declared policy `trust-risk.claim-outcomes`
  (`policies/claim-outcomes.ts`, one `string-list` parameter): the founder, counsel and the broker approve
  it, the owner activates it. Until then every decision is `CLAIM_OUTCOMES_NOT_APPROVED`, so no claim is
  decided or closed and Commerce keeps the payout held: fail closed.
- **Commands** (`claim-commands.ts`): `OpenClaim`, `RecordClaimEvidence` (the first reference starts the
  gathering), `SubmitClaimForReview`, `DecideClaim` (in Production not by the opener; in Development and Staging one person may do both: OD-RISK-009-03, founder round 25), `StartClaimRemediation`,
  `CloseClaim`. A person only; the operation id is looked up first (replay or `RISK_WRITE_REJECTED`); the
  four steps are version-checked under a row lock. Audit `risk.claim.open`, `.evidence`, `.review`,
  `.decide`, `.remediation`, `.close`; events `CLAIM_OPENED`, `CLAIM_DECIDED`, `CLAIM_CLOSED` (v1,
  `CONFIDENTIAL`). No other command, consumer or domain is called: no block, override, hold or
  notification follows.
- **Reads** `GetClaim` (with evidence and steps) and `ListClaims` (one work order, or one state, oldest
  first), audited. **Job** `ClaimSLAMonitor` (`claim-sla-monitor.ts`, composed by the worker): counts per
  waiting state and the oldest age in one log line; no target, writes nothing.
- **Routes** under `/api/v1/manage/claims` (eight, staff only). Permissions `risk.claim.open`,
  `risk.claim.progress`, `risk.claim.decide`, `risk.claim.read`, `platform_admin` only
  (`0079_identity-claim-permissions.sql`).

### Fraud signals (FIX-RISK-011)

Record only (OD-W6-22 option A): a signal is a governed record a person can read, and **nothing follows
it** (invariant 6). Plan: `docs/implementation/FIX-RISK-011-plan.md`.

- **What is recorded.** Migration `0106_risk-fraud-signals.sql` (provisional number):
  `risk.payment_facts`, one row per consumed Commerce event (`AUTHORIZATION_FAILED`, `CAPTURE_DECLINED`,
  `CAPTURED`; the work order, the payment, the source event id, unique, and its instant), and
  `risk.fraud_signals`, one row per signal (`AUTHORIZATION_FAILED`, `CAPTURE_DECLINED`,
  `CAPTURED_AFTER_AUTHORIZATION_FAILURE`; unique by kind and source event; a composite foreign key to the
  fact it is derived from). Identifiers, closed codes and instants only: no amount, threshold, count or
  free text. Both tables refuse UPDATE, DELETE and TRUNCATE.
- **Consumers** (`fraud-signal-consumers.ts`): `trust-risk.payment-authorization-failed`,
  `trust-risk.payment-capture-failed` and `trust-risk.payment-captured`, each under `consumeOnce` as the
  system actor `trust-risk.fraud-signals` (registry 35), reading `work_order_id`, `payment_id` and the
  envelope's id and instant only; a malformed value is a `TypeError` before any write.
- **RiskSignalEvaluation** (`risk-signal-evaluation.ts`): run inside each consumer's transaction under a
  per-work-order advisory lock; records the fact, then each signal `signalsFor` makes due (order
  independent), with one audit row `risk.fraud-signal.record` per new signal. Not a scheduled job. No
  event, no other command, no other domain (`fraud-signal-consequence.architecture.test.ts`).
- **Staff read.** `GET /api/v1/manage/fraud-signals?work_order_id=` (`getFraudSignals`, permission
  `risk.fraud-signal.read`, platform_admin only, migration `0107`): newest first, at most 50, audited
  `risk.fraud-signal.read` with the count.
- **Not built.** Any threshold ("repeated N times", OD-RISK-011-01) or consequence (OD-W6-22 option B).
  Retention classes `risk-payment-fact` and `risk-fraud-signal` are deferred (OD-W6-14).

### Manual overrides (FIX-RISK-012)

- **The record** `risk.manual_overrides` (migration `0036`): kind, subject and contractor concerned, the block
  cleared, the closed clear reason, the person's reason (RESTRICTED; never in a log, event, error or answer),
  before and after, the related policy, the actor, the authority (permission and sign-in time) and the
  operation id. Never changed or deleted; one clear override per block.
- **`CreateManualOverride`** (`create-manual-override.ts`): a `user` only; refuses, before any write, a stale
  or missing sign-in (15 minutes, `requireRecentAuthenticationAt`), a blank reason, a person acting for the
  contractor concerned (membership by id, or the technician themselves: `OVERRIDE_CONTRACTOR_PERSON_REFUSED`)
  and any scope it cannot show (`OVERRIDE_SCOPE_UNKNOWN`, fail closed). A clear override clears the block
  through `ClearEligibilityBlock` in the same transaction; one audit row `risk.manual-override.create`.
- **Clear-reason pairing** (`CLEAR_REASON_PAIRING`, enforced under the row lock for every caller): a renewal
  clears only a credential block.
- **Reinstatement** (OD-SUP-003-02): the kind `TECHNICIAN_REINSTATEMENT` records the authority for a
  `SUSPENDED` technician who passed the eligibility check to return; `INACTIVE`/`REJECTED` start a new
  onboarding. It changes no Supply state (Supply's `SUSPENDED` to `ACTIVE` row is a hand-off); no route.
- **Route** `overrideEligibilityBlock` in `apps/api` (staff power action); the independence scope is read on the
  decision pool by `apps/api/src/composition/override-scope.ts`. **Read** `GetOverrideHistory` (no reason
  text, audited; route `getOverrideHistory`, FIX-RISK-014). Permissions `risk.manual-override.create` and `.read`, `platform_admin` only
  (`0037`). No event (`MANUAL_OVERRIDE_RECORDED` stays pending).

### Compliance decisions (FIX-RISK-013)

- **The policy** `trust-risk.technician-compliance` (`src/policies/technician-compliance.ts`, context schema
  `contracts/schemas/policy-context/trust-risk.technician-compliance.schema.json`): two list parameters,
  `requiredCredentialCodes` and `requiredSkillIds`, supplied by a policy version. The code holds **no
  credential, trade, insurance type or limit**: they are OD-W3-02 (counsel) and OD-W3-03 (broker), so no
  version exists and no requirement set exists. An empty credential list, or a blank or padded entry, is a
  `deny`. The definition is frozen once merged (`policy-definitions-history`): a coverage amount per
  insurance type would need a new definition name.
- **A compliance decision is a policy decision** (`risk.policy_decisions` through `EvaluatePolicy`; no table,
  no migration, no permission): policy name, `v<n>`, outcome, reason codes (`REQUIREMENT_SET_PUBLISHED`,
  `REQUIREMENT_SET_EMPTY`, `REQUIREMENT_SET_INVALID`), instant, the system actor
  `trust-risk.compliance-requirements`; a `deny` is audited. A failed evaluation records nothing (PE-22). No
  event is published.
- **The requirement-set read Supply uses**: `createComplianceRequirementsReader` from the public entry
  (`GetComplianceRequirements`). It evaluates at the global scope, reads the values of the exact decided
  version, and answers `REQUIREMENT_SET` (name, version number, codes, skill ids, decision id) or
  `NO_REQUIREMENT_SET` with a closed reason. It never throws and runs on the decision pool, never in the
  caller's transaction. **No active policy never yields a pass**: `fixora-api` and `fixora-worker` compose
  Supply's `EligibilityRequirementsPort` over it, and every answer but a set is `null`, which Supply reads as
  `NO_ACTIVE_REQUIREMENTS` (not eligible). `NO_REQUIREMENTS` is no longer composed by either deployable.

### Risk findings (FIX-RISK-006)

- **What a finding is.** `risk.risk_findings` (migration `0026_risk-findings.sql`) holds one row per recorded finding: a plain subject reference (for a
  Diagnosis safety escalation `diagnostic_case` and the case id), a closed `kind`
  (`SAFETY_ESCALATION`), a `severity` token, the policy version that classified it, the source event
  and cause, a closed `status` (`OPEN`, `ACKNOWLEDGED`, `CLOSED`), the recording actor and a `version`.
  It holds no case content: no answer, transcript, media reference, reason text or payload. Findings
  reference, never copy. A row is never deleted and its content never changes (database guards); only
  `status`, `version` and `updated_at` do. Retention is open (OD-RISK-006-01); nothing expires.
- **Severity is a governed placeholder.** The hazard categories and the scale are the founder's
  (OD-W2-04), so the only accepted severity is `unclassified` (`RISK_SEVERITY_VALUES`), and a
  finding names a policy version exactly when it is classified (`risk_findings_classification_check`).
  Every finding is queued for review. Nothing here acts on a finding: it never triggers adverse
  action by itself (invariant 6).
- **`RecordRiskFinding`** (`record-risk-finding.ts`): audit `risk.finding.record` and
  `RISK_FINDING_CREATED` in the caller's transaction; idempotent by operation id and by kind, subject
  and cause (a replay writes no audit row and no event); the actor is a user or the registered system
  actor `trust-risk.safety-escalated`, no other. It has no create route; a reviewer record route is
  proposed amendment A-5, and the finding status transitions are A-4 (`docs/implementation/FIX-RISK-006-plan.md`).
- **The consumer** `trust-risk.safety-escalated` (`safety-escalated-consumer.ts`; specification
  section 10): one finding per `SAFETY_ESCALATED` event under `consumeOnce`, with the event id as the
  operation id and the Diagnosis analysis id as the cause. It reads the payload through the registered
  schema and `@fixora/event-types`, imports no Diagnosis package (architecture test), reads nothing
  from Diagnosis and declares no port (ADR-0011 S4). `createTrustRiskWorker` (the `./application`
  entry) builds it for the worker's consumer router.
- **`ListRiskQueue`** and `GET /api/v1/manage/risk-findings` (`listRiskQueue`): the unfinished
  findings, oldest first, at most 100 (`truncated` says more exist); permission `risk.finding.read`;
  the read is audited with a count. The two permissions land in the Customer & Identity migration
  `0027_identity-risk-finding-permissions.sql`, held by `platform_admin` only.
- **Observability.** The worker's health sampler also sets `trust_risk.risk_findings.open{severity}`;
  consumer lag, failures and duplicates are the router's instruments. A failed consumer is recorded in
  `platform.job_failures` as `event-consumer:trust-risk.safety-escalated` (the ops fallback).

## Boundary

- The public surface is the exports map only: `@fixora/domain-trust-risk` resolves to
  `src/contracts/public.ts`, `@fixora/domain-trust-risk/events` to `src/contracts/events.ts` and,
  since FIX-RISK-005, `@fixora/domain-trust-risk/application` to `src/contracts/application.ts`. The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported
  by another package.
- No dependency on another domain package is declared. Cross-domain interaction goes through public
  interfaces or canonical events (Architecture Constitution section 3); how synchronous
  public-interface calls are wired between modules is not decided by FIX-REPO-004 (see
  `domains/README.md`).
- Layers under `src/` follow Repository & Workspace Specification section 5; `domains/README.md`
  documents the layout and the validator rules that keep it.
- Compiled with `@fixora/tsconfig/node.json` since FIX-RISK-001, whose repositories run on
  `@fixora/platform-database`.
- Other domains never write the `risk` schema, and this domain never writes theirs.

## Deletion veto and clearance (FIX-DIAG-008, ADR-0017)

Migration `0045` (provisional number) adds `risk.deletion_decisions`, and `./application` exports the consumer `createDeletionRequestedConsumer` (`trust-risk.deletion-requested`), `recordDeletionRequest`, `readVetoWindow` and the sweep `runDeletionSweep` (`trust-risk.deletion-sweep`), all composable and composed by no deployable by default (the account erasure's switch is described at the end of this section). The policy `trust-risk.deletion-veto-window` (`vetoWindowHours`, integer) is declared in code and in both deployables' declared lists; its length is a version's value (the founder's initial 24 hours, activated by the owner). With no ACTIVE version, a placeholder or an invalid value the consumer fails retryably and writes nothing. The sweep is the authoritative late hold check; a released veto is re-opened with a fresh generation. The hold commands are unchanged. See specification amendment 2026-11-10 and `docs/runbooks/diagnosis-media-deletion.md`.

A second deleting domain (FIX-HOME-007): `createHomeDeletionRequestedConsumer`
(`trust-risk.home-deletion-requested`, consuming `HOME_WAITLIST_DELETION_REQUESTED`) runs the same
decision through `recordDeletionRequest` (the `consumerKey` input names the calling consumer's actor);
the decision names the domain by `source_domain` (`home-intelligence`). The sweep, the decision table
and the three decision events are unchanged.

A third deleting domain (FIX-ID-006 Part B): `createIdentityDeletionRequestedConsumer`
(`trust-risk.identity-deletion-requested`, consuming `ACCOUNT_ERASURE_REQUESTED`) runs the same
decision; `source_domain` is `customer-identity`. It reads no Customer & Identity table.

FIX-PROD-005: `createDeletionSweepJob` (`trust-risk-deletion-sweep`) is the scheduled form of the
sweep, one transaction per batch. `fixora-worker` composes it with the consumer of the account
erasure when `ACCOUNT_ERASURE_DECISIONS_ENABLED` is `true` (off by default, refused in Production;
`docs/runbooks/account-erasure.md`, step 2). The Diagnosis and Home consumers are composed nowhere.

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
  `already-registered` with the stored row), `findByName`.
- `policyVersionRepository`: `createDraft` allocates `v<n>` from the definition row's counter
  (an `UPDATE` of `last_version_number + 1` with `RETURNING`), so creates for one policy serialise
  and every scope shares one sequence, then inserts the version and its values in one statement
  (`jsonb_each`); `replaceDraftConditions` upserts values (never deletes one) after a versioned
  touch of the row that applies only to a `DRAFT`, so a version that has left `DRAFT` is refused
  even with no value given; `load`, `findByLabel`, `listByPolicyAndState` (the FIX-RISK-002 resolution
  read); `save` writes only state, window, approval and lifecycle timestamps through
  `versionedUpdate`, and reports the exclusive-activation guard as `POLICY_SCOPE_CONFLICT`
  (`details.rule` `exclusive-scope`, the database error on `cause`; FIX-RISK-003 D9);
  `serialiseLifecycle` sends exactly the activation-guard bump
  (`SET activation_guard = activation_guard + 1`) on the definition row, so activations and
  retirements of one policy serialise.
- `policyDecisionRepository`: `append` (`ON CONFLICT DO NOTHING` with both unique indexes as
  arbiters, so a concurrent repeat carrying the caller's decision id also waits and reads the
  stored decision; `recorded` or `already-recorded`, PE-22), `load`; policy name and `v<n>` by
  join.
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

No command, query, permission, route, event or job is added (FIX-RISK-002 to FIX-RISK-005), and
both contract entry points stay empty. `manifest.yaml` is unchanged: its `owns.entities` line
follows the specification section 3 amendment for `RetentionHold` (PR #160), and FIX-RISK-003 adds
no entity, command, query, job or event (the manifest has no state-machine field; its D17). No policy definition, version, value or decision is created: every evaluation
still fails closed with `POLICY_UNRESOLVED`.

## Boundary

- The public surface is the exports map only: `@fixora/domain-trust-risk` resolves to
  `src/contracts/public.ts` and `@fixora/domain-trust-risk/events` to `src/contracts/events.ts`. The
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

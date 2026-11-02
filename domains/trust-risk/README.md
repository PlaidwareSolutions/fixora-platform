# @fixora/domain-trust-risk

Trust & Risk domain module. Owning PostgreSQL schema: `risk`. Specification:
[docs/04-domains/08-trust-risk.md](../../docs/04-domains/08-trust-risk.md).

> Own versioned policy, risk findings, incidents, complaints, claims, eligibility blocks, fraud signals, compliance decisions and manual overrides.

## Status

Skeleton created by FIX-REPO-004. FIX-RISK-001 (Trust & Risk: schema, aggregate and repository
foundation; record `docs/implementation/FIX-RISK-001-plan.md`) adds the first tables, in migration
`0008_risk-policy-foundation.sql` of `platform/database/migrations/`, and the domain model in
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
- `errors/risk-errors.ts`: `POLICY_SCOPE_INVALID` and `RISK_WRITE_REJECTED` only; the not-found,
  conflict and transition codes are FIX-RISK-003's.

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
  `versionedUpdate`.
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
  `isExclusiveActivationConflict`, true when the cause names `policy_versions_exclusive_active`
  (PE-7(a), D7), which FIX-RISK-003 maps to its `POLICY_SCOPE_CONFLICT`. A stale save is the
  platform `VERSION_CONFLICT`; an absent row is `undefined` from `load`, `findByName` and
  `findByLabel` (the not-found codes are FIX-RISK-003's), and a save of an id that was never stored
  is `RISK_WRITE_REJECTED`.

Tests: `pnpm --filter @fixora/domain-trust-risk test` (unit, hermetic) and `test:integration` (the
six repository suites against the dedicated database named by `DATABASE_URL`, in the FIX-ID-001
pattern of `domains/README.md` "Repository tests": `schema`, the four repositories and
`exclusive-activation`, which races two activations behind a barrier at READ COMMITTED and
REPEATABLE READ). `risk.test-support.ts` is a domain-local copy of the generic helpers of
`customer-identity`'s `identity.test-support.ts`; `policy-fixtures.test-support.ts` builds policies
and versions through the repositories.

No transition rule, command, query, permission, route, event or job is added (FIX-RISK-002 to
FIX-RISK-005), and both contract entry points stay empty. `manifest.yaml` is unchanged: its
`owns.entities` line follows the specification section 3 amendment for `RetentionHold`, open as
OD-RISK-001-01. No policy definition, version, value or decision is created: every evaluation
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

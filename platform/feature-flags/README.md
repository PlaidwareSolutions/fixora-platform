# @fixora/platform-feature-flags

The one platform interface for release control. Created by **FIX-PLAT-007**; the PostgreSQL flag
store and its governed write path added by **FIX-PLAT-010**. Server-only: a flag is declared once in code with no default, its targeting state is supplied through
the `FlagSource` port, and `resolveFlag` answers on or off with an explicit reason, off whenever the
state is missing, invalid, unreachable or unmatched.

| Item         | Value                                                                                                                                                                                                                                                |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/feature-flags` (Repository & Workspace Specification section 2)                                                                                                                                                                            |
| Entry points | `@fixora/platform-feature-flags` (declaration, catalog, resolution); `@fixora/platform-feature-flags/store` (the PostgreSQL store, its commands, reads and `FlagSource`); `@fixora/platform-feature-flags/testing` (the in-memory source, test-only) |
| Preset       | `@fixora/tsconfig/node.json`: server-only (`ARCH_BROWSER_SERVER_IMPORT`); flags are resolved on the server, and client delivery is not decided here                                                                                                  |
| Dependencies | the root entry: `@fixora/shared-types` only; `./store` adds `@fixora/platform-database`, `@fixora/platform-audit` and `@fixora/platform-errors`; no authorisation, policy, identity, vendor or flag-service dependency                               |
| Flag store   | `platform.feature_flags` (versioned states) and `platform.feature_flag_rollouts` (proposals and decisions), migration `0105` (FIX-PLAT-010); no environment variable                                                                                 |
| Authority    | Architecture Constitution sections 12.2 and 13; Initial Deployment Specification section 38; Day-4 Target Architecture section 37; the FIX-PLAT-007 implementation record; the FIX-PLAT-010 implementation record                                    |

## A flag is release control, not authority

A flag selects between code paths while a change is rolled out. It never authorises an action,
records consent, establishes safety or replaces business policy: authorisation is
`@fixora/platform-auth`'s and policy is `@fixora/platform-policy`'s, and this package depends on
neither. A handler authorises first and branches on the flag independently; turning a flag on or
off never changes what an actor may do.

## Usage

```ts
import { defineFlag, resolveFlag } from '@fixora/platform-feature-flags';

// Declared once by the owning package: a key, an owner and a description, never a default.
export const EXAMPLE_NEW_FLOW = defineFlag({
  key: 'EXAMPLE_NEW_FLOW',
  owner: 'example-domain',
  description: 'Routes requests to the new example workflow during rollout.',
});

// In the handler, after authorisation:
const rollout = await resolveFlag(
  { flag: EXAMPLE_NEW_FLOW, context: { environment, market, subject: requestRef } },
  { source }, // the FlagSource the bootstrap composes (the PostgreSQL source)
);
return rollout.enabled ? newFlow(request) : existingFlow(request);
```

Keys are upper snake case of at most `MAX_FLAG_KEY_LENGTH` (64) characters. `defineFlag` refuses a
`default`, `defaultValue` or `enabled` field: an unknown or unconfigured flag resolves off.

## The source port and the flag state

`FlagSource { name; flagState(flag, at) }` returns the state of one flag at a time, or `undefined`.
A state is `{ flag, version, rules }`; each rule is `{ target, enabled: true, percentage? }` or
`{ target, enabled: false }`, where `target` names any of `TARGET_ATTRIBUTES` (`environment`,
`market`, `trade`, `cohort`). The resolver reads the state strictly (exact keys, non-blank values,
an integer percentage from 0 to 100, at most 1000 rules) and keeps the order the source supplies.
The PostgreSQL source (`./store`) and the test source are the two implementations.

## Resolution

`resolveFlag` asks the source once, caches nothing, writes nothing and logs nothing. The first rule
whose every named attribute equals the context wins, in source order; no specificity is applied.

| Situation                                                     | `enabled` | `reason`             |
| ------------------------------------------------------------- | --------- | -------------------- |
| invalid input, flag, context or dependencies                  | —         | `TypeError`          |
| the source throws or rejects                                  | off       | `source-unavailable` |
| the source has no state                                       | off       | `no-state`           |
| the state is not exactly a valid state of this flag           | off       | `invalid-state`      |
| no rule matches, or there are no rules                        | off       | `no-match`           |
| the first matching rule is off                                | off       | `rule-off`           |
| the first matching rule is on with no percentage              | on        | `rule-on`            |
| the first matching rule has a percentage and the context none | off       | `no-subject`         |
| the first matching rule has a percentage                      | bucket    | `percentage`         |

A percentage rule is on for a subject when `rolloutBucket(flag, subject)`, the first four bytes of
the SHA-256 of `flag:subject` modulo 100, is below the percentage: stable for a flag and subject,
independent across flags, with no randomness. The subject is an opaque, caller-chosen rollout
reference, never personal data, and it is not returned.

The result is a frozen `FlagResolution { flag, version?, enabled, reason, evaluatedAt }`: the
exposure information a caller can record. No telemetry pipeline is defined here.

## The test source (`@fixora/platform-feature-flags/testing`)

`createInMemoryFlagSource({ states })` answers exactly the configured flags and has no state for
anything else; `setUnavailable(error)`, `setAvailable()` and `lookupCount` support the failure
paths. Test-only by contract.

## The catalog

`createFlagCatalog(definitions)` is the closed list of the flags an application declares: only
`defineFlag` results, no duplicate key, kept in key order. Each bootstrap builds it from its own
`flag-definitions.ts` (`apps/api`, `apps/worker`; both empty today) before anything opens. Only a
declared flag can hold state, be proposed or be read from the store.

## The store (`@fixora/platform-feature-flags/store`, FIX-PLAT-010)

- **Tables.** `platform.feature_flags` holds one row per version (`flag`, `version`, `rules`,
  `rollout_id`): append-only, versions from 1 without gaps, each row tied by a composite foreign key
  to the APPROVED rollout that created it. `platform.feature_flag_rollouts` holds each proposed
  change or rollback, decided once (APPROVED or DECLINED), never deleted. A database check refuses
  rules outside the four targeting attributes and the percentage, and refuses an approval by the
  proposer. No default and no row of an undeclared flag is ever written.
- **Commands** (`createFlagCommands`): `proposeFlagRollout` (a change with the full rule list, or a
  rollback that restores the previous version's rules), `approveFlagRollout` (a different staff
  member; writes the next version) and `declineFlagRollout` (any holder of the decide key, the
  proposer included, as a withdrawal). Each takes the caller's transaction, an expected version, a
  reason, serialises per flag with a transaction-level advisory lock and writes one audit row
  (`platform.feature_flag.propose` / `.approve` / `.decline`, the rules as a digest). A stale
  version is `VERSION_CONFLICT`; one open rollout per flag. The package authorises nothing: the
  routes do (`platform_admin` only).
- **Reads** (`createFlagReads`): the staff list of declared flags with their current state and open
  rollout.
- **Source** (`createPostgresFlagSource`): reads the current state of a declared flag on the
  decision pool, caches a success for `FLAG_CACHE_TTL_MS` (30 s), never caches a failure (which
  resolves off, `source-unavailable`) and shares one read between concurrent lookups.
- **Rollback** always restores the rules of the version before the current one, as a new version.
  Rolling back a rollback re-applies the rules the first rollback replaced; to return to an older
  version, propose a change with its rules.
- **Eligibility at approval.** The approver's decide grant is locked and re-read and the proposer
  must still hold the propose permission, through the `FlagStaffGrants` port that Customer &
  Identity answers (`FEATURE_FLAG_APPROVER_INELIGIBLE`, `FEATURE_FLAG_PROPOSER_INELIGIBLE`).
- **Not an instant kill switch.** Turning a flag off needs a proposal, a second person's approval
  and up to 30 s for every process to see it.

## Boundaries

Not here, deliberately: client or service-worker delivery; flag events; logging and metrics; any
real flag; the Management screen (FIX-MGMT-006). Targeting attributes beyond the four and exposure
telemetry remain the open findings of the FIX-PLAT-007 record.

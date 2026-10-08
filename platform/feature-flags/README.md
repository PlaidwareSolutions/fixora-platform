# @fixora/platform-feature-flags

The one platform interface for release control. Created by **FIX-PLAT-007**. Server-only and
data-free: a flag is declared once in code with no default, its targeting state is supplied through
the `FlagSource` port, and `resolveFlag` answers on or off with an explicit reason, off whenever the
state is missing, invalid, unreachable or unmatched.

| Item         | Value                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/feature-flags` (Repository & Workspace Specification section 2)                                                                                                 |
| Entry points | `@fixora/platform-feature-flags` and `@fixora/platform-feature-flags/testing` (the in-memory source, test-only)                                                           |
| Preset       | `@fixora/tsconfig/node.json`: server-only (`ARCH_BROWSER_SERVER_IMPORT`); flags are resolved on the server, and client delivery is not decided here                       |
| Dependencies | `@fixora/shared-types` only; no authorisation, policy, database, configuration, vendor or flag-service dependency                                                         |
| Flag store   | none yet: no table, migration or environment variable; where flag state is stored and who administers it are open (FIX-PLAT-007 finding F-3)                              |
| Authority    | Architecture Constitution sections 12.2 and 13; Initial Deployment Specification section 38; Day-4 Target Architecture section 37; the FIX-PLAT-007 implementation record |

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
  { source }, // the FlagSource the bootstrap composes; none exists yet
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
No source implementation ships here except the test source.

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

## Boundaries

Not here, deliberately: any table, migration, environment variable or other flag store; write or
administration commands and screens; client or service-worker delivery; flag events; audit writes;
caching; logging and metrics; error codes; any real flag. Flag governance, targeting attributes
beyond the four, exposure telemetry and delivery remain the open findings of the FIX-PLAT-007
record.

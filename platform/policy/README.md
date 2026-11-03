# @fixora/platform-policy

The one platform interface for versioned business policy (Initial Deployment Specification section
39). Created by **FIX-PLAT-006**. Server-only and data-free: a policy's logic is declared once in
code, every threshold is a parameter of a version supplied through the `PolicySource` port, a
threshold the founders have not decided fails closed, and `evaluatePolicy` returns a reproducible
decision record.

| Item         | Value                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/policy` (Repository & Workspace Specification section 2)                                                                                                                                                              |
| Entry points | `@fixora/platform-policy` and `@fixora/platform-policy/testing` (the in-memory source and the source contract cases, test-only)                                                                                                 |
| Preset       | `@fixora/tsconfig/node.json`: server-only (`ARCH_BROWSER_SERVER_IMPORT`); policy is never evaluated in a browser or service worker                                                                                              |
| Dependencies | `@fixora/platform-errors`, `@fixora/shared-types`; no database, audit, configuration, vendor or rule-engine dependency                                                                                                          |
| Data owner   | Trust & Risk: policy definitions, versions, scopes, conditions and decisions live in its `risk` schema, with their lifecycle, effective dating, administration and events (Trust & Risk specification sections 1, 3, 5, 7 to 9) |
| Authority    | Architecture Constitution sections 12.6, 13, 23 and 33; Initial Deployment Specification section 39; Trust & Risk specification sections 6, 11, 14 and 17; Operating Manual section 6; the FIX-PLAT-006 implementation record   |

## Usage

```ts
import { assertPolicyAllows, definePolicy, evaluatePolicy } from '@fixora/platform-policy';

// Declared once by the owning domain: the logic is code, the threshold is a version parameter.
export const EXAMPLE_POLICY = definePolicy({
  name: 'example.quantity-limit',
  owner: 'example-domain',
  description: 'Blocks a request above the limit of the active version.',
  parameters: { limit: 'integer' },
  reasons: ['WITHIN_LIMIT', 'ABOVE_LIMIT'],
  evaluate: (context, values) =>
    readQuantity(context) > values.limit
      ? { outcome: 'deny', reasons: ['ABOVE_LIMIT'] }
      : { outcome: 'allow', reasons: ['WITHIN_LIMIT'] },
});

// In the owning operation, after authorisation:
const decision = await evaluatePolicy(
  { policy: EXAMPLE_POLICY, scope: { market }, subject: { type: 'request', id }, context },
  { source }, // the PolicySource the bootstrap composes; Trust & Risk implements it
);
assertPolicyAllows(decision); // deny -> POLICY_BLOCKED, review -> POLICY_REVIEW_REQUIRED
// persisting the decision record is the owning command's (Trust & Risk EvaluatePolicy)
```

## Thresholds and unresolved decisions

No threshold is a code constant (Architecture Constitution section 13.5). A version supplies every
declared parameter, or a governed placeholder for one that awaits a decision:

```ts
{ policy: 'example.quantity-limit', version: 'v3', values: { limit: unresolved('FD-09') } }
```

`unresolved('FD-09')` names the open founder, legal or commercial decision. Evaluation that meets a
placeholder fails closed with `POLICY_UNRESOLVED`; there is no default value anywhere, and it never
becomes an `allow` or a `deny` with an invented number. A source adapter that reads stored version
data may represent a placeholder as the plain object `{ kind: 'unresolved', decision: 'FD-09' }`.

## Validating a stored version

`readVersion(value, definition)` reads version data against its definition without evaluating it
and never throws. It returns `resolved` with the frozen values, `unresolved` with the decision
references of every placeholder in declaration order, or `invalid` with one reason text when the
data is not exactly a version of this policy with every declared parameter of the declared kind and
nothing else. Evaluation uses it on what the source returns; Trust & Risk uses it to validate a
stored version before approval (ADR-0010 PE-15, FIX-RISK-003), so a version is checked by the same
rule evaluation applies. A version holding a placeholder is not invalid: it may be validated and
activated, and evaluation then fails closed.

## The source port

`PolicySource { name; activeVersion(policy, scope, at) }` returns the one active, effective
version for an opaque, caller-supplied scope at a time, or `undefined`. Scope precedence, effective
dating and the version lifecycle are the source's: the documents describe several scope
hierarchies with no tie-breaking rule, so none is decided here. ADR-0010 PE-3 to PE-6 decide them
for the production source: Trust & Risk implements it from its `risk` tables with
`createTrustRiskPolicySource` (FIX-RISK-002), and its scope semantics are tested only there. No
implementation ships here except the test source. The port signature is unchanged by ADR-0010.

## Evaluation and the decision record

`evaluatePolicy` is pure and deterministic given the version, the inputs and the clock: it reads no
repository, writes nothing, caches nothing and logs nothing. It returns, whatever the outcome, a
deeply frozen `PolicyDecisionRecord`:

| Field           | Meaning                                                      |
| --------------- | ------------------------------------------------------------ |
| `policyName`    | the declared policy                                          |
| `policyVersion` | the exact version evaluated                                  |
| `subject`       | `{ type, id }` references                                    |
| `inputs`        | `{ scope, context }`, frozen copies of what was evaluated    |
| `outcome`       | `allow`, `deny` or `review`                                  |
| `reasonCodes`   | the declared reason codes: the decision's rationale          |
| `evaluatedAt`   | the evaluation time, also the time the version was asked for |

Together they reproduce the decision (Architecture Constitution section 12.6). Context and scope
are plain JSON of at most `MAX_POLICY_SNAPSHOT_BYTES` (16 KiB) each, and carry references and facts,
never secrets or unnecessary personal data.

| Situation                                                           | Result                                       |
| ------------------------------------------------------------------- | -------------------------------------------- |
| invalid input or dependencies                                       | `TypeError`, before the source is asked      |
| the source throws an `AppError`                                     | that error, unchanged                        |
| the source throws anything else                                     | `POLICY_SOURCE_UNAVAILABLE` (503, retryable) |
| no active version                                                   | `POLICY_UNRESOLVED` (403)                    |
| not exactly a version of this policy with every declared parameter  | `POLICY_SOURCE_UNAVAILABLE`                  |
| a governed placeholder among the values                             | `POLICY_UNRESOLVED`                          |
| the policy logic throws, or returns an undeclared outcome or reason | its error, or a `TypeError`                  |
| otherwise                                                           | the decision record                          |

`assertPolicyAllows(record)` returns an `allow` and throws `POLICY_BLOCKED` for `deny` and
`POLICY_REVIEW_REQUIRED` for `review`.

## Errors

| Code                        | Category   | Status | Retryable |
| --------------------------- | ---------- | ------ | --------- |
| `POLICY_BLOCKED`            | `POLICY`   | 403    | no        |
| `POLICY_REVIEW_REQUIRED`    | `POLICY`   | 403    | no        |
| `POLICY_UNRESOLVED`         | `POLICY`   | 403    | no        |
| `POLICY_SOURCE_UNAVAILABLE` | `INTERNAL` | 503    | yes       |

None carries `details`; the context, the version values and a decision reference stay on the server
side (the reference in the internal cause only).

## The test source (`@fixora/platform-policy/testing`)

`createInMemoryPolicySource({ entries })` answers exactly the configured policy and scope (key order
ignored) and has no active version for anything else; it ignores `at`. `setUnavailable(error)`,
`setAvailable()` and `lookupCount` support the failure paths, and `replaceEntries(entries)` changes
what it answers between two calls. Test-only by contract.

`policySourceContractCases(harness)` is the port-level `PolicySource` contract of ADR-0010
(FIX-RISK-002): named cases for one version or `undefined`, a rejection on any failure, no caching
between calls, no mutation of the arguments and, for a source that honours `at`, no version before
its effective start. It imports no test runner; each test file runs the returned cases with its own
runner, one after another. The harness supplies the source, one policy definition and scope, two
sets of values, and `install`, `clear`, `fail` and `restore` over what backs the source. The
in-memory source passes it in `src/testing.test.ts`, and the Trust & Risk adapter in its
`policy-source.integration.test.ts` against PostgreSQL.

## Boundaries

Not here, deliberately: any table, migration or persistence of policies, versions or decisions
(Trust & Risk, FIX-RISK-001); the version lifecycle, effective-date activation, scope resolution,
simulation and rollback (Trust & Risk); administration endpoints and screens (FIX-MGMT-004/005);
policy events (Trust & Risk); audit writes (the owning domain through `@fixora/platform-audit`);
conditional outcomes; caching; logging and metrics; configuration or environment variables; any
business policy or threshold.

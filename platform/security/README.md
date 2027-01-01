# @fixora/platform-security

The server-side security controls of **FIX-SEC-002** (WAF, rate-limit and Turnstile baseline). The
implementation record is `docs/implementation/FIX-SEC-002-plan.md`.

Server-only. It binds no route, reads no environment variable and holds no key, secret, hostname or
threshold: every value is the caller's, and every number the sources leave open stays an owner
decision (plan section 1.6). Controls at Cloudflare never replace these, and these never replace
authentication or authorisation (Architecture Constitution section 20.10).

| Item         | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/security` (Repository & Workspace Specification section 2)                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Entry points | `@fixora/platform-security` (rate limiter, error codes, human-challenge port, Turnstile adapter, edge-baseline validator), `@fixora/platform-security/edge-access` (the staff edge check of ADR-0015 decision 2: the `EdgeAccessVerifier` port, the Cloudflare Access assertion verifier, the two `STAFF_EDGE_ACCESS_*` keys and the request guard; FIX-SEC-005 Part 3), `@fixora/platform-security/testing` (the scripted challenge verifier, test-only) and `@fixora/platform-security/edge/baseline.json` (the edge baseline itself) |
| Preset       | `@fixora/tsconfig/node.json`: server-only, so the architecture suite rejects any import from browser-bound code                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Dependencies | `@fixora/platform-errors`, `@fixora/platform-config` (`SecretValue`), `@fixora/platform-queues` (the `RedisStore` port and `redisKey` only), `@fixora/platform-adapters` (`ProviderCallContext`, the `PROVIDER_*` codes), `@fixora/shared-types`; no external dependency, no SDK                                                                                                                                                                                                                                                        |
| Authority    | Architecture Constitution sections 20, 23 and 27; Initial Deployment Specification sections 15, 23 and 58; Data Architecture Specification section 19; API & Contract Specification sections 6 and 7; the FIX-SEC-002 implementation record                                                                                                                                                                                                                                                                                             |

## The rate limiter

```ts
import { RATE_LIMITED, createRateLimiter } from '@fixora/platform-security';

// Composed once by the deployable that binds a route; the numbers are the owner's (OD-SEC-002-01).
const limiter = createRateLimiter({ store, environment, rules: { [bucket]: { limit, windowMs } } });

const decision = await limiter.hit(bucket, principal.identity); // { provider, subject }
if (decision.outcome === 'limited') {
  // 429 RATE_LIMITED with `Retry-After: ${decision.retryAfterSeconds}`; the handler never runs.
}
```

- **Fixed window** (decision D11). Each request runs `incrementWithTtl` of the `RedisStore` port
  (decision D10): one atomic Lua script that increments the counter and sets the window's expiry on
  the first increment, so replicas sharing Redis count together. Requests 1 to `limit` are
  `allowed`; beyond it the answer is `limited` with `retryAfterSeconds = max(1, ceil(pttl / 1000))`.
  A fixed window lets up to twice the limit through across a window boundary (risk 4). An idempotent
  replay is a request like any other and counts.
- **Looking without counting.** `limiter.remaining(bucket, identity)` answers how many more requests the
  window lets through. It reserves nothing: only `hit` lets a request through. It is for a caller with two
  counts that must not use up the first when the second is already over (FIX-DIAG-013, D-44).
- **Key.** `fixora:{environment}:rate-limit:{bucket}:{digest}`, where the digest is the SHA-256 of
  `provider`, NUL, `subject` in lower-case hex. No raw identity reaches Redis, and the separator keeps
  two identities from sharing a digest input. The `rate-limit` purpose of `@fixora/platform-queues`
  is non-authoritative and TTL-bound.
- **Rules.** `{ limit, windowMs }` per bucket, positive integers, supplied by the caller; at least one
  bucket, each a lower-case key segment. `limiter.buckets` lists them, so a composition can refuse a
  route bound to a bucket with no rule. No default exists.
- **Fail closed** (decision D13). A store that rejects or answers something unusable gives
  `RATE_LIMIT_UNAVAILABLE` with the failure on `cause`; there is no fail-open switch. No timeout is
  added here: the call is bounded by the request deadline of the caller.
- **Programming errors** (bad options, an unknown bucket, an identity without a non-empty provider
  and subject) are `TypeError`s that repeat no value.

No route binds a bucket, no rate-limit variable exists and no deployable composes Redis for it in
this requirement: the first requirement that binds a route does (plan section 1.6, deferred).

## Error codes

| Code                     | Category                      | Status | Retryable | Meaning                                                               |
| ------------------------ | ----------------------------- | ------ | --------- | --------------------------------------------------------------------- |
| `RATE_LIMITED`           | `POLICY` (provisional, OD-08) | 429    | yes       | over the limit; the wait travels in `Retry-After`, never in `details` |
| `RATE_LIMIT_UNAVAILABLE` | `INTERNAL`                    | 503    | yes       | the limiter could not count the request; refused, never let through   |

Both are owned by FIX-SEC-002 and exported together as `SECURITY_ERRORS`. The category does not
reach the wire, so confirming or replacing `POLICY` for 429 stays an internal change.

## The human-challenge port

`HumanChallengeVerifier.verify({ token, action }, context)` (decision D15) resolves
`{ kind: 'passed', action, hostname, challengedAt }` or `{ kind: 'refused', reason }`, with `reason`
one of `token-missing`, `token-malformed`, `token-invalid`, `action-mismatch`, `hostname-mismatch`.
When the vendor cannot give a verdict it rejects with a `PROVIDER_*` code of
`@fixora/platform-adapters`: a failure is never a pass. A challenge is a signal against automated
abuse on an unauthenticated flow (Initial Deployment Specification section 23.3); it never
authenticates or authorises.

`createTurnstileVerifier({ secret, expectedHostnames, fetch? })` is the Cloudflare Turnstile adapter,
built from the vendor's siteverify documentation over an injected `fetch`, with no SDK:

| Input or siteverify answer                                                             | Result                                              |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| empty token                                                                            | `refused: token-missing`, no call                   |
| token over 2048 characters or with a control character                                 | `refused: token-malformed`, no call                 |
| `success: true`, expected action, expected host                                        | `passed`                                            |
| `success: false` (token unknown, expired or already used)                              | `refused: token-invalid`                            |
| `success: true` for another action or another host                                     | `refused: action-mismatch` / `hostname-mismatch`    |
| cancellation before the call, `429`                                                    | `PROVIDER_UNAVAILABLE` (the token was not spent)    |
| network error or cancellation after dispatch, `5xx`, unreadable body, `internal-error` | `PROVIDER_OUTCOME_UNKNOWN` (the token may be spent) |
| `invalid-input-secret`, `missing-input-secret`, `bad-request`                          | `PROVIDER_REJECTED` (a configuration fault)         |
| another status, not JSON, missing or malformed fields                                  | `PROVIDER_INVALID_RESPONSE`                         |

It sends only the secret and the token, form-encoded: never `remoteip` (no client address is
trusted, OD-07) and never the correlation identifier. The secret is a `SecretValue` revealed only
into the request body; neither it nor the token appears in any error. The secret, the expected
hostnames and the flows that are challenged are injected by the caller and not decided here (OD-04,
OD-11, OD-12): no variable, route option, pipeline stage, token header or key (Cloudflare's test
keys included) is shipped. The first Customer & Identity signup or recovery flow, or the first
Growth lead form, wires it.

`@fixora/platform-security/testing` (test files only, enforced by lint):
`createScriptedChallengeVerifier({ outcomes })` with `challengePassed(action)`,
`challengeRefused(reason)` (root entry) and `challengeFailed(error)`; it substitutes for the adapter
behind the same port, retains no token and fails loudly when its script is exhausted.

## Edge baseline

`edge/baseline.json` (decisions D3 to D6) declares the Cloudflare controls for **development and
staging only**; FIX-DEP-004 applies it, and production belongs to FIX-DEP-003 and the owner. It is
plain JSON, shipped as `@fixora/platform-security/edge/baseline.json`, so any tool reads it without
a build. Hosts are named by Deployment Manifest service role, never by hostname. The baseline holds
no number: every threshold is `{ "unresolved": "OD-SEC-002-NN" }` until the owner decides it, then
`{ "value": ..., "decided": "OD-SEC-002-NN" }`, always under the decision that governs that field.
Edge controls never replace server authentication or authorisation (Architecture Constitution
section 20.10): the shape is closed, so a field such as `skipServerAuth` or `trustEdgeIdentity`
cannot exist.

```ts
import {
  matchEdgeSurfaces,
  parseEdgeBaseline,
  validateEdgeBaseline,
} from '@fixora/platform-security';

const findings = validateEdgeBaseline(json); // [] for the committed file
const { baseline } = parseEdgeBaseline(json); // the typed baseline when the shape holds
const [surface] = matchEdgeSurfaces(apiRole, '/api/v1/ops/cases/:id'); // the most specific surface
```

### Surfaces

Matching is by whole segments: a prefix covers itself and every path below it (`/api/v1` covers
`GET /api/v1`, never `/api/v1x`; `/` covers a whole host). A `lastSegment` matcher covers the paths
below its prefix that end in that literal (with or without one trailing slash, as the router serves
both) and outranks any prefix; otherwise the deeper prefix wins. Every surface has the managed WAF ruleset `required`, with sensitivity and action
`OD-SEC-002-02`. In the tables, `OD-NN` abbreviates `OD-SEC-002-NN`.

| Surface                 | Role                                                    | Matcher                                                                                                                                                                                                                                                                                                                           | Authentication      | Tier        | Cache         | Rate limit | Turnstile (IDS 23.3 kinds)                                                      |
| ----------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------- | ------------- | ---------- | ------------------------------------------------------------------------------- |
| `api-auth`              | `fixora-api`                                            | `/api/v1/auth`                                                                                                                                                                                                                                                                                                                    | `anonymous-allowed` | `standard`  | `bypass`      | OD-01      | signup, password recovery, suspicious unauthenticated; verified by the server   |
| `api-ops`               | `fixora-api`                                            | `/api/v1/ops`                                                                                                                                                                                                                                                                                                                     | `authenticated`     | `strict`    | `bypass`      | OD-01      | never                                                                           |
| `api-manage`            | `fixora-api`                                            | `/api/v1/manage`                                                                                                                                                                                                                                                                                                                  | `authenticated`     | `strictest` | `bypass`      | OD-01      | never                                                                           |
| `api-partner`           | `fixora-api`                                            | `/api/v1/ecosystem`                                                                                                                                                                                                                                                                                                               | `authenticated`     | `standard`  | `bypass`      | OD-01      | never                                                                           |
| `api-upload-initiation` | `fixora-api`                                            | below `/api/v1`, ending `upload-requests` (`active` since FIX-DIAG-002 (2026-11-04): `active` means only that a route now reaches this surface, `POST /api/v1/diagnostics/{id}/media/upload-requests`. Nothing is enforced at the edge for it until OD-SEC-002 is answered: every threshold of the surface is still `unresolved`) | `authenticated`     | `standard`  | `bypass`      | OD-01      | never                                                                           |
| `api-general`           | `fixora-api`                                            | `/api/v1`                                                                                                                                                                                                                                                                                                                         | `anonymous-allowed` | `standard`  | `bypass`      | OD-01      | signup, password recovery, public lead form, suspicious unauthenticated; server |
| `webhooks`              | `fixora-api`                                            | `/webhooks`                                                                                                                                                                                                                                                                                                                       | `signature`         | `standard`  | `bypass`      | OD-01      | never                                                                           |
| `health`                | `fixora-api`                                            | `/health` (exposure OD-05)                                                                                                                                                                                                                                                                                                        | `probe`             | `standard`  | `bypass`      | OD-01      | never                                                                           |
| `*-site`                | `homeowner-web`, `technician-web`, `contractor-web`     | `/`                                                                                                                                                                                                                                                                                                                               | `anonymous-allowed` | `standard`  | `static-only` | none       | widget placement is OD-11                                                       |
| `operations-site`       | `operations-web` (`restricted`, mechanism OD-06)        | `/`                                                                                                                                                                                                                                                                                                                               | `anonymous-allowed` | `strict`    | `static-only` | none       | widget placement is OD-11                                                       |
| `management-site`       | `management-web` (`highly_restricted`, mechanism OD-06) | `/`                                                                                                                                                                                                                                                                                                                               | `anonymous-allowed` | `strictest` | `static-only` | none       | widget placement is OD-11                                                       |

Every `fixora-api` surface states `interactiveChallenge: never`: its callers are programs,
providers and probes, so no edge challenge may reach them. The `fixora-api` role also carries the
edge body limit (OD-14) and the secure headers (OD-15); every role carries the origin lock-down
(OD-07); the document carries the Cloudflare plan (OD-03).

### What the validator refuses

`validateEdgeBaseline` returns `{ code, path, message }` findings (the path is a JSON pointer; no
message repeats a value) and the committed file yields none. The package tests mutate a copy once
per code (AC-03).

| Code                                | Refused                                                                                                                                                                                                  |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EDGE_THRESHOLD_INVENTED`           | a bare number or literal where a threshold belongs, or a `value` without its `decided` decision                                                                                                          |
| `EDGE_DECISION_UNKNOWN`             | a decision ID that does not exist, or one that does not govern that field                                                                                                                                |
| `EDGE_SURFACE_MISSING`              | an IDS 23.2 surface, `/webhooks`, `/health` or a public role absent, or a required surface on another matcher                                                                                            |
| `EDGE_RATE_LIMIT_MISSING`           | an API-host surface other than the health probes without a rate-limit rule                                                                                                                               |
| `EDGE_POSTURE_WEAKER`               | managed WAF off; ops below `strict`; manage, or a `highly_restricted` role, below `strictest`; a restricted role below `strict` or without an access mechanism; a web host caching beyond static content |
| `EDGE_API_CACHED`                   | an API-host surface whose cache is not `bypass` (IDS 23.4)                                                                                                                                               |
| `EDGE_CHALLENGE_ON_MACHINE_SURFACE` | an API-host surface not stating `interactiveChallenge: never`, a decided challenge action there, or Turnstile on a signature or probe surface                                                            |
| `EDGE_TURNSTILE_ON_AUTHENTICATED`   | Turnstile on an `authenticated` surface (IDS 23.3)                                                                                                                                                       |
| `EDGE_UNKNOWN_FIELD`                | any field outside the closed shape                                                                                                                                                                       |
| `EDGE_SURFACE_DUPLICATE`            | a role, a surface identifier or a matcher declared twice                                                                                                                                                 |
| `EDGE_ENVIRONMENT_NOT_ALLOWED`      | any environment other than `development` and `staging`, or one listed twice                                                                                                                              |
| `EDGE_BAD_PATH`                     | an API-host prefix outside `/api/v1`, `/health` and `/webhooks`, or a path that breaks the route grammar                                                                                                 |
| `EDGE_SHAPE_INVALID`                | a missing field, a wrong type or a value outside its vocabulary                                                                                                                                          |

Two tests outside the package hold the baseline to its sources:
`scripts/edge-baseline-mirror.test.mjs` checks the roles, types and access levels against the
Deployment Manifest YAML and refuses any hostname-like or secret-shaped string; and
`apps/api/src/edge-coverage.test.ts` checks that the API-host namespaces equal the router's
`API_PREFIX` and `UNVERSIONED_PREFIXES` and that every API route resolves to exactly one
most-specific, active surface whose authentication fits the route.

### Owner decisions

Raised with the owner in the implementation record (plan section 1.6). None blocks this
requirement; the unresolved ones stop FIX-DEP-004 where it needs them, by design.

| ID            | Question                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Baseline fields                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| OD-SEC-002-01 | edge rate-limit requests, period, counting characteristic and action per surface (for `/health`, whether it is limited at all: an answer of none removes its block). Includes the upload flood case (FIX-DIAG-002 review, 2026-11-04): every upload request writes an unverified asset row, signs a link and uses a pool connection, so an authenticated caller can flood `api-upload-initiation` until the case limit of OD-W2-02 stops it; the limit of that surface, per caller and per case, is decided here | `rateLimit.requests`, `.period`, `.characteristic`, `.action` |
| OD-SEC-002-02 | WAF sensitivity and action per role; what `strict` and `strictest` mean concretely                                                                                                                                                                                                                                                                                                                                                                                                                               | `waf.sensitivity`, `waf.action`                               |
| OD-SEC-002-03 | Cloudflare plan and spend                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `plan`                                                        |
| OD-SEC-002-04 | hostnames per environment, and therefore the origins; loopback http in development or staging                                                                                                                                                                                                                                                                                                                                                                                                                    | none: hostnames never enter the baseline                      |
| OD-SEC-002-05 | whether `/health/live` and `/health/ready` are restricted at the edge                                                                                                                                                                                                                                                                                                                                                                                                                                            | `health.exposure`                                             |
| OD-SEC-002-06 | the Operations and Management access mechanism (Cloudflare Access would be an ADR candidate)                                                                                                                                                                                                                                                                                                                                                                                                                     | `accessMechanism` of the restricted roles                     |
| OD-SEC-002-07 | origin lock-down; whether a proxy client address may ever be trusted, how it is classified and kept                                                                                                                                                                                                                                                                                                                                                                                                              | `originLock` of every role                                    |
| OD-SEC-002-08 | the 429 category: `POLICY` or a new rate-limit category                                                                                                                                                                                                                                                                                                                                                                                                                                                          | none (server side)                                            |
| OD-SEC-002-09 | fail closed for rate-limited and future challenged routes during an outage                                                                                                                                                                                                                                                                                                                                                                                                                                       | none (server side)                                            |
| OD-SEC-002-10 | rate-limit numbers as security configuration or governed Policy values                                                                                                                                                                                                                                                                                                                                                                                                                                           | none (decides where OD-01's values live)                      |
| OD-SEC-002-11 | Turnstile flows beyond the IDS 23.3 kinds, widget mode, key provisioning, test keys in development                                                                                                                                                                                                                                                                                                                                                                                                               | `turnstile.enabled`                                           |
| OD-SEC-002-12 | the specification additions for Turnstile (secret name, token header, a pointer to this baseline)                                                                                                                                                                                                                                                                                                                                                                                                                | none                                                          |
| OD-SEC-002-13 | whether FIX-DEP-004 also applies edge rate limits, the body limit and the Turnstile widget                                                                                                                                                                                                                                                                                                                                                                                                                       | none (decides who applies this file)                          |
| OD-SEC-002-14 | the edge request-body limit relative to `API_BODY_LIMIT_BYTES` (linked to it, not equal to it)                                                                                                                                                                                                                                                                                                                                                                                                                   | `bodyLimit` of `fixora-api`                                   |
| OD-SEC-002-15 | basic secure headers (`nosniff`, HSTS) at the edge, in the pipeline or later                                                                                                                                                                                                                                                                                                                                                                                                                                     | `secureHeaders` of `fixora-api`                               |

A decision is recorded by replacing `{ "unresolved": id }` with `{ "value": ..., "decided": id }`
in the same pull request that records the owner's answer in the requirement record; the
validator, the mirror test and the coverage test must stay green.

### Applying it (notes for FIX-DEP-004)

- **Read, never fork.** Validate the file with `validateEdgeBaseline` (zero findings) before
  translating it, whatever infrastructure tool is chosen (an ADR candidate). Do not copy values
  into the tool's own files.
- **Stop on `unresolved`.** An unresolved threshold is an owner decision, not a default: do not
  apply a provider default in its place. Ask, then record the decision as above.
- **Roles to hostnames.** Bind each role to its hostname per environment from OD-04 in the
  deployment configuration, not here. Only `development` and `staging` are in scope.
- **Surfaces are additive at the edge.** Cloudflare evaluates every rule whose expression matches,
  so a path below `/api/v1/ops` that ends in `upload-requests` gets the rules of `api-ops` and of
  `api-upload-initiation`; most-specific matching decides only which surface accounts for a route.
  Translate a prefix to a whole-segment expression (the path equals `P` or starts with `P/`).
- **Cache.** `bypass` on every `fixora-api` surface: authenticated responses are never
  shared-cached (IDS 23.4). `static-only` on the web hosts.
- **No challenge for machines.** No managed or interactive challenge on a `fixora-api` surface; a
  WAF or rate-limit action there blocks or logs.
- **Turnstile** is a widget on the web hosts with server-side verification through the
  `HumanChallengeVerifier` port; the edge never decides a pass. Its keys and flows wait for OD-11
  and OD-12.
- **Origin lock-down** (OD-07) is the top risk: until it is applied, the provider's public service
  domain bypasses every control here. Server authentication still holds.
- **Edge identity carries no authority.** Headers the edge adds (`cf-connecting-ip`,
  `cf-access-jwt-assertion` and the like) are not trusted by the API; trusting any needs an ADR.

## Tests

`pnpm --filter @fixora/platform-security test` runs the unit suite: the limiter over the in-memory
store with a controllable clock, the Turnstile adapter over a scripted `fetch`, the scripted
verifier, the error definitions and the edge baseline (the committed file yields zero findings and
each deliberate mutation yields its code). `REDIS_URL=redis://... pnpm --filter @fixora/platform-security
test:integration` runs the limiter against a real Redis: refusal at N+1 and recovery after the
window, and two limiters on separate connections counting together. It counts only under its own
run-specific bucket and deletes those keys.

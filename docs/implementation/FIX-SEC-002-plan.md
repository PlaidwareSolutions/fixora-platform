# FIX-SEC-002 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-SEC-002.md` (WAF/rate-limit/Turnstile baseline; Wave 0, sequence 34 of 41, P0; owner `security/edge`; dependency FIX-API-001, DONE). Owner scope addition of 2026-10-31: the API's CORS policy and preflight answer.
**Branch and PR:** `req/FIX-SEC-002-edge-baseline`, from `main` `6c2881c` after the FIX-OBS-003 reconciliation.
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time. Section 1.6 lists what is raised with the owner; none of it blocks the work.
**How the decisions were reached:** a research pass over the sources and code, then three independent designs (smallest scope, defense in depth, governance first), each scored by three judges (source fidelity, owner boundary, engineering soundness) who checked the designs' claims against the files, then one synthesis that removed every confirmed objection.

## 1. Phase 1 plan (2026-11-01)

### 1.1 Understanding

FIX-SEC-002 must "Define/apply non-production WAF/rate-limit/Turnstile baseline" so that "Edge controls exist without replacing server auth" (AC-01). The edge sources name the controls and fix no values: WAF over the authentication endpoints, the API, upload initiation, the Operations surface and partner endpoints with a stricter policy for operations and administration (Initial Deployment Specification section 23.2); Turnstile only on unauthenticated abuse-prone flows (23.3); no shared caching of authenticated API responses (23.4); `access: restricted` for operations-web and `highly_restricted` for management-web (Deployment Manifest YAML). No source fixes a number, a hostname, a sensitivity or a secret name. Applying rules to Cloudflare is FIX-DEP-004's (sequence 37, which depends on this requirement), whose objective names only DNS, TLS, routing and WAF.

On the server side the API answers no `OPTIONS` (pipeline comment: "until the requirement that owns cross-origin policy declares its answer"), the Redis purpose `rate-limit` is reserved (non-authoritative, TTL required) but the `RedisStore` port has no atomic increment, the twelve error categories have no rate-limit category although 429 is a permitted status and the category never reaches the wire (`toErrorBody` sends code, message, retryable and details), and the contract already defines a `TooManyRequests` response that no operation uses. Turnstile's vendor is fixed by Constitution section 27, and no other requirement, application specification or domain document mentions it.

Sources read: Constitution sections 20, 23, 27 and 31; Day-4 sections 5 and 46; the Initial Deployment Specification sections 15, 23, 30, 50, 51, 58 and 74 and the source-of-truth YAML; the Deployment Manifest and its YAML; the API & Contract Specification sections 4, 6, 7, 18, 19, 28, 29, 31 and 32; the Client Experience Standard section 30; the Data Architecture section 19; the Repository & Workspace Specification section 2; the requirement, its prompt, FIX-DEP-001 and FIX-DEP-004; the FIX-API-001, FIX-API-002, FIX-API-005, FIX-API-006, FIX-DATA-004, FIX-DATA-005 and FIX-OBS-001 records; `apps/api`, `platform/errors`, `platform/queues`, `platform/adapters`, `platform/storage`, `contracts/api`.

### 1.2 Decisions

| ID | Topic | Adopted option | Rationale (citations) |
|---|---|---|---|
| D1 | Define vs apply | FIX-SEC-002 defines a validated, source-controlled baseline for development and staging only, and delivers live server-side controls (CORS and preflight, an authenticated-identity limiter, the 429 contract, the Turnstile port). FIX-DEP-004 applies the baseline. Production belongs to FIX-DEP-003 and the owner. The completion report says AC-01 is met by a validated declaration plus live server controls, not by live WAF rules. | Requirement Objective and Out of Scope; FIX-DEP-004 dependencies; account, plan, spend and production are owner-reserved; Failure Flows: "unsafe production action: fail closed". |
| D2 | Package | New `@fixora/platform-security` at platform/security. Server-only, with `.` and `./testing` exports. Depends on platform-errors, platform-config, platform-queues (port and `redisKey` only) and platform-adapters (ProviderCallContext, PROVIDER_*). **No `yaml` dependency.** | Repository & Workspace Spec §2 reserves the slot; platform/README.md:27 lists `security/` as "not created … FIX-SEC-002"; pnpm-workspace.yaml:34-36 limits yaml to platform/api-contract only. |
| D3 | Baseline format | A **JSON** document, `platform/security/edge/baseline.json`, read by a typed TS validator (`parseEdgeBaseline` / `validateEdgeBaseline`) with a closed shape. JSON over a TS module so that FIX-DEP-004 can use it whatever tool it picks, and so the .mjs cross-check in D5 can read it without a build. | All three judges reject yaml outside api-contract; minimal's risk "a non-TS IaC tool needs a JSON export"; precedent of contracts/events/registry.json plus scripts/event-registry-mirror.test.mjs. |
| D4 | Baseline content | Hosts are named by Deployment Manifest **service role** (fixora-api, the five web roles), never by hostname.<br><br>API-host surfaces use segment matching (so `GET /api/v1` itself is covered): `api-auth` /api/v1/auth, `api-ops` /api/v1/ops, `api-manage` /api/v1/manage, `api-partner` /api/v1/ecosystem, `api-upload-initiation` (last segment `upload-requests`, `pending`, no route yet), `api-general` /api/v1, `webhooks` /webhooks, `health` /health.<br><br>Controls per surface:<ul><li>`waf.managed: required`</li><li>`cache: bypass` on the API, webhooks and health; `static-only` on web hosts</li><li>`interactiveChallenge: never` on machine surfaces</li><li>`tier`: ops ≥ strict; manage and management-web are strictest</li><li>`turnstile`: only the eligible unauthenticated flow kinds of IDS 23.3, verified on the server</li></ul>**Every** threshold is `{"unresolved":"OD-SEC-002-xx"}` or `{"value":…, "decided":"<owner decision ref>"}`: rate-limit requests, period, **counting characteristic** and action; WAF sensitivity and action; the **edge body limit** (linked to API_BODY_LIMIT_BYTES, not equal to it); `/health` exposure; the ops and management access mechanism. | IDS 23.2-23.4, IDS 26 (lines 1411-1422), API & Contract spec §18 (/manage) and §19 (upload-requests); the manifest YAML access levels; body.ts:69 and README.md:190 hand-offs; the boundary and fidelity judges' objections to governance's derived body limit and fixed counting key. |
| D5 | Validator (AC-03, edge) | `validateEdgeBaseline` returns coded findings and the real file must produce zero:<ul><li>EDGE_THRESHOLD_INVENTED (a bare number or literal)</li><li>EDGE_DECISION_UNKNOWN</li><li>EDGE_SURFACE_MISSING (an IDS 23.2 surface, /webhooks, /health or a public role)</li><li>EDGE_RATE_LIMIT_MISSING</li><li>EDGE_POSTURE_WEAKER</li><li>EDGE_API_CACHED</li><li>EDGE_CHALLENGE_ON_MACHINE_SURFACE</li><li>EDGE_TURNSTILE_ON_AUTHENTICATED</li><li>EDGE_UNKNOWN_FIELD (closed shape: no `trustEdgeIdentity` or `skipServerAuth` can exist)</li><li>EDGE_SURFACE_DUPLICATE</li><li>EDGE_ENVIRONMENT_NOT_ALLOWED (anything other than development or staging)</li><li>EDGE_BAD_PATH (a prefix outside API_PREFIX / UNVERSIONED_PREFIXES)</li></ul>The cross-checks against governance documents live in a **test-only** `scripts/edge-baseline-mirror.test.mjs`. It uses `parseYamlSubset` to check roles and access levels against the Deployment Manifest YAML (operations restricted, management highly_restricted, management strictest), and `scripts/secret-patterns.mjs` to refuse hostname-like or secret-shaped strings. | AC-03; Constitution §20.10 (line 315) "Security controls at Cloudflare do not replace application authorization"; precedent scripts/manifest-yaml.mjs and event-registry-mirror.test.mjs. This keeps the runtime package uncoupled from governance documents (the engineering objection). |
| D6 | Route coverage | An apps/api test asserts two things: the baseline's API-host prefixes include API_PREFIX plus UNVERSIONED_PREFIXES, and every `apiRoutes()` route resolves to exactly one most-specific surface. The deliberate failures are mutated baselines (remove `api-general`, which leaves `GET /api/v1` uncovered; remove `webhooks`), not a forged `/internal/x` route. | router.ts:211 already refuses paths outside the prefixes, so a synthetic route cannot be built (engineering judge, confirmed); api-root.ts:20 mounts `API_PREFIX` itself. |
| D7 | Server authentication unchanged (AC-01) | The `authenticate` step is untouched. Tests send `cf-connecting-ip`, `cf-access-jwt-assertion`, `cf-access-authenticated-user-email` and `cf-turnstile-response` to an `authenticated` route and still get AUTH_*. An allowed-origin request with no bearer token is refused, carrying CORS headers so the browser can read the error. | AC-01; Constitution §20.10; CLAUDE.md "Authorization/policy server-side". |
| D8 | CORS configuration | `API_CORS_ALLOWED_ORIGINS` in the `api` section: **required, no default**. The value is the literal `none` or a comma-separated list of exact serialised origins (`new URL(o).origin === o`). Refused at startup: `*`, `null`, a path, a trailing slash, userinfo, duplicates. https only, except loopback http when `APP_ENV=development` (raised with the owner). The start log records the count only. | Owner scope addition 2026-10-31; API & Contract spec §28 (line 518); IDS §30 fail fast; Deployment Manifest §5; config.ts no-default pattern. |
| D9 | CORS behaviour | New `apps/api/src/http/cors.ts` (pure parsing and evaluation); applies to **/api/v1 only**.<br><br>**Preflight** (OPTIONS with Origin and Access-Control-Request-Method):<ul><li>Answered before authentication.</li><li>Success: 204 with ACAO set to the echoed origin, Allow-Methods set to the router's methods for that path (HEAD maps to GET), Allow-Headers set to the requested headers, and `Vary: Origin, Access-Control-Request-Method, Access-Control-Request-Headers`.</li><li>The requested headers must sit inside an allowlist built from `authorization`, `content-type`, IDEMPOTENCY_KEY_HEADER, CORRELATION_HEADERS and CLIENT_HEADERS.</li><li>Refusals carry no ACAO: origin refused is 403 `API_CORS_ORIGIN_NOT_ALLOWED` (POLICY); method or headers refused is 400 `API_CORS_PREFLIGHT_REFUSED` (VALIDATION, `details.reason`).</li><li>An unknown path stays API_ROUTE_NOT_FOUND. A non-preflight OPTIONS, and any OPTIONS on /health or /webhooks, keeps today's behaviour.</li></ul>**Actual requests** from an allowed origin get ACAO and `Access-Control-Expose-Headers: x-request-id, x-correlation-id, idempotency-replayed, retry-after` on success, failure, the outer catch and the SSE `writeHead` (stream.ts:139). `writeFailure` gains `extraHeaders`. Every /api/v1 response gets `Vary: Origin`.<br><br>A disallowed or absent origin is **served normally without CORS headers** (no blanket 403). No Allow-Credentials, no Max-Age. | pipeline.ts:164; respond.ts:41-54 (no extra headers today) and 65-84; FIX-API-006 D8 (stream, bearer header, no cookies); API & Contract spec §4; taxonomy has no 405. |
| D10 | RedisStore extension | Add `incrementWithTtl(key, ttlMs) → {count, ttlMs}` to the port. It is one Lua script through the existing `client.eval` (INCR, then PEXPIRE when PTTL < 0, then return count and PTTL). Added to the ioredis adapter and the memory fake (injectable clock); `isRedisStore` updated. The keys.ts `rate-limit` owner text becomes FIX-SEC-002. | store.ts has no atomic increment; the COMPARE_AND_DELETE_SCRIPT precedent; a get-then-set counter races across replicas. |
| D11 | Limiter | `createRateLimiter({store, environment, rules})` in platform/security. Fixed window. The key is `fixora:{env}:rate-limit:{bucket}:{digest}`, where the digest is SHA-256 of `provider` + NUL + `subject` (length and grammar checked by `redisKey`). No raw identity reaches Redis. Rules are `{limit, windowMs}` supplied by the caller. Idempotent replays count. | IDS §15 and §58; Data Architecture §19; Day-4 §5 (Rate Limit in the API layer); the requirement's Redis Usage section. |
| D12 | Pipeline binding | Route option `rateLimit: {bucket}`. `defineRoute` allows it only with `auth: 'authenticated'` and refuses it on stream, probe and webhook routes. `createRequestListener` refuses a bucket with no rule or a missing limiter (the SSE precedent). The step runs after authentication and before the idempotency key and body, under the request deadline. A limited request gets 429 `RATE_LIMITED` with `Retry-After = max(1, ceil(pttl/1000))`. **No route binds a bucket, no rate-limit env variable is added and no Redis is composed in this requirement.** | router.ts:35 (RouteAuth is `anonymous` / `authenticated` / `signature`); apps/api/.env.example REDIS_URL note; whether the values are security config or Policy values is still open (IDS §30), so adding a variable now would presume the answer. |
| D13 | Fail closed | Store failure or timeout gives 503 `RATE_LIMIT_UNAVAILABLE` (INTERNAL, retryable, cause chained, owner FIX-SEC-002), not REDIS_UNAVAILABLE. The handler never runs. There is no fail-open switch. Redis stays out of /health/ready. No new timeout: calls are bounded by the request deadline. | Failure Flows "never convert ambiguity to success"; Constitution §23; queues errors.ts (REDIS_UNAVAILABLE is an infrastructure code); IDS §51. |
| D14 | Errors | `RATE_LIMITED`: POLICY, 429, retryable, **provisional**, fixed message, no details (the value travels in the header). `RATE_LIMIT_UNAVAILABLE` as in D13. `API_CORS_ORIGIN_NOT_ALLOWED` and `API_CORS_PREFLIGHT_REFUSED` in apps/api errors.ts, owner FIX-SEC-002. No change to taxonomy.ts; finding R2 goes to specification governance. | API & Contract spec §6-7 (line 140); taxonomy.ts:12-39; app-error.ts:71-75 (category not on the wire); progress report Appendix H (rate-limit category, owner FIX-SEC-002 plus specification governance). |
| D15 | Turnstile | Ship in platform/security:<ul><li>the vendor-neutral `HumanChallengeVerifier` port: `verify({token, action}, ctx)` returns `passed{action, hostname, challengedAt}` or `refused{reason}`</li><li>a scripted fake on `./testing`</li><li>a fetch-based siteverify adapter (no SDK) whose `secret`, `expectedHostnames` and optional `fetch` are **injected by the caller**</li></ul>The adapter checks success, action and hostname, length-checks the token before any call, sends no `remoteip`, and maps transport, 5xx and malformed answers to the existing PROVIDER_UNAVAILABLE / PROVIDER_INVALID_RESPONSE. A failure is never a pass.<br><br>**Not shipped:** an env variable, a route option, a pipeline stage, a token header, OpenAPI rules or committed keys (Cloudflare's test keys included). | Requirement Alternative Flows (FIX-SEC-002 is the Wave 0 requirement responsible for Turnstile; vendor fixed by Constitution §27); only FIX-SEC-002 mentions Turnstile (grep); platform/storage R2 fetch-adapter precedent; header and secret names are raised, not decided (API & Contract §4, Deployment Manifest §10). |
| D16 | OpenAPI | Add a `Retry-After` header (integer seconds) to the existing `TooManyRequests` response (openapi.yaml:230, referenced by no operation today). Document CORS in `info.description`. Regenerate contracts/generated. No new operations or extensions. | rules.ts:163-177 checks only component kinds, not response keys; confirmed by `pnpm contracts:validate` at implementation. The requirement's API Contracts section; API & Contract spec §31 (prefer additive changes). |
| D17 | Observability and audit | The request log line gains `cors` (`preflight-allowed`, `preflight-refused:<reason>`, `applied`) and `rate_limit` (`limited` or `unavailable`). Never logged: origin values, identity, digest, token, secret. No new counter: 429 and 503 already appear in http.server.* by status. A limited request is not reported as an unexpected failure. No audit rows. | API & Contract spec §29; requirement Security/Privacy and Audit; the platform/README logging rules. |
| D18 | Documentation | `.env.example` (apps/api and root) gains `API_CORS_ALLOWED_ORIGINS` (name and comment only). Updated: platform/README row, platform/security/README (surface table, OD table, FIX-DEP-004 apply notes), platform/queues/README, apps/api/README.md:190-201, the five client READMEs, the body.ts:69 comment, plan, requirement record and own progress rows. **Not edited:** the Deployment Manifest .md and .yaml, the API & Contract spec, taxonomy.ts, FIX-DEP-004.md. | AC-05; Deployment Manifest §7 ("names defined in typed config"); unchanged since b78105e (git log); CLAUDE.md delivery rules. |

### 1.3 Boundary check

No owner-reserved item is decided:
- Every rate-limit number, window, counting characteristic and action, the WAF sensitivity and action, and the edge body limit are `unresolved` decision IDs.
- Hostnames and origins are configuration with no default (`none` is the explicit deny).
- The Turnstile secret, keys and which flows get Turnstile are not chosen; the adapter takes them injected.
- `/health` exposure and the ops and management access mechanism are unresolved.
- No Cloudflare account, plan or spend is assumed; the baseline does not depend on any plan.
- Production is refused by the validator.
- No ADR is accepted, no deployable is added, no governance source is edited.

ADR: **No.** Against the Constitution §31 triggers:
- no new service or deployable;
- no new database, queue or event technology (Redis rate limiting is approved in IDS §15, and the purpose is already reserved);
- no change of ownership or event model;
- authentication and authorization are untouched and no client-address trust is introduced, so there is no material security/auth architecture change;
- the API changes (CORS headers, a Retry-After header, new codes) are additive, so the version strategy is not broken.

ADR candidates are recorded and not decided: Cloudflare Access as an identity gate for Operations and Management; origin lock-down by tunnel or origin authentication; trusting `cf-connecting-ip` or another proxy address; an infrastructure-as-code tool for FIX-DEP-004. A 13th error category is a specification-governance change rather than an ADR.

### 1.4 Scope

New:
- `platform/security/{package.json, tsconfig.json, tsconfig.build.json, eslint.config.js, vitest.config.ts, vitest.integration.config.ts, README.md}`
- `platform/security/edge/baseline.json`
- `platform/security/src/{index.ts, errors.ts, edge-baseline.ts, edge-validate.ts, rate-limit.ts, challenge.ts, turnstile.ts, testing.ts}` and their tests: `edge-baseline.test.ts`, `rate-limit.test.ts`, `turnstile.test.ts`, `testing.test.ts`, `errors.test.ts`, `rate-limit.integration.test.ts`
- `scripts/edge-baseline-mirror.test.mjs`
- `apps/api/src/http/cors.ts` and `cors.test.ts`
- `apps/api/src/edge-coverage.test.ts`
- `docs/implementation/FIX-SEC-002-plan.md` (FIX-OBS-003 format: 1.1-1.6, then section 2)

Modified:
- `platform/queues/src/{store.ts, ioredis-store.ts, testing.ts, keys.ts}` plus their tests, `redis.integration.test.ts` and README
- `apps/api/src/http/{pipeline.ts, router.ts, respond.ts, stream.ts, errors.ts, request-log.ts, body.ts (comment)}` plus `router.test.ts`, `errors.test.ts`, `request-log.test.ts`, `server.test.ts`, `stream.test.ts`
- `apps/api/src/{config.ts, bootstrap.ts}` plus tests and existing fixtures that need the now-required variable
- `apps/api/package.json`, `apps/api/.env.example`, root `.env.example`, `apps/api/README.md`
- `contracts/api/openapi.yaml` and `contracts/generated/api/*`
- `platform/README.md`, the five client READMEs, `pnpm-lock.yaml` (workspace links only)
- `docs/requirements/wave-0/FIX-SEC-002.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` (own rows; IN PROGRESS until merged)

### 1.5 Design

```
request
  -> identifiers/context -> client headers
  -> [path under /api/v1 and Origin present?]
        preflight? --(origin not allowed)-------------> 403 API_CORS_ORIGIN_NOT_ALLOWED (no ACAO)
                   --(unknown path)-------------------> 404 API_ROUTE_NOT_FOUND
                   --(method/headers not allowed)-----> 400 API_CORS_PREFLIGHT_REFUSED (no ACAO)
                   --(ok)-----------------------------> 204 ACAO/Allow-Methods/Allow-Headers/Vary   [END]
        actual + allowed origin -> corsHeaders = {ACAO, Expose-Headers, Vary}
        actual + other/absent origin -> corsHeaders = {Vary}   (served normally; not a gate)
  -> router.match (OPTIONS non-preflight -> API_METHOD_NOT_ALLOWED, unchanged)
  -> authenticate (UNCHANGED; cf-* headers carry no authority)          -> AUTH_* + corsHeaders
  -> rateLimit? (authenticated routes only; under deadline)
        limiter.hit(bucket, sha256(provider\0subject)) -> RedisStore.incrementWithTtl (Lua)
          over limit  -> 429 RATE_LIMITED + Retry-After + corsHeaders   (handler never runs)
          store fails -> 503 RATE_LIMIT_UNAVAILABLE + corsHeaders        (fail closed)
  -> idempotency key -> body -> handler
  -> writeSuccess / writeFailure(extraHeaders) / stream writeHead / outer catch  (all + corsHeaders)
  -> request log (cors, rate_limit fields; no origin/identity) -> telemetry

edge (declared here, applied by FIX-DEP-004): role -> surfaces -> {waf, rateLimit, cache, tier,
  access, bodyLimit, turnstile} each {unresolved: OD-SEC-002-xx} | {value, decided: ref}
Turnstile: HumanChallengeVerifier port <- siteverify adapter (fetch, injected secret) | fake; no consumer yet
```

Tests:

AC-03 deliberate violations:
- **Edge baseline:** copies of the real `baseline.json`, each mutated once, give the expected code. The real file gives zero findings.

  | Mutation | Expected code |
  |---|---|
  | bare `100` threshold | EDGE_THRESHOLD_INVENTED |
  | `api-auth` removed | EDGE_SURFACE_MISSING |
  | webhooks rule removed | EDGE_RATE_LIMIT_MISSING |
  | manage tier `standard` | EDGE_POSTURE_WEAKER |
  | API surface `cache: standard` | EDGE_API_CACHED |
  | challenge on `/webhooks` | EDGE_CHALLENGE_ON_MACHINE_SURFACE |
  | Turnstile on an authenticated flow | EDGE_TURNSTILE_ON_AUTHENTICATED |
  | extra `skipServerAuth` field | EDGE_UNKNOWN_FIELD |
  | unknown decision ID | EDGE_DECISION_UNKNOWN |
  | `production` environment | EDGE_ENVIRONMENT_NOT_ALLOWED |
  | duplicate matcher | EDGE_SURFACE_DUPLICATE |

- **Mirror test:** a role or access level that drifts from the Deployment Manifest YAML fails; a hostname or secret-shaped string fails.
- **Coverage:** a baseline without `api-general` leaves `GET /api/v1` uncovered; a baseline without `webhooks` breaks the prefix-equality check.
- **CORS runtime:** a preflight from a disallowed origin gets 403 with no ACAO. Startup refuses `*`, `null`, a path, userinfo, duplicates, and http outside development. A missing variable refuses startup.
- **Composition:** `defineRoute` refuses `rateLimit` on `anonymous` and `signature` routes and on stream and probe routes; `createRequestListener` refuses a bucket with no rule or a missing limiter.
- **Fail closed:** a store that rejects, or hangs past the deadline, gives 503 RATE_LIMIT_UNAVAILABLE and the handler spy is never called.

Unit tests:
- **Limiter** (memory store, controllable clock): requests 1..N allowed and N+1 limited with the correct Retry-After; the window resets; buckets and subjects are isolated; the key never contains the raw subject; invalid rules are refused.
- **incrementWithTtl** (fake, plus a scripted client): arguments checked; TTL set when absent and a missing TTL repaired.
- **Turnstile adapter** (injected fetch):

  | Siteverify answer or input | Result |
  |---|---|
  | success | passed |
  | `success:false`, wrong action or wrong hostname | refused |
  | network error, abort, 5xx | PROVIDER_UNAVAILABLE |
  | non-JSON | PROVIDER_INVALID_RESPONSE |
  | over-length token | refused, no call made |

  The secret and token never appear in errors or logs, and no `remoteip` is sent. The fake substitutes behind the same port.
- **Error definitions:** each code's category, status and retryable flag.
- **Header allowlist:** a drift test against the header constants.
- **Request log:** no origin or identity values.

End to end (server.test.ts over node:http):
- allowed-origin preflight gets 204 with no Allow-Credentials and no Max-Age;
- refusals for method and for headers;
- an unknown path gets 404;
- OPTIONS on /health and /webhooks, and a non-preflight OPTIONS, are unchanged;
- ACAO and Expose-Headers appear on 200, on 401 and 429 envelopes, on SSE and on the outer catch;
- a disallowed-origin request is served without ACAO and is still AUTH-refused;
- AC-01 cf-* header cases;
- 429 with Retry-After, raised before the body is read and before the idempotency key is required.

Integration (real Redis, per-run prefix):
- 200 concurrent increments return 1..200 exactly once each with one TTL;
- two listeners sharing Redis count together (simulating replicas);
- the limiter refuses at N+1 and recovers after the window.

Contract:
- `contracts:validate` and regeneration with Retry-After;
- `api.contract.test.ts` unchanged and green.

Root commands: pnpm lint, format:check, typecheck, test:architecture, test, test:integration, test:contract, db:validate, contracts:validate, events:validate, build, secrets:scan, bundles:check. No E2E: no new deployable.

### 1.6 Size, risks and what is raised with the owner

Size: about 2,600 lines, about 55% tests.

Risks:
1. Until the owner locks the origin, the public `*.up.railway.app` domain bypasses every edge control. This is the top security risk, raised as OD-07.
2. FIX-DEP-004's objective omits rate limits and Turnstile (OD-13). Unresolved placeholders will stall FIX-DEP-004 until the owner supplies numbers, plan and posture; this is an intended, explicit stop.
3. Making `API_CORS_ALLOWED_ORIGINS` required breaks every existing fixture and local `.env` that lacks it, so they must all be updated in the same change.
4. A fixed window allows bursts of up to twice the limit across a window boundary (documented).
5. Failing closed makes Redis an availability dependency for bound routes. No route is bound today.
6. The Turnstile adapter is built from vendor documentation with no account, so its first live check comes later.
7. POLICY is provisional for 429. The change risk is internal only, because the category is not on the wire.
8. CORS touches every response writer. The end-to-end cases above are the guard.
9. Adding a method to the RedisStore port touches the FIX-DATA-005 package (an additive change).

Raised with the owner (not blocking):

- OD-SEC-002-01: Edge rate-limit requests, period, counting characteristic and action per surface (/api/v1, auth, ops, manage, partner, upload, /webhooks, and /health if limited), for development and staging.
- OD-02: WAF ruleset sensitivity and action per role; what "stricter" and "strictest" mean concretely.
- OD-03: Cloudflare plan and spend (the number and features of rate-limit rules depend on it).
- OD-04: Hostnames per environment, and therefore the origins. Allow loopback http in development? In staging?
- OD-05: Should /health/live and /health/ready be restricted at the edge (the FIX-OBS-001 hand-off)?
- OD-06: Operations and Management access mechanism. Cloudflare Access would be an ADR candidate.
- OD-07: Origin lock-down. May a proxy client address ever be trusted? How is an IP address classified and how long may it be kept? (ADR candidate.)
- OD-08: The 429 category: confirm POLICY or add a RATE_LIMIT category (API & Contract §6, IDS §50, Client Standard §8).
- OD-09: Confirm fail-closed for rate-limited routes, and for future challenged routes, during an outage. May any class degrade open?
- OD-10: Are rate-limit numbers security configuration or governed Policy values (IDS §30, line ~1547)?
- OD-11: Turnstile flows beyond the IDS 23.3 examples, the widget mode, provisioning keys, and whether development uses Cloudflare's dummy keys.
- OD-12: Approve the specification additions: TURNSTILE_SECRET_KEY in Deployment Manifest §10, a token header in API & Contract §4, a pointer to the baseline from Deployment Manifest §4.
- OD-13: FIX-DEP-004's scope names only DNS/TLS/routing/WAF. Confirm it also applies edge rate limits, the body limit and the Turnstile widget, or reassign them.
- OD-14: The edge request-body limit relative to API_BODY_LIMIT_BYTES.
- OD-15: Basic secure headers for the API (IDS §58): `nosniff` and HSTS at the edge (FIX-DEP-004), in the pipeline, or later.

Deferred, and to whom:

- **Apply the baseline to Cloudflare** (WAF, rate-limit, cache and body rules, Turnstile widget, origin lock-down): FIX-DEP-004, subject to OD-13, after FIX-DEP-001 and the owner's plan and spend. Production: FIX-DEP-003 (Wave 11) and the owner.
- **Owner values and postures** (all EDGE threshold values, origins, access posture): the owner, recorded as `decided` references in baseline.json.
- **First bound rate-limit route** (buckets, the env variable and its parser, Redis composition, a Redis readiness check if needed, and an OpenAPI rule requiring 429 on limited operations): the first requirement that binds a route.
- **First Turnstile flow** (the challenge route option, pipeline stage, token header, secret variable, single-use-token versus idempotent-retry guidance, hostname source from the CORS origins, browser widget and PUBLIC_TURNSTILE_SITE_KEY): the first Customer & Identity signup or recovery flow, or the first Growth lead form, after OD-11 and OD-12.
- **Anonymous and per-address limiting in the API:** after OD-07, with an ADR if the owner chooses proxy trust.
- **Per-partner entitlement limits:** the Ecosystem partner API requirement (API & Contract spec §32).
- **Business quotas:** the Policy system (FIX-PLAT-006) and the owning domains.
- **Secure headers and HSTS:** OD-15. CSP, secure cookies and CSRF: the client requirements (Client Experience Standard §30).
- **Preflight Max-Age:** the first web-app API requirement, if preflight volume matters.
- **A rate-limit error category:** specification governance (finding R2).

## 2. Phase 2 implementation record

Implemented on `req/FIX-SEC-002-edge-baseline` from `main` `6c2881c`, in the same pull request (#116) as the plan, in two implementation commits: the baseline and the server controls, then the review fixes with this record. The implementation ran as a workflow of three agents on the committed plan (the security package and the Redis counter first, then the API pipeline and the edge baseline in parallel on disjoint files), followed by the review stack and the fixes below. The section 1.2 decisions were adopted under the delegated-decision rule; D4, D9, D13 and D15 were amended in implementation or review (section 2.7). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/security/` (`package.json`, configs, `README.md`) | D2: `@fixora/platform-security`, server-only, `.` and `./testing`, the JSON baseline shipped as `./edge/baseline.json` |
| `platform/security/edge/baseline.json` | D3, D4: the development and staging edge baseline; every threshold `{ "unresolved": "OD-SEC-002-NN" }` |
| `platform/security/src/edge-baseline.ts`, `edge-validate.ts` | D3 to D5: `parseEdgeBaseline`, `validateEdgeBaseline` with the `EDGE_*` codes, `matchEdgeSurfaces` |
| `platform/security/src/rate-limit.ts`, `errors.ts` | D11, D13, D14: `createRateLimiter`, `RATE_LIMITED`, `RATE_LIMIT_UNAVAILABLE` |
| `platform/security/src/challenge.ts`, `turnstile.ts`, `testing.ts` | D15: `HumanChallengeVerifier`, `createTurnstileVerifier`, `createScriptedChallengeVerifier` |
| `platform/security/src/*.test.ts`, `rate-limit.integration.test.ts` | unit, AC-03 mutation and real-Redis tests |
| `scripts/edge-baseline-mirror.test.mjs` | D5: roles and access levels against the Deployment Manifest YAML; no hostname or secret-shaped string |
| `apps/api/src/http/cors.ts`, `cors.test.ts`, `apps/api/src/edge-coverage.test.ts`, `apps/api/src/rate-limit.integration.test.ts` | D6, D8, D9, D12: the CORS policy, route coverage, two API listeners sharing one Redis counter |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/queues/src/{store,ioredis-store,testing,keys,index}.ts`, tests, `README.md` | D10: `incrementWithTtl` (one Lua script), the memory fake, the `rate-limit` purpose owned by FIX-SEC-002 |
| `apps/api/src/http/{pipeline,router,respond,stream,errors,request-log,body}.ts`, `src/{config,bootstrap}.ts`, tests, `package.json`, `.env.example`, `README.md`, `vitest.integration.config.ts` | D7 to D9, D12, D13, D17, D18: the preflight answer, CORS headers on every `/api/v1` writer, `API_CORS_ALLOWED_ORIGINS`, the `rateLimit` route option and step, the two CORS error codes, the log fields |
| `contracts/api/openapi.yaml`, `contracts/generated/api/openapi.json` | D16: `Retry-After` on `TooManyRequests`, CORS in the description |
| root `.env.example`, `platform/README.md`, the five client READMEs, `scripts/validate-workspace.packages.test.mjs` | D18 and the canonical package list |
| `docs/requirements/wave-0/FIX-SEC-002.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

One new package; no deployable, vendor SDK, external dependency, endpoint, migration or governance-document edit. One new configuration key, `API_CORS_ALLOWED_ORIGINS` (required, no default).

### 2.3 Size

About 5,900 lines across 68 files, roughly 55% tests and test fixtures; the baseline JSON and its validator account for about 1,300.

### 2.4 Tests

- `@fixora/platform-security` unit: 55 new: the real baseline yields no finding and every AC-03 mutation yields its code (an invented number, a missing surface or rate-limit rule, a weaker posture, a cached API, a challenge on a machine surface in string or structured form, Turnstile on an authenticated flow, an unknown field, an unknown decision, production, a duplicate matcher); segment and trailing-slash matching; the limiter's window, isolation, digest key, fail-closed outcomes and the closed-store `TypeError`; the Turnstile adapter's every answer, including what is `PROVIDER_UNAVAILABLE` (only before the vendor acted) and what is `PROVIDER_OUTCOME_UNKNOWN`; the fake. Integration: 2 new (refused at N+1 and recovered after the window; two limiters on separate connections counting together).
- `@fixora/platform-queues` unit: 5 new (30): the counter's fake, its reply mapping and refusals. Integration: 3 new (9): 200 concurrent increments 1..200 exactly once with one lifetime, the window restarting, a missing lifetime repaired.
- `@fixora/api` unit: 29 new (126): origin parsing and every refusal (a wildcard host included); preflight answers and refusals; CORS headers on success, failure, the outer catch and the stream; the header drift guard; route coverage against the baseline; composition refusals; 429 with `Retry-After` before the body and the idempotency key; fail-closed with the handler never run, and the deadline keeping its own answer; Cloudflare headers carrying no authority (AC-01). Integration: 1 new (8): two API listeners counting one caller together on a real Redis.
- Tooling: 6 new (the edge mirror). Contract: `contracts:validate` and the contract test pass with the regenerated document.

### 2.5 Review

- `/code-review` (medium, over `6c2881c..9009120`): nine findings, unverified, judged here. Applied: the preflight header list lacked `last-event-id`, so a fetch-based stream reconnect was refused; a store's `TypeError` (a closed store) was reported as a retryable outage; a deadline that fired during the count was answered as a rate-limit outage instead of the timeout (D13 amended); the memory counter accepted a value the adapter refuses; a structured challenge action escaped the validator; a padded Turnstile token was sent as given. Not applied: the second router match listing `HEAD` (it is how a `HEAD` request is routed); the limiter's own check of the store's answer (defence against another implementation of the port); the bucket grammar beside the Redis key grammar (a mismatch already fails at composition, because a bound bucket needs a rule and every rule's bucket is checked against the key grammar).
- Adversarial review workflow (five lenses: CORS, rate limiting and the counter, the challenge port, the edge baseline, governance; one verifier per lens, which ran probes against the built packages and a real Redis): sixteen findings, seven confirmed (six distinct), nine refuted. Confirmed and applied: a wildcard host (`https://*.example.com`) started the API with an entry no browser sends (refused); a Turnstile failure after dispatch was reported as `PROVIDER_UNAVAILABLE`, although siteverify spends the token when it checks it (now `PROVIDER_OUTCOME_UNKNOWN`, the FIX-PLAT-008 rule; D15 amended); the `health` surface had no rate-limit block, which quietly answered OD-SEC-002-01 (an unresolved block added; D4 amended); edge matching ignored the router's trailing-slash rule; the structured challenge action (above). Confirmed and documented, not changed: ioredis resends a command in flight when a connection drops, so one count may be recorded twice; the over-count only ever errs strict, and disabling resend would leave every in-flight command of the shared store hanging without a command timeout. Refuted: a frozen `Set` is still mutable (no code mutates it; typed read-only); the fake throwing synchronously (the FIX-PLAT-008 fake's documented behaviour); three edge-matching rankings (the documented design, with the stricter surface applied at the edge and coverage checked by the API test); a `decided` value passing (the documented recording path; no machine can prove an owner's approval); the loopback-http rule (D8 as adopted); a 404 preflight absent from the contract text; empty namespaces marked active; the progress rows absent from the implementation commit (written with this record).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/security`, `platform/queues`, `apps/api` | passed; 55, 30 and 126 tests |
| Root `pnpm format:check`, `lint`, `typecheck`, `build`, `test`, `test:architecture`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`; the CI workflow and planning-doc checkers | all passed on the final tree |
| `pnpm test:integration --concurrency=1` | 25 of 25 tasks passed against the local PostgreSQL 16 and Redis |
| `node --test scripts/edge-baseline-mirror.test.mjs` | 6 passed |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #116 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation. AC-01 is met by a validated declaration of the edge controls and live server-side controls that never replace server authentication; the edge rules go live when FIX-DEP-004 applies them.
- ADR: none created or needed; no section 31 trigger (section 1.3).
- Decisions amended within the delegated boundary: D4 (the `health` surface carries an unresolved rate-limit block; finding codes beyond D5's list, such as `EDGE_SHAPE_INVALID`, and fields that express D4 and D5); D9 (`last-event-id` may be requested; requested headers answered lower-case; `HEAD` beside `GET` except on stream routes); D13 (a deadline that fires during the count keeps `API_REQUEST_TIMEOUT`); D15 (failures after dispatch are `PROVIDER_OUTCOME_UNKNOWN`; a refused configuration is `PROVIDER_REJECTED`; a padded token is malformed).
- Raised with the owner, not blocking: OD-SEC-002-01 to OD-SEC-002-15 (section 1.6), unchanged.
- Follow-ups: the first route that binds a rate-limit bucket (its values, the variable, Redis in the API, a readiness check); the first Turnstile flow (route option, stage, token header, secret variable); FIX-DEP-004 applying the baseline (subject to OD-SEC-002-13); whether the shared Redis store should disable command resend with a command timeout for every command.

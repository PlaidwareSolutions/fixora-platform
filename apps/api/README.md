# @fixora/api

| Item            | Value                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Directory       | `apps/api`                                                                                                                              |
| Railway service | `fixora-api` (Deployment Manifest section 13)                                                                                           |
| Kind            | Node.js process, compiled with `tsc` to `dist/`; `pnpm --filter @fixora/api start` runs `dist/main.js`                                  |
| Purpose         | transactional and query API; the modular monolith that hosts the 13 logical domain modules, which arrive with their domain requirements |

Created by **FIX-REPO-002** as a buildable process skeleton; given its process by **FIX-API-001**:
the HTTP server, `/api/v1` routing, the request context and the middleware every route shares.

## What runs here

`src/main.ts` starts `startApi` (`src/bootstrap.ts`) and stops it on `SIGTERM` or `SIGINT`. The
bootstrap loads and validates the configuration through `@fixora/platform-config` (the `runtime`,
`database` and `api` sections; a missing or malformed variable refuses to start with the standard
findings on standard error, never a value), creates the root logger from the runtime identity with
a standard-output sink at `API_LOG_LEVEL`, the database handle (asserting the fourteen-schema
baseline and creating no structure; migrations run before this process as a separate step), the
Customer & Identity composition (`src/composition/customer-identity.ts`, FIX-ID-002 D4, D5: the
domain's application through its `./application` entry, and the pipeline's `ActorResolver` over the
domain facade's `resolveActor`; never the test-only `systemActors` override, D10; since
FIX-HOME-002 also the `propertyAccess` lookup over the facade's `getPropertyAccess`), the Home
Intelligence composition (`src/composition/home-intelligence.ts`, FIX-HOME-002 D1, D11: the domain's
application through its `./application` entry, never the test-only fixed clock; since FIX-HOME-006
D8 with the waitlist-consent adapter of `src/composition/waitlist-consent.ts` over Customer &
Identity's facade on the **decision pool**, a second database handle opened with
`DECISION_POOL_SETTINGS` once the migration gate passed and closed at shutdown, while the request
pool uses `REQUEST_POOL_SETTINGS`; ADR-0011 P1 to P3; since FIX-HOME-004 D6 with the process's one
outbox, `createOutbox` over the event contracts loaded and validated from the repository checkout
(`loadEventContracts`, the root found from the module's own path as the worker does) right after the
configuration, before anything opens, so a checkout without valid contracts refuses to start), the
Trust & Risk composition (`src/composition/trust-risk.ts`, FIX-RISK-005 D1, D4, D8: the domain's
application through its `./application` entry with the declared policies and the same outbox; the
Diagnosis & AI composition passes the same outbox too (FIX-DIAG-004 D-8), so its commands append
their events in the request transaction; its
create route reads a scope's geography path from Home Intelligence's facade `getGeographyPath` on the
decision pool, and its approve route reads the sole-holder fact from the Customer & Identity facade
query `isSoleActivePlatformHolder` on the decision pool, advisory and failing closed), the
router and the server (the unselected provider until the identity vendor arrives, and the Customer &
Identity authoriser of FIX-ID-005), listens on `PORT` until the signal aborts, then stops accepting connections,
closes each connection as its response finishes, waits at most the request deadline for the rest,
closes them and the database. A stop signal that arrives during start-up ends the process without
listening; a start-up failure is logged as one with the stable code of its cause (a driver code such
as `ECONNREFUSED`), never a value, and the entry point says whether the process failed to start or
failed while stopping.

Every request runs the same pipeline (`src/http/pipeline.ts`), in this order:

1. **Identifiers.** `x-request-id` and `x-correlation-id` are read; a canonical uuid is accepted and
   lower-cased, anything else is replaced by a generated uuid (the replacement is logged by header
   name, never by value, at debug), a missing one is generated. Both are echoed on every response,
   error responses included, and carried as the ambient context of the request, so every log line
   written while it runs carries them without being passed by hand (`@fixora/platform-observability`).
2. **Client headers.** `x-fixora-client`, `x-fixora-client-version` and `x-fixora-build-id` are read
   under a strict grammar for the request log line only; an ill-formed value is dropped. They never
   influence authentication, authorisation or a business decision.
3. **Cross-origin policy (FIX-SEC-002).** Under `/api/v1` only (`src/http/cors.ts`). A preflight
   (`OPTIONS` with `Origin` and `Access-Control-Request-Method`) is answered here, before routing
   and authentication: from an origin `API_CORS_ALLOWED_ORIGINS` lists, for a known path, a method a
   route declares there (`HEAD` beside a `GET` that is not a stream) and request headers the API
   reads (`authorization`, `content-type`, `idempotency-key`, the identifier and client headers), it
   is `204` with the origin echoed, the path's methods and the requested headers, and `Vary` on all
   three. Refusals carry no `Access-Control-Allow-Origin`: another origin is
   `API_CORS_ORIGIN_NOT_ALLOWED` (403), an unknown path `API_ROUTE_NOT_FOUND`, a method or header
   outside the lists `API_CORS_PREFLIGHT_REFUSED` (400, `details.reason` `method` or `headers`). Every
   answer to an actual request from a listed origin, success, error envelope, status stream and the
   unexpected-failure fallback alike, carries `Access-Control-Allow-Origin` and exposes
   `x-request-id`, `x-correlation-id`, `idempotency-replayed` and `retry-after`; any other origin, or
   none, is served normally without them, because an origin is not authority (the request is
   authenticated and authorised as any other). Every `/api/v1` response carries `Vary: Origin`. No
   `Access-Control-Allow-Credentials` (the credential is a bearer header, never a cookie) and no
   `Max-Age` yet. `/health` and `/webhooks` have no CORS answer. Headers set by the edge
   (`cf-connecting-ip`, `cf-access-*`, `cf-turnstile-response`) carry no authority anywhere.
4. **Routing.** The request target must be the origin form (`/path?query`) or a proxy's absolute
   form; anything else (a scheme-relative `//host/path`, a backslash) matches no route and is never
   rewritten. A route is declared once with `defineRoute({ method, path, operationId, auth, body?, handle })`
   (`src/http/router.ts`): GET, POST, PUT, PATCH or DELETE; an absolute pattern with `:param`
   segments under `/api/v1`, or under `/health` (FIX-OBS-001) or `/webhooks` (FIX-API-005), the two
   namespaces the Initial Deployment Specification places outside the versioned API; a stable
   `operationId` the OpenAPI document (FIX-API-002) will carry; `anonymous` or `authenticated`; a
   `json` body or none. A literal segment is matched before a parameter at the same position, so
   `/users/me` and `/users/:id` coexist whatever their registration order. `HEAD` is answered by the
   `GET` route of the same path without the body. An unknown path is `API_ROUTE_NOT_FOUND` (404); a
   known path with another method, an `OPTIONS` that is not an `/api/v1` preflight included, is
   `API_METHOD_NOT_ALLOWED` (400, `details.allowed`).
5. **Authentication.** Every request runs `authenticate` of `@fixora/platform-auth` with the raw
   `Authorization` header and the one provider the bootstrap composed: no credential is anonymous,
   presented material is verified or refused and never degrades to anonymous; an `authenticated`
   route then requires an identity (`AUTH_REQUIRED` otherwise). `selectAuthenticationProvider`
   (`src/http/authentication.ts`, FIX-HO-001 D5) picks it from a closed set by `AUTH_PROVIDER` of the
   `stytch` section: the Stytch adapter (the three `STYTCH_*` keys are then required), or, by default,
   the **unselected provider**: it verifies nothing, so every presented credential is refused as `AUTH_PROVIDER_UNAVAILABLE` (503, retryable) and the start-up log says so. The
   authoriser composed is the Customer & Identity `Authorizer` (FIX-ID-005 D15, through
   `composeCustomerIdentity`; the start-up line says `authorizer: 'customer-identity'`); the
   pipeline authorises every authenticated route with it (step 11), so FIX-PLAT-005 finding Z-8 is
   closed (ADR-0011 S5). `DENY_ALL_AUTHORIZER` stays the platform default where nothing is composed.
6. **Rate limit (FIX-SEC-002).** A route declared with `rateLimit: { bucket }` (only an
   authenticated route that is neither a stream nor a probe; `createRequestListener` refuses a bucket
   the composed `RateLimiter` of `@fixora/platform-security` has no rule for, or no limiter) counts
   the request against the verified identity, after authentication and before the idempotency key
   and the body, under the request deadline. Over the limit it is `RATE_LIMITED` (429, retryable)
   with `Retry-After` in whole seconds; a count that fails or outlives the deadline is
   `RATE_LIMIT_UNAVAILABLE` (503, retryable): the request is refused, never let through, and there
   is no fail-open switch. Either way the handler never runs. No route binds a bucket and the
   bootstrap composes no limiter and no Redis yet: the first requirement that binds a route supplies
   the rule, its variable and the Redis composition.
7. **Actor (FIX-ID-002 D4).** On every `authenticated` route, streams included, after the rate limit
   (a limited request reads nothing) and before the idempotency key and the body, the pipeline
   resolves the internal actor through the `ActorResolver` port (`src/http/actor.ts`): a registered
   user `{ kind: 'user', id, status }` or `{ kind: 'unregistered' }`. `createRequestListener` refuses
   a router with an authenticated route and no resolver; the composition root implements it with the
   Customer & Identity facade, and suites without that domain use the stub of
   `src/test-support/access.ts`. An unregistered principal is `API_ACTOR_NOT_REGISTERED` (AUTH 403)
   unless the route's `access.allowUnregistered` lets it through (registration and `GET /me`). A
   lookup that fails refuses the request with its own code (`DATABASE_UNAVAILABLE`, the deadline) or
   as an unexpected failure, never as anonymous or unregistered; an answer that is not an actor is a 500. A suspended or closed user resolves with its status; the domain decides what it may do. The
   id reaches the handler as `request.actor`, the request context as `actor_id`, and the ambient
   context of everything after this step, so every log line of the handler carries it.
8. **Body.** On a `json` route the body must be `application/json` (UTF-8; no other parameter), is
   bounded by `API_BODY_LIMIT_BYTES` while it streams (a declared or an actual size over the limit is
   `API_BODY_TOO_LARGE`), and must be a JSON document (`API_BODY_INVALID_JSON`, with the reason).
   The parsed value reaches the handler as `unknown`; validating its shape is the handler's. A
   refused or cut-short body is read out and discarded, as Node does for a body nobody read, so the
   connection stays correctly framed for its next request; a client that leaves mid-body gets no
   answer and is logged as disconnected.
9. **Idempotency (FIX-API-003).** A route declared with `idempotency: 'required'` (only an authenticated
   POST, PUT, PATCH or DELETE) needs the `Idempotency-Key` header (`IDEMPOTENCY_KEY_REQUIRED` or
   `IDEMPOTENCY_KEY_INVALID`, 400) and runs its handler inside one transaction the pipeline opens,
   passed as `request.transaction`; every effect goes through it. A retry with the same key and request
   gets the committed result again with `Idempotency-Replayed: true` and the handler does not run; the
   same key with another request is `IDEMPOTENCY_KEY_REUSED` (409); a concurrent retry is
   `IDEMPOTENCY_REQUEST_IN_PROGRESS` (409, retryable). A failed handler stores nothing, so a retry
   executes again. A request that outlives its deadline answers `API_REQUEST_TIMEOUT`
   (retryable) while its transaction may still commit: the client retries with the same key, which
   is answered in progress until the outcome is known and then replays it; a new key could apply the
   effect twice. The log line carries `idempotency: applied | replayed`, never the key. The protocol
   is `runIdempotent` of `@fixora/platform-idempotency`; the bootstrap hands the pipeline its database.
   `idempotency: 'exclusive'` (FIX-DIAG-013) also needs the key, and only refuses a second request while
   the first is running (`runExclusive`): nothing is stored or replayed and no transaction is opened
   around the handler. Such a route may declare `beforeBody`: its `access` is then authorised and
   `beforeBody` runs before the body is read, and only then may it set its own `bodyLimitBytes`.
10. **Versioned commands (FIX-API-004).** A route declared with `concurrency: 'expected-version'` (a
    POST, PUT, PATCH or DELETE with a `json` body) requires the body's `expected_version`, an integer from
    1 to 2147483647 (`EXPECTED_VERSION_REQUIRED` or `EXPECTED_VERSION_INVALID`, 400), and gives it to the
    handler as `request.expectedVersion`; the handler applies `versionedUpdate` of
    `@fixora/platform-database`, so a stale command is `VERSION_CONFLICT` (409, `details.current_version`)
    and overwrites nothing. `expected_version` is checked with the body, before the idempotency key is
    looked up, so a request missing it is a 400 even under a reused key. On a route that is also
    idempotent, the update runs in `request.transaction` and a retried command replays its original
    result instead of conflicting with its own update; on any other versioned route the handler's
    domain opens its own transaction for the update.
11. **Access (ADR-0011 S5; FIX-ID-002 D3).** Every `authenticated` route that is not a stream
    declares `access: { permission, resource?, allowUnregistered? }`; `defineRoute` refuses one
    without it, and refuses it on an `anonymous` or `signature` route and on a stream (which declares
    `stream.permission`). After the body and the expected version are read, and before any
    transaction opens or the handler runs, the pipeline calls the route's `resource(request)` (it
    receives the request with its actor and may be async, reading a query facade; `undefined` means
    the permission targets no resource) and then `authorize` with the principal, the permission and
    that resource, both under the request deadline. A denial is `AUTH_FORBIDDEN` (403) and an
    authoriser that cannot decide `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable); a resource function
    that throws answers with what it threw (an owner's 404 code for an unknown resource), and the
    handler never runs. Because authorisation precedes `runIdempotent`, a replay is authorised again
    and a refused request writes nothing, not even the idempotency claim. `request.authorizer` stays
    on the request only for a further resource a handler discovers (ADR-0011 P1 applies inside a
    transaction). A route may also declare `errors`, the domain error definitions its handler and
    resource function can raise, for the published error catalog (`x-fixora-error-codes`).
12. **Provider webhooks (FIX-API-005).** A route under `/webhooks` declares `auth: 'signature'`,
    `body: 'raw'` and `webhook: { namespace, provider, verifier }`, at exactly
    `/webhooks/<namespace>/<provider>` (namespaces `payments`, `identity`, `messaging`,
    `integrations`); `defineRoute` refuses any other route there, so none can skip verification. No
    bearer authentication runs on it: a provider's `Authorization` header is not a Fixora credential and
    the principal stays anonymous. The exact bytes are read under `API_BODY_LIMIT_BYTES`, whatever the
    media type, and the provider adapter's `WebhookVerifier` checks them before any statement:
    `WEBHOOK_SIGNATURE_INVALID` (401) or `WEBHOOK_PAYLOAD_INVALID` (400), and nothing is recorded. A
    verified delivery opens one transaction: `receiveOnce` of `@fixora/platform-idempotency` answers a
    committed receipt for the provider's event id as a duplicate without any lock, refuses a delivery
    another request is applying right now with `WEBHOOK_DELIVERY_IN_PROGRESS` (409, retryable; never a
    wait), and otherwise records the receipt and runs the handler, which receives `request.webhook` (the
    normalised event) and `request.transaction`. The owning domain records its own provider event and
    appends its own events through the outbox there, and the dispatcher hands them to the worker. The
    handler only records and appends; slow work belongs to the worker. A delivery the domain rejects for
    good is recorded as rejected and the handler returns normally: a thrown error rolls the receipt back
    and answers 500, so the provider retries. Every accepted delivery, first or repeated, is answered
    `202 { event_id, duplicate }`; the handler's own result is not sent. The log line carries
    `webhook: accepted | duplicate | duplicate-differs`, never the signature, a header value or the
    body. No webhook route is mounted until a provider adapter exists.
13. **Status streams (FIX-API-006).** A route declared with `stream: { permission, resource, notifier }`
    is an authenticated GET under `/api/v1` ending in `/events`, with no handler; `defineRoute` and
    `createRouter` refuse anything else, and `HEAD` on it is `API_METHOD_NOT_ALLOWED`. Under the request
    deadline the pipeline authenticates, calls `authorize` with the declared permission on the
    resource the route names (so no stream skips authorisation; 401, 403 or 404 as the authoriser
    decides) and checks the process's cap (`API_STREAM_CAPACITY`, 503, retryable); only then does the
    stream open and leave the deadline. It answers `200 text/event-stream` with `Cache-Control:
no-store` and `X-Accel-Buffering: no`, sends `sync` first (fetch the resource now), then `changed`
    for each notice of `@fixora/platform-realtime`'s notifier on that resource (fetch it again, with the
    version when known), and a comment line every `API_SSE_HEARTBEAT_MS`. A notice never carries state,
    there are no event ids and nothing is replayed: `Last-Event-ID` is ignored and every connect starts
    with `sync`. The stream ends after `API_SSE_MAX_LIFETIME_MS` (the client reconnects and is
    authorised again), when the client leaves, or at shutdown, which ends every open stream at once and refuses one still
    being authorised. While the socket cannot take more, heartbeats are skipped and only the newest
    notice is kept and written when it drains, so the buffer stays bounded. Clients send the `Authorization`
    header with a fetch-based stream reader: no token in a URL, no cookie, so a plain browser
    `EventSource` is unsupported until a session mechanism exists. The log line carries `stream:
client-closed | lifetime | shutdown | failed` and `duration_ms` is the stream's
    lifetime. The streams mounted are the two of Operations (FIX-OPSW-014): a queue's and a case's
    events under `/api/v1/manage/ops`, composed only where the process has the three `API_SSE_*`
    settings (without them the routes do not exist and the API starts as before). Their keys are held
    on no resource, so they declare `scope: 'platform'`: the key is decided on no resource and the
    stream still hears its own record only. Every Operations command publishes the case and its
    queue after its transaction commits; a replay and a refused command publish nothing.
14. **Handler under the deadline.** The handler receives a typed request (method, path, params,
    query, header getter, context, principal, actor, authoriser, body, abort signal) and returns
    `{ status?, data }` or `{ status: 204 }`. Authentication, reading the body and running the handler
    share the `API_REQUEST_TIMEOUT_MS` deadline with the actor, resource and authorisation steps; past
    it the client receives `API_REQUEST_TIMEOUT`
    (503, retryable) and the handler's late result is discarded.
15. **Envelopes.** Success is `{ data, meta: { request_id, correlation_id } }` (API & Contract
    Specification section 5); any thrown value is translated by `toErrorResponse` of
    `@fixora/platform-errors` into `{ error, meta }` with the taxonomy status (section 6); an
    unexpected throw is `INTERNAL_UNEXPECTED` without its internals. Every response carries
    `Cache-Control: no-store`.
16. **One log line** (`src/http/request-log.ts`): `operation_id`, `method`, `route` (the pattern; a
    wrong-method request logs the pattern of the route its path matched; an unmatched request logs
    only the shape of its path, `/api/v1/*/*`, never the path), `status` (0 when the client had gone),
    `duration_ms`, `error_code` and the error block on failure, `auth` and `auth_provider` for an
    authenticated request with `actor_id` (the internal user id) once the actor step resolved one, or
    `actor: unregistered`; never the provider's subject (data minimisation, Architecture Constitution
    section 20; FIX-ID-002 D4); the three client fields when well-formed,
    `client_disconnected` when the client left first, `cors` (`preflight-allowed`,
    `preflight-refused:<reason>`, `applied`) and `rate_limit` (`limited`, `unavailable`) when they
    acted (FIX-SEC-002). Never the `Authorization` header, never a body, never an `Origin` value or a
    rate-limit key.
    Level: `error` for an unexpected or non-retryable server failure, `warn` for a retryable one, `info`
    otherwise. A request Node's parser refuses before any route exists (malformed, headers over the
    bound, stalled past the headers timeout) is answered with the parser's own status (400, 431, 408)
    and logged with the parser code only.

The routes today are `GET /api/v1` (`src/routes/api-root.ts`), the API identity: the service
name and `api_version`, and nothing else to an anonymous caller, which proves the versioned prefix and
the pipeline end to end; and the health endpoints (`src/routes/health.ts`, FIX-OBS-001):
`GET /health/live` answers `200 { status: 'alive' }` without touching a dependency, and
`GET /health/ready` runs the database's `ping()` (single-flight; the schemas are asserted at start-up) under
`API_HEALTH_CHECK_TIMEOUT_MS` (shorter than the request deadline), answering
`200 { status: 'ready', checks }` or `API_NOT_READY` (503, retryable) with each check's name and
outcome (`pass`, `fail` with its stable code, `timeout`) in `details.checks`. Once shutdown begins,
readiness fails on its `shutdown` check so traffic drains while liveness stays alive. Both are
anonymous and disclose no version, environment, host or driver message; both are declared
`probe: true`, so their successful request lines are logged at debug. Every business endpoint belongs to a domain module (API & Contract
Specification section 33), which mounts its `defineRoute` definitions under its namespace (Initial
Deployment Specification section 26) when its requirement arrives.

The Customer & Identity routes (`src/routes/identity.ts`, FIX-ID-002 decisions D1 to D4, D9, D11;
the route table of `docs/implementation/FIX-ID-002-plan.md` section 1.2.1) are 23 authenticated
routes: registration (`POST /api/v1/registrations`) and the self-service routes under `/api/v1/me`
(context, permissions, property access, consents and their `grant`/`withdraw`, terms acceptances,
communication preferences, `close`), which act only on the resolved actor and pass
`{ type: 'user', id: <own id> }` as the resource; the household routes (`POST /api/v1/households`,
`GET /api/v1/households/{householdId}` and its `members`, the member invitation) on
`{ type: 'household', id }`; invitation acceptance; the property access revocation
(`POST /api/v1/property-access-grants/{grantId}/revoke`), whose resource is the household holding
the grant, read through the application before authorisation (reading R-2; an unknown grant names
no resource, so the authoriser decides and an unauthorised caller gets 403 whether or not the grant
exists); and the privileged commands on the
management surface `/api/v1/manage` (property access grant on `{ type: 'property', id }`; suspend,
reinstate and close on `{ type: 'user', id }`; role assignment and revocation). Registration and
`GET /api/v1/me` are the only routes an unregistered principal reaches (`allowUnregistered`). Every
mutation is idempotent and runs its one command in the request transaction, so a request commits
the `identity` schema plus the platform audit and idempotency rows only (ADR-0011 T1); the four
account routes (`/me/close` and the three `/manage/users/{userId}/...` routes) are version-checked;
a command answers 201 when it created something and 200 otherwise (a second registration of a
mapped principal answers 200 with the existing user). A malformed path id is
`IDENTITY_REQUEST_INVALID` before anything is authorised. The invitation routes are authorised and
then refused with `IDENTITY_INVITATIONS_UNAVAILABLE` while OD-ID-002-01 and OD-ID-003-01 are open.
`VerifyUser` and the system property-access grant have no route (registered system actors only).
Each route declares the domain codes its handler can answer (`errors`); `src/http/route-errors.ts`
derives the codes the pipeline itself can answer from a route's declarations, and the contract test
holds their union equal to the operation's published `x-fixora-error-codes`.

The Home Intelligence routes (`src/routes/home.ts`, FIX-HOME-002 decisions D2, D4, D5 and D11; the
route table of `docs/implementation/FIX-HOME-002-plan.md` section 1.2.1) are 15 authenticated routes
under `/api/v1/properties`: the composed list (`GET`, `property.list`, no resource), creation
(`POST`, `property.create` on `{ type: 'household', id }` from the body's `household_id`), the reads
(property, twin, equipment, one item, a fact's provenance history; `property.read`) and the commands
on an existing property (address, `activate`, `archive`, systems, equipment, identification, a
fact's `dispute` and `supersede`; `property.update`, `property.activate`, `property.archive`,
`equipment.write` or `fact.dispute`). Every `POST` is idempotent and runs one command in the request
transaction (`home` plus platform audit and idempotency rows, ADR-0011 T1); every command on an
existing property is version-checked. FIX-HOME-009 adds six more under the property
(`warranties` and `maintenance-records`: a list on `property.read`, a record and a `correction` on
`property.update`); they are idempotent but carry no `expected_version`, because the entries are
their own insert-only aggregates (plan D-1). **404 rule (D5; ADR-0011 "Property reads and updates"):** the
resource function of every `property` route first authorises `property.read` on the property
through `request.authorizer`, before any transaction; a deny answers `HOME_PROPERTY_NOT_FOUND`, the
same code, status and body as an unknown id, and an outage fails closed with
`AUTH_AUTHORIZER_UNAVAILABLE`. The pipeline then authorises the route's own permission, so a caller
who may see the property but lacks that permission gets 403; on the read routes both checks ask
`property.read`, so their refusal is 404 (reading R-1). The rule lives in the Home route module
only. The Customer & Identity household routes follow the same rule (FIX-ID-005 D7): their
resource step authorises `household.read` (or the route's own key) on the household and answers
`IDENTITY_HOUSEHOLD_NOT_FOUND` otherwise, and the grant revocation answers
`IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND` for an unknown grant and for a grant of a household the
caller cannot see alike. `authorization-matrix.integration.test.ts` holds the seeded links equal to
the approved matrix and every route key to its row. The list asks Customer &
Identity for the caller's property ids through the `propertyAccess` function the bootstrap builds
over that domain's facade and Home Intelligence for those properties (ADR-0011 R1); the route
module imports only Home Intelligence's application entry (`ARCH_ROUTE_SINGLE_APPLICATION`).

FIX-HOME-006 (decisions D4, D8, D10; the route table of `docs/implementation/FIX-HOME-006-plan.md`
section 1.2.1) adds 12 authenticated routes in the same module, each permission with no resource
type (ADR-0012 R17): `GET /api/v1/serviceability?postal_code=` (`serviceability.check`), `POST` and
`GET /api/v1/waitlist-entries` and `POST /api/v1/waitlist-entries/{entryId}/leave` (`waitlist.join`,
`waitlist.read`, `waitlist.leave`; the handlers act on the actor's own entries), and on the
management surface `GET /api/v1/manage/markets` (`geography.read`), the versioned `POST`s that update
a market, rename a region or a community, replace a region's coverage and open or close a region
(`geography.manage`), and `GET /api/v1/manage/waitlist-demand` (`waitlist.read-demand`). `JoinWaitlist`
reads the consent through the Home port inside the request transaction, on the decision pool; a
decision-pool acquire timeout answers `HOME_WAITLIST_CONSENT_UNAVAILABLE` (503, retryable).
Its response and `LeaveWaitlist`'s carry identifiers only, never the ZIP, because an idempotent
success body is kept in `platform.idempotency_records` for 30 days. Both routes register the
waitlist-size gauge read with `request.afterCommit`, a pipeline hook (`src/http/pipeline.ts`) that
runs once the request transaction has committed and the result was applied (never on a rollback or
a replay), after the response is written; a failing hook is logged and changes nothing.

FIX-RISK-005 (decisions D2 to D9; the route table of `docs/implementation/FIX-RISK-005-plan.md`
section 1.2.1) adds the 11 Trust & Risk authoring routes in `src/routes/trust-risk.ts`, under
`/api/v1/manage`: `GET /policies`, `POST /policies/{policyName}/versions`,
`GET /policy-versions/{versionId}`, the versioned `POST`s `validate`, `approve`, `activate` and
`retire` on a version, `GET /policy-decisions/{decisionId}`, `POST /retention-holds`, the versioned
`POST /retention-holds/{holdId}/release` and `GET /retention-holds?subject_type=&subject_id=`. Each
declares `access` with its Trust & Risk permission, on the version, decision or hold where the key has
a resource type (ADR-0012 R17); each mutation is idempotent and calls one FIX-RISK-002 command in the
request transaction. Two facts are command input read in the route (ADR-0011 S4): a Market or Service
Region scope's path (an unknown node is `POLICY_SCOPE_INVALID` `unknown-node`) and the sole-holder
fact, read on every approval; a failed, timed-out or malformed read is `RISK_INPUT_SOURCE_UNAVAILABLE`
(503, retryable) with nothing written. A decision or hold the caller may not read answers its
not-found code exactly like an unknown id (D5). Refusals are counted on `trust_risk.route.refused`
(`operation`, `error_code`); the retire route counts `trust_risk.policy_version.retired{path=command}`
after its commit, for a retirement only (FIX-RISK-004 hand-off H-3).

Variables: `.env.example` names them (runtime, `DATABASE_URL`, `PORT`, `API_BODY_LIMIT_BYTES`,
`API_REQUEST_TIMEOUT_MS`, `API_HEALTH_CHECK_TIMEOUT_MS`, all required and undefaulted; the request
limit is at most five minutes, half of the longest lease of a running request, because Commerce waits
for that lease before it frees a card hold;
`API_CORS_ALLOWED_ORIGINS`, required and undefaulted: `none` or exact `https` origins, `http` only
for a loopback origin when `APP_ENV` is `development`, refused at start-up otherwise, and logged at
start-up as a count only; `API_SSE_HEARTBEAT_MS`,
`API_SSE_MAX_LIFETIME_MS` and `API_SSE_MAX_STREAMS`, optional and undefaulted, set together or not at
all, and required once a stream route is mounted; `API_LOG_LEVEL`, defaulting to `info`;
`REDIS_URL` is listed for the first API requirement that composes Redis). Real values live in
Railway service configuration per environment and in an untracked `.env` locally.

Telemetry (FIX-OBS-002): a 401 or 403 also counts on `http.server.denied` (`operation`, `error_code`) and a Diagnosis route's own refusal on `diagnosis.route.refused`; every request records `http.server.requests` and `http.server.duration`
(labels `operation`, `method`, `status_class`, never a path or an identifier) and an `http.request`
span with the request's identifiers; an unexpected server failure is also reported by its code. The
bootstrap sends them to the log at `debug` until a vendor is selected.

Declared code policies (FIX-RISK-002 D7; ADR-0010 PE-17): `src/policy-definitions.ts` lists the
policies this deployable hands to Trust & Risk, empty in Wave 1. The bootstrap passes them through
`createDeclaredPolicies` of `@fixora/domain-trust-risk` right after the configuration, so an
invalid entry stops the process before anything opens, and the start line counts them
(`declared_policies`). The frozen set is what the first composer of the Trust & Risk facade or
commands (FIX-ID-004, FIX-RISK-005) passes on; the worker keeps the same list.

## Organization routes (FIX-ID-007)

`src/routes/organization.ts` mounts seven routes of Customer & Identity under `/api/v1`
(`inviteToOrganization`, `revokeOrganizationInvitation`, `listOrganizationMembers`,
`removeOrganizationMember` and `changeOrganizationMemberRoles` (FIX-CON-011) under `/organizations/{organizationId}`, `acceptOrganizationInvitation` at
`/organization-invitations/accept`, `getOrganizationMemberships` at `/me/organization-memberships`).
The organization is a contractor company of Marketplace Supply (ADR-0012 R9 amendment of
2026-11-07, mechanism (a)): a route that names one declares `access.organization`, a resolver the
pipeline calls after `access.resource` and before any transaction, which confirms the id through
the Supply facade on the decision pool (`src/composition/organization.ts`) and hands the result to
`authorize` as `organizationId`. An unknown organization yields no id, and the authoriser denies
with the same 403 as an organization the caller does not belong to; a failed read is a retryable
503 with nothing written. A response may also carry `once`: fields merged into the first answer
only and never stored in the idempotency record. The invitation route uses it for the one-time
`acceptance_link`, so a replay answers the invitation without the link and no table holds the
secret. `ORGANIZATION_INVITATION_LIFETIME_MS` (OD-W3-08) is optional with no default: unset, an
invitation cannot be created.

**Media limits (OD-W2-02, FIX-VS-002 F-1).** `DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES`,
`DIAGNOSIS_MEDIA_MAX_SIZE_BYTES`, `DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE` and
`DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS` carry the founder's decided limits (the manifests hold the
values per environment). They are optional but all-or-none; a partial or malformed set refuses to
start, naming the keys. Unset, `mediaLimits` stays `null` and an upload refuses with
`DIAGNOSIS_MEDIA_LIMITS_NOT_SET`. `DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES` is optional beside them: the largest
photo. All videos of a case together may hold `DIAGNOSIS_MEDIA_MAX_SIZE_BYTES`. The capture-requirements response serves the configured values
with no contract change.

## Marketplace Supply routes (FIX-SUP-002)

`src/routes/supply.ts` mounts 49 routes of Marketplace Supply in total: 33 public-side routes under
`/api/v1` and 16 staff routes under `/api/v1/manage`. FIX-TECH-014 added the technician's own credential
status (`GET /technicians/{technicianId}/my-credential-status`, `technician.self.credentials.read`,
resolved for the caller's own record in any status). FIX-SUP-006 added the technician's own
availability (`GET` and `POST /technicians/{technicianId}/my-availability`, `technician.self.availability.*`,
whose organization is resolved only when the record named is the caller's own, so every other record
answers the same 403) and four staff routes: `GET` and `POST /manage/trades`,
`POST /manage/trades/{tradeId}/skills` (`trade.manage`) and `POST /manage/technicians/{technicianId}/skills`
(`technician.skills.revise`, invariant 4 independence and a reason); the three mutations are staff power
actions (a sign-in within 15 minutes, OD-SUP-006-01). The FIX-SUP-006 review added the staff fallback write
`overrideTechnicianAvailability` under `/manage` (`technician.availability.override`) and retired the
administrator write `setTechnicianAvailability` (published still, it refuses every caller): the
company's administrator reads a technician's availability and no longer writes it (OD-W4-11 A); a
`REJECTED` or `INACTIVE` record is closed to its own technician's self routes. The public side holds the contractor, technician
and credential commands and queries (`/contractors/{contractorId}/...`, `/technicians/{technicianId}/...`,
`/credentials/{credentialId}/...`, `GET /contractors/{contractorId}/technicians/me`, and the
technician's oldest open slot `GET /contractors/{contractorId}/technicians/claimable`, FIX-VS-003
section 7.5); the staff side holds the eleven staff decisions (create a contractor, confirm an onboarding step, record
the manual payment confirmation, approve, reject, activate, suspend, record a background check, start
verification, verify and reject a credential), each with the staff session rules of FIX-SEC-004.
A contractor-facing route declares an organization-typed permission and **resolves the organization
from the resource it names** through Supply (the technician's or credential's own contractor, or the
confirmed contractor of the path), never from a body; an unknown id and a foreign organization both
answer 403 (FIX-ID-007 hand-off H-3). The actor is always the signed-in caller. A zone write's
service regions are confirmed through Home Intelligence by the route (`regionExists`). The
composition (`src/composition/supply.ts`) builds the ports over the Customer & Identity, Trust &
Risk and Home Intelligence facades on the decision pool; the Supply object store is the Diagnosis one (composed when the five storage keys are set) and the
credential document limits are the two `SUPPLY_EVIDENCE_*` keys (OD-SUP-002-01: PDF, JPEG, PNG and
HEIC, at most 20 MB; both or neither, and with neither an upload request fails closed with
`SUPPLY_EVIDENCE_LIMITS_NOT_SET`). No block feed or background-check provider is composed yet
(OD-W3-02, FIX-RISK-010, OD-W3-04), so those paths fail closed.

## Service Execution routes (FIX-SVC-002)

Thirty-one routes (`src/routes/service-execution.ts`; `docs/implementation/FIX-SVC-002-plan.md`
sections 3, 4, 6 and the review record): seventeen technician routes under
`/api/v1/technician`, authorised in the contractor of the work order's technician
(resolve-then-authorize; the list names its contractor in the path) and re-checked against the
caller's ACTIVE Supply row and the LIVE Fulfillment assignment; eight homeowner routes,
property-typed on the work order's request, the scope-change approve and reject routes declaring a
recent sign-in (ADR-0014 decision 2) and narrowed to the request's creator (OD-W5-05); six staff
routes under `/api/v1/manage` (creation for a live assignment, the staff reads, the path recorded
after a rejection and its confirmation, and the sign-off a person records at the homeowner's
explicit instruction, a power action citing that instruction, OD-W5-09). A command's
non-participant refusal answers exactly as the Authorizer's `AUTH_FORBIDDEN`. Every POST is
idempotent with the bounded serialization retry; every work-order mutation but creation and the
two upload steps carries `expected_version`. The composition (`src/composition/service-execution.ts`)
builds the Fulfillment port over a Fulfillment instance on the decision pool, the technician port
over the Supply facade and the policy port over the Trust & Risk facade (`CompleteWork` evaluates
the declared `service.completion-evidence`; with no active version completion is refused); the
object store is the Diagnosis one (composed when the five storage keys are set) and the work-order
evidence limits are the two `SERVICE_EVIDENCE_*` keys (OD-SVC-001-01: JPEG, PNG and HEIC, at most
20 MB; both or neither, and with neither an upload request fails closed with
`SERVICE_EVIDENCE_LIMITS_NOT_SET`). No outcome list (OD-SVC-002-02) is composed and no staff route
records an outcome or closes (OD-SVC-002-03). Events wait for FIX-SVC-004 (pending sink).

## Reports of failed browser sign-ins (G-PROD-006-4)

Homeowners, contractors and technicians sign in from the browser straight at the identity provider. Their apps report a
failed step to `POST /api/v1/auth/sign-in-failures`; **no app sends one yet**. Anonymous, three words from closed lists,
answered 202 at once. `composition/browser-sign-in-reports.ts` does the rest beside the answer:

- **Count** `auth.browser_sign_in.failures` (`app`, `step`, `kind`) for every report, visible only at `debug`.
- **Log line** `browser sign-ins are failing, as the apps report it` (`warn`; `app`, `failure`, `reports`), at most one per
  app and kind in 10 minutes. `reports` is how many came since the line before.
- **Record** `browser-sign-in-<app>`, code `BROWSER_SIGN_IN_FAILURES_REPORTED`, on the list of failed jobs: opened by 3
  `unavailable` or `not_supported` within 60 minutes, not at the passkey step. One such report moves the time of a record
  that is open and opens nothing.
- **Bounds.** Per app this process makes at most one opening and one renewal in 10 minutes, one at a time; a failed one may
  be tried again after a minute, with the next such report. It counts for itself and starts again at a restart: with N
  processes up to 2N + 1 reports can be needed.

A report can open or prolong a record and never close one. The numbers are demo values (OD-W11-22).

## Errors this deployable owns

`src/http/errors.ts`, FIX-API-001's unless named otherwise, within the taxonomy's permitted statuses (405, 413 and 415
are not among them; the body code is authoritative for clients): `API_ROUTE_NOT_FOUND` (NOT_FOUND
404), `API_METHOD_NOT_ALLOWED`, `API_UNSUPPORTED_MEDIA_TYPE`, `API_BODY_TOO_LARGE`,
`API_BODY_INVALID_JSON` (VALIDATION 400) and `API_REQUEST_TIMEOUT` (INTERNAL 503, retryable);
FIX-API-006's `API_STREAM_CAPACITY` and FIX-OBS-001's `API_NOT_READY` (both INTERNAL 503, retryable);
FIX-SEC-002's `API_CORS_ORIGIN_NOT_ALLOWED` (POLICY 403) and `API_CORS_PREFLIGHT_REFUSED`
(VALIDATION 400); FIX-ID-002's `API_ACTOR_NOT_REGISTERED` (AUTH 403, no details). A rate-limited route answers `RATE_LIMITED` (429) and `RATE_LIMIT_UNAVAILABLE`
(503), which `@fixora/platform-security` owns.

## What is deliberately not here

- An HTTP framework. The Repository & Workspace Specification (section 3) reserves that selection
  for Wave 0 and the owner; the foundation runs on Node.js's own `node:http` behind the small
  request and response abstraction above, so a framework, if ever selected, becomes an adapter under
  it (an ADR then). Nothing here depends on that decision.
- Redis in readiness: the API composes no Redis yet; the first requirement that does adds its check.
  Whether `/health` is restricted at the edge is an owner decision the FIX-SEC-002 edge baseline
  records as unresolved (applied by FIX-DEP-004); Railway's probe settings are FIX-DEP-001's.
- The OpenAPI document itself: it lives in `contracts/api/openapi.yaml` (FIX-API-002) and
  `src/api.contract.test.ts` keeps it equal to the routes `src/routes/index.ts` composes. The
  idempotency middleware (FIX-API-003),
  the version-conflict standard (FIX-API-004), the webhook framework (FIX-API-005) and status streams
  (FIX-API-006) are described above; a concrete webhook route arrives with the requirement that
  selects its provider and a concrete stream with the owning domain's requirement. Cross-instance
  stream fan-out (Redis); Redis in the API (the first requirement that needs it composes
  `redisSection`).
- A bound rate limit: FIX-SEC-002 built the step, the limiter and the 429 contract, but no route
  binds a bucket, no rate-limit variable exists and no limiter is composed; the first requirement
  that binds a route does all three. Anonymous or per-address limiting waits for the owner's
  decision on trusting a proxy client address (OD-07).
- WAF, edge rate limits, the edge body limit and the Turnstile widget: declared by FIX-SEC-002 in
  `platform/security/edge/baseline.json` with every threshold an unresolved owner decision, and
  applied at Cloudflare by FIX-DEP-004. A Turnstile check in the pipeline arrives with the first
  flow that needs it (the verifier port and adapter are in `@fixora/platform-security`).
- A preflight `Max-Age`, secure headers such as HSTS and `nosniff` (owner question OD-15), and the
  client origins themselves, which each environment states in `API_CORS_ALLOWED_ORIGINS`.
- The domain modules other than Customer & Identity and their endpoints, each mounted by its own
  requirement through its own composition module and route module (no module but `main.ts`,
  `bootstrap.ts` and `routes/index.ts` reaches two domains' application entries through its
  imports, `ARCH_ROUTE_SINGLE_APPLICATION`). The identity provider adapter (OD-HO-001-04): the
  deployed API still refuses every credential.

## Tests

`pnpm --filter @fixora/api test` runs the unit suites: the configuration section, the error
definitions, the identifier policy, the client-header grammar, the router (matching, specificity,
path shapes), the media-type grammar, the request log fields and levels, the root route, the
bootstrap's refusal of an incomplete configuration, and the pipeline end to end over `node:http` on
an ephemeral port with the FIX-PLAT-004 test provider: identifiers and envelopes, unknown path and
wrong method, every authentication outcome including the unselected provider, the body reader with
a declared and a streamed oversize and the connection kept usable, error translation without
internals, the deadline for a handler and for a stalled body, 204, HEAD, a non-origin request
target, requests the parser refuses, a client that disconnects, and the server lifecycle including
a shutdown that converges once the in-flight request finishes. For FIX-SEC-002: the origin list's
parsing and refusals, the preflight evaluation and a drift guard that keeps the allowed request
headers equal to the header constants; over `node:http`, an allowed and every refused preflight,
OPTIONS outside `/api/v1` unchanged, CORS headers on success, 401, 429, a stream and the
unexpected-failure fallback, another origin served without them and still authenticated, `cf-*`
headers that authenticate nothing, 429 with `Retry-After` before the key and the body, and a store
that fails or hangs answered `RATE_LIMIT_UNAVAILABLE` with the handler never run.
For FIX-ID-002: the identity route table equals the plan's section 1.2.1 (AC-01:
`src/routes/identity.test.ts`, with each route's resource), the pipeline's codes per declaration
(`src/http/route-errors.test.ts`), and the production composition (no system-actor override, an
actor lookup that fails closed: `src/composition/customer-identity.test.ts`).
`pnpm --filter @fixora/api test:contract` (also under `pnpm test`) compares every route of
`src/routes/index.ts` with the operations of `contracts/api/openapi.yaml`: same method, path and
operation id, authenticated exactly when the operation names the bearer scheme (FIX-API-002); since
FIX-ID-002 (D13) also that each authorised route's operation publishes exactly the codes the route
can answer (`x-fixora-error-codes`), each of them in one catalog composed with `createErrorCatalog`
from the platform, API and Customer & Identity definitions, and each answered with a status the
operation declares.
The FIX-ID-002 API integration suites (`src/identity-*.integration.test.ts`, over
`src/test-support/identity-api.ts`) run every identity route through `createApiServer` with the fake
provider, a fake authoriser per test and the AC-09 reading authoriser
(`src/test-support/reading-authorizer.ts`), against the dedicated test database with every bundled
migration: registration, its replay, a new key and the concurrent race (AC-02); `actor_id` on the
context, log line and audit row with no subject anywhere (AC-03); the edge refusals with row counts
(AC-04, AC-15); the version conflicts (AC-05); the five consents through the API and the facade
(AC-06); closure and the closed account's refusals (AC-07); the suspended and pending limits and the
household-creation race (AC-08); `AssignRole`'s refusals and a revocation effective on the next
request (AC-09); ADR-0011 T1 on every committed command (AC-10); the invitation refusals and the
concurrent acceptances (AC-13); reinstatement (AC-18); the R20 promotion (AC-19); the cross-household
revocation denied (reading R-2); and the failure tests (authoriser, provider, actor lookup and
database unavailable, a failure after the audit write, a replay while the first request runs).
The FIX-HOME-002 API integration suites (`src/home-*.integration.test.ts`, over
`src/test-support/identity-api.ts`, which composes the home routes too, and
`src/test-support/home-api.ts`) run every Home route the same way: each command and its audit row
under T1, replay and key reuse, version conflicts, illegal transitions and the archived property
(`home-commands`); 401, 403 and 404 per route, identical 404s for hidden and unknown properties,
the member cells and the authoriser outage (`home-access`); the twin, the history and the composed
list against Customer & Identity's grants (`home-queries`); the `0016` permission rows
(`home-permissions`); and the database outage, a failure after the audit write and a request
deadline whose late commit a retry replays (`home-failures`). FIX-HOME-006 adds `home-geography`
(serviceability, the property's market and geography, the privileged commands, their audit rows and
refusals), `home-waitlist` (consent granted, refused and unavailable, duplicate joins, leave and the
removal path, demand, no ZIP in logs or audit rows), the `0018` rows in `home-permissions`, the port
contract suite `waitlist-consent-port` (the fake and the real adapter on a one-connection decision
pool) and the P1 pool-saturation test `waitlist-pools`. FIX-RISK-005 adds `risk-routes` (each
lifecycle route end to end, the scoped versions over the seeded placeholder market and region, the
refused and failed geography reads, idempotent replays, stale versions, the hold routes),
`risk-access` (the authorization matrix over every route, with row counts of `identity`, `risk`,
audit, outbox and idempotency), `risk-approval` (separation of duties in Staging, Production and
Development), `risk-failures` (a failure before commit on each mutating route, the database outage,
concurrent activation, the job and retire race), `risk-audit` (coverage and content) and
`risk-permissions` (the `0020` rows), with `src/test-support/risk-api.ts` (the fixture policy, a
platform-scope test authoriser and the route walk). `risk-real-authorizer` re-proves the matrix against
the Customer & Identity `Authorizer`.
FIX-HOME-005 adds the authorization matrix `home-matrix` (all 27 Home routes against the six actor
kinds of `src/test-support/home-actors.ts` - anonymous, stranger, a `market`-only holder, member,
owner and admin - including the archived property, the precise 403/404 denies, hidden and unknown
ids, another user's waitlist entry, the authoriser unavailable or malformed, and the denial log
lines), the audit inventory `home-audit` (the 19 material actions, one minimised row each, and the
FIX-HOME-004 event per mapped command), `home-concurrency` (two commands at one version, two
archives, two coverage replacements), two more `home-failures` cases (a geography command and a join
failing after the audit write) and the unit suite `home-policy-review` (no `EvaluatePolicy` port, no
policy or feature-flag import, no role name in the matrix). **A new Home route is added to the
matrix table in `home-matrix.integration.test.ts`;** its first test fails until it is, and
`routes/home.test.ts` refuses a route without a permission (AC-10). The matrix runs once per actor
provider: the test authoriser, then the composed Customer & Identity `Authorizer`
(`test-support/home-actors.ts`).
FIX-DIAG-005 adds the Diagnosis matrix `diagnosis-matrix` (the 15 Diagnosis routes against six actors
on the real `Authorizer`, every non-2xx cell writing nothing, and the worker-driven commands refusing
every actor but the registered AI worker), `diagnosis-safety` (the founder's safety decisions over HTTP:
the named reviewer's close, the held case, no do-it-yourself outcome, one audit row per sensitive
action) and the Diagnosis response coverage in `api.contract.test.ts`. **A new Diagnosis route is added
to the table in `diagnosis-matrix.integration.test.ts`;** its first test fails until it is
(`test-support/diagnosis-actors.ts`).
Every response they read is checked against its schema with `assertResponseMatchesSchema`
(`@fixora/platform-api-contract/testing`) and every error code against the operation's catalog.
`DATABASE_URL=... pnpm --filter @fixora/api test:integration` is the smoke test: the real bootstrap
against the dedicated test database on `PORT=0`, the root route, an unknown route and a credentialed
request probed over HTTP, a configured browser origin answered cross-origin, a clean stop on the
signal, a stop signal during start-up, and no secret or origin in any log record. With `REDIS_URL`
as well, two API listeners on separate Redis connections stand in for two replicas and must count
one caller together (FIX-SEC-002). CI runs them with the other integration suites one task at a
time.

### Wave 1 readiness proof

`src/readiness.integration.test.ts` is the Wave 1 readiness proof of
`docs/execution/wave-0/execution-sequence.md`: one synthetic foundation path, request to consumer,
on the production platform pieces and without a homeowner business feature. Only the business-shaped
parts are fixtures: a test route (`POST /api/v1/readiness-probes`, authenticated, idempotency
`required`), a test permission, an event contract built in memory with `createFixtureEventContracts`
(nothing is added to `contracts/events`), a test consumer and its effect table.

1. The request goes through the real pipeline (`createApiServer`) with a known `X-Correlation-Id`,
   the FIX-PLAT-004 test provider and the FIX-PLAT-005 test authoriser.
2. The pipeline resolves the operator's internal user id (the stub actor resolver stands in for the
   Customer & Identity facade) and authorises the route's `access` before the transaction opens; in
   the request's platform transaction the handler records an audit event
   (`recordAuditEvent`) and appends the fixture event (`createOutbox`), with the request as the
   event's causation.
3. The real outbox dispatcher runs one tick through the real BullMQ publisher onto `core-jobs`.
4. The test consumer takes the `event.dispatch` job with the test-only harness of
   `@fixora/platform-queues/testing` (BullMQ stays behind that package; no production consumer
   runner exists yet) and processes it with `consumeOnce` under `continueCorrelation`.

It asserts one correlation id in the response header and envelope, the API request log line, the
API metrics and request span (memory exporter), the `platform.audit_events` row (with the
`request_id`), the `platform.outbox_events` row (causation = the request id), the BullMQ job
envelope, the consumer's log lines and spans (causation = the event id), and the consumer's effect
row. The processed marker has no correlation column by design (Data Architecture section 13); it is
tied to the path by its key, the event id. Negative paths: an anonymous request is 401 and an
authenticated caller without the permission is 403, and neither writes an audit, outbox or
idempotency row; a failure thrown after both the audit and the outbox writes is a 500 and leaves
neither row nor an idempotency record, so the two writes share the request's transaction; a retried request is replayed without a second audit or outbox row; a job whose
acknowledgement is lost is delivered again by BullMQ and processed once (one marker, one effect).
Everything in Redis lives under a run-specific prefix (`fixora:development:queue:wave1-<run>`),
is obliterated afterwards, and the suite proves no key of its run is left. The dispatcher's own
per-tick metrics belong to the worker bootstrap and carry no per-event correlation, so they are not
part of this proof.

```sh
DATABASE_URL=postgres://... REDIS_URL=redis://... \
  pnpm --filter @fixora/api exec vitest run --config vitest.integration.config.ts src/readiness.integration.test.ts
```

It also runs in `pnpm --filter @fixora/api test:integration` and in CI's
`pnpm test:integration --concurrency=1`.

### FIX-VS-001 part 1: the server-side vertical slice

`src/vertical-slice.integration.test.ts` runs the Account + Property journey over the real pipeline
and routes of this API (test composition, test provider, real Customer & Identity `Authorizer`), a
real PostgreSQL and the real `fixora-worker` as a child process of `apps/worker/dist/main.js`
(`test-support/worker-process.ts`; run `pnpm build` first, CI does). It asserts one correlation
identifier across the response, request log line, audit row, outbox row and envelope and the
worker's `event consumer` line, the grant through `getPropertyAccess`, replay, atomicity, the worker
stopped and restarted, a consumer that fails once, redelivery, 401/403/404 with no rows written, the
waitlist consent path and a log scan. Part 2 (browser, Staging) is separate; see
`docs/implementation/FIX-VS-001-plan.md`.

## Boundaries

- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- It imports domain public contracts, `platform/` capabilities and `packages/` only
  (Repository & Workspace Specification section 6). It never imports a domain repository or
  infrastructure implementation, never writes another domain's tables, and never imports a vendor
  SDK: `ARCH_APP_EXTERNAL_IMPORT` (`tests/architecture`, added by FIX-API-001) rejects any
  third-party module in its source, so provider SDKs stay behind platform adapters (Architecture
  Constitution section 14).
- Authorisation is server-side and deny-by-default: every authenticated route declares its
  `access`, which the pipeline authorises before any transaction or handler (ADR-0011 S5); a handler
  authorises only a further resource it discovers.
- Dependencies are declared only for what the process actually imports.

### Step-up and email verification (ADR-0014, FIX-HO-001)

A route may declare `access.sessionAge: 'staff'` (a session begun within 8 hours, else `AUTH_SESSION_TOO_OLD`; FIX-SEC-004) or `'technician'` (within 12 hours; the three `technician.self.*` routes, ADR-0014 note of 2026-11-09), `access.requiredFactors: 'multi'` (else `AUTH_MULTI_FACTOR_REQUIRED`) and `access.recentAuthentication: true` (sign-in within 15 minutes, else `AUTH_RECENT_SIGN_IN_REQUIRED`); the pipeline checks them in that order after the rate limit and before the actor step, from the provider's facts and the pipeline's clock. Every route under `/api/v1/manage` is a staff route and declares the first two through `staffAccess` (`src/http/staff-access.ts`), the founder's power actions also the third; `src/staff-routes.test.ts` fails on a staff route that does not, and `src/staff-routes.integration.test.ts` on a staff-only permission mounted outside `/manage`. When a `PENDING_VERIFICATION` account's provider reports the email verified, the pipeline's `accountVerifier` (composed by `composeCustomerIdentity`) runs `VerifyUser` as the system actor `identity.email-verification`; a failure leaves the account pending and never fails the request.

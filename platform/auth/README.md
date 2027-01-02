# @fixora/platform-auth

The replaceable authentication-provider boundary, the normalised auth context and the
deny-by-default authorisation primitives for the Fixora backend deployables. Created by
**FIX-PLAT-004** (authentication); **FIX-PLAT-005** added authorisation in separate modules. The
fifth package under `platform/`. Server-only, provider-neutral and framework-neutral: it turns an
inbound credential into a `Principal` through an injected provider port, authorises a declared
permission through an injected `Authorizer` port, declares the stable authentication and
authorisation errors, and wires nothing.

| Item         | Value                                                                                                                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/auth` (Repository & Workspace Specification section 2)                                                                                                                                                                                                                                                       |
| Entry points | `@fixora/platform-auth` (the contract) and `@fixora/platform-auth/testing` (the deterministic test provider and test authoriser, test-only)                                                                                                                                                                            |
| Preset       | `@fixora/tsconfig/node.json`: server-only by that evidence, so the architecture suite rejects any import of either entry from browser-bound code (`ARCH_BROWSER_SERVER_IMPORT`)                                                                                                                                        |
| Dependencies | `@fixora/platform-errors` (`defineError`, `AppError`) and `@fixora/shared-types` (`isRecord`) at runtime; no external dependency and no vendor SDK; tooling in `devDependencies` only                                                                                                                                  |
| Authority    | Architecture Constitution sections 14, 16, 20, 23 and 33; Initial Deployment Specification sections 6, 27, 72 and 73; API & Contract Specification sections 4, 6, 7 and 12; Customer & Identity Domain Specification sections 1, 6, 11, 17 and 18; Data Architecture section 9; the FIX-PLAT-004 implementation record |

## What it does

- **Normalises** the authentication state of a request into a `Principal`: anonymous or
  authenticated, nothing else.
- **Parses** the `Authorization` header for a `Bearer` credential, distinguishing "nothing
  presented" from "a supported credential" from "malformed or unsupported material", and never
  throws.
- **Verifies** a credential through the `AuthenticationProvider` port the bootstrap injects, and
  accepts only a closed verdict from it.
- **Fails closed** with four stable errors: a missing identity where one is required, an invalid
  credential, an expired credential, an unavailable provider.
- **Guards** a handler that needs an identity with `requireAuthenticated`.
- **Offers** a deterministic test provider on a separate entry point.
- **Authorises** (FIX-PLAT-005) a declared permission, optionally on a resource, through the
  `Authorizer` port the bootstrap injects, deny by default: `authorize` resolves only for an
  explicit `allow` and throws on every other path; `DENY_ALL_AUTHORIZER` is the safe default.

It does not select an identity vendor, contain a provider adapter or SDK, read configuration or
the environment, log, emit metrics, persist, cache, retry, read cookies or sessions, know an HTTP
framework, map an external identity to a Fixora user, hold roles, permissions or any other
authorisation data, evaluate policy, or declare any business permission.

## Usage (the request handler of FIX-API-001)

```ts
import {
  type AuthenticationProvider,
  authenticate,
  requireAuthenticated,
} from '@fixora/platform-auth';

declare const provider: AuthenticationProvider; // composed once by the bootstrap; no adapter exists yet

// per request, with whatever the framework exposes as the header value
const principal = await authenticate(
  { authorization: request.headers.authorization },
  { provider },
);

// in a handler that needs an identity
const { identity } = requireAuthenticated(principal); // AUTH_REQUIRED for the anonymous principal
```

A thrown `AppError` goes through `toErrorResponse` of `@fixora/platform-errors` like any other
application error. Wiring, the request log line and the choice of routes that admit anonymous
requests belong to FIX-API-001; authorisation belongs to FIX-PLAT-005.

## The principal

```ts
type Principal =
  | { readonly kind: 'anonymous' }
  | {
      readonly kind: 'authenticated';
      readonly identity: { readonly provider: string; readonly subject: string };
    };
```

- `ANONYMOUS` is the single anonymous value: nothing was presented. It is never `undefined`, so a
  handler cannot forget the case, and it never stands in for a credential that failed.
- `identity.provider` is the label of the adapter that verified the credential; `identity.subject`
  is that provider's own stable identifier for the authenticated party, verbatim.
- **This is authentication integration metadata, not Fixora's identity.** `provider` and `subject`
  are never a business or user identifier (Architecture Constitution section 14.3). Mapping an
  external authentication identity to an internal Fixora actor or user identifier is owned by the
  Customer & Identity domain (entity `AuthIdentityReference`, its specification sections 1 and 6.1)
  and arrives with that domain's foundation work; nothing here performs or anticipates it.
  Business rules must not branch on `provider`.
- Roles, permissions, policy, session metadata, claims, an internal `actor_id` and the credential
  itself are absent by design. "Authentication does not equal authorization" (Constitution
  section 16).
- `authenticatedPrincipal(identity)` builds one from a verified identity and fails fast with a
  `TypeError` on a label or subject outside the bounds below; principals and identities are frozen
  copies.

## The credential

`parseAuthorizationHeader(value)` reads the raw header value as the framework presents it:

| Input                                                                                                    | Result                                                 |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `undefined`, `null`, empty, blanks only                                                                  | `{ kind: 'absent' }`                                   |
| `Bearer <token68>`, scheme in any case, one or more blanks, surrounding whitespace ignored               | `{ kind: 'credential', credential: BearerCredential }` |
| another scheme, `Bearer` alone, illegal token characters, a second token, parameters, a non-string value | `{ kind: 'malformed' }`                                |
| longer than `MAX_AUTHORIZATION_HEADER_LENGTH` (8192 characters)                                          | `{ kind: 'malformed' }`                                |

`token68` is the RFC 7235 grammar (`A-Z a-z 0-9 - . _ ~ + /`, then optional `=` padding) that
RFC 6750 uses for bearer tokens. Malformed or unsupported material is never folded into "absent":
`authenticate` turns it into `AUTH_CREDENTIAL_INVALID`.

`Bearer` is the only transport **of this requirement**, a requirement-level boundary rather than a
product decision that Fixora will always use bearer tokens. Cookie or session authentication is
deferred to the requirement that selects the provider or first needs it.

`BearerCredential` keeps the token in a private field and yields it only through `reveal()`, for
the adapter that verifies it. `String()`, template literals, `JSON.stringify`, `util.inspect` and
therefore `console.log` print `[REDACTED]`. This is defence in depth, not permission: code holding a
revealed token never writes it anywhere (credentials are RESTRICTED, Data Architecture section 9).

## The provider port

```ts
interface AuthenticationProvider {
  readonly name: string; // the label placed on identity.provider
  verify(credential: AuthCredential): Promise<AuthenticationVerdict>;
}

type AuthenticationVerdict =
  | { readonly kind: 'authenticated'; readonly subject: string }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'expired' };
```

- The identity vendor is Stytch (founder decision OD-HO-001-04, 2026-11-03). Its server adapter is
  `@fixora/platform-auth-stytch` (FIX-HO-001), which implements this port behind the boundary and
  owns its own timeout policy (adapter conventions, FIX-PLAT-008); `apps/api` selects it with
  `AUTH_PROVIDER` (`unselected` until the owner sets the sealed variables). This package itself
  still holds no adapter, configuration key or vendor type.
- **Operational failure is not a verdict.** An adapter that cannot reach or trust its provider
  throws; `authenticate` turns that into `AUTH_PROVIDER_UNAVAILABLE`.
- **The verdict is closed at runtime too.** `authenticate` accepts only a plain object whose own
  keys are exactly `kind`, or `kind` and `subject` for `authenticated`, with a subject inside the
  bounds; it reads each property once and keeps a fresh frozen copy, so nothing else an adapter
  attaches (a raw vendor response, an echoed credential) survives. Anything else fails closed as
  `AUTH_PROVIDER_UNAVAILABLE`. `isAuthenticationVerdict` exposes the same check.
- An adapter must never resolve `authenticated` for a credential it did not verify, and owns its
  own expiry check.

## `authenticate` and `requireAuthenticated`

| Situation                                                             | Outcome                                               | Provider consulted |
| --------------------------------------------------------------------- | ----------------------------------------------------- | ------------------ |
| no credential                                                         | `ANONYMOUS`                                           | no                 |
| malformed or unsupported material                                     | `AUTH_CREDENTIAL_INVALID`                             | no                 |
| verdict `authenticated`                                               | frozen principal with `provider.name` and the subject | yes                |
| verdict `invalid`                                                     | `AUTH_CREDENTIAL_INVALID`                             | yes                |
| verdict `expired`                                                     | `AUTH_CREDENTIAL_EXPIRED`                             | yes                |
| `verify` throws, or returns anything that is not exactly a verdict    | `AUTH_PROVIDER_UNAVAILABLE`                           | yes                |
| missing or malformed provider, non-object input (a programming error) | `TypeError`, before any credential is read            | no                 |

A presented credential never degrades to anonymous, and an outage is never anonymous or
authenticated (Constitution section 23). `authenticate` is stateless; concurrent calls share
nothing. `requireAuthenticated(principal)` returns the authenticated principal or throws
`AUTH_REQUIRED`; it knows no role, permission or policy.

## Errors

| Code                           | Category     | Status | Retryable | Message                                                                    |
| ------------------------------ | ------------ | ------ | --------- | -------------------------------------------------------------------------- |
| `AUTH_REQUIRED`                | `AUTH`       | 401    | no        | Authentication is required.                                                |
| `AUTH_CREDENTIAL_INVALID`      | `AUTH`       | 401    | no        | The credential is not valid.                                               |
| `AUTH_CREDENTIAL_EXPIRED`      | `AUTH`       | 401    | no        | The credential has expired.                                                |
| `AUTH_PROVIDER_UNAVAILABLE`    | `PROVIDER`   | 503    | yes       | The identity provider is temporarily unavailable.                          |
| `AUTH_RECENT_SIGN_IN_REQUIRED` | `AUTH`       | 401    | no        | A recent sign-in is required for this action. (ADR-0014)                   |
| `AUTH_MULTI_FACTOR_REQUIRED`   | `AUTH`       | 401    | no        | A second sign-in factor is required for this action. (ADR-0014)            |
| `AUTH_SESSION_TOO_OLD`         | `AUTH`       | 401    | no        | The session is older than this action allows; sign in again. (FIX-SEC-004) |
| `AUTH_SIGN_IN_REPORT_INVALID`  | `VALIDATION` | 400    | no        | The report is not one of the listed values. (G-PROD-006-4)                 |

All four are declared with `defineError` (owner FIX-PLAT-004) and exported individually and as
`AUTH_ERRORS` for a bootstrap's `createErrorCatalog`. The `AUTH_` spelling follows the
capability-prefix convention of the existing `DATABASE_*` codes; the category is the declared
property and is never read from the code text (FIX-PLAT-003 decision S-3). Malformed, unsupported
and rejected material share one code so a client learns nothing about which. The 403 for
"authenticated but not authorised" is FIX-PLAT-005's `AUTH_FORBIDDEN` (see Authorisation).

**No authentication error carries a credential, token, provider payload, raw exception, secret or
other sensitive detail.** None has `details`. For an unavailable provider, the adapter's thrown
value is deliberately not kept: `cause` is a new `Error` naming only the provider label and the
class name of what was thrown, because a vendor exception may echo the credential. An adapter that
wants its own failure diagnosed records it on its own side before throwing.

## The test provider (`@fixora/platform-auth/testing`)

```ts
import { createFakeAuthenticationProvider } from '@fixora/platform-auth/testing';

const provider = createFakeAuthenticationProvider({
  credentials: {
    'fixture-token-alice': { subject: 'alice' },
    'fixture-token-carol-expired': { subject: 'carol', expired: true },
  },
});
provider.setUnavailable(new Error('fixture outage')); // every verify rejects until setAvailable()
provider.verificationCount; // whether and how often the provider was consulted
```

- A configured token resolves `authenticated` with its subject, or `expired` when marked so; every
  other token resolves `invalid`. It never authenticates an unconfigured token, so even misused it
  is not fail-open.
- Deterministic: no network, environment, clock, randomness or persistence. Its label is `fake`
  unless `name` is given.
- **Test-only by contract**: a separate entry point, never re-exported from the root entry, and
  never to be composed into a deployable. Fixtures are self-naming strings, never realistic
  credential material, so `pnpm secrets:scan` has nothing to find (FIX-SEC-001).

## Authorisation (FIX-PLAT-005)

Deny-by-default, server-side authorisation primitives on top of the principal. Authentication does
not equal authorisation (Architecture Constitution section 16): an authenticated principal grants
nothing by itself. Fixora owns business authorisation (section 20.1) and its data, roles,
permissions, role-permission links, memberships and access grants, belongs to the Customer &
Identity domain; this package holds none of it and imports no domain.

```ts
import { authorize, definePermission } from '@fixora/platform-auth';

// Declared once, by the domain or requirement that owns the action. None is declared here.
export const WIDGET_UPDATE = definePermission({
  key: 'example.widget.update',
  owner: 'example-domain',
  description: 'Update a widget.',
});

// In the handler or application operation, before loading an aggregate or changing anything:
const action = await authorize(
  { principal, permission: WIDGET_UPDATE, resource: { type: 'widget', id: widgetId } },
  { authorizer }, // composed once by the bootstrap; DENY_ALL_AUTHORIZER until one exists
);
// only now: open the transaction and perform the change
```

- **`definePermission({ key, owner, description })`** declares a permission once and returns a
  frozen definition. Keys are lowercase dotted segments, at least two, at most
  `MAX_PERMISSION_KEY_LENGTH` (128) characters: an implementation convention, not a vocabulary.
  `authorize` accepts only a definition `definePermission` produced (`isPermissionDefinition`),
  never a string or a look-alike object. Permissions are finer grained than role names; which
  roles or relationships grant one is identity-domain data.
- **`Authorizer`** is the port: `{ name, decide(request) }`, where the request is the frozen
  `{ principal, permission, resource? }` and the answer is exactly `{ kind: 'allow' }` or
  `{ kind: 'deny' }`. An implementation answers only from current, authoritative, server-side
  data, never from anything the client sent, throws on operational failure and never allows by
  default. The Customer & Identity domain provides the implementation (FIX-ID-005:
  `createCustomerIdentityAuthorizer` on `@fixora/domain-customer-identity`), which `apps/api`
  composes in place of `DENY_ALL_AUTHORIZER`. `isAuthorizationDecision` guards an answer.
- **`authorizerPortContractCases({ authorizer, allowed, denied, unavailable? })`** on
  `@fixora/platform-auth/testing` (FIX-ID-005 D13; ADR-0011 Verification) returns the named port
  contract cases, each a `run()` that throws on failure and imports no test runner: an exact
  `{ kind }` answer, determinism, a frozen `AuthorizedAction` through `authorize`, `AUTH_FORBIDDEN`
  on a denial, an anonymous principal refused before `decide`, and, when the subject can be made
  unavailable, `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable) and a fresh decision after the outage.
  The fake authoriser and the Customer & Identity implementation both run them.
- **`purpose: 'visibility'`** (`AuthorizationPurpose`, `isAuthorizationPurpose`; FIX-ID-005 review
  R2) is an optional hint on `authorize`'s input and the request: it marks a 404-rule visibility
  probe. An implementation decides exactly as without it and may only record the probe apart from
  its real decisions; the `AuthorizedAction` never carries it. A port contract case holds it
  decision-neutral.
- **`DENY_ALL_AUTHORIZER`** denies every request: the safe default for a composition with no
  implementation (unit fixtures, a deployable without Customer & Identity), so such a process
  denies rather than allows.
- **`AuthorizationResource`** `{ type, id }` names what an action targets so the implementation can
  check the actor's relationship to it. Possession of an identifier grants nothing. Bounds:
  `MAX_RESOURCE_TYPE_LENGTH` (64; lowercase letters, digits, `_`, `-`) and
  `MAX_RESOURCE_ID_LENGTH` (256; non-blank, no control characters), safety bounds and not policy.
- **`authorize({ principal, permission, resource? }, { authorizer })`** resolves **only** when the
  authoriser explicitly allows, with a frozen `AuthorizedAction` naming the principal, the
  permission and the resource, the "authority" an audit record can name (persisted by
  FIX-SEC-003, not here). Every other path throws before the caller receives one.

| Path                                                                                    | Result                                              |
| --------------------------------------------------------------------------------------- | --------------------------------------------------- |
| invalid principal, undeclared permission, invalid resource or invalid authoriser        | `TypeError` (programming error), nothing consulted  |
| anonymous principal                                                                     | `AUTH_REQUIRED` (401), the authoriser not consulted |
| the authoriser throws an `AppError`                                                     | that error, unchanged                               |
| the authoriser throws anything else, or answers anything that is not exactly a decision | `AUTH_AUTHORIZER_UNAVAILABLE` (503, retryable)      |
| `deny`                                                                                  | `AUTH_FORBIDDEN` (403)                              |
| `allow`                                                                                 | a frozen `AuthorizedAction`                         |

The primitive itself performs and controls no mutation, and nothing here can guarantee that a
handler calls it: making every privileged route authorise is the handler composition of
FIX-API-001. Stateless: no cache, so a revocation applies on the next call, and a replay
authorises again (Constitution section 17.5).

| Code                          | Category   | Status | Retryable | Message                                            |
| ----------------------------- | ---------- | ------ | --------- | -------------------------------------------------- |
| `AUTH_FORBIDDEN`              | `AUTH`     | 403    | no        | You do not have permission to perform this action. |
| `AUTH_AUTHORIZER_UNAVAILABLE` | `INTERNAL` | 503    | yes       | Authorization could not be completed.              |

Both are declared with `defineError` (owner FIX-PLAT-005) and exported individually and as
`AUTHORIZATION_ERRORS`; `AUTH_ERRORS` is unchanged. No category is specific to authorisation, so
the denial sits in `AUTH` and the outage follows `DATABASE_UNAVAILABLE` for an in-process
dependency. Neither carries `details`, the permission, the resource or the principal; for the
outage, `cause` names only the authoriser label and the class name of what was thrown. Once an
authoriser throws something that is not an `AppError`, the primitive cannot tell a programming
failure from an outage; both fail closed. A policy denial is FIX-PLAT-006's (`POLICY` codes), and
hiding a resource as 404 instead of denying it is the owning handler's decision.

The test authoriser, `createFakeAuthorizer({ grants })` on `@fixora/platform-auth/testing`,
allows exactly a configured (provider, subject, permission key, resource) combination, a grant
without a resource matching only a request without one, and denies everything else; it offers
`setUnavailable(error)`, `setAvailable()` and `decisionCount`, and is test-only by contract.

### The organization of a request (FIX-ID-007; ADR-0012 R9 amendment of 2026-11-07)

`AuthorizeInput` and `AuthorizationRequest` carry an optional `organizationId`: an opaque string
within the resource-id bounds (non-blank, no control character), validated like a resource id and
frozen into the request and the returned `AuthorizedAction`. It is the organization a route
resolved from the owning domain's facade; this package never interprets it. An implementation
grants an organization-scoped role only while the principal has an active membership in exactly
that organization, and a request without one holds nothing. It is a claim of the route, never of
the client.

## Reports of failed browser sign-ins (G-PROD-006-4)

`src/browser-sign-in.ts` holds the closed lists of what an app may say about a sign-in step that failed between the
browser and the provider: `app`, `step` and `kind`. `readBrowserSignInReport` gives the three words, or `undefined` for
anything else, one field more included. `BROWSER_SIGN_IN_ALERTS` names the one record per app on the list of failed jobs;
`fixora-api` opens it and `fixora-worker` closes it. A report is unverified and nothing is decided by it.

## Bounds

`MAX_PROVIDER_NAME_LENGTH` (64; letters, digits, `.`, `_`, `-`), `MAX_SUBJECT_LENGTH` (256;
non-blank, no control characters) and `MAX_AUTHORIZATION_HEADER_LENGTH` (8192) are implementation
safety bounds that protect downstream consumers from unbounded input. They are not business,
security or API policy.

## Observability

Nothing here logs or emits a metric, deliberately: the credential path stays free of any place a
token could be written. The outcome of a request reaches the request log line of FIX-API-001
through the returned principal or the thrown `AppError`, whose `describeError` records the code,
category, status and retryability and never the `cause`. Authentication metrics belong to
FIX-OBS-002. The provider subject is personal data and does not enter the log context here; an
internal `actor_id` enters once the identity mapping exists.

## Boundaries

- Consumed only through its two entry points; the workspace validator and the architecture suite
  enforce the package contract. It imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT`), no vendor
  SDK and nothing from `@fixora/platform-database` or `@fixora/platform-observability`.
- Server-only: browser-bound code of the web clients may import neither entry
  (`ARCH_BROWSER_SERVER_IMPORT`). The browser side is `@fixora/auth-client` (FIX-HO-001: the sign-in
  port, the session controller and one adapter per entry).
- No configuration section and no environment variable here; the provider's keys belong to its
  adapter package. Authentication time and factors on the verdict (recent sign-in, staff MFA,
  email verification) are ADR-0014 (Accepted 2026-11-03, implemented by FIX-HO-001; the session start by FIX-SEC-004); the browser session transport is
  ADR-0013 (Accepted 2026-11-03).
- Not here, with owners: HTTP wiring, request pipeline and anonymous-route policy (FIX-API-001);
  OpenAPI security schemes and the codes in the contract (FIX-API-002); roles, permissions as
  data, memberships and access grants (Customer & Identity, FIX-ID-001) and the `Authorizer`
  implementation (Customer & Identity, FIX-ID-005); route-level enforcement that every privileged handler calls `authorize`, and 404
  hiding (FIX-API-001 and the owning domains); step-up, recent authentication, separation of
  duties and system principals (no owner assigned); policy (FIX-PLAT-006); audit and the audit `actor` (FIX-SEC-003);
  the identity mapping and `identity` persistence (Customer & Identity, FIX-ID-001); metrics
  (FIX-OBS-002); adapter conventions (FIX-PLAT-008).

## Authentication facts and step-up (ADR-0014, FIX-HO-001)

An `authenticated` verdict may carry the closed `authentication` facts `{ authenticatedAt, factors, emailVerified }` (factors from `AUTH_FACTORS`); `readVerdict` refuses any other shape, so a malformed report is `AUTH_PROVIDER_UNAVAILABLE`, never a guess. `AuthenticatedPrincipal.authentication` carries them (metadata only, never identity or authority). `requireRecentAuthentication(principal, { now })` (window `RECENT_AUTHENTICATION_WINDOW_MS`, 15 minutes, OD-HO-001-04 item 6) throws `AUTH_RECENT_SIGN_IN_REQUIRED`; `requireMultiFactor(principal)` throws `AUTH_MULTI_FACTOR_REQUIRED` unless two distinct known factor kinds are shown, at least one an authenticator kind (`AUTHENTICATOR_FACTORS`: `totp`, until the staff applications themselves offer passkeys); `other` never counts, and gives no authentication time (`COUNTED_FACTORS`; ADR-0014 notes of 2026-11-07 and 2027-01-01). Both fail closed when the provider reported nothing. Routes opt in through `access.recentAuthentication` and `access.requiredFactors` in `apps/api`.

**Session age (ADR-0014 amendment of 2026-11-07, FIX-SEC-004).** The facts may also carry `sessionStartedAt`, the time the provider session began (the Stytch adapter maps `session.started_at`); a later factor does not move it. `requireSessionWithin(principal, { now, maxAgeMs })` throws `AUTH_SESSION_TOO_OLD` (401, not retryable) when the session began longer ago than the limit, began in the future beyond `CLOCK_SKEW_TOLERANCE_MS`, or the provider did not say. The limits are the rule table `SESSION_AGE_RULES`, whose staff entry is `STAFF_SESSION_MAX_AGE_MS` (8 hours, OD-HO-001-04 item 7), declared next to the 15-minute window and named by the closed rule set `SESSION_AGE_RULES` (`staff`); a staff route declares `access.sessionAge: 'staff'` beside `requiredFactors: 'multi'`. A second rule, `technician`, uses `TECHNICIAN_SESSION_MAX_AGE_MS` (12 hours, OD-HO-001-04 item 7; ADR-0014 note of 2026-11-09), with the same refusal and fail-closed reading; the technician self routes declare it.

## The staff session layer (`@fixora/platform-auth/staff-session`, FIX-SEC-005)

The backend-for-frontend of ADR-0013 option C for the staff applications, framework-neutral (Web
`Request` in, `Response` out) and vendor-neutral. A staff application's Next.js route handlers hand
their requests to `createStaffSessionLayer({ provider, origin, cookieName, apiOrigin, operations })`:

- `session(request)` serves `/session` (state), `/session/email-code`, `/session/email-code/confirm`,
  `/session/second-factor`, `/session/second-factor/enrolment`, `.../enrolment/confirm`,
  `.../challenge` and `/session/sign-out` against a `ServerSignInProvider` adapter (the Stytch one is
  in `@fixora/platform-auth-stytch`).
- `forward(request)` sends only the declared contract operations to the API server to server, with
  `Authorization: Bearer <session JWT>` added from the server-held session; it forwards a fixed list of
  request headers (never `cookie` or a browser `authorization`) and returns a fixed list of response
  headers. The JWT is renewed through the provider when older than four minutes, one renewal at a time.
  The API's `AUTH_SESSION_TOO_OLD` ends the session, revokes it and removes the cookie.
- The cookie (`__Host-` name, `Secure`, `HttpOnly`, `SameSite=Strict`, host-only) holds a random
  32-byte key of an in-memory store indexed by its SHA-256; it lives as long as the staff session has
  left (`STAFF_SESSION_MAX_AGE_MS` from the provider's start), ten minutes for a pending sign-in, and
  gets a new value at sign-in.
- CSRF: every non-`GET` request needs `Origin` equal to the configured application origin and, when
  sent, `Sec-Fetch-Site: same-origin`; a `POST` body must be JSON. Refusals use the API's own transport
  codes (`API_CORS_ORIGIN_NOT_ALLOWED`, `API_ROUTE_NOT_FOUND`, `API_BODY_TOO_LARGE`,
  `API_UNSUPPORTED_MEDIA_TYPE`, `API_NOT_READY`). Every answer is `Cache-Control: no-store`.
- It grants nothing and logs nothing: the API decides every factor, age and recency rule.

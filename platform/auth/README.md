# @fixora/platform-auth

The replaceable authentication-provider boundary and the normalised auth context for the Fixora
backend deployables. Created by **FIX-PLAT-004**; the fifth package under `platform/`. Server-only,
provider-neutral and framework-neutral: it turns an inbound credential into a `Principal` through
an injected provider port, declares the stable authentication errors, and wires nothing.

| Item         | Value                                                                                                                                                                                                                                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/auth` (Repository & Workspace Specification section 2)                                                                                                                                                                                                                                                       |
| Entry points | `@fixora/platform-auth` (the contract) and `@fixora/platform-auth/testing` (the deterministic test provider, test-only)                                                                                                                                                                                                |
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

It does not select an identity vendor, contain a provider adapter or SDK, read configuration or
the environment, log, emit metrics, persist, cache, retry, read cookies or sessions, know an HTTP
framework, map an external identity to a Fixora user, or authorise anything.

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

- The identity vendor is an unresolved decision (Constitution section 33). An adapter implements
  this port behind the boundary and owns its own timeout and retry policy (adapter conventions,
  FIX-PLAT-008). No adapter, configuration key or vendor type exists in this requirement.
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

| Code                        | Category   | Status | Retryable | Message                                           |
| --------------------------- | ---------- | ------ | --------- | ------------------------------------------------- |
| `AUTH_REQUIRED`             | `AUTH`     | 401    | no        | Authentication is required.                       |
| `AUTH_CREDENTIAL_INVALID`   | `AUTH`     | 401    | no        | The credential is not valid.                      |
| `AUTH_CREDENTIAL_EXPIRED`   | `AUTH`     | 401    | no        | The credential has expired.                       |
| `AUTH_PROVIDER_UNAVAILABLE` | `PROVIDER` | 503    | yes       | The identity provider is temporarily unavailable. |

All four are declared with `defineError` (owner FIX-PLAT-004) and exported individually and as
`AUTH_ERRORS` for a bootstrap's `createErrorCatalog`. The `AUTH_` spelling follows the
capability-prefix convention of the existing `DATABASE_*` codes; the category is the declared
property and is never read from the code text (FIX-PLAT-003 decision S-3). Malformed, unsupported
and rejected material share one code so a client learns nothing about which. No 403 is defined:
"authenticated but not authorised" is FIX-PLAT-005's.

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
  (`ARCH_BROWSER_SERVER_IMPORT`). `@fixora/auth-client` stays a skeleton; no browser authentication
  behaviour exists.
- No configuration section and no environment variable. Provider selection and the first real
  adapter are deferred; selecting the identity vendor is an unresolved decision (Constitution
  section 33) and a material security/auth change that needs an Architecture Decision Record
  (section 31).
- Not here, with owners: HTTP wiring, request pipeline and anonymous-route policy (FIX-API-001);
  OpenAPI security schemes and the codes in the contract (FIX-API-002); authorisation, roles and
  permissions (FIX-PLAT-005); policy (FIX-PLAT-006); audit and the audit `actor` (FIX-SEC-003);
  the identity mapping and `identity` persistence (Customer & Identity, FIX-ID-001); metrics
  (FIX-OBS-002); adapter conventions (FIX-PLAT-008).

# ADR-0013: Browser session transport

**Status:** Accepted (2026-11-03, by the founder; drafted by engineering for FIX-HO-001, register item OD-HO-001-02, proposed and merged through PR #189, merge commit `536a92a`)

## Context

FIX-HO-001 builds the homeowner app's sign-in on Stytch, the identity provider the founder chose on 2026-11-03 (`docs/01-business/founder-decisions/OD-HO-001-04-identity-provider.md`: embedded sign-in on Fixora's origin, homeowner sessions up to 30 days). How the signed-in browser proves itself to `fixora-api` is an architecture decision (Constitution section 31) that the requirement leaves to an ADR (OD-HO-001-02).

What exists on `main`:

- The API takes **a bearer credential only**: `parseAuthorizationHeader` in `platform/auth/src/credential.ts` reads `Authorization: Bearer <token>` (FIX-PLAT-004 D-7), and the `AuthenticationProvider` port verifies it.
- The cross-origin policy (FIX-SEC-002 D8 and D9, `apps/api/src/http/cors.ts`) allows the `authorization` header and **never sends `Access-Control-Allow-Credentials`**, so a browser never attaches cookies to an API call. No CSRF control exists because none is needed for a header credential.
- The homeowner app (`apps/homeowner`, Next.js) and the API are separate origins (`initial-deployment-specification.md`, edge and CORS sections).
- The FIX-HO-001 requirement forbids keeping session material in readable persistent storage (`localStorage`), in URLs, logs or analytics.

The Stytch facts that matter (Stytch's public documentation, read on 2026-11-03):

1. The embedded browser SDK keeps two cookies on Fixora's origin: `stytch_session` (the long-lived session token) and `stytch_session_jwt` (a short-lived JWT the SDK refreshes, about five minutes). **By default page scripts can read both**, and they live as long as the session (30 days for homeowners).
2. Stytch offers an **HttpOnly cookie mode**, available only when the SDK talks to Stytch through a **custom domain** under Fixora's own domain (a DNS record and a Stytch setting). Scripts can then no longer read the session, so the browser can no longer put it in an `Authorization` header: the credential must travel as a cookie.
3. Stytch's "Connected Apps" turns a Stytch project into an OAuth 2.0 / OpenID Connect authorisation server with PKCE, so each Fixora app is an OAuth client and receives access tokens; OD-HO-001-04 names it for per-app OAuth/OIDC.
4. Stytch's pre-built UI has no MFA screens; Fixora builds those (OD-HO-001-04).

## Decision drivers

- No readable persistent credential in the browser where it can be avoided (FIX-HO-001 Security; Client Standard section 30).
- Keep the API's transport, CORS and CSRF surface as small as it is today unless the gain is real.
- One mechanism for the five clients (homeowner, technician and contractor web, two staff consoles), the staff consoles with 8-hour sessions and required MFA.
- Vendor SDK behind an adapter (Constitution section 14): a later change of transport changes the adapter and `platform/auth`, never a screen.
- No new deployable, environment or spend without the founder (the custom domain is a DNS record on the existing Cloudflare zone, no cost).

## Options considered

| Option | Description | Consequences |
| --- | --- | --- |
| **A. Bearer from the embedded SDK (recommended for now)** | The browser reads the short-lived `stytch_session_jwt` from the SDK and sends it as `Authorization: Bearer`; the API verifies it through the Stytch adapter of the `AuthenticationProvider` port | Nothing changes in the API transport, CORS or CSRF. The SDK's cookies are script-readable: an XSS on the homeowner origin could read the 30-day `stytch_session`. Mitigations: the strict nonce CSP with `strict-dynamic` and `frame-ancestors 'none'` FIX-HO-001 ships, no third-party script on the origin, `Secure` and `SameSite=Lax` cookie attributes, provider-side revocation at sign-out and from the Stytch dashboard |
| B. Stytch HttpOnly cookie mode | A custom Stytch domain under Fixora's domain; the session cookie is HttpOnly and sent to the API as a cookie | Scripts cannot read the session. The API must accept a cookie credential (a cookie parser beside `parseAuthorizationHeader`), CORS must send `Allow-Credentials` with exact origins, and every state-changing route needs CSRF protection (a double-submit token or an origin check). The API and the app must share a registrable domain for the cookie to reach the API |
| C. Backend-for-frontend (BFF) session | The Next.js server of each app holds the provider session; the browser holds only an HttpOnly first-party cookie to its own app origin; the Next.js server calls the API server to server with `Authorization: Bearer` | Strongest browser posture and no cookie on the API. Every API call goes through the app server (latency, a second hop to secure, more server work per app); streaming and file upload paths need proxying; the API keeps Bearer |
| D. Connected Apps (OAuth/OIDC with PKCE) access tokens | Each app runs an authorisation-code flow with PKCE against Stytch and sends the access token as Bearer | Standard tokens and per-app clients; still a token in browser memory (refresh handling needed) and a redirect flow rather than the embedded screens; combinable with A or C |

## Decision (proposed)

1. **Adopt option A for Development, Staging and the internal alpha**: the browser sends the provider's short-lived session JWT as `Authorization: Bearer`; the API, its CORS policy (no `Allow-Credentials`) and its absence of CSRF controls stay as they are.
2. **Keep the transport isolated so B, C or D is a swap**: in the browser only the session controller of `@fixora/auth-client` and the `credential` hook of `@fixora/api-client` know how the credential travels; on the server only `platform/auth`'s credential parsing and the provider adapter do. No screen, route handler or domain code may depend on the transport.
3. **Revisit before the invited homeowner beta** (the first real users, Wave 2 exit): the founder chooses between keeping A, moving to B (HttpOnly cookie mode with a custom domain) or C (BFF), with D as the integration style for the staff consoles if per-app OAuth clients are wanted. Engineering's view: C for the staff consoles at the latest when they ship, and B or C for the homeowner app before beta.
4. Session material is never placed in `localStorage`, a URL, a log line or an analytics event by Fixora code, under any option.

## Amendment, 2026-11-07 (staff consoles: option C)

Founder decision round 6, item 3 (OD-OPSW-001-05, raised by FIX-OPSW-001 and FIX-OPSW-005): the session transport for the **staff consoles** (the operations and management applications) is option C, a backend-for-frontend, as engineering's view in decision 3 already proposed. Recorded by engineering under the founder's delegation of ADR notes that write down a decision already given. It changes no other decision of this record:

1. Decision 1 (option A) stands for the homeowner, technician and contractor applications in Development, Staging and the internal alpha, and decision 3's revisit before the invited homeowner beta stands for them. Whether the homeowner app moves to B or C is not decided here (OD-W2-10).
2. For the staff consoles the Next.js server of the application holds the provider session, the browser holds only an HttpOnly first-party cookie to its own origin, and the Next.js server calls `fixora-api` server to server with `Authorization: Bearer`, so the API, its CORS policy (no `Allow-Credentials`) and its absence of CSRF controls stay as they are (the consequence already stated for option C). The cookie on the application origin does need a CSRF control of its own on the application's state-changing routes; the requirement states it.
3. **Shape proposed, with a check owed.** The backend-for-frontend is a server route layer inside the existing `apps/operations` Next.js application (Railway service `operations-web`), as this record's consequence for option C says ("a server route layer to each Next.js app"). It adds no deployable: the five clients and three backend deployables of the Constitution stay five and three. That is a reading, not a ruling. FIX-SEC-004's plan checks it against the Architecture Constitution (sections 3, 14, 16 and 31) and the Initial Deployment Specification before any code, and states in writing whether a separate service would ever be needed; a separate service would be a new deployable and would need its own ADR and the owner's approval.
4. The transport stays isolated as decision 2 requires: the swap lives in `@fixora/auth-client`, the `credential` hook of `@fixora/api-client` and `platform/auth`, and no screen or domain code depends on it. Decision 4 (no session material in `localStorage`, a URL, a log line or an analytics event) holds without exception, and now also for the application server's logs.
5. Delivered by FIX-SEC-004 as its final part, after the server enforcement of staff multi-factor and the TOTP screens (see that requirement). Until it is built, rule R-1 of FIX-OPSW-001 stands.

## Consequences

- FIX-HO-001 ships on option A with no API change; the script-readable SDK cookies are a known, recorded exposure until the revisit in decision 3.
- Choosing B later adds to `platform/auth` a cookie credential parser and a CSRF check, changes the API's CORS policy to `Allow-Credentials` with exact origins (FIX-SEC-002 amendment), and needs the custom Stytch domain (a DNS record, owner action).
- Choosing C later adds a server route layer to each Next.js app and moves the provider session server-side; the API is unchanged.
- The test provider (`@fixora/platform-auth/testing`) and the E2E harness use the Bearer transport under every option.

## Open founder decisions

- OD-HO-001-02a: accept option A now with the revisit before beta (recommended), or require B or C before any real user signs in.
- OD-HO-001-02b: embedded SDK screens (current build) versus Connected Apps redirects for the homeowner app; OD-HO-001-04 names Connected Apps for per-app OAuth/OIDC with PKCE, and the build uses the embedded SDK because the founder also chose embedded sign-in on Fixora's origin.

## Verification

- `@fixora/auth-client` session controller and `@fixora/api-client` transport tests (FIX-HO-001): the credential reaches only the `Authorization` header and never a URL or log.
- Architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE` (FIX-HO-001): the vendor SDK is imported by exactly one adapter module.
- The CORS tests of FIX-SEC-002 continue to assert that `Allow-Credentials` is never sent while option A stands.

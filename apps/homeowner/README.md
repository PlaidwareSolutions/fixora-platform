# @fixora/homeowner-web

| Item            | Value                                            |
| --------------- | ------------------------------------------------ |
| Directory       | `apps/homeowner`                                 |
| Railway service | `homeowner-web` (Deployment Manifest section 13) |
| Form            | mobile-first installable PWA                     |
| Specification   | `docs/03-apps/homeowner-app-specification.md`    |
| Local dev port  | 3001 (`pnpm --filter @fixora/homeowner-web dev`) |

Created by **FIX-REPO-002** as a buildable Next.js skeleton; **FIX-HO-001** gives it its front door:
sign-in, account entry, the first household and the authenticated home, on the shared client
contracts `@fixora/api-client` (generated from the contract), `@fixora/auth-client` (the sign-in port
and session controller) and the browser E2E harness `tests/e2e`. Record:
`docs/implementation/FIX-HO-001-plan.md`.

## Routes (FIX-HO-001 D9)

| Route                   | What it shows                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `/`                     | the public entry screen; a signed-in person goes to `/home`                                                                         |
| `/sign-in`              | the methods the composed provider offers; keeps the deep link asked for before sign-in                                              |
| `/auth/callback`        | completes an OAuth return; the query string is removed from the address bar at once                                                 |
| `/onboarding/terms`     | registers the principal if needed, then the placeholder terms ("not for release"); no consent control (AC-06)                       |
| `/onboarding/household` | creates the first household; the creator is its `owner` (ADR-0012 R20)                                                              |
| `/home`                 | the authenticated home: the household and the role label the server returns, and "Add your home" (FIX-HO-002's `/property/onboard`) |
| `/households/[id]`      | the household read; denied and missing states show no data                                                                          |
| `/account/pending`      | an account whose email is not verified yet (OD-ID-002-02)                                                                           |
| `/account/restricted`   | a suspended or closed account, with the support path                                                                                |
| `/support`              | the support path (placeholder, not for release)                                                                                     |

Where `GET /me` sends the person is `src/lib/onboarding.ts` (server data only). The terms step is
the interim rule of plan D13 (shown while the person belongs to no household) until change request
HO1-F1 puts the terms state on `GET /me`; the version token `placeholder-0-not-for-release` can
never be mistaken for a released version (OD-ID-001-01 stays open).

Every async surface renders loading, success, a recoverable error with retry, or a terminal error,
and `src/components/state-view.tsx` renders each client state of `classifyFailure` (by code, never
the message), with the correlation id as the support reference on an unexpected failure. The guard
`Protected` only redirects or waits; every protected screen reads the server.

## Property onboarding (FIX-HO-002)

| Route                                         | What it shows                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/property/onboard`                           | address form, zone check, creation (the property stays `DRAFT`, no activation), the out-of-area choices (waitlist with its own consent, or save) |
| `/property/onboard/equipment?property=<uuid>` | the optional equipment step: a system, equipment, optional model and serial; Skip writes nothing                                                 |
| `/property/onboard/done?property=<uuid>`      | the confirmation, with the status the server returns                                                                                             |
| `/waitlist`                                   | my entries with Leave, and the consent with a separate Withdraw (leaves each entry first, then withdraws, stopping on the first failure)         |

The address lives only in component memory (never a storage area, cookie or URL). A property created in
this tab is remembered by id in memory (`src/lib/property/recent-creation.ts`); only for such an id does
`waitForPropertyAccess` wait for the access grant (404 only, bounded, then a pending state with a manual
re-check). The wait bound is an engineering default that FIX-VS-001 replaces. The client holds no ZIP,
zone, market, time-zone or compatibility table (`scripts/check-homeowner-geography.mjs`); the only
geography literal is the country `US` in `src/lib/onboarding-property/address.ts`. The equipment step
sends only the contract's fields: the contract has no write for brand or approximate age (HO2-F1), so the
step ships without them. The waitlist consent wording and the privacy statements are governed
placeholders marked "not for release" (`waitlist-copy.ts`, FD-14 F-1). Funnel events added:
`property_onboarding_started`, `zone_check_completed`, `property_created_viewed`,
`equipment_step_completed`, `equipment_step_skipped`, `waitlist_offer_viewed`, `waitlist_joined_viewed`
(FIX-HO-003 adds its three in the same kernel); `marketId` (a uuid) is the only identifier a report may
carry. The page never calls the Geolocation API.

## Configuration (FIX-HO-001 D7)

Loaded at request time by the root layout (`dynamic = 'force-dynamic'`) and the proxy, never at
build time, and passed to the browser as props:

| Key                                          | Kind   | Meaning                                                                                                       |
| -------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`, `SERVICE_NAME`, `SERVICE_VERSION` | server | runtime identity; `SERVICE_VERSION` is also the client version and build id the API logs                      |
| `PUBLIC_APP_ENV`                             | public | environment label                                                                                             |
| `PUBLIC_API_BASE_URL`                        | public | the API origin (https; http only on loopback in development)                                                  |
| `PUBLIC_AUTH_PROVIDER`                       | public | `none` (sign-in not available yet), `fixture` (development only, refused elsewhere), or the identity provider |
| `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`          | public | the provider's public token (browser-safe by design); a sealed Railway variable the owner sets                |

Deployed environments run `PUBLIC_AUTH_PROVIDER=none` until the owner creates the provider project
and the sealed variables (OD-HO-001-03); then the manifest flips it.

## Security headers (FIX-HO-001 D10)

`src/proxy.ts` sets, on every page response (not `/health` or static assets): a per-request nonce
CSP (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `connect-src` the API origin and the provider's
origins from its adapter, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri` and
`form-action 'self'`, `upgrade-insecure-requests`), `X-Content-Type-Options: nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(),
geolocation=()` and `Cache-Control: no-store`. HSTS waits for OD-SEC-002-15.

## Session and identity provider

The provider is composed only in `src/lib/sign-in-provider.ts`, the one module of this app that
names the vendor (architecture rule `ARCH_VENDOR_SDK_SINGLE_MODULE`; the two configuration modules
declare its configuration value). Session material is never put in `localStorage`, a URL, a log line
or a report; the transport to the API is ADR-0013 (Accepted 2026-11-03). Sign-out ends the session at the
provider, clears the tab's deep link and fixture session, and returns to `/`.

## Reporting and funnel events (FIX-HO-001 D12)

`src/lib/reporting.ts`: a vendor-neutral reporter (OD-HO-001-05 keeps the vendor open; development
logs to the console, other environments send nothing) that drops any report carrying a field named
like a credential, key, email address or subject. Funnel events, with the route only:
`sign_in_started`, `sign_in_completed`, `terms_accepted_viewed`, `household_created_viewed`.

## Tests

`pnpm --filter @fixora/homeowner-web test` (settings, headers, reporter) and the browser suites of
`tests/e2e` (`specs/ho-001-*.spec.ts`).

## Shared files (plan D19)

FIX-HO-002 and FIX-HO-003 append to `src/lib/routes.ts`, `src/components/app-shell.tsx` (navigation
entries) and this README (one section each); they own their own route directories.

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the skeleton actually imports them; shared packages are
  added by the requirements that use them.

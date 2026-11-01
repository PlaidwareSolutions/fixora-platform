# @fixora/technician-web

| Item            | Value                                                         |
| --------------- | ------------------------------------------------------------- |
| Directory       | `apps/technician`                                             |
| Railway service | `technician-web` (Deployment Manifest section 13)             |
| Form            | mobile-first installable PWA with a future native-client seam |
| Specification   | `docs/03-apps/technician-app-specification.md`                |
| Local dev port  | 3002 (`pnpm --filter @fixora/technician-web dev`)             |

Created by **FIX-REPO-002** as a buildable Next.js skeleton: one root layout and one static
placeholder page, a Next.js configuration with `reactStrictMode` and `poweredByHeader: false`, the
shared `@fixora/tsconfig/next.json` preset and the shared `@fixora/eslint-config/next` lint preset.

## What is deliberately not here

Everything below is owned by later requirements and must not be added ahead of them:

- Routes, screens, navigation, forms and every product journey (the client requirements for this
  application).
- Authentication, session handling and authorization UI (FIX-PLAT-005, client requirements).
  Browser authentication integration is not delivered by FIX-PLAT-004, which provides only the
  server-side authentication abstraction (`@fixora/platform-auth`); it remains deferred and no
  owner is assigned here.
- API integration through `@fixora/api-client`. The contract it is generated from exists since
  FIX-API-002 (`contracts/api/openapi.yaml`); the typed client generator is chosen by the first
  web-app requirement that calls the API (owner decision of 2026-10-31).
- Design tokens and UI components (`@fixora/design-system`, `@fixora/ui`, client requirements).
- Web App Manifest, service worker, installability, cache and update strategy, offline behaviour
  and push readiness (Client & Experience Architecture Standard sections 9 to 14; the client
  requirements and the `pwa-core` and `offline-sync` packages they create).
- The startup call that loads this client's configuration and its delivery to the browser. Typed
  configuration exists (`@fixora/platform-config`, FIX-PLAT-001): `.env.example` names the server
  runtime variables of the Next.js process and the `PUBLIC_*` values a browser may receive; both
  arrive with the client requirement that first consumes a value. Browser-bundle guardrails exist
  (FIX-SEC-001): the architecture suite rejects a browser-bound module that imports server
  configuration, Node-only code or `process.env`, or that names a `NEXT_PUBLIC_` key, and
  `pnpm bundles:check` inspects the built output after `pnpm build`.
- Health check path, deployment output mode, headers and edge configuration (FIX-OBS-001,
  FIX-DEP-001, FIX-DEP-004). FIX-SEC-002 declares this client's edge controls in
  `platform/security/edge/baseline.json` (applied at Cloudflare by FIX-DEP-004) and lets the API
  answer this client's browser calls only once its origin is listed in the API's
  `API_CORS_ALLOWED_ORIGINS`; the origin itself is an owner decision per environment.

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the skeleton actually imports them; shared packages are
  added by the requirements that use them.

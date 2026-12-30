# @fixora/technician-web

| Item            | Value                                                         |
| --------------- | ------------------------------------------------------------- |
| Directory       | `apps/technician`                                             |
| Railway service | `technician-web` (Deployment Manifest section 13)             |
| Form            | mobile-first installable PWA with a future native-client seam |
| Specification   | `docs/03-apps/technician-app-specification.md`                |
| Local dev port  | 3002 (`pnpm --filter @fixora/technician-web dev`)             |

Created by **FIX-REPO-002** as a buildable Next.js skeleton; **FIX-TECH-001** gives it its front door:
sign-in, the shell and the technician context, on the shared client contracts `@fixora/api-client`
(generated from the contract) and `@fixora/auth-client` (the sign-in port and session controller),
with the same patterns as `apps/homeowner` (FIX-HO-001). Record: `docs/implementation/FIX-TECH-001-plan.md`.

## Routes (FIX-TECH-001 D3)

| Route      | What it shows                                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/`        | the public entry screen; a signed-in person goes to `/home`                                                                                                                          |
| `/sign-in` | the email-code sign-in (and the fixture token in development); the deep link asked for before sign-in is kept                                                                        |
| `/home`    | the technician context: company, onboarding status by its closed code, service profile; the start and submit of the profile where the server offers them; or "No technician profile" |
| `/health`  | the process serves requests                                                                                                                                                          |

The context is read from the server and nothing else: `getOrganizationMemberships`, then
`getMyTechnician` and `getContractor` per organization (`src/lib/context.ts`). On `/home` only, an
organization that answers "no record" (404) is also asked `listClaimableTechnicians`; when it answers
the company's oldest open slot the screen offers "Start your technician profile" (`createTechnicianProfile`
on that slot), and a record in `PROFILE_STARTED` offers "Submit profile for review"
(`submitTechnicianProfile`), each with one stored idempotency key per intent
(`src/lib/profile-onboarding.ts`, `src/components/profile-onboarding.tsx`; FIX-VS-003 plan section 7.5). The client never
compares a role key and never calls an administrator route; a refused or missing self read means
"no profile in that organization", any other failure is an error state. The session is 12 hours
(OD-HO-001-04). Not built, by design: credential alerts and eligibility reason codes (the technician
role cannot read them yet; hand-off H-1 in the plan), password and passkey sign-in, offers and schedule.

## Configuration

`.env.example` lists the server runtime and the `PUBLIC_*` values (`PUBLIC_API_BASE_URL`,
`PUBLIC_AUTH_PROVIDER`, `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN`). They are read by the server at request
time and passed to the browser as props. Only the public token reaches the browser.

`PUBLIC_LABEL_PHOTO` (`off` by default) shows "Read the label" on the parts screen (FIX-TECH-023,
`src/components/label-photo/`, `src/lib/label-photo/`). With `on` outside development the app
answers every page with an error (checked on each request).

## What is deliberately not here

Everything below is owned by later requirements and must not be added ahead of them:

- Offers, schedule, job detail, credential and eligibility screens (FIX-TECH-002 to 004 and later).
- Password, passkey and OAuth sign-in. (The claim-your-profile action exists since FIX-VS-003 section 7.5.)
- Design tokens and UI components (`@fixora/design-system`, `@fixora/ui`).
- Web App Manifest, service worker, installability, offline behaviour and push readiness (Client &
  Experience Architecture Standard sections 9 to 14).
- Deployment output mode and edge configuration (FIX-DEP-*); the API answers this client's browser
  calls only once its origin is listed in `API_CORS_ALLOWED_ORIGINS` (an owner decision per environment).

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the app actually imports them.

- Invitation acceptance: `/organization-invitations/accept` (secret in the URL fragment, held in memory only, sign-in on the same page); decisions D1 to D8 in `docs/implementation/INVITATION-ACCEPTANCE-record.md`.

- Install and update (FIX-TECH-015): `/manifest.webmanifest`, the per-build worker `/sw.js` (build files cache-first; pages network-first and never stored; the API, uploads and every other origin never intercepted), `/version` and "About this app" in the footer (the build identity of Client Experience Standard section 11). A new build is applied only on the person's "Update now", never on a critical page and never while changes kept on this device wait to be sent; a tab whose build was replaced sends nothing from the offline queue by itself; pending local state another build kept is removed visibly when this build cannot read it. Ops fallback: `SERVICE_WORKER_ENABLED = false` in `src/lib/pwa/identity.ts` and a deploy. Decisions D1 to D16 in `docs/implementation/FIX-TECH-015-plan.md`; placeholder icons (OD-TECH-015-02).

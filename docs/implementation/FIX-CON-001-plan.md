# FIX-CON-001 - Implementation Plan (Contractor authentication and organization context)

**Requirement:** `docs/requirements/wave-3/FIX-CON-001.md` (Wave 3, sequence 10, P0; owner `platform`). Review tier **STANDARD**; the requirement says to raise it to HIGH if the work handles sign-in, and it does (a sign-in entry), so this plan asks for **HIGH**.
**Branch:** `req/FIX-CON-001-contractor-auth`, worktree `/Users/nawaz/projects/fixora-con1`, from `origin/main` at `779f3cfb`. The deployable is `apps/contractor` (package `@fixora/contractor-web`, Railway service `contractor-web`).
**Decision rule:** the owner auto-adopts recommended answers on process and mechanics. Each D below is the recommended option, marked **lead-adopted**. No founder, legal or commercial value is set; one gap is designed around (D-7, OD-CON-001-01).
**Binding sources:** ADR-0012 (R8, R9, R10: roles are opaque keys, the organization is `supply.contractors.id`), ADR-0013 (the bearer credential from the provider's session), ADR-0014, FIX-HO-001 and FIX-HO-021 (the sign-in composition), FIX-ID-007 (`getOrganizationMemberships`), FIX-SUP-002 (`getContractor`), Client Experience Standard sections 5, 6, 22, 30, 34, 35.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Brief: "apps/contractor-web" | The directory is `apps/contractor`; only the package and Railway names say `contractor-web`. It is a Wave 0 shell (one static page and `/health`) |
| Who is the user | The server session, ADR-0013: the browser holds the provider's session, the API client sends it as the bearer credential, the API resolves the user. The app never decodes a credential or stores an identity |
| Organization context sources | `GET /api/v1/me/organization-memberships` (`getOrganizationMemberships`: the caller's active memberships with opaque `role_keys`, current data, "for navigation only, never authority") and `GET /api/v1/contractors/{id}` (`getContractor`: the company the caller belongs to; an unknown company and one the caller does not belong to both answer 403). Both exist in the generated client. **No route is missing**, so no hand-off is needed |
| Role vocabulary | Partner roles are `contractor_admin` and `technician` (migration 0030 and 0032 seeds). Other keys (homeowner, staff) are not contractor roles and are ignored here |
| Multiplicity | OD-W3-07 and round 8: a sole proprietor is a one-person organization; one organization may have several `contractor_admin` users. Migration 0030 enforces one active membership per (user, organization) only: nothing stops a person belonging to two organizations (for example a technician at A and an administrator at B through two invitations), so a multi-organization answer is reachable and D-2 handles it |
| Session length | OD-HO-001-04 item 7 sets homeowner 30 days, technician 12 hours, staff 8 hours. **No value exists for a contractor administrator.** The adapter requires a duration (D-7) |
| E2E harness | `servers.ts` starts the API composition and the homeowner app only. The E2E API composes `stubSupplyRoutes()`, so `getContractor` is not real there; `getOrganizationMemberships` is real (Identity). The member happy path therefore runs against a mocked API origin for those two reads, the precedent of `ho-003-mocked.spec.ts` |
| Sibling lane | FIX-TECH-001 builds `apps/technician` and the same harness additions. Shared files are kept additive and tiny (D-11) |

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives |
| --- | --- | --- | --- |
| D-1 | Architecture | Follow `apps/homeowner` exactly: Next 16 app router, a request-time public configuration (`PUBLIC_*` only, passed as props), the `@fixora/auth-client` session controller over one composition module, the generated `@fixora/api-client`, a nonce CSP in `proxy.ts`. Shared code is not extracted (no shared package is widened); the small generic modules are copied and trimmed. **Lead-adopted** | A shared web-kit package (a separate requirement) |
| D-2 | Who and which organization | A pure function `deriveContext(memberships)` over `getOrganizationMemberships`: keep memberships holding a partner role (`contractor_admin` outranks `technician` inside one organization). This is the administrator app, so: exactly one administrator organization -> that one (technician memberships elsewhere are not shown); two or more administrator organizations -> `ambiguous`; no administrator organization and one technician organization -> that one; no administrator organization and two or more technician organizations -> `ambiguous`; none -> `none`. `ambiguous` shows nothing and names support. Organization switching is out of scope. Role keys stay opaque (ADR-0012 R10): the ranking is a table lookup, never a comparison with a literal. **Lead-adopted** | Pick the first membership |
| D-3 | The name | `getContractor` for the derived organization id, shown as the legal name. A refusal or failure is shown through the shared state view; the screen never shows a partly derived context. A 403 for the company is treated as "no access to this organization", not a retry loop | Name in the membership answer (needs a contract change) |
| D-4 | Unregistered or unaffiliated | `not_registered` (the person signed in but has no Fixora account) and an empty or non-contractor membership list both render the **no organization** state: a clear explanation, no contractor data, no error styling, a sign-out action. `forbidden` on the membership read renders the shared forbidden state. No call for contractor data is made without a derived organization | Show an error |
| D-5 | Client guard | `Protected` only redirects or waits: signed out -> remember the path and go to `/sign-in`; the person's own sign-out forgets the destination; an expired session keeps the screen mounted with an in-place sign-in. The role check hides navigation (convenience); every read is refused or allowed by the server | Middleware cookie check (ADR-0013 keeps the credential out of cookies) |
| D-6 | Sign-in methods | Email code (and the development-only fixture). Password needs the sign-up, verification and reset screens and passkey needs a registration screen; neither exists in this app and both would be a method offered without an end-to-end screen. The offered-methods table and a test make that mechanical, as in FIX-HO-001. Adding them is a later edit. Google and Apple stay out (OD-HO-021-01) | Offer all three now |
| D-7 | Session length | **Not decided** for a contractor administrator. The configuration carries `PUBLIC_SESSION_MINUTES` (integer, optional). With the identity provider and no value the composition is the unavailable provider (sign-in is not available yet): it fails closed and no number is invented. The fixture adapter has no duration. Recorded as **OD-CON-001-01** | Reuse the technician's 12 hours |
| D-8 | Navigation | A role-aware table (`NAV`): each entry has a route and the roles that see it. Today there is one entry, Dashboard, for both roles; later requirements append rows (CON-002 to 011). A technician-role member sees the dashboard with a note that technician work is in the technician app. No route or button exists for anything the app does not yet do | Show all spec routes as disabled |
| D-9 | Dashboard | `/dashboard`: the organization name as the page heading, the person's role label, and nothing read from later domains (the requirement's out of scope). `/` sends a signed-in person to `/dashboard` and a signed-out one to `/sign-in` | A landing page |
| D-10 | Observability and privacy | The reporter is the homeowner's redacting composer with the funnel names `sign_in_started`, `sign_in_completed`, `organization_context_viewed`, `no_organization_viewed`; no identifier, name or role travels. Errors carry the correlation id as the support reference | Reuse nothing |
| D-11 | Shared files | `tests/e2e/src/harness/servers.ts` (one web server entry, one origin in the API's allowed web origins), `harness/ports.ts` is **not** edited (the contractor port lives in a new `harness/contractor.ts`), `harness/index.ts` (one export line). `packages/auth-client`, `apps/api`, `apps/technician` untouched. The root `package.json` / turbo e2e build dependency is changed only if the e2e build does not already build every app | Edit ports.ts |
| D-12 | Tests | Unit: `deriveContext` (all branches), settings, security headers, offered-methods guard, shell and state views (static markup, no DOM library, as the homeowner app), a source scan that no `fetch`/storage of identity or role exists outside the allowed modules. Browser: `con-001-context.spec.ts` (redirect when signed out and destination kept, no organization for a registered person on the real API, happy path as `contractor_admin` and as `technician` against a mocked read, sign-out, a foreign-organization refusal, axe on each screen) | Unit only |
| D-13 | Out of scope | Sign-up of a contractor, invitation acceptance (CON-004/011), organization switching, profile/roster/credential screens, any role beyond the two partner roles, offline, PWA |  |

## 3. Break by hand (each broken once, the named test must fail)

| # | Rule | Break | Test |
| --- | --- | --- | --- |
| B-1 | The role comes from the server answer only | `deriveContext` returns `contractor_admin` whatever the keys | `org-context.test.ts` |
| B-2 | No contractor role = no organization | keep every membership regardless of key | `org-context.test.ts`, `con-001-context.spec.ts` (no organization) |
| B-3 | Signed out never reaches a protected call | `Protected` renders children while signed out | `protected.test.tsx`, spec (redirect) |
| B-4 | Ambiguous organizations show nothing | take the first organization | `org-context.test.ts` |
| B-5 | No invented session length | drop the missing-minutes guard so the provider composes without a value | `sign-in-provider.test.ts` |
| B-6 | A method is offered only with its screen | add `password` to the offered methods | `sign-in-provider.test.ts` |
| B-7 | Fixture adapter never outside development | drop the check in `clientSettingsFrom` | `settings.test.ts` |
| B-8 | The CSP names no wildcard and only the API and provider origins | add `*` to connect-src | `security-headers.test.ts` |

## 4. Placeholders and hand-offs

- **OD-CON-001-01 (founder):** the contractor administrator's session length. Fails closed (D-7). Ask with the other session lengths.
- Password and passkey sign-in for contractors: a later requirement with its screens (D-6).
- **H-2 (real-API happy path; owner FIX-VS-003):** a member's landing against the real API needs two pieces that do not exist: `apps/api/src/test-support/e2e-server.ts:481` composes `stubSupplyRoutes()` (so `getContractor` is a stub), and the control server has no endpoint that seeds an organization membership with a role. FIX-CON-001 proves the member cases against a mocked API origin instead (`ho-003-mocked.spec.ts` precedent).
- **H-3 (deployment, seal then flip):** `contractor-web` ships in both Railway manifests with `PUBLIC_API_BASE_URL` (the environment's API domain), `PUBLIC_AUTH_PROVIDER: none` and `sealedVariables: [PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN]`, so every page renders ("sign-in is not available yet") with no secret. Order: the owner seals the token, then sets `PUBLIC_AUTH_PROVIDER` to `stytch`; and `PUBLIC_SESSION_MINUTES` must also be set once OD-CON-001-01 is decided, or sign-in stays unavailable (fail closed). Same order as `technician-web`. **Closed 2026-11-22 (UTC):** the token was sealed and the provider flipped with pull request #369 (2026-11-17), but the session value was missed, so both live environments served the fail-closed card; during the FIX-VS-003 Part 2b session the lead set `PUBLIC_SESSION_MINUTES=720` (the round-10 value, reconfirmed by the owner in the same session) live on contractor-web in Development and Staging, redeployed, and verified the sign-in form serves; this change records the value in both manifests and uncomments the template key so the configuration rules require it.

## 5. Implementation record

Pre-flight on `req/FIX-CON-001-contractor-auth` (all ran and passed):

| Check | Result |
| --- | --- |
| `pnpm lint` | 85 of 85 tasks |
| `pnpm typecheck` | 83 of 83 tasks |
| `pnpm format:check` | clean |
| contractor unit suite (`pnpm --filter @fixora/contractor-web test`) | 9 files, 63 tests passed (after the D-2 change) |
| `pnpm test:architecture` | 31 of 31 |
| `node --test scripts/railway/manifest.test.mjs` | all pass after the manifest edit |
| full `pnpm test:e2e` (at e2b0cc75) | 115 passed; the 8 `con-001` tests passed three times in a row |
| `con-001` spec after the review fix | 9 passed (the technician-at-A, administrator-at-B case added) |
| `pnpm workspace:test` | 1326 pass, 0 fail |

Break by hand (section 3), each broken once, the named test failed, then reverted: B-1, B-2, B-3, B-4, B-5, B-6, B-7, B-8 all failed as named (B-1 and B-2 repeated after the role-key refactor and after the D-2 change).

Review fix (HIGH review): M-1 manifests and `.env.example` (H-3), M-2 D-2 rule and the technician-at-A, administrator-at-B tests (unit and e2e), m-1 register row OD-CON-001-01, m-2 README, m-3 H-2 owner and missing pieces, m-4 this record, m-5 `.env.example` comment.

**Reviews.** Independent HIGH review (sign-in raises the tier): **CHANGES REQUIRED** — M-1, merging would have taken the deployed contractor pages from 200 to 500 (the manifest wiring had been deferred to a requirement that does not exist), and M-2, the two-membership "ambiguous" rule rested on a constraint migration 0030 never had, locking out a legitimate technician-at-A-administrator-at-B person. Both fixed at `691ff790` with five minors; **re-review FIXES ACCEPTED WITH NOTES**, each fix verified by execution (the built app answered 200 on every route under both environments' exact manifest variables; the new organization rule re-broken three ways failed its named tests each time). Security review: **clean** (bundle scanned, fail-closed session handling verified to the vendor adapter, CSP diffed against homeowner with nothing weakened). Notes recorded: the CSP lists the provider origins before the flip (tighten before the owner flips to stytch); migration 0030's single-admin trigger outlives the round-8 multi-admin decision (lead note, queued). Coverage: pre-flight + CI gate (owner decision 2026-11-08).

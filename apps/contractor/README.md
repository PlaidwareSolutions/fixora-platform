# @fixora/contractor-web

| Item            | Value                                             |
| --------------- | ------------------------------------------------- |
| Directory       | `apps/contractor`                                 |
| Railway service | `contractor-web` (Deployment Manifest section 13) |
| Form            | responsive web application                        |
| Specification   | `docs/03-apps/contractor-app-specification.md`    |
| Local dev port  | 3004 (`pnpm --filter @fixora/contractor-web dev`) |

Created by **FIX-REPO-002** as a buildable Next.js skeleton and given its sign-in, session and
organization context by **FIX-CON-001** (`docs/implementation/FIX-CON-001-plan.md`).

## What is here (FIX-CON-001)

- Routes: `/` (entry), `/sign-in` (the email code; the fixture token in development only),
  `/dashboard` (the signed-in landing in the organization's context). `/health` is the process check.
- Sign-in and session: `@fixora/auth-client` composed in `src/lib/sign-in-provider.ts`, the only
  module that names the identity vendor. Password and passkey are not offered (no screens here).
- Organization context: `src/lib/organization.tsx` reads `getOrganizationMemberships` and
  `getContractor` through `@fixora/api-client` and `src/lib/org-context.ts` derives who the person acts
  for. The server decides every read; the context only chooses what to show. Nothing is stored in the
  browser, and a different person on the same tab never inherits an organization.
- Configuration (`.env.example`): `PUBLIC_API_BASE_URL`, `PUBLIC_AUTH_PROVIDER` (`none` | `fixture` |
  `stytch`), `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` (sealed by the owner), and the optional
  `PUBLIC_SESSION_MINUTES`, undecided for a contractor administrator (OD-CON-001-01): with `stytch` and
  no value, sign-in is not offered. The deployed value of `PUBLIC_AUTH_PROVIDER` is `none` until the owner
  seals the token, then it is flipped.
- Invitation links (Invitation acceptance D7): `/organization-invitations/accept` is a one-page bounce that forwards the link, fragment included, to the technician app (`PUBLIC_TECHNICIAN_APP_ORIGIN`, optional); the acceptance screen itself lives there.
- Funnel events (`src/lib/reporting.ts`; names only, no identifiers): `sign_in_started`,
  `sign_in_completed`, `organization_context_viewed`, `no_organization_viewed`, `profile_viewed`,
  `profile_saved`, `agreement_accepted`, `service_zones_viewed`, `service_zones_saved`,
  `technician_invited`, `members_viewed`, `member_removed`, `team_viewed`, `member_roles_changed`.
- To-do list (`src/lib/to-do.ts`): the dashboard names what waits for the company (the agreement, a
  credential that was not accepted or expires, no insurance, service areas or technicians yet), each a
  link to its page. It repeats the answers of reads those pages already make, computes no expiry, names
  no requirement, and says that nothing is waiting only when every read was answered.
- Invite and remove (FIX-CON-004): `/technicians/invite` creates the technician slot and an
  organization invitation and shows the one-time link exactly once for the administrator to copy and
  send (OD-W3-14); the link lives only in the screen's state, never in storage, the address bar, a
  report or a log. `/technicians/members` (opened from Team and roles) lists the company's members and removes one after a confirm
  step (the member's access ends on their next request). The server authorizes both.
- Team and roles (FIX-CON-011): `/team`. The members come from `listOrganizationMembers`; an administrator sets the complete role set of one member through `changeOrganizationMemberRoles` after a review step that names the consequences. The roles on offer are OD-W3-07's two (administrator and technician, one or both), looked up in the shared label table and sent, never compared (ADR-0012 R10). A member holding a role outside the table has no button (fail closed). Making somebody an administrator needs a sign-in within 15 minutes: the person signs in again on the same screen and confirms the same change (G-OPSW-007-8). The server decides everything, including the last-administrator refusal; funnel names `team_viewed` and `member_roles_changed`.
- Service areas (FIX-CON-007): `/service-zones`. The regions, their ZIP lists and the trades are read from the server (`getServiceZoneOptions`); the app holds none (a source scan keeps it so). A save sends the whole set at the contractor version, also for a technician's zones.
- Availability (FIX-CON-008): `/availability`, read-only. The company's technicians come from `listTechnicians` (10 per page) and each row reads `getTechnicianAvailability` on its own; windows are shown in UTC as supply intent, not an assignment, and nothing is derived or written (no Wave 3 screen sets availability, gap G-3). Funnel name `availability_viewed`.
- Credentials (FIX-CON-005): `/credentials` (the company's) and the credentials section of a technician's page. The list is the server's (`listContractorCredentials`, `listTechnicianCredentials`); a status is only ever the server's word. An administrator adds a licence or another credential (a renewal is a new one) and sends a document through a signed link: request (`requestCredentialEvidenceUpload`), `PUT` to the link, confirm (`confirmCredentialEvidenceUpload`). Finishing says "Document received. It has not been reviewed." and never approved. A rejected credential shows its reason code only. There is no control to verify, reject or override (a source scan keeps it so) and the credential code is typed by the person: no required-credential list is published (OD-W3-02), no document limit is set (OD-SUP-002-01: the server answers `SUPPLY_EVIDENCE_LIMITS_NOT_SET` and the screen says upload is not available yet) and no retention period is shown (OD-W3-09). Funnel names `credentials_viewed`, `credential_submitted`, `credential_document_uploaded`.
- Insurance (FIX-CON-006): `/insurance`, for the company's administrators. It records a policy (`recordInsurance`: code, carrier, policy number, start date, optional issue and expiry dates; the holder is the path) and lists the company's insurance records from `listContractorCredentials` (kind INSURANCE). The status and the expiry date are the server's words; the app computes no expiry state. A document goes through the same signed-link upload as a credential document and ends at "Document received. It has not been reviewed.", offered only for a record still under review. No minimum limit, required coverage type or proof standard exists (OD-W3-03, pending the broker), so nothing here compares a policy with a requirement and no such wording appears (a test pins it). Funnel names `insurance_viewed`, `insurance_recorded`, `insurance_document_uploaded`.
- **Deploy checklist, document upload:** an environment offers the upload control only when `PUBLIC_STORAGE_ORIGIN` (the storage endpoint origin the signed links point at) is set on `contractor-web`; with it unset the screen says upload is not available yet. The bucket's CORS rule must allow `PUT` from this app's origin. Set in the Development and Staging manifests since FIX-VS-003 (the private bucket's endpoint, the one the homeowner app uses); the API side needs `SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES` and `SUPPLY_EVIDENCE_MAX_SIZE_BYTES` (OD-SUP-002-01) as well, or a request answers `SUPPLY_EVIDENCE_LIMITS_NOT_SET`.
- Jobs (FIX-CON-009 Part 2): `/jobs`, for the company's administrators, read-only. The counts come from `getContractorJobReport` only: the assignments live now and ended by each closed reason, and the work orders in each closed state, every row with its count (zero included) and the time they were read, in UTC. `src/lib/job-report.ts` holds the closed label tables (pinned to the contract) and the pure decisions: an unknown key is its own "Unknown status" row, an answer out of contract is an error (never zeros), a refusal is "not available". No total, share, rate, comparison, ranking, period, target or per-technician figure (OD-W5-15 option A). Nothing is cached or stored. Funnel name `job_report_viewed`.
- Payouts (FIX-CON-010): `/payouts`, for the company's administrators only (the server holds `contractor.payout-report.read` for `contractor_admin` alone). One read, `listContractorPayoutsV2`: the payouts Fixora records to the company, newest first (at most 100), each with its status in words (a state this app does not know reads "Status not known" with its code) and the amount paid out, and the time Fixora answered. "Export CSV" builds the file in the browser from exactly the rows on screen: the payouts, then the lists "Pay on hold" and "Jobs that ended unfinished", told apart by the column "Kind", the last two without an amount (every cell quoted; a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`). When one of the last two is there, the page says that only payouts have an amount. The export is offered only while the report is current. A report that is not current (offline, a failed re-read) stays on screen marked "Not current" and cannot be exported; a refusal drops it. Re-read on reconnect and by hand; no payout action; nothing cached or stored. Funnel names `payout_report_viewed`, `payout_report_exported`.
- Payment setup (FIX-CON-013): a card at the top of `/payouts` says how far the company's setup at the payment provider is (`getOwnPayeeSetup`, for the company's administrators) and when the provider last answered. It shows no account and no cause. Where the server offers a step there is one button: it starts the setup (`startOwnPayeeSetup`) or gets another address (`renewOwnPayeeSetupAddress`), both with a recent sign-in, and this window leaves for the provider's page. One request per press, never repeated by itself; the address is not shown, kept or reported. The provider sends the person back to `/payouts?setup=back` or `?setup=expired`. The words are drafts. The dashboard's to-do list names it only while there is a step.
- Tests: `pnpm --filter @fixora/contractor-web test` (unit) and `tests/e2e/src/specs/con-*.spec.ts` (the job report: `con-009-jobs-live.spec.ts`, unmocked, in the `technician` project; `con-009-jobs-states.spec.ts`, mocked and held to the contract).

## What is deliberately not here

Owned by later requirements and not to be added ahead of them:
payout reports (FIX-CON-010) and any job list, job detail, period or export (FIX-CON-009 out of scope);
any profile field beyond the legal name (OD-CON-002-01) and any agreement wording (OD-W3-01);
organization switching; contractor sign-up and password or passkey screens; design tokens and UI
components (`@fixora/design-system`, `@fixora/ui`); the PWA and offline behaviour.

## Boundaries

- Business rules and authoritative state live in the backend domains, never here (Architecture
  Constitution sections 16 and 17). Client caches, when they exist, are derived and may be stale.
- This application is a deployable, not a library: `exports` is closed and no workspace package
  may depend on it (`scripts/validate-workspace.mjs`).
- Only public, non-secret configuration may reach the browser bundle.
- Dependencies are declared only when the app actually imports them.

# FIX-CON-011 - Implementation Plan (Contractor user and role management)

**Requirement:** `docs/requirements/wave-3/FIX-CON-011.md` (Wave 3, sequence 18, P1; owner `platform`; participating domains Marketplace Supply and Customer & Identity through the API; client Contractor). Review tier STANDARD (presentation), raised to HIGH for the server part: it changes an authorization rule (several administrators) and adds a role-granting route.
**Branch:** `req/FIX-CON-011-user-roles`, worktree `/Users/nawaz/projects/fixora-con11`, from `origin/main` at `d39d0752`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented.
**Binding decisions:** OD-W3-07 (decided 2026-11-07, round 6 item 4: the proposed default of ADR-0012 OD-0012-2): a contractor administrator is a distinct role from the technician, owner and office manager are not separate, a sole proprietor holds both roles in a one-person organization; the organization is `supply.contractors.id`. Founder round 8 (2026-11-08, item 6): an organization may have **more than one** `contractor_admin` user. Nothing else about roles is decided, so nothing else is offered.
**Binding sources:** ADR-0012 (R8 to R10, R17), ADR-0011, the FIX-ID-007 record, FIX-CON-001, -003, -004 plans, the Client Experience Standard.

## 1. Check before building

### 1.1 What OD-W3-07 says, and the vocabulary it permits

Two partner roles exist in the catalogue (migration 0030): `technician` and `contractor_admin`, both kind `partner`, scope `organization`. A person may hold one or both (the sole-proprietor case). That is the whole vocabulary of this requirement: the screen offers those two and no other (no owner, no office manager, no "dispatcher"), and the API refuses anything that is not an organization role of a partner (`IDENTITY_ROLE_SCOPE_NOT_ALLOWED`, `IDENTITY_ROLE_NOT_FOUND`). Role keys are sent and looked up in a table, never compared as literals (R10); a source-scan test pins that for the new files.

### 1.2 Server surface found on `main`

| Need | Found | Verdict |
| --- | --- | --- |
| List members | `listOrganizationMembers` (`organization-member.list`): membership id, user id, start, role keys; no names | Reused as is |
| Own user id | `getOrganizationMemberships` (`user_id`) | Reused: marks the caller's row |
| Remove a member | `removeOrganizationMember` (FIX-CON-004 builds the screen) | Reused by CON-004; its runner changed here (D-3) |
| Change a member's roles | **None.** `assignRole` and `revokeRole` are staff routes (`/manage/...`, `platform_admin`, power actions); an organization administrator has no way to use them | **Built** (D-1), the CON-003 precedent: minimum supporting work, built the established way |
| Several administrators | Migration 0030 `organization_admin_unique_check` allows one active `contractor_admin` per organization; the register already lists the lifting migration as an Identity follow-up | **Built** (D-2): without it the one change that matters (promote a technician) cannot happen, and a demotion is impossible by the unique rule's twin |

Honest reading of the requirement text: "Change a member's role" over a vocabulary of exactly `technician` and `contractor_admin`. Promoting a technician to administrator is a second `contractor_admin` in the organization; with the single-administrator trigger, the only possible role change was adding the technician role to the sole administrator. The trigger therefore had to go for the requirement to function, and it is in scope as minimum supporting work. The hand-off alternative was rejected.

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | The role-change operation | `ChangeOrganizationMemberRoles`, `POST /api/v1/organizations/{organizationId}/members/{membershipId}/roles`, operation `changeOrganizationMemberRoles`. The organization comes from the path (confirmed through the Supply facade before any transaction, like every organization route), the membership must belong to it (else one 404), body `{ role_keys: string[1..], reason? }` is the **complete** set the member holds afterwards: missing roles are granted, others revoked, in one transaction (grant first, so a member never has no role in between); the same set is a 200 `unchanged` with no audit row and no event; each assignment made or ended writes an audit row and the existing `ROLE_ASSIGNED` / `ROLE_REVOKED` event (no new event). Idempotency required. Errors: the command errors, `IDENTITY_REASON_REQUIRED`, `IDENTITY_ROLE_NOT_FOUND`, `IDENTITY_ROLE_SCOPE_NOT_ALLOWED`, `IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND`, `IDENTITY_ORGANIZATION_ADMIN_REQUIRED` | Add-role / remove-role pair (two routes, two matrix rows, and an intermediate state with no role); reuse `assignRole` for administrators (a power action of staff, wrong audience); a version column for optimistic concurrency (no migration for a table; the membership row is locked and the last write wins, which is the same as the remove and invitation routes) |
| D-2 | Several administrators | Migration `0040_identity-organization-multi-admin.sql` (owner `customer-identity`): `CREATE OR REPLACE FUNCTION identity.role_assignments_organization_guard()` with the membership rule of R8 unchanged and the single-administrator check removed; the trigger is untouched. `role_assignments_admin_last_guard` (0030) is **not changed**: an active `contractor_admin` assignment is never revoked unless another active one remains, under the per-organization advisory lock, yielding only to a CLOSED holder (so a pair of administrators demoting each other at once ends with exactly one demoted). The runner pre-checks (`ADMIN_EXISTS` at invitation and acceptance) are removed; the error definition stays in the catalogue, marked retired (a stable code is never removed), and is dropped from the two routes' published codes | Keep the trigger and hand the lifting off (the screen could then not promote anyone); drop the last-administrator guard too (the lead's rule: at least one active administrator always remains) |
| D-3 | The last administrator through every path | Path by path: **change** (runner pre-check, then the trigger); **remove** (`RemoveOrganizationMember` refused every administrator before; it now refuses only when no other active administrator remains, runner pre-check then the same trigger); **`RevokeRole`** by staff (the trigger, unchanged); **direct SQL** (the trigger); **`CloseAccount`** (unchanged: a closed holder's roles end by design, FD-14 statement 2, and platform staff then invite a new administrator). An administrator who is merely suspended still counts as one (the rule counts assignments, as 0030 does); a possible gap recorded in section 4 | Count only `ACTIVE` accounts (changes a rule the lead set; needs a decision) |
| D-4 | The permission | `organization-member.roles.change`, resource type `organization`, linked to `contractor_admin` and `platform_admin` (R17 (b) as `organization-member.remove`); the technician holds none. Census: 94 -> 95 keys, `contractor_admin` 17 -> 18 links, `platform_admin` 68 -> 69 | Reuse `organization-member.remove` (a remove right is not a roles right) or `role.assign` (staff, and a different resource type) |
| D-5 | Authorization is the server's | The route declares `access.organization` (the path organization, confirmed through the facade). An unknown organization and one the caller does not belong to both answer 403; another company's administrator naming this company's membership through their own company answers 404; the very next request reads current rows, so a promoted technician is allowed at once and a demoted administrator is refused at once (R2). The client hides the section from a technician and shows the forbidden state; the server refuses either way | Client-side checks |
| D-6 | The screen | New page `/team` (nav row "Team and roles", administrator only, `offersSection` from the same table as the menu): the member list from `listOrganizationMembers` (opaque eight-character reference, "(you)" from `getOrganizationMemberships`, role words from the shared label table, joined date), a "Change roles of member ..." button, an editor of two checkboxes (Administrator, Technician; a sole proprietor ticks both), **a review step** that names what is gained and lost and "applies on their next request", then the call. A separate page, not an edit of the FIX-CON-004 members screen, so the two lanes do not collide; both list from the same route | Edit `components/members.tsx` (merge conflicts with PR #279) |
| D-7 | Fail closed in the UI | A member holding a role outside the table (or none) gets no button and a sentence saying so: the call sets the complete set, so saving would end a role the person never saw. An empty selection offers no review. An unknown role key shows as "Other role", never raw. The row is "unknown" (not "you") until the caller's own memberships load, and the review copy then says it could not confirm | Show raw keys; send a partial change |
| D-8 | Idempotency and retries in the UI | The review step mounts one `useCommand`; its intent (key) is kept across retries of that review, and leaving the review unmounts it, so a changed selection is a new request and never reuses a key with another body | One command per row for all selections (would reuse a key with a different body: 409) |
| D-9 | Refusals | By stable code: last administrator (own copy), member already gone (list reloads, quiet), role unavailable; everything else by a generic sentence with the support reference. A refusal keeps the review open so its message stays beside the row; the list reloads only after a change or "already gone" | |
| D-10 | Reporting | Funnel names `team_viewed` and `member_roles_changed`: names only, no member, role, reference or id. The pinned list test is updated | |
| D-11 | Spec | Customer & Identity specification amendment of 2026-11-09 (section 7 `ChangeOrganizationMemberRoles`, section 6 invariants replacing "at most one active contractor_admin"), the manifest command, ADR-0012 OD-0012-2 note (the round 8 decision written down, delegated), the transcription test list, the domain README and the API README | |
| D-12 | Not in scope | Inviting (FIX-CON-004), removing (FIX-CON-004), roles beyond the two, names or contact details of members (register G-2), technician-record coupling (CON-004 G-1), a role history screen, bulk changes, an e-mail to the person changed | |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| Several administrators are allowed | `organization.integration.test.ts` "several administrators are allowed..." | the single-administrator check put back into 0040 | 3 tests failed; restored |
| The last administrator survives a change, a removal and a race | same file: AC-04, the CON-011 "promotes..." and "two administrators demoting each other at once" tests | runner pre-check and trigger **both** neutered | 5 tests failed; restored. Neutering the pre-check alone: 0 failed (the trigger catches the same outcome with the same code); dropping the trigger alone: 3 failed (the race test and the direct-SQL backstop are the ones that need it) |
| Dropped roles are revoked | "promotes a technician, demotes..." | the revoke loop removed | 2 failed; restored |
| Authorization is organization-scoped | `apps/api/src/organization.integration.test.ts` (technician, other company, unknown company, next request) | `access.organization` removed from the route | failed; restored |
| The administrator holds the key | same API test and the census suite | the 0040 link to `contractor_admin` removed | the API journey and the census suite failed; restored |
| Roles are looked up, never compared | `team.test.ts` "never compares a role key against a literal" | `k === 'contractor_admin'` added to `team.ts` | failed; restored |
| A role outside the table cannot be edited | `team.test.ts`, `team.test.tsx` | `isEditable` returned true | failed; restored |
| An empty set is never reviewable | `team.test.ts`, `team.test.tsx` | the non-empty test dropped | 2 failed; restored |
| An unknown role is never shown raw | `team.test.ts` and three component tests | `roleName` returned the key | 5 failed; restored |
| Toggling off removes a role | `team.test.ts` | `toggleRole` ignored `off` | failed; restored |
| The last-administrator refusal is mapped | `team.test.ts` | its branch returned `undefined` | failed; restored |
| The review names the consequence before sending | `team.test.tsx` | the button text changed (the step is the markup) | 2 failed; restored |
| Browser | `con-011-team-roles.spec.ts` against a mocked origin (the E2E API composition stubs Supply and cannot seed a membership; the precedent of con-001, -003, -004): signed-out redirect on the real API; list and "(you)"; promote with review, one key, the whole set in the body; sole proprietor ticks both; no empty review; self-demotion warning and the last-administrator refusal kept beside the row; one key across a retry; member already gone; technician forbidden with no request; axe on each view | | 8 passed; con-001 (nav list updated) 9 passed |

## 4. Gaps designed around (none is a founder value invented here)

- **G-1 (suspended administrators).** The last-administrator rule counts active assignments, as 0030 does, not accounts. A company whose only other administrator is suspended can demote its remaining active administrator and be left with only a suspended one. This is reachable on purpose, not only by accident: the role-change route does not check the target's account status, so an administrator can promote a SUSPENDED member to administrator through `/team` and then demote themselves, creating the stranded state deliberately. The reviewed recovery paths are four staff ones: a staff role change on this route, staff `assignRole`, a staff invitation, and reinstatement of the suspended account. Whether a suspended account counts is a rule the lead set at 0030; recorded as founder item OD-CON-011-01 in the register (recommendation recorded, decision pending), not changed here.
- **G-2 (who is who).** As FIX-CON-004 D-9: the server gives no names; a member is an opaque reference. Needs a decision on what person data an administrator may see.
- **G-3 (no reason field in the screen).** The route takes an optional audit reason; the screen sends none (a free-text field is a personal-data surface and OD-W3 has not decided its use).
- **G-4 (staff).** Platform staff hold the new key (R17 (b)) but the ops console has no screen for it, as for the other organization keys.
- **G-5 (`expected_role_keys` is optional, 2027-01-01).** Owner: Engineering. Blocks the launch checklist (`docs/execution/wave-11/paid-pilot-readiness-checklist.md`, Z-130). The field becomes required before the first Production release, by a compatible migration plan (API contract specification, section 31): optional on the server, then the Contractor page sends it, then required.

## 4b. Update 2027-01-01: a change names the roles it was based on

| # | Rule |
| --- | --- |
| MR-1 | `expected_role_keys` is the set of roles the change was based on. Same form as `role_keys`; the order does not matter |
| MR-2 | The member holds other roles: 409 `IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED`. No role, audit row or event is written |
| MR-3 | The member already holds exactly what is asked for: 200 and unchanged, whatever was expected |
| MR-4 | Compared under the lock on the membership row, after "no such member" and before the last-administrator rule |
| MR-5 | Not sent: nothing is compared (until G-5 is closed) |
| MR-6 | Sent and unreadable (empty, null, a repeated key): 400, the field is named |
| MR-7 | Whether a recent sign-in is needed follows from `role_keys` alone. The field can only make the server refuse more |
| MR-8 | The same key with the same body has its stored answer |
| MR-9 | The page sends the roles it showed. After MR-2 it closes the review and reads the members again; it sends nothing again by itself |

Staff changes of one role, raced on PostgreSQL: a grant holds a share of that lock, so the role change waits and compares with its result; an ending takes no such lock, and the roles afterwards are those of one change after the other. Under all of them an organization keeps an administrator in each of five pairs of staff and company steps. Release order: server, then page; the way back is page, then server, because a server without the field refuses it.

## 4a. Accepted notes (review)

- **N-1** Positive staff path: `organization.integration.test.ts` "platform staff change a member role (200) and the audit actor is the staff user".
- **N-2** `roles.ts:30` carries a pre-existing comment that has drifted from the code; not this lane's to fix.
- **N-3** Overlap with FIX-CON-004 (PR #279): trivial textual conflicts only (`reporting.ts`, `reporting.test.ts`); the member helpers (`roleWords`, `memberRef`, `identityOf`, `reloadsAfter`) are duplicated in `lib/team.ts` and are a consolidation candidate after both merge. No semantic conflict.

## 5. Evidence and completion

Run in this worktree on the final tree (PostgreSQL 16 and a local Redis; databases and ports private to this worktree; PostgreSQL 18 was not run locally, CI on the exact head is the gate): `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm run lint:root`, `pnpm run secrets:scan`, `pnpm contracts:validate` (after `pnpm contracts:generate`), `pnpm test` (70 tasks), `pnpm test:contract`, `pnpm test:architecture` (31 tasks), `pnpm run workspace:test` (1327 tests, 0 failed), `pnpm build` then `pnpm run bundles:check`; the full `apps/api` integration suite (58 files, 482 tests, 0 failed; the three Redis suites need `REDIS_URL` and passed with it), the Customer & Identity integration suite (23 files, 276 tests, which includes the census suite: 95 keys, `contractor_admin` 18, `platform_admin` 69), the Marketplace Supply integration suite (14 files, 122 tests) and the platform database suite (6 files, 54 tests, which includes the migration gate); `playwright test con-00 con-011` (42 passed).

Counts after this lane: operations 135 (was 134), bootstrap `routes` 135, published routes with access 132, Identity route table 30 permissions. The Supply matrix (39 routes, 28 public, 54 allow, 290 deny) and `SUPPLY_PERMISSIONS` (26) are untouched: the new route is an Identity route and its matrix is in `organization.integration.test.ts` and `authorization-matrix.integration.test.ts`.

Completion: pending independent review and merge; DONE only by reconciliation after merge.

## Reviews (completion)

Independent HIGH review (the lane drops a database guard and adds privilege-management surface): **ACCEPTED WITH NOTES** — no blocker. The reviewer verified migration 0040 word-for-word faithful to 0030 minus only the single-admin check, proved the last-administrator rule at every layer (the command pre-check, removal, the staff route, and direct SQL — including a hand-run two-session race refused at the advisory-locked trigger, and the committed race test passing five of five reruns), confirmed the ADMIN_EXISTS retirement leaves no residual single-admin refusal, and ruled the suspended-administrator gap SAFE TO SHIP with four staff recovery paths — now stated plainly in section 4 G-1 (including the deliberate promote-suspended-then-self-demote path) and registered as the founder question OD-CON-011-01 (section 6c of the wave-3 register; recommendation: stay assignment-based for the pilot). Four minors and the positive staff-change test fixed at `1efb613a`; lead read passed. Security review: **clean** — every escalation path refused (the role vocabulary unreachable from platform, staff and household roles; cross-organization bindings double-checked under row lock), every grant and revoke audited with the acting administrator, the merge commit verified empty. Accepted notes in section 4a. Coverage: pre-flight + CI gate (owner decision 2026-11-08).

# FIX-MGMT-012 - Plan and Implementation Record (Access and role administration)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-012.md` (Wave 8, sequence 21 of 30, P1; owner platform; client Management; dependencies FIX-MGMT-001 and FIX-ID-009, both DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management).
**Review tier:** HIGH (staff authority and protected data: role changes, account closure and the contact reveal), with `/security-review` of the same diff.
**Decision rule:** every decision is the recommended option (the owner's standing rule, restated on 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); OD-W8-03 B (`platform_admin`; `ops_agent` holds no role-change or closure key and is not admitted to this shell); OD-W8-04 B (a staff role change needs a second person, enforced by the server; closure is one person with a reason and a fresh sign-in); OD-W8-06 A (staff see identifiers, status and roles; an address only through the logged reveal); OD-W8-24 A (power actions); OD-W8-26 A (closed report names, axe, Chromium only).
**Server and contract:** one additive read, `listRoles` (`GET /api/v1/manage/roles`), for AC-3 (D-2). No permission, table, event, migration or configuration key changes.

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | Reads: `listUsers` (status, role, keyset pages of 50), `getUser`, `findUsersByEmail` (POST, exact, `user.find-by-email`), `revealUserContactDetails` (POST, power action, reason), `listRoleAssignments` (`include_revoked`), `listRoleChangeRequests` (status); none idempotent; each writes one audit row | `contracts/api/openapi.yaml`; `staff-reads.ts` | D-2: no key on a read |
| F2 | `assignRole` and `revokeRole` refuse a staff role with `IDENTITY_SECOND_PERSON_REQUIRED`; a staff role is changed by `proposeRoleChange` then `approveRoleChange` by another person; the proposer and the subject of an assignment may not approve; the subject may not decline what they did not propose; the last decider cannot be revoked | the routes' descriptions; `identity-errors.ts` | D-3, D-5 |
| F3 | `suspendUser`, `reinstateUser`, `closeUserAccount` take `{expected_version, reason}`; suspend from ACTIVE, reinstate from SUSPENDED, close from every state but CLOSED; closure ends roles and memberships and promotes household owners (R20) | `PrivilegedAccountRequest`; `state-machines/account.ts` | D-4 |
| F4 | The reason is not blank, at most 500 characters, no control character | `IDENTITY_REASON_REQUIRED` | D-3 to D-6: a one-line field held to the same bounds |
| F5 | Assign, revoke, propose, approve, suspend, reinstate, close and the reveal are power actions; a decline is not | `apps/api/src/staff-routes.test.ts`; the routes | D-3 |
| F6 | No route listed the role catalog; roles are data (`identity.roles`: key, kind, scope type), and `roleCatalogRepository.listRoles` existed | `role-catalog-repository.ts` | D-2: the new read |
| F7 | Every key is held by `platform_admin`; `ops_agent` holds `user.read` and the reveal but no role-change or closure key and not the shell's entry key | migration 0102 | D-1: the gate is `user.read`; each command its own key |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Where | `/manage/access` (find by exact email, list by status and role, page by page; the staff role changes waiting for a second person, with approve and decline) and `/manage/access/{userId}` (status, roles held, pending proposals, role history, the commands, the reveal). Gate and navigation entry: `user.read`. Each command shown only to the holder of its key, only while actions are allowed, switched off while stale or reading | One screen for everything |
| D-2 | Calls; the role catalog | `src/lib/users/users-api.ts` over the shared command layer: reads with no key, every command one key per submission (the same key on a step-up resend). AC-3 ("only roles the server lists") needs the catalog, which no route served: **`listRoles`** added (Customer & Identity, `role-assignment.read`, audited `identity.role.list` naming the count; key, kind and scope type only). Additive, no migration, an existing key held by `platform_admin` only | Hard-coding role keys (ADR-0012 R10 forbids it); deriving the list from assignments seen (incomplete) |
| D-3 | Roles offered | `offerableRoles`: catalog roles only; platform scope, or market scope when markets can be named (none is seeded yet); never an organization role (given with a membership, R8); a staff role only at platform scope; never a platform role already held; only on a path whose key is held. A staff role's kind sends it through a proposal (`role-change.propose`), any other kind directly (`role.assign`, `role.revoke`). The kind is the server's data, never a role name | Offering every role and letting the server refuse |
| D-4 | Account state | Steps by the account machine (`accountStepsFor`) and by key; each states what changes at the version read; a version conflict reads again. Closure (as `runCloseAccount` does): final; nothing erased, but a deletion request (origin CLOSURE) opens; organization roles and memberships and household memberships end, a household passes to another member or is left with none; platform and market assignments stay on record, give no access, and can still be taken away from the closed account's page (nothing can be given to it) | |
| D-5 | Two-person changes | The proposal says nothing changes until another administrator approves. On the list, `decisionsFor` hides approve from the proposer and from the subject of an assignment, and decline from a subject who did not propose; the server decides again and its refusal is shown | Showing both decisions to everyone |
| D-6 | Reveal | A power action with a reason; the addresses are shown once in the answer and kept nowhere (not in the draft store, the read, a report or a log) | |
| D-7 | Refusals | `src/lib/users/refusals.ts`: all sixteen identity codes the fifteen routes declare (held to the contract by a test); only closed `details` read (field names; the account status of a transition or restriction refusal); a moved account, request or catalog reads again | |
| D-8 | Analytics (OD-W8-26 A) | `access_opened`, `account_opened`; `access_changed` with the closed action names `assign_role`, `revoke_role`, `propose_role_assignment`, `propose_role_revocation`, `approve_role_change`, `decline_role_change`, `suspend_user`, `reinstate_user`, `close_user_account`, `reveal_contact_details`; `access_action` on failure; never an id, address or reason | |
| D-9 | Tests | Unit: rules (steps, reason, paths, roles offered, decisions), calls (paths, queries, bodies, keys, the step-up resend), refusals (codes tied to the contract, closed details). Server: the route table, the reads list, the authorization probe and an integration test of `listRoles` (catalog, one audit row). Browser: `e2e/access-stub.ts` with the domain's rules; `e2e/specs/access.spec.ts` (8 tests) | |

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 Every identity administration operation from the screen against the stub | browser: list, filter, page, find; give and take a role; propose and approve a staff role by two people; suspend, reinstate (stale version reads again), close; reveal. `users-api.test.ts` "sends each command with its body and a key of its own" (all fifteen operations) |
| AC-2 Each is a power action and the screen offers the recent sign-in | browser "each power action without a recent sign-in opens the sign-in in place, keeps the reason, and sends the same request after"; `users-api.test.ts` "a command refused for a fresh sign-in is sent again with the same key and body"; every statement carries the power text |
| AC-3 Only roles the server lists are offered | `rules.test.ts` "offers only catalog roles ...", "offers nothing the catalog does not list"; browser "gives and takes a role directly, offering only the roles the server lists"; server `identity-staff-reads.integration.test.ts` "FIX-MGMT-012 D-2" |
| Least privilege, no shared identity | browser gates test (reader sees no command; no `user.read`, no read sent); the two-person browser test (the proposer is not offered approval; another person applies it) |

## 4. Open decisions and gaps

- **G-MGMT-012-1** (lead): the waiting role changes are the first page of `listRoleChangeRequests` (50), on both pages, and an account's role history is the first page of `listRoleAssignments`. A further page is not read; each screen says so when the server reports more. Day-1 staff numbers do not reach it. Closing it: a "show more" as the account list has.
- Deviation from the requirement's "Data Changes: None (client only)": the additive `listRoles` read (D-2), the minimum for AC-3. Recorded here; no permission or migration.
- Carried: rule R-1; G-MGMT-001-3 (one browser). The two-person rule, the subject rules and the last-decider rule are proven server-side by FIX-ID-009 (`identity-staff-reads.integration.test.ts`); the browser's second person is the stub's actor, switched with a fresh sign-in.

## 5. Implementation record

Server: `domains/customer-identity/src/application/queries/staff-reads.ts` (`listRoles`), `contracts/application.ts` (the query), `apps/api/src/routes/identity.ts` (the route), the contract and its generated artefacts, the route pins, the route and authorization tests.

Client: `src/lib/users/rules.ts`, `users-api.ts`, `refusals.ts`; `src/components/users/forms.tsx` (the ten confirmed commands), `access-screen.tsx`, `user-screen.tsx`; the two pages; `src/lib/access.ts` (`USER_READ_PERMISSION`, the navigation entry), `require-permission.tsx` (`UsersOnly`), the home link; `forwarded-operations.ts` (fifteen operations); the source scan.

Local evidence: `apps/management` typecheck and lint clean, unit 321/321, `next build`, browser 71/71 (`access.spec.ts` 8/8); `apps/api` route, staff-route and contract tests 836/836; contract validate and generate current; architecture 36/36. The integration tests run in CI.

**Break by hand (each run, then reverted):**

| Rule broken | How | Failing test |
| --- | --- | --- |
| AC-3 catalog and scope | an organization role offered | `rules.test.ts` three tests |
| OD-W8-04 B path | a staff role sent directly | `rules.test.ts` "a staff role takes the two-person path ..." and "offers a role only on a path ..." |
| The proposer may not approve | the proposer check removed | `rules.test.ts` "the proposer may withdraw but not approve" |
| Same key on the step-up resend | a new key scope per submission | `users-api.test.ts` "a command refused for a fresh sign-in ..." |

## 6. Review

`/security-review` (separate reader, read only): no finding; checked the route's permission and audit, the backend-for-frontend's matcher against every new template, path encoding, rendering, and that no address reaches a URL, a report, a log or browser storage.

Independent HIGH review (separate reviewer, read only): CHANGES REQUIRED on one major. Findings and what was done:

| # | Severity | Finding | Done |
| --- | --- | --- | --- |
| M1 | major | The closure statement said every role ends and that the server refuses a household with no successor; closure ends organization roles only, leaves such a household empty, and opens a deletion request. The stub revoked every role, so the browser test agreed with the false text | Fixed: the statement follows `runCloseAccount`; the stub ends organization roles only; the browser test asserts the wording and that a platform role stays and can still be taken away; revocation is offered on a closed account, giving is not |
| m1 | minor | The reveal, a POST read, was renewed and resent once on a stale sign-in | Fixed: `readWith` takes the renewal rule; the reveal uses the command's (`isExpiredForCommand`); unit test; the browser step-up test now covers the reveal too |
| m2 | minor | The looked-up address stayed in the draft store | Fixed: component state only, cleared after the lookup |
| m3 | minor | The reason check missed C1 controls the server's `\p{Cc}` refuses | Fixed: the same pattern; unit case U+0085 |
| m4 | minor | First pages only, while the history's caption claimed completeness | Fixed: each screen says when the server reports more; G-MGMT-012-1 widened; caption softened |
| m5 | minor | "No role can be given" gave a reason that can be untrue | Fixed: neutral wording |
| m6 | minor | The stub accepted a repeated assignment, a closed subject, and answered an unknown revocation with the wrong code | Fixed: refuses as the server does |
| m7 | minor | `listRoles` declared `IDENTITY_USER_NOT_FOUND`, `IDENTITY_REQUEST_INVALID`, 400 and 404, which it cannot answer; kind and scope type were free strings | Fixed: its own error list (`IDENTITY_STATE_INVALID`); the contract's enums |
| m8 | minor | Manifest and domain specification not updated | Fixed: `manifest.yaml` and a dated amendment to `docs/04-domains/01-customer-identity.md` |
| m9 | minor | A malformed path escape crashed the account page | Fixed: decoded safely and checked as an identifier; otherwise nothing is read |

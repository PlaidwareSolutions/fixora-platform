# FIX-CON-004 - Implementation Plan (Invite and remove a technician)

**Requirement:** `docs/requirements/wave-3/FIX-CON-004.md` (Wave 3, sequence 14, P0; owner `platform`). Review tier HIGH (raised: it handles a one-time bearer link).
**Branch:** `req/FIX-CON-004-invite-remove`, worktree `/Users/nawaz/projects/fixora-con4`, from `origin/main` at `3d6eb52d`.
**Decision rule:** the owner auto-adopts recommended options on mechanics. Each D below is lead-adopted. No founder, legal or commercial value is set or invented.
**Binding decisions:** OD-W3-14 option A (the inviter copies a one-time link and sends it; no vendor, no email, no spend); OD-W3-08 (a link lives 7 days; the value is the server's `ORGANIZATION_INVITATION_LIFETIME_MS`, live in both environments, and the client shows the server's `expires_at`, never a constant).
**Binding sources:** ADR-0012 (R8 to R10), ADR-0011 (port graph: Supply reaches Identity only through `GetOrganizationMemberships`), FIX-ID-007 record (invitation machinery, `once` field, membership guards), FIX-SUP-002 plan (D8, H-10), FIX-CON-001 to -003 plans, Client Experience Standard.

## 1. Check before building (server surface found; nothing built on the server)

| Need | Found on `main` | Notes |
| --- | --- | --- |
| Technician slot | `inviteTechnician` `POST /contractors/{id}/technicians`, permission `technician.invite` (`contractor_admin`, `platform_admin`), no request body, answers `TechnicianResponse` (`INVITED`, no person attached) | The slot carries no link to a person or an invitation (SUP-002 D8) |
| One-time link | `inviteToOrganization` `POST /organizations/{id}/invitations`, body `{ role_keys }`, permission `organization-invitation.create`. `OrganizationInvitationResponse.acceptance_link` is present only in the first answer (`once`), never stored; a replay with the same key omits it. The path is `/organization-invitations/accept#token=<43 chars>`; the client places it on an origin (H-5). `expires_at` is returned | The lifetime is the server's (OD-W3-08) |
| Cancel a pending link | `revokeOrganizationInvitation` (`organization-invitation.revoke`) | No list route for pending invitations exists: an invitation id is known only from the create answer |
| Removal | `removeOrganizationMember` `POST /organizations/{id}/members/{membershipId}/remove` (`organization-member.remove`, `contractor_admin`): ends the membership **and revokes the member's roles in the organization in one transaction; access ends on the next request** (R2, no cache). The last administrator is never removed (`IDENTITY_ORGANIZATION_ADMIN_REQUIRED`); a foreign, ended or unknown membership answers one 404. Audited, idempotency required | This is the decided meaning of OD-ID-003-02's deferred "member removal", and it is exactly acceptance criterion 2 |
| Member list | `listOrganizationMembers` (`organization-member.list`): `organization_membership_id`, `user_id`, `started_at`, `role_keys` (opaque). No names, no email | The caller's own `user_id` is in `getOrganizationMemberships` |
| Technician record on removal | `deactivateTechnician` (`technician.deactivate`, terminal `INACTIVE`, needs `expected_version` and a reason code) exists but nothing connects it to the membership: `TechnicianResponse` never carries the person (`user_id` stays on the server) | See G-1 and G-2 |

**Conclusion.** The server surface is complete for this requirement. No route, permission, migration, matrix row or count changes. The counts of the lead's brief (134 operations, bootstrap 134, matrix 39 routes) are untouched by this lane.

## 2. Decisions

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Invite is two calls, in order | Call 1 `inviteTechnician` (the slot, status `INVITED`: acceptance criterion 1). Call 2 `inviteToOrganization` with `role_keys` from a closed table. Each call has its own intent (idempotency key), kept across retries of that step only. If call 1 succeeded and call 2 failed, the person retries call 2 and the slot is not created again | One call; a new server route that does both (rejected: a second route and matrix rows for what two decided routes do) |
| D-2 | The role key sent | A single constant in `lib/invitation.ts`, `INVITE_ROLE_KEYS = ['technician']`, in the same R10 display-table style as `org-context.ts`: sent, never compared | Compare roles in screens (R10 breach) |
| D-3 | The one-time link, in memory only | The link is read from the create answer inside the `send` callback and **removed from the result before it reaches `useCommand`**, so the hook's `outcome` state never holds it. It lives in the screen's reducer state (`inviteReducer`). "Done" clears it; leaving the page, a reload or sign-out loses it. No `localStorage`, `sessionStorage`, cookie, URL, funnel, error report, `console` call or log field ever receives it (source scan and unit tests, section 3) | Hold the link in the command hook (rejected: it would outlive the panel) |
| D-4 | Absolute link | `window.location.origin` + the server's `acceptance_link`, accepted only when the path is exactly `/organization-invitations/accept#token=` + 43 base64url characters; anything else is "no link" (never an off-origin or odd URL) | Trust the string |
| D-5 | A replay loses the link | If call 2 succeeds with `replayed: true` or no `acceptance_link` (a retry after an unknown outcome), the screen says the link cannot be shown again and offers "Cancel it and create a new link": `revokeOrganizationInvitation` for the id the answer gave, then call 2 again with a new intent. A revoke failure shows the state with a retry | Re-display (impossible: not stored) |
| D-6 | Copy | A read-only field with the link and a "Copy link" button using `navigator.clipboard.writeText` in try/catch; on refusal the copy says to select the field. The expiry is the server's `expires_at`, shown as a date | |
| D-7 | Removal = end the membership | The "Company members" screen lists `listOrganizationMembers`; each row has "Remove" with an explicit confirm step that names the consequence (access ends on their next request). `removeOrganizationMember` with a fresh intent per row. Refusals by code: the last administrator (own copy), already gone (list reloads, quiet), anything else by the shared state view. While the caller's own memberships load or fail the row cannot be told from the caller's, and the confirm says "We could not confirm whether this is you" (review m-1). The caller's own row is marked "You" (from `getOrganizationMemberships.user_id`) and its confirm copy warns that it ends their own access | Hide the button by role literal (R10) |
| D-8 | The Supply technician record is not changed by removal | Removal ends Identity membership and roles only. Whether it should also deactivate the Supply technician is not decided: **register G-1**, fail closed (no screen text claims the technician record changed) | Call `deactivateTechnician` too (invents a terminal-state coupling and a reason code) |
| D-9 | Which member is which technician | Not derivable: the roster has no person and the member list has no technician. The members screen shows an opaque reference (first eight of the user id), the role keys as codes through a label table with an "Other role" fallback, and the joined date. Nothing is invented; **register G-2** | Expose `user_id` on `TechnicianResponse` (rejected: the contract says it never leaves the server) |
| D-10 | Slot tied to the invitation (SUP-002 H-10) | **Not built here** and recorded: tying the claim to an accepted invitation needs Supply to read an Identity invitation, a port ADR-0011 does not declare, so it is an ADR-level change. The SUP-002 D8 risk stands (reviewed there). **Register G-3** | A new Supply to Identity port (material architecture change; needs an ADR) |
| D-11 | Where the invitee accepts | No acceptance screen exists in any app (technician app has context only). The link is placed on the contractor app's own origin per H-5. The link panel and the intro line say so: the page where a technician accepts the invitation is not available yet, so do not send the link to anyone yet (review M-1). **Register G-4** (which app hosts `/organization-invitations/accept`, and the sign-up/sign-in hand-through) | Build an acceptance screen here (token-handling screen, HIGH tier, outside "invite/remove") |
| D-12 | Screens and gate | `/technicians/invite` and `/technicians/members` inside `Protected`, gated by `offersSection(role, '/technicians')` (the same NAV row as the roster, so the menu and the screens cannot disagree; no new nav row, no merge surface with FIX-CON-007's `/service-zones` row). Links from the roster page. A non-administrator sees the forbidden state and no request is made; the server refuses anyway | A new nav row |
| D-13 | Reporting | Funnel names `technician_invited`, `members_viewed` and `member_removed` (names only; no id, role, link or reference). The pinned list test is updated. Failures report through the existing `load_failed` only | |
| D-14 | Refetch and conflict | After a removal the member list reloads; after an invite the roster is not shown on the same page, so no stale list exists | |
| D-15 | Not in scope | Revoke from a list (no list route), resending, household invitations, the acceptance screen, any e-mail or SMS, technician deactivation | |

## 3. Tests (each key rule broken by hand once, the named test must fail)

| Rule | Test | Broken by hand | Result |
| --- | --- | --- | --- |
| The link leaves the answer before a hook keeps it | `invitation.test.ts` "removes the link from the answer a hook keeps" | `splitInvitation` returned the answer unchanged | failed; restored |
| A replay shows no link | `invitation.test.ts` "shows no link for a replay" | the replay check removed | failed; restored |
| The link is gone after Done, another invitation and any failure | `invitation.test.ts` "loses the link on done..." | `dismissed` kept the state | 2 tests failed; restored |
| The slot is created once when only call 2 failed | `invitation.test.ts` "remembers the slot..." | `started` reset `slotCreated` | failed; restored |
| Only the issued path becomes a link | `invitation.test.ts` "builds the absolute link only from the exact path" | the 43-character fragment pattern loosened | failed; restored |
| An unknown role is never shown raw | `members.test.tsx` | `roleWords` returned the key | 2 tests failed; restored |
| The link never reaches a report, the console or storage | `invitation.test.ts` (reporter drops a link-bearing report), `invitation-scan.test.ts` (one reader of `acceptance_link`, split before the hook, no console, no navigation), `source-scan.test.ts` (storage) and the browser spec (storage, console, address bar, page content, reload) | not broken by hand: the wiring of `splitInvitation` into the screen has a source-scan test and the browser proof, no mutation run | |
| Browser | `con-004-invite-remove.spec.ts`: signed-out redirect (real API); link shown once, copy, Done, reload shows nothing, axe; failed call 2 keeps the slot (same key on retry); replay then cancel-and-recreate; remove after confirm; last administrator refused; technician role forbidden with no request. The first run found one defect (a refusal reloaded the list, losing the row's message), fixed | | 7 passed; con-001 to -004: 31 passed |

## 4. Founder and lead gaps designed around (register: `docs/execution/wave-3/founder-decisions-needed.md` section 6d, OD-CON-004-01 and -02 and the hand-offs)

- **G-1** Does removing a member also deactivate their Supply technician record (terminal `INACTIVE`), and with which reason code?
- **G-2** How does an administrator tell which member is which technician (a display name, a join of technician to member)? Needs a decision on what person data the administrator may see.
- **G-3** Tying a technician slot to its invitation (H-10) needs a Supply to Identity read port: ADR.
- **G-5** (review m-2) If the invitation call fails and the administrator leaves, the `INVITED` slot is orphaned and the next attempt creates a second one. It resolves with the pending-invitation list route that the no-list hand-off already names (register section 6d).
- **G-4** Which app hosts the acceptance screen, and how a not-yet-registered invitee reaches it. **Closed by section 6** (the screen already exists in the technician app; the registration hand-through is added there).

## 4a. Accepted notes (review)

- **N-1** The source scan (`invitation-scan.test.ts`) is lexical: it proves the single reader of `acceptance_link` and the absence of console and navigation calls by text, not by flow analysis. The unit and browser proofs carry the behaviour.
- **N-2** No explicit handling follows a person removing their own membership: their next request is refused by the server and the screens show its refusal state.
- **N-3** A failed-validation outcome of the invite or removal calls is not reported to the funnel; failures reach the person through the state view only.

## 5. Evidence and completion

No API, contract, permission, matrix or count change, so the full `apps/api` integration suite was not run (nothing it covers was touched). Run in this worktree on the final tree: `pnpm -F @fixora/contractor-web test` (18 files, 111 tests, 0 skipped), `lint` and `typecheck` of the contractor app and `@fixora/e2e-tests`, `pnpm format:check`, `pnpm run secrets:scan`, `pnpm run lint:root`, `pnpm run workspace:test` (1327 tests, 1326 passed, 1 skipped), `pnpm test:architecture` (31 tasks), `pnpm build` then `pnpm run bundles:check`, and `playwright test con-00` (31 passed, ports and database private to this worktree).

Completion: pending independent review and merge; DONE only by reconciliation after merge.

## Reviews (completion)

Independent HIGH review (the one-time link is a credential-equivalent): first verdict **CHANGES REQUIRED** — the one major was honesty, not code: the copy told the administrator to send a link whose acceptance page exists in no application yet. Fixed at `a34e2998`/`7e4c3d67`: the panel and the intro now say plainly that the acceptance page is not available yet and the link must not be sent to anyone yet, with the sentence in D-11; the own-row warning no longer vanishes while the caller's memberships load (`identityOf`: self / other / unknown, with the honest unknown-state confirm copy); the orphan-slot case is a recorded hand-off; the plan drift is corrected; the reload decision is a pure, unit-tested function and the last-administrator browser proof asserts the list is unchanged. Lead read of the diff passed. Security review: **clean** — the link's containment verified end to end (stripped before any shared plumbing sees it, pattern-anchored before display, never an anchor, clipboard-API-only, irrecoverable on dismissal; the redacting reporter would refuse it by pattern regardless), removal id-bound from row to confirm, no personal data anywhere. Accepted notes in section 4a. The acceptance screen's sequencing (before any real invitation) stands as the lead item with the VS-003 planning. Coverage: pre-flight + CI gate (owner decision 2026-11-08).

## 6. G-4 follow-up: the acceptance screen and the sign-up hand-through

**Branch:** `req/FIX-CON-004-invitation-acceptance` (worktree `fixora-con4g`, from `origin/main` at `a71f42a7`). Review tier HIGH (token-handling screen). No founder, legal or commercial value is set. No route, migration, matrix row, registry version or count changes.

### 6.1 Check before building: the lead's premise was stale

D-11 says no acceptance screen exists in any app. That was true when this plan was written and is **not true on `main`**: the "Invitation acceptance" lane (PR #295, record `docs/implementation/INVITATION-ACCEPTANCE-record.md`, already HIGH + security reviewed) built the screen in `apps/technician` at `/organization-invitations/accept`, a bounce page in `apps/contractor` for links on the contractor origin (H-5), and the contractor link builder already prefers the technician origin (`PUBLIC_TECHNICIAN_APP_ORIGIN`). So **the technician app hosts the screen, not the contractor app**. Building a second screen in the contractor app would duplicate a reviewed token-handling surface; it is not done. What the lead's G-4 still lacked is the remaining gaps below.

### 6.2 What the existing screen already does (verified in code and its 13 browser tests)

Token handling: read once from the URL fragment (`#token=` plus exactly 43 base64url characters; a query-string secret is ignored), removed from the address bar with `history.replaceState(null, ...)` in a task after mount (so the framework's patched call also clears its own canonical URL), held only in a component ref, sent only in the POST body, never in storage, history state, cookies, title, console, reports or request URLs (source scan plus browser proof). A reload or sign-out drops it. Sign-in happens on the same page (email code never navigates), so the secret survives sign-in without storage (ADR-0013: the session credential stays in the session client's memory; this screen adds no transport of its own). One deliberate click, one intent (idempotency key) per secret.

### 6.3 Decisions

| ID | Topic | Adopted |
| --- | --- | --- |
| G4-1 | (a) Signed-in technician-to-be | Unchanged: "Accept invitation" (one click, shows the signed-in address), the server decides, success says "You have joined" and links to `/home` |
| G4-2 | (b) Wrong account signed in | The page names the signed-in address and says "Not you? Sign out first"; signing out discards the invitation link on purpose (the next person on the tab opens their own), so the person opens the link again. The invitation is **not** bound to an email (ID-007: a bearer token), so the screen cannot know an account is wrong; the one-click confirm with the address shown is the control. Binding an invitation to an invitee email would be a protocol change (ADR-level) and is not made here. Recorded, not built |
| G4-3 | (c) Not-yet-registered invitee | **Built.** The person signs in on the page with the email code (Stytch email-first, as FIX-HO-021's pattern: the code sign-in already creates the provider identity). If the acceptance answers `API_ACTOR_NOT_REGISTERED`, the same click calls `registerUser` (idempotent, no body, its own intent kept across retries) and then repeats the acceptance with the **same** secret and the **same** idempotency key. The server decides both; a refused registration is shown by its state, the secret and the button are kept, and acceptance is not called a second time. This replaces D6's dead-end "account creation is not open". Terms and consents for a technician-registered account are **not** collected on this page (no founder text decides them): recorded hand-off H-E. **Orphan-account side effect:** an invitee who registers here and never accepts holds a plain homeowner-role account with no household, no membership, no technician role and no terms record (the homeowner path collects terms after registration). Harmless today; counsel and product confirm with H-E. The key reuse is pinned by an API integration test (`organization.integration.test.ts`, "FIX-CON-004 G-4": 403 `API_ACTOR_NOT_REGISTERED`, no idempotency record, register, same key succeeds, verification flips to ACTIVE, membership binds `technician`; the harness now wires the account verifier as production does) |
| G4-4 | (d) Expired, replayed, invalid token | Unchanged: the single `IDENTITY_INVITATION_NOT_VALID` state with no reason (no oracle); a malformed fragment is refused locally with no call; an `ALREADY_MEMBER` answer is its own calm state |
| G4-5 | Screen states | `loading`, `no_link`, `malformed_link`, `sign_in`, `ready`/`accepting` (with in-place re-sign-in on an expired session and the retry state), `joined`, `already_member`, `not_valid`. The `invitation_no_account` state is removed (G4-3) |
| G4-6 | Contractor invite copy | "The page where a technician accepts the invitation is not available yet" was false after #295. Replaced by "Technician sign-in is not open in the live environments yet, so do not send this link to anyone yet" (still cautious: sign-in stays off on Staging until the owner's sealing). The restriction lifts when that is switched on, a copy change only |
| G4-7 | Server work | None. `acceptOrganizationInvitation` and `registerUser` exist; the technician source scan now allows exactly `registerUser` besides the accept and the three reads. No count changes |

### 6.4 Hand-offs

- **H-D (unchanged, FIX-VS-003 Part 2):** the real acceptance path against the real API in the browser. The harness has no fixture that seeds a contractor with an administrator principal and an issued link, so this lane mocks the acceptance POST (the suite's convention for this screen) and sends the registration POST to the real API. Part 2 builds the seeded real-API run.
- **H-E:** terms and consent capture for a person registered through an invitation (the homeowner path puts terms after registration); needs a founder text.
- **H-G:** the invitation is a bearer token with no email binding, so the screen cannot tell a wrong account from a right one (G4-2). Binding to an invitee email would be an ADR-level protocol change.
- **H-B addition (Staging technician sign-in flip checklist):** when technician sign-in is switched on, flip the hardcoded "Technician sign-in is not open in the live environments yet, so do not send this link to anyone yet" copy in `apps/contractor/src/components/invite-technician.tsx` (the link panel, near line 62, and the intro, near line 270).
- **H-F:** a redirect-style provider sign-in (leaves the page) would lose the secret; the page already says to open the link again. Unchanged.

### 6.5 Tests

Unit (technician-web, 66 passed + 1 todo): `needsRegistration` (true only for the not-registered state); the source scan lists `registerUser` as the one added operation. Contractor-web: 212 passed (copy change; no test pinned it). Browser (`tech-000`, 15 passed, three new): unregistered invitee registers once against the real API and accepts with one idempotency key and the secret only in the bodies; a refused registration (`registration-denied` profile) keeps the invitation and calls acceptance once; the signed-in-wrong-account guidance. The secret-nowhere assertions run on the new path too.

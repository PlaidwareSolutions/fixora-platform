# FIX-SEC-004 plan - Staff sign-in hardening

**Requirement:** `docs/requirements/wave-2/FIX-SEC-004.md` (P0, review tier HIGH).
**Branch:** `req/FIX-SEC-004-staff-signin-hardening`, draft PR #242.
**Delivered in this pull request:** Part 1 (server enforcement) and Part 3 (enrolment and challenge
screens), with tests. Part 2 is an owner action (section 5). Part 4 is assessed and planned
(section 6) and is **not built** here: the lead reviews Parts 1 and 3 first.

**Rule R-1 stands.** Nothing in this pull request lifts it. `operations-web` must not go live, no
staff member may use real data in it, and the provider configuration on `operations-web`
(FIX-OPSW-001 H-3) must not be applied until Parts 1 to 4 are merged, the Part 2 setting is on in
the environment and the live proof of AC-14 is recorded.

## 0. Sources read

- The requirement; founder rounds 6 and 7 and OD-OPSW-001-01 to -06
  (`docs/execution/wave-2/founder-decisions-needed.md` section 1 and section 3).
- ADR-0013 and ADR-0014 with their amendments of 2026-11-07; OD-HO-001-04 items 4 to 7.
- `docs/implementation/FIX-OPSW-001-plan.md` (M5, M6, M8, H-3, H-5a to H-5c, H-7, H-10, M-1, R-1)
  and `docs/implementation/FIX-OPSW-005-plan.md` (M-5, M-6, H-5a to H-5c, H-10).
- Code: `platform/auth` (verdict, principal, `recent.ts`, errors, testing provider),
  `platform/auth-stytch` (server adapter), `apps/api/src/http` (router access declarations,
  pipeline lines 534 to 544, `route-errors.ts`, telemetry), every route module under
  `apps/api/src/routes`, the identity seeds (migrations 0006, 0016, 0018, 0019, 0020, 0024, 0027),
  `packages/auth-client` (port, session controller, Stytch and fixture adapters),
  `packages/api-client/src/failure.ts`, `apps/operations` (gate, access, refusals, sign-in
  composition, e2e stubs), the vendor SDK typings and sources (`@stytch/vanilla-js` 6.3.0).
- Architecture Constitution sections 3, 14, 16, 27, 28 and 31; Initial Deployment Specification
  sections 5.3, 23, 24, 25 and 59 (for Part 4).

## 1. The requirement checked against the code: mismatches

| # | Requirement says | Code says | Resolution |
| --- | --- | --- | --- |
| M1 | "Each part is its own pull request" (Fixed order section) | The lead's brief: Parts 1 and 3 in this pull request | **Resolved 2026-11-07** by requirement amendment A-2 (lead decision): Parts 1 and 3 may share one pull request when Part 1's commits come first, as here. |
| M2 | Part 1 step 3: "the other `/manage` routes (for example in `apps/api/src/routes/home.ts`)" | There are **35 `/manage` routes** in four modules (identity 6, home 8, trust-risk 12, diagnosis 9) and no staff-only permission outside `/manage` | Every one declares both rules (section 3). |
| M3 | "a route that a staff-kind permission protects" | Eleven permissions are held by `platform_admin` **and** by a household role or `homeowner`. Their routes are homeowner routes | They cannot declare the staff rules without locking every homeowner out (AC-06). **Finding F-1 / HIGH review M-C** (section 8): the true scope and the interim hardening are recorded there. |
| M4 | "`GET /me` declares no `requiredFactors`, and must not" | True | Kept. H-10 is answered by the admission check calling the queue read after `/me` (D7). |
| M5 | Part 1 step 6: "Until Part 3 it says that a second factor is required and cannot yet be set up" | Parts 1 and 3 ship together here | The "cannot yet be set up" copy stays for a provider that has no TOTP calls (the development fixture, an unconfigured deployment); with the Stytch adapter the screen offers enrolment or the challenge. |
| M6 | Failure flow "TOTP is not enabled in the project: enrolment fails closed with a stable error" | The vendor's error type for a project without TOTP is not documented in the SDK typings | Any 4xx answer to the enrolment start (it carries no user input) maps to `not_supported`; the screen says setting up is not available and names the support path. Live behaviour is unverified (AC-14). |
| M7 | Security: "TOTP secret shown once and not logged" | The vendor returns the secret, a QR image (base64) and recovery codes on `create` | Shown on the enrolment screen only, held in component state, never in the reporter, storage, a URL or an error; dropped on confirm, cancel and unmount. |
| M8 | Part 3 step 3: decide `loginOrCreate` | The adapter's email-code send is `otps.email.loginOrCreate` | D14: the staff form uses the login-only send. |
| M9 | "a re-authentication does not extend it" (AC-03) | The vendor's `totps.authenticate` and `otps.authenticate` take `session_duration_minutes` and may move the session's expiry | The server counts from `started_at`, which the vendor does not move on a re-authentication; the fake provider's `sessionStartedAt` is independent of `authenticatedAt`, and a test proves a fresh factor on an old session is still refused. |
| M10 | Out of scope: "A removed staff member's cut-off within minutes ... unless the plan finds the session-age check provides it" | The `Authorizer` reads role assignments on every request (FIX-ID-005) | The age check does **not** provide it. Removal of authority is immediate on the next request because authorisation is per request; the provider session itself is not ended by Fixora. Stated, not built. |
| M11 | AC-03 "The limit is the single declared constant ... next to `RECENT_AUTHENTICATION_WINDOW_MS`" | `platform/auth/src/recent.ts` | `STAFF_SESSION_MAX_AGE_MS` added there. |
| M12 | Data changes: "None expected" | No permission, role or table is needed | No migration (number 0032 not used; the M-C hardening is in the Authorizer, section 8). |
| M13 | Preconditions: "Part 3 needs Part 2 done in at least Development" | Part 2 is not done anywhere | **Resolved 2026-11-07** by amendment A-2: Part 2 stays a precondition for enrolment working and for AC-14, and the owner's cue for Part 2 (Development) is given when this pull request merges. Without the setting the enrolment fails closed (`not_supported`, the support path; browser test). |
| M14 | (found in the build) A re-sign-in over an ended session | The vendor SDK sends the login-only code to `otps/email/send/secondary` while it still holds a local session, and to `send/primary` otherwise | Both are stubbed alike; how the vendor treats a different address on `secondary` is unverified (AC-14). The age refusal avoids it by signing out first (D16). |

## 2. Decisions

All adopted under the owner's rules of 2026-10-31 and 2026-11-03 (sequencing, evidence and product
mechanics: adopt the recommendation and report). None sets a founder, legal or commercial value,
selects a vendor, adds a deployable, an environment or spend, or meets a new ADR trigger: Part 1 is
the ADR-0014 amendment of 2026-11-07 as written.

- **D1. What a staff route is: both rules, which coincide today.** A route is a staff route when its
  path is under `/api/v1/manage`, **or** its permission is held by a role of kind `staff` and by no
  role of another kind and no household role. Today the two sets are the same 35 routes (section 3).
  The prefix is the rule a test can check without a database (`apps/api/src/staff-routes.test.ts`);
  the seed rule is checked against the migrated database (`apps/api/src/staff-routes.integration.test.ts`),
  so a later permission held only by staff but mounted outside `/manage` fails the suite. Source: the
  requirement, Part 1 step 3 ("the plan states which and why").
- **D2. The declaration.** `access.sessionAge: 'staff'` beside `access.requiredFactors: 'multi'`
  (ADR-0014 amendment item 2: "A staff route declares the age rule beside `requiredFactors`"). A
  closed value so a technician limit can be a second value when FIX-TECH-001 decides it (amendment
  item 4); no other value is added.
- **D3. The limit.** `STAFF_SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000` in `platform/auth/src/recent.ts`,
  citing OD-HO-001-04 item 7 ("staff up to 8 hours"). A session exactly at the limit passes (as the
  15-minute window does at 15 minutes); a start later than now by more than the existing
  `CLOCK_SKEW_TOLERANCE_MS` is refused; no `sessionStartedAt` is refused (amendment item 3).
- **D4. The new code.** `AUTH_SESSION_TOO_OLD`, category `AUTH`, 401, not retryable, owner
  `FIX-SEC-004`, message "The session is older than this action allows; sign in again." Named in the
  error catalog (`AUTH_ERRORS`), in `x-fixora-error-codes` of every staff operation, and mapped to
  `session_expired` in `@fixora/api-client`.
- **D5. The order of the checks.** After the rate limit (as today), before the actor read and
  authorisation: **age, then factors, then recency.** A session that is too old cannot be cured by a
  second factor (the vendor attaches the factor to the same session and `started_at` stays), so the
  person is sent to sign in again first instead of enrolling and then being refused anyway.
- **D6. Recent sign-in on the power actions.** OD-HO-001-04 item 6 names "assigning roles,
  reinstating users, approving or activating policies, placing or releasing legal holds" and
  "account closure or deletion". Declared on `assignRole`, `reinstateUser`, `approvePolicyVersion`,
  `activatePolicyVersion`, `placeRetentionHold`, `releaseRetentionHold` and `closeUserAccount` (a
  staff closure of an account is an account closure). **Not** declared on `revokeRole`,
  `suspendUser`, `retirePolicyVersion` and the rest: the founder's list does not name them (hand-off
  H-S2 asks the founder whether it should). The homeowner's own `closeOwnAccount` is FIX-ID-006's
  (ADR-0014 consequences) and is unchanged here (AC-06).
- **D7. How the gate learns the answer (H-10): the admission check reads the queue.** After `GET /me`
  grants, the gate calls `listHumanReviewQueue` (the first staff-only read, which now declares both
  rules) before it shows the shell; its refusal for a factor or for age becomes the gate's own
  screen, and its data is discarded. No new route, so no contract or generated-client change and no
  conflict with FIX-HO-021's route. Cost: one more read per re-ask. A probe route was rejected: it
  needs a staff-only permission, which is a seed row (a migration) for no gain.
- **D8. The verdict field.** `AuthenticationFacts.sessionStartedAt?: string` (ISO 8601 UTC), optional
  so every existing adapter and fixture stays valid; `readAuthenticationFacts` accepts exactly the
  three old keys or the four with it. The Stytch server adapter maps `session.started_at`; when it is
  absent or does not parse, the facts carry no `sessionStartedAt` (refused on staff routes, nothing
  else changes).
- **D9a. The staff factor rule (HIGH review M-A and M-B; lead ruling 2026-11-07, founder ratification
  queued; requirement amendment A-1; ADR-0014 decision 3 note).** `'multi'` is satisfied by two
  distinct known factor kinds, at least one an authenticator kind (`totp` or `passkey`); `other`
  never counts. Tightening `'multi'` itself is safe: no route outside `/manage` declares it (guard
  test). Email code with password, email code with OAuth, a passkey alone and any `other` are refused.
- **D9. Passkeys** count as one factor (ADR-0014 open decision, engineering default, unchanged). What
  the staff route accepts is D9a: two distinct known kinds, at least one an authenticator kind.
  *Since 2027-01-01 the authenticator kind is `totp` alone (ADR-0014 note, requirement amendment A-3).*
- **D10. Stream routes.** No stream is under `/manage`. The guard refuses a stream route under
  `/manage` outright, because a stream authorises through `stream.permission` and cannot declare the
  rules yet; the requirement that adds a staff stream extends the stream declaration first.
- **D11. The port (Part 3).** One optional, additive member on `SignInProvider`: `secondFactor`, with
  `status()`, `startEnrolment()`, `confirmEnrolment(code)` and `challenge(code)`; the session
  controller exposes the same four, refusing with `not_supported` unless signed in. Only the Stytch
  adapter implements it (`totps.create`, `totps.authenticate`, and `user.getSync().totps` for the
  status). No vendor name passes the adapter. Additive so FIX-HO-021's port changes merge cleanly.
- **D12. Enrolment expiry.** `totps.create` needs `expiration_minutes`; 10 minutes, the same
  implementation bound the adapter uses for an email code. An implementation bound, not a policy.
- **D13a. Trust on first use (HIGH review m-1).** The first enrolment of a person is trusted on first
  use: whoever holds a fresh session of that account may enrol. A person who already has a verified
  authenticator cannot start another enrolment from a session (the adapter refuses and the screen asks
  for the existing code); re-enrolment is only through the support path of the runbook.
- **D13b. Recovery codes and the staff rule.** A future recovery-code factor (the provider's
  `totps.recover`) would map to `other` and so be refused by the staff factor rule. Whichever
  requirement adds recovery codes must decide how they count (ADR-0014 note of 2026-11-07).
- **D13. Recovery.** The provider's recovery codes are shown once at enrolment with the instruction to
  keep them. There is no self-service recovery screen (the requirement's default); a lost authenticator
  is the support path of the runbook `docs/runbooks/staff-second-factor.md`.
- **D14. Login-only staff sign-in (M-1).** The Stytch adapter gains an option `createUsers` (default
  `true`, the homeowner app is unchanged); `operations-web` composes it `false`, so the email-code send
  uses the vendor's login-only `otps.email.send`. An address the provider does not know answers
  `code_sent` as a known one does (no account enumeration) and the code step then fails `invalid`. No
  port change.
- **D15. Audit and observability.** No Fixora state changes, so no `recordAuditEvent`: the provider's
  own record of the TOTP registration is the enrolment record (Out of scope: no Fixora table). The API
  already counts 401 and 403 refusals by operation and stable code
  (`http.requests.refused`, FIX-DIAG-005), so `AUTH_SESSION_TOO_OLD` and `AUTH_MULTI_FACTOR_REQUIRED`
  are counted with no new metric. The operations reporter gains `second_factor_enrolled`,
  `second_factor_failed` (reason only) and `session_limit_reached`, carrying no code, secret or token.
  The bound on challenge failures is the provider's own lockout; Fixora adds no number.
- **D16. Age refusal in the operations app.** `AUTH_SESSION_TOO_OLD` signs the person out at the
  provider (nothing is kept from the old session, Alternative Flows) and shows the sign-in form with a
  notice that the 8-hour staff session ended; drafts are dropped by the existing sign-out cleanup.

## 3. Every staff route

All 35 under `/api/v1/manage` declare `requiredFactors: 'multi'` and `sessionAge: 'staff'`; the seven
marked R also declare `recentAuthentication: true` (D6).

| Module | Operation | Method and path | Permission | R |
| --- | --- | --- | --- | --- |
| identity | grantPropertyAccess | POST /manage/property-access-grants | property-access.grant | |
| identity | suspendUser | POST /manage/users/:userId/suspend | user.suspend | |
| identity | reinstateUser | POST /manage/users/:userId/reinstate | user.reinstate | R |
| identity | closeUserAccount | POST /manage/users/:userId/close | user.close | R |
| identity | assignRole | POST /manage/users/:userId/role-assignments | role.assign | R |
| identity | revokeRole | POST /manage/role-assignments/:assignmentId/revoke | role.revoke | |
| home | listMarkets | GET /manage/markets | geography.read | |
| home | updateMarket | POST /manage/markets/:marketId | geography.manage | |
| home | renameServiceRegion | POST /manage/service-regions/:serviceRegionId | geography.manage | |
| home | renameCommunity | POST /manage/communities/:communityId | geography.manage | |
| home | updateServiceRegionCoverage | POST /manage/service-regions/:serviceRegionId/coverage | geography.manage | |
| home | openServiceRegion | POST /manage/service-regions/:serviceRegionId/open | geography.manage | |
| home | closeServiceRegion | POST /manage/service-regions/:serviceRegionId/close | geography.manage | |
| home | getWaitlistDemand | GET /manage/waitlist-demand | waitlist.read-demand | |
| trust-risk | listPolicies | GET /manage/policies | policy-version.read | |
| trust-risk | createPolicyVersion | POST /manage/policies/:policyName/versions | policy-version.create | |
| trust-risk | getPolicyVersion | GET /manage/policy-versions/:versionId | policy-version.read | |
| trust-risk | validatePolicyVersion | POST /manage/policy-versions/:versionId/validate | policy-version.validate | |
| trust-risk | approvePolicyVersion | POST /manage/policy-versions/:versionId/approve | policy-version.approve | R |
| trust-risk | activatePolicyVersion | POST /manage/policy-versions/:versionId/activate | policy-version.activate | R |
| trust-risk | retirePolicyVersion | POST /manage/policy-versions/:versionId/retire | policy-version.retire | |
| trust-risk | getPolicyDecision | GET /manage/policy-decisions/:decisionId | policy-decision.read | |
| trust-risk | placeRetentionHold | POST /manage/retention-holds | retention-hold.place | R |
| trust-risk | releaseRetentionHold | POST /manage/retention-holds/:holdId/release | retention-hold.release | R |
| trust-risk | getRetentionHolds | GET /manage/retention-holds | retention-hold.read | |
| trust-risk | listRiskQueue | GET /manage/risk-findings | risk.finding.read | |
| diagnosis | listHumanReviewQueue | GET /manage/diagnostic-reviews | diagnostic.review.read | |
| diagnosis | startHumanReview | POST /manage/diagnostic-reviews/:reviewId/start | diagnostic.review.complete | |
| diagnosis | completeHumanReview | POST /manage/diagnostic-reviews/:reviewId/complete | diagnostic.review.complete | |
| diagnosis | closeWithSafetyGuidance | POST /manage/diagnostic-reviews/:reviewId/close-with-safety-guidance | diagnostic.review.complete | |
| diagnosis | concludeHeldCaseWithResult | POST /manage/diagnostic-reviews/:reviewId/conclude-with-result | diagnostic.review.complete | |
| diagnosis | listHeldCases | GET /manage/diagnostics/held | diagnostic.review.read | |
| diagnosis | routeHeldCaseToReview | POST /manage/diagnostics/:diagnosticId/route-to-review | diagnostic.review.complete | |
| diagnosis | getDiagnosticEvidence | GET /manage/diagnostics/:diagnosticId/evidence | diagnostic.evidence.read | |
| diagnosis | getAITrace | GET /manage/diagnostics/:diagnosticId/trace | diagnostic.review.read | |

The guard test enumerates the composed routes, so the table and the code cannot drift: it fails if
a `/manage` route is missing a rule, and it holds the set of power actions equal to the R column.

## 4. Acceptance criteria and their evidence (Parts 1 and 3)

| AC | Evidence |
| --- | --- |
| AC-01 | `apps/api/src/staff-routes.test.ts`: every composed `/manage` route declares both rules, the seven power actions recency, no non-`/manage` route declares either; `staff-routes.integration.test.ts`: every staff-only permission of the migrated seeds is mounted only under `/manage` |
| AC-02, AC-03 | `platform/auth/src/recent.test.ts` (helper at, below, above the limit, absent, future); `apps/api/src/http/step-up.test.ts` (pipeline order and codes); `staff-routes.test.ts` runs every staff route through the real pipeline with one factor, a passkey alone, email code with password, with OAuth, with `other` (all refused), email code with TOTP and passkey with email code (both pass), an old session, no start time and a fresh factor on an old session |
| AC-04 | `platform/auth-stytch/src/provider.test.ts` (`started_at` mapped, absent, malformed); `ARCH_VENDOR_SDK_SINGLE_MODULE` |
| AC-05 | `apps/operations/src/lib/load-access.test.ts` (the staff read at admission; MFA and age answers), `access-gate.test.tsx`; browser `e2e/specs/second-factor.spec.ts` "AC-05" (only `/me` and the queue read are called; no navigation, no queue) and `review.spec.ts` (the queue's own MFA answer) |
| AC-06 | `staff-routes.test.ts`: every non-staff route answered past the rules for a one-factor principal whose session began 29 days ago; the existing homeowner integration suites unchanged |
| AC-07 | `api.contract.test.ts` (codes per operation), `pnpm contracts:validate`, generated files regenerated |
| AC-08 | `packages/auth-client/src/adapters/stytch-second-factor.test.ts` (status, enrol with secret, QR and recovery codes, confirm, challenge, wrong, expired and rate-limited codes, malformed codes never sent, not enabled, no session, past the cap), `session-second-factor.test.ts`; browser "AC-08, AC-09", "TOTP not enabled", "a conflict", "offline" |
| AC-09 | browser: enrol then the review queue; the code by keyboard then the queue; without the factor the second-factor screen and no queue. The API stub refuses `/manage` unless the bearer is a JWT the provider stub issued after a TOTP code |
| AC-10 | `stytch-second-factor.test.ts` (login-only send; an unknown address answers `code_sent` and its code `invalid`; the homeowner default unchanged); `apps/operations/src/lib/sign-in-provider.test.ts`; browser "AC-10" (the provider stub sees `otps/email/send/primary`, never `login_or_create`; the API is never called) |
| AC-14 | **Not done.** No live project variables or Part 2 setting; recorded as not verified. Live checklist when it runs: sign-in with the login-only send (known and unknown address), enrolment, challenge, a wrong code, a refusal for a session older than 8 hours, the factor types and `started_at` the provider really returns, and **what the provider does when a person who already has a verified TOTP calls `totps.create`** (HIGH review m-1) |
| AC-15 | browser "AC-15": every request URL, `localStorage`, `sessionStorage`, `document.cookie` and the console (which is the reporter's development sink) searched for the secret, both recovery codes, the right and the wrong code; `session-limit.test.ts` (the age report carries a name and the correlation id only). The API logs refusals by code only (existing request log) |
| AC-16 | axe (WCAG 2.2 AA tags) on each state: second-factor required, enrol, wrong code, challenge, not enabled, conflict, offline, session limit, login-only sign-in; the code field is labelled, its error is tied with `aria-describedby` and `aria-invalid`, the code is submitted by Enter; states are text, not colour |
| AC-17 | runbook `docs/runbooks/staff-second-factor.md`; FIX-OPSW-001 and FIX-OPSW-005 notes; backlog, manifest and sequence |
| AC-11 to AC-13 | Part 4 (section 6): AC-13's written check is section 6.1; AC-11 and AC-12 are not built |

## 5. Part 2 - the TOTP setting (owner action, at the lead's cue)

No engineer takes a Stytch action. When the lead gives the cue (after the review of this pull
request), the owner does, in the Stytch dashboard of the Plaidware account, **for the Development
(test) environment first, Staging later**:

1. Open the Fixora project, select the **Test** environment that Development uses.
2. **Frontend SDKs** (SDK configuration): under *Authentication products*, enable **TOTP** (the
   "Time-based one-time passcodes" product). Leave every other product as it is.
3. Still under the SDK configuration, confirm **Email OTP** stays enabled. The staff form now uses
   the login-only email send (D14); no "create user" permission is needed for it.
4. Do **not** add the `operations-web` origin to *Authorized applications* and do not set any
   variable on `operations-web`: that is H-3 and stays barred by rule R-1 until Parts 1 to 4 are merged.
5. No new variable or secret is needed for Parts 1 to 3. (Part 4 will name its own.)
6. Tell the lead the date and the environment. The lead records "Part 2: on in Development,
   <date>" in the progress report and in this plan; Staging repeats steps 1 to 3 when Part 1 is on
   Staging.

The setting is not done in an environment before Part 1 is deployed there (requirement Part 2 item 2).

## 6. Part 4 - the backend-for-frontend: assessment and plan (not built here)

### 6.1 The Constitution and Initial Deployment Specification check (AC-13)

**Result: it can live inside `apps/operations` without a new deployable and without breaking the
"five clients and three backend deployables" rule. It does need owner actions and two flagged
choices, listed below, before it is built.**

- **Constitution section 27 and 28 (deployables).** The deployables are `homeowner-web`,
  `technician-web`, `operations-web`, `contractor-web`, `management-web`, `fixora-api`,
  `fixora-worker`, `fixora-ai-worker`. A server route layer (Next.js route handlers under
  `apps/operations/src/app/`) runs in the `next start` process that **is** `operations-web`
  already: no new Railway service, no new image, no new hostname, no new port. Count stays 5 + 3.
- **Section 31 (ADR rule).** "creating a new service" is not met. "material security/auth
  architecture changes" is met, and is already covered by the ADR-0013 amendment of 2026-11-07,
  which records this exact shape ("a server route layer inside the existing `apps/operations`
  Next.js application ... adds no deployable"). No further ADR is needed **unless** the build finds
  one of the triggers in "would need an ADR" below.
- **Section 3 (domain ownership).** The layer holds a provider session and forwards calls; it owns
  no business entity and writes no table. Satisfied.
- **Section 14 (vendor isolation).** The layer must call the provider's backend API (session
  authenticate and revoke, email code, TOTP) server to server. Those calls belong in an adapter
  (the server package `@fixora/platform-auth-stytch`, extended, or a new server-only module of
  `@fixora/auth-client`), never in a route handler. Satisfied if built that way.
- **Section 16 (client authority).** The layer decides nothing: the API still authenticates the
  bearer and applies the factor, age and recency rules. Satisfied.
- **IDS sections 5.3, 23, 24, 25, 59.** `operations-web` stays one public service behind the same
  future host (`ops.fixora.*`, still undecided: OD-OPSW-001-01). Section 59 asks for "strong
  authentication" and "shorter session policies": the layer helps both. Section 25 ("only
  public-facing services have public ingress") is unchanged.

**Would need an ADR and the owner (stop conditions):** a separate service or Railway resource for
the layer; a new public hostname for it; a new data store; Redis as more than a cache of a session
the provider can re-verify. None is needed for the shape below.

**Flagged to the lead (not stop conditions, but owner actions or choices):**

1. **A provider secret on a client service.** A true backend-for-frontend calls the provider's
   backend API with the project id and secret, so `operations-web` would hold the sealed
   `STYTCH_PROJECT_ID` and `STYTCH_SECRET` (today only `fixora-api` does). That is a sealed-variable
   owner action and a manifest change (`deploy/railway`), and it makes `operations-web` a holder of a
   restricted secret. The alternative (keep the browser SDK for sign-in and pass the session to the
   server afterwards) leaves the script-readable cookies in place during sign-in and does not meet
   AC-11, so it is not proposed.
2. **Where the server-side session lives.** Proposed: the process memory of `operations-web`, keyed
   by a random HttpOnly cookie value, entries expiring at the 8-hour limit. One replica today; a
   restart signs every staff member out (an accepted failure flow). If the service ever runs more
   than one replica, the session moves to the existing Redis with the existing namespace scheme and
   a TTL no longer than 8 hours, with the provider authoritative: that change is recorded then.

### 6.2 Proposed build (its own pull request, after this one merges)

1. `operations-web` server: route handlers `POST /session/email-code`, `POST /session/email-code/confirm`,
   `POST /session/second-factor/{start,confirm,challenge}`, `POST /session/sign-out`, `GET /session`
   and one forwarding handler `/{api-path}` that adds `Authorization: Bearer <session JWT>` and calls
   `fixora-api` server to server (no browser cookie ever reaches the API; the API's CORS policy is
   unchanged and no longer used by this app's browser).
2. The cookie: `__Host-fixora-ops`, `Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no `Domain`,
   `Max-Age` bounded by the remaining staff session; removed at sign-out and on `AUTH_SESSION_TOO_OLD`
   or `AUTH_CREDENTIAL_*` from the API. `Cache-Control: no-store` on every handler.
3. CSRF: an `Origin` check (exact match with the configured application origin; a missing `Origin` on
   a state-changing request is refused) plus `SameSite=Strict`; chosen over a double-submit token
   because it needs no script-readable value.
4. In the browser: a third adapter of the `@fixora/auth-client` port that calls those handlers, and an
   `@fixora/api-client` base URL on the application origin with a `credential` hook that returns
   nothing (ADR-0013 decision 2 seam). The vendor SDK leaves the operations bundle, and the CSP's
   `connect-src` loses the provider origins.
5. Media: signed evidence links are still fetched by the browser from the storage origin and are not
   proxied (FIX-OPSW-005 D10). Nothing streams through the layer today; no upload path exists in the
   operations app.
6. Logs: the handlers log the stable code and the correlation id only; a capture test over the server
   log, the health route and the browser proves no token, code or secret appears (AC-15).
7. Edge: whatever OD-SEC-002-06 chooses (for example an access proxy) sits in front of the same
   origin; the cookie is host-only, so it is unaffected by an edge identity layer, and the `Origin`
   check uses the one configured application origin.

## 7. Evidence for the Part 1 and Part 3 hand-over

**Break-by-hand** (each rule broken after its commit, the named tests run, the file restored with
`git checkout`; the operations build was rebuilt before each browser run and after the restore):

| Break | Caught by |
| --- | --- |
| B1 the pipeline skips the age check | `staff-routes.test.ts`, `step-up.test.ts`: 42 failed |
| B2 `getAITrace` loses its staff declaration | the guard and the contract test: 3 failed |
| B3 factors checked before age | `step-up.test.ts`, `staff-routes.test.ts`: 38 failed |
| B4 the limit made exclusive (`<`) | `recent.test.ts`: 1 failed (at the limit) |
| B5 the Stytch adapter drops `started_at` | adapter test: 1 failed |
| B6 the adapter maps the latest factor time as the start | adapter test: 1 failed |
| B7 the operations admission skips the staff read | `load-access.test.ts`, `source-scan.test.ts`: 6 failed |
| B8 `releaseRetentionHold` loses recent sign-in | the guard and the contract test: 2 failed |
| B9 a staff-only permission mounted outside `/manage` | `staff-routes.integration.test.ts` (seeds): 1 failed |
| P2 a code not validated before the provider call | adapter test: 1 failed |
| P3 an unconfirmed enrolment counted as enrolled | adapter test: 1 failed |
| P4 a refused enrolment start read as `invalid` | adapter test: 1 failed |
| P6 the controller lets a signed-out person call the factor | session test: 1 failed |
| E1 the staff composition creates provider users again (browser) | "AC-10": failed |
| E2 the screen reports the secret (browser) | "AC-15": failed (`... found in logs`) |
| F1 (fix round) `'multi'` without the authenticator condition | `recent.test.ts` 2 failed; every staff route 35 failed |
| F2 (fix round) `other` counted again | `recent.test.ts` 3 failed; every staff route 35 failed |
| F3 (fix round) the withheld keys allowed through R17 (b) again | `authorizer.integration.test.ts` 1 failed |
| F4 (fix round) re-enrolment allowed for an enrolled person | adapter test 2 failed |
| F5 (fix round) a loose `started_at` parse | adapter test 1 failed |

**Fix round after the HIGH review (2026-11-07):** M-A, M-B, M-C (interim, decision layer), m-1 to m-4
fixed on top of `46a88ee`; see sections 2 (D9a, D13a), 4 and 8.

**Live:** not verified (AC-14). No Stytch, Railway or Cloudflare action was taken.

## 8. Findings and hand-offs

| ID | Finding or hand-off | Owner |
| --- | --- | --- |
| F-1 / H-S1 (HIGH review M-C) | **True scope:** a `platform_admin` with **one factor and a session up to 30 days old** had **platform-wide read and write of every property and grant across all households**: through the homeowner routes it could create properties in any household, update addresses and systems, activate and archive, write and identify equipment, dispute and supersede facts, and revoke any household's property-access grant, besides reading every property, twin, equipment record and provenance history. **Interim hardening (lead ruling 2026-11-07, adopted):** the Customer & Identity Authorizer no longer lets any `platform`-scope staff role reach the seven property write keys through R17 (b) (`property.create`, `property.update`, `property.activate`, `property.archive`, `equipment.write`, `fact.dispute`, `property-access.revoke`); reads and `property-access.grant` (a `/manage` route under the staff rules) are untouched; R17 (a) still applies to a staff member's own household. Done at the decision layer, not by a migration: removing seed rows needs a `DELETE`, which the FIX-DATA-002 scanner refuses, and 0032 would leave a version gap (lead decision; 0032 unused). A guard test asserts no `/manage` route declares a withheld key. ADR-0012 note of 2026-11-07. **Operational gap until H-S1:** staff can create grants through `/manage` (`grantPropertyAccess`) but cannot revoke any (there is no `/manage` revoke route), so a mistaken grant is undone by the household owner or by an engineering fix. **`GET /me/permissions`** still lists the seven withheld keys for `platform_admin`: that list is non-authoritative client state, no staff screen reads it today, and H-S1 decides what it lists. **Still open:** the platform-wide **reads** with one factor and a 30-day session. **H-S1** restores staff write capability, and closes the reads, through grant-aware authorisation (the decision says which grant allowed it, and the pipeline applies the staff rules when it was a staff grant) | Lead (an ADR note and a requirement) |
| H-S2 | Whether `revokeRole`, `suspendUser`, `retirePolicyVersion` also need recent sign-in (not on the founder's list) | Decided 2026-11-08 (round 8): yes, all three join the recent sign-in list; build owed |
| H-S3 | Part 2 setting per environment (section 5) | Owner at the lead's cue |
| H-S4 | AC-14 live proof once the Part 2 setting and the owner's variables exist | Lead, owner |
| H-S5 | Part 4 owner actions: the sealed provider secret on `operations-web` (section 6.1 item 1) | Owner |

## 9. Critique of this plan

- **The admission check now makes two reads.** A staff member's every re-ask reads the queue. The
  queue is small in Wave 2; if it grows, a dedicated probe (with its own permission seed) is the
  better answer, and the gate code isolates the choice to `load-access.ts`.
- **The guard's seed half needs a database.** A later requirement that only runs unit tests could
  add a staff-only permission outside `/manage` and learn of it only in the integration battery.
  Acceptable: the battery is required before every push.
- **The seed-half guard sees only seeded permissions (HIGH review m-3).** It reads which roles hold
  each key from the migrated `identity` rows. A route whose permission has no seed row yet (declared in
  code, granted to nobody) is invisible to it, so a staff-only key mounted outside `/manage` before
  its grant migration lands would pass until the grant exists. The prefix half of the guard does not
  help there either. Acceptable for now: an unseeded key is denied to everyone by the Authorizer.
- **F-1 is only partly closed.** The interim hardening removes the staff writes; the platform-wide
  reads with one factor stay until H-S1. **Update 2026-11-09: closed.** H-S1 is built
  (`docs/implementation/staff-grant-authorization-plan.md`): the decision names the allowing grant,
  the staff factor and session rules follow it on every route, and the withholding is retired.
- **F-1 was a real gap that this plan first did not close.** It is reported rather than worked round,
  because the fix changes the authorisation port and belongs to the lead.
- **The vendor behaviour is unverified.** The TOTP calls, the login-only send's answer for an
  unknown address and the error type for a project without TOTP are from the SDK typings and
  sources, not a live project. A wrong guess fails closed (the person cannot pass), never open.
- **Part 3 lands before Part 2.** Allowed by amendment A-2; the code fails closed without the setting
  and the owner's cue fires at merge.
- **The age refusal on a data screen signs out at once.** A reviewer mid-form loses what was typed. That
  is the requirement's "nothing is kept from the old session"; the browser adapter's own 8-hour cap
  usually ends the session first, so the server refusal is the backstop.
- **Test principals now carry facts.** The shared integration principal pool gains two factors and a
  session start, so suites that call `/manage` still pass; the homeowner regression is a separate,
  explicit test with one factor and an old session, so the pool change cannot hide a homeowner
  regression.

## 10. Review record

| Step | Result |
| --- | --- |
| HIGH review and `/security-review` of `46a88ee` (lead) | Security review clean (no finding at 8 or above). HIGH review **CHANGES REQUIRED**: 3 major (M-A, M-B, M-C), 4 minor (m-1 to m-4) |
| Fix round, `46a88ee..41bdbd6` | All fixed: M-A, M-B (amendment A-1, ADR-0014 note), M-C interim in the Authorizer (lead decision (b), ADR-0012 note), m-1 to m-4; amendment A-2. Battery 16/16 at `41bdbd6` (second run; the first lost one unrelated unit timeout in `platform/idempotency`), CI run 42443460222 green at `41bdbd6` |
| Re-review of `46a88ee..41bdbd6` | **FIXES ACCEPTED WITH NOTES**: no blocker or major; nine notes |
| Final notes round, `921d694` | All nine applied (the grants-without-revoke line, D13b, the draft-survival browser test among them) |
| Lead hold | Push held until FIX-HO-021 (#240) and FIX-ID-007 (#243) merged, then one resync and one battery |

## 11. Completion

- **Delivered:** Parts 1 and 3 (sections 2 to 4), the Part 2 owner steps (section 5), the Part 4
  assessment (section 6).
- **Evidence before the resync:** battery 16/16 and CI green at `46a88ee` (run 42427133981) and at
  `41bdbd6` (run 42443460222).
- **Resync:** `origin/main` at `88443f3` (FIX-HO-021 and FIX-ID-007) merged; both sides kept in
  `packages/auth-client`; `resourceDecision` keeps FIX-ID-007's organization deny and the M-C
  condition; the staff-route guard admits FIX-HO-021's `confirmRecentSignIn` as the one homeowner
  route declaring recency; contracts regenerated with no change. Merging also needed one fix to the resolution itself, a
  lint-only optional chain (`60997a4`).
- **Battery on the resynced head `60997a4`:** the reduced resync battery, owner-approved 2026-11-08
  (the full set minus recovery, PG18 and e2e). All 13 of its steps passed, lint through PG16
  integration; recovery and e2e also passed. PG18 failed only because the shared 55477 cluster was
  damaged (template1 deleted by the macOS tmp cleaner); the cluster has since been repaired, and
  PG18 is outside the reduced scope. CI run 42457177215 on `60997a4`. A docs-only commit carrying
  this record follows, with the same reduced battery and its own CI run. The last full 16/16
  battery was at `41bdbd6`.
- **Not done:** Part 2 in any environment (the owner's cue for Development is given at merge);
  AC-14 live proof; Part 4 (its own pull request). **Rule R-1 stands.**
- **Open hand-offs:** H-S1 (**closed 2026-11-09**, see the staff-grant authorization plan; was: grant-aware authorisation; the platform-wide staff reads, the staff
  revoke gap and the `GET /me/permissions` listing), H-S2 (founder: more power actions), H-S3, H-S4,
  H-S5.

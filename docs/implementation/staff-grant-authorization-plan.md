# Grant-aware staff authorization (FIX-SEC-004 hand-off H-S1) - plan

Not a catalog row: a security mechanic. **Source:** FIX-SEC-004 finding F-1 / HIGH review M-C and
hand-off H-S1 (`docs/implementation/FIX-SEC-004-plan.md` section 8); `contractor.update` joined the
list with FIX-CON-002. **Closes** H-S1, the F-1 gap class, and the recorded `GET /me/permissions`
question. **Mechanism:** the staff precedent, `platform/auth/src/recent.ts` helpers, composed by the
pipeline (`apps/api/src/http/pipeline.ts`).

## The gap

The staff two-factor rule keyed on the **route's audience**: the `/manage` routes declare
`requiredFactors` and `sessionAge`. A permission `platform_admin` shares with a homeowner, household or
partner role is mounted on a route those people use, which cannot declare the staff rules. A staff
account exercising such a key through R17 (b) was therefore allowed with one factor and a session of up
to 30 days. Migration-free interim (ruling 2026-11-07): `PLATFORM_STAFF_WITHHELD_KEYS` withheld seven
property write keys from platform staff; the reads and every later shared key (for example
`contractor.update`) stayed open.

## Decisions

- **D1. The decision names the allowing grant.** `AuthorizationDecision` is
  `{ kind: 'allow'; allowedBy?: AllowingGrant } | { kind: 'deny' }` with
  `AllowingGrant = { role, roleKind, scopeType }`. `roleKind` (`customer` | `partner` | `staff`) is added
  to the brief's minimum (role key, scope type) because the scope type alone cannot tell staff from
  customer: the `homeowner` role is platform-scoped too. `readDecision` accepts `allowedBy` on an allow
  only, well-formed or the value is no decision (fail closed, 503), never a plain allow. A deny and an
  own-context allow name none.
- **D2. `authorize` carries the facts.** `authorize` rebuilt the request principal from the identity
  alone, dropping the provider's authentication facts, so no rule could read them from the request an
  authoriser decided. It now passes `principal.authentication` through, and the `AuthorizedAction`
  carries `allowedBy`. (The factor and age facts are server-derived from the provider verdict, never a
  client claim.)
- **D3. One mechanical rule.** `enforceStaffGrantStrength(authorizer, { now })`
  (`platform/auth/src/staff-grant.ts`) wraps the process's one authoriser: an `allow` whose grant is a
  staff grant is returned only after `requireSessionWithin` (the staff 8 hours, age first, as on
  `/manage`) and `requireMultiFactor` (two distinct counted kinds including an authenticator kind: the
  `AUTHENTICATOR_FACTORS` rule), else the helper's `AppError` (`AUTH_SESSION_TOO_OLD`,
  `AUTH_MULTI_FACTOR_REQUIRED`) reaches the caller unchanged. The pipeline composes the wrapper once, so
  the route's decision, a resource function's visibility check, a handler's own `authorize` and a
  stream's all pass it. No per-route flag, no key list: a future shared key is covered the moment a staff
  grant allows it. The recent-sign-in window is untouched (power actions stay on their `/manage` routes).
- **D4. Which grant is named (my design decision).** The Customer & Identity Authorizer names the
  relationship grant first (household role; a household's grant on a property; the organization
  membership's partner role; a non-staff platform role), and the staff grant only when none allows.
  A staff member acting through their own household or company is thus not asked for staff strength
  (that capability is the homeowner's or partner's, not staff authority); a staff grant is named exactly
  when it is what allowed. Reads use `ORDER BY` on the SQL for a deterministic single row.
- **D5. Withheld keys: retired.** `PLATFORM_STAFF_WITHHELD_KEYS` and its facade export
  `STAFF_WITHHELD_PERMISSION_KEYS` are deleted. R17 (b) reaches the seven property write keys again, now
  under the factor rule, so staff can revoke a household's grant again (the recorded operational gap).
  **No migration:** the withholding was a decision-layer filter, the `platform_admin` grant rows were
  never deleted (migrations 0016 and 0019 seed them), so there is nothing to restore. Migration 0041 is
  therefore not created and the migration count stays at 0040; no seed or census number changes
  (`seeds.integration.test.ts` needs no edit, and its permission, role-permission and household counts
  are unchanged).
- **D6. `/me/permissions`.** It lists the effective permission keys of the user's role links, which
  after D5 are exactly the keys the roles can use; the withheld keys are listed truthfully again. It is
  non-authoritative and does not apply the session-strength rule (that is per request). Its response
  shape is unchanged.
- **D6a. Contract (the one unavoidable change).** Because the rule holds on every route, every operation
  that authorises can now answer `AUTH_MULTI_FACTOR_REQUIRED` and `AUTH_SESSION_TOO_OLD`.
  `pipelineErrors` (`apps/api/src/http/route-errors.ts`) adds both to every route with `access` or a
  stream, and `contracts/api/openapi.yaml` (`x-fixora-error-codes`, 85 operations) plus the two
  generated files are regenerated. These are error-catalog descriptions only: no operation, schema,
  status or path changed, and the `contracts:validate` operation counts are unchanged. The generated
  client table is unaffected.
- **D7. Docs.** ADR-0012 note of 2026-11-09 (the decision names the grant; the 2026-11-07 note marked
  retired) and ADR-0014 note of 2026-11-09 (staff strength follows the allowing grant); FIX-SEC-004 plan
  F-1 and H-S1 rows updated; `domains/customer-identity/README.md`.

## Tests, and what breaks them

| Claim | Test | Break by hand |
|---|---|---|
| An allow may name a well-formed grant; malformed or extra shape is no decision | `platform/auth/src/authorizer.test.ts` "the allowing grant" | accept any `allowedBy` |
| Only `roleKind: 'staff'` is a staff grant | same | treat platform scope as staff |
| Whole table: every (staff grant, weak session) refused, every (non-staff or no grant, any session) untouched | `platform/auth/src/staff-grant.test.ts` | skip the check, or check for the wrong kind |
| Negative probe: staff, one factor, shared key: `AUTH_MULTI_FACTOR_REQUIRED`; old session: `AUTH_SESSION_TOO_OLD`; exact limit passes | `staff-grant.test.ts`, `apps/api/src/staff-routes.test.ts` | drop the wrapper from the pipeline |
| The same key through a homeowner, household owner, contractor_admin or own-context grant needs nothing (one factor, 29 days) | both | require factors for every allow |
| Over the whole composed route table, a staff-granted allow never reaches a handler on a weak session | `staff-routes.test.ts` "staff strength follows the allowing grant" | mount a route that bypasses the pipeline authoriser |
| `authorize` returns the grant and passes the facts | `staff-grant.test.ts` | revert the principal rebuild |
| Real database: the decision names `platform_admin/staff/platform`, the household `owner`, a staff member's own household as the household role, none on deny or own-context | `domains/customer-identity/.../authorizer.integration.test.ts` "H-S1" | swap the order of the staff and relationship reads |
| The seven keys are allowed to platform staff again | same file, R17 (b) test; `home-matrix.integration.test.ts` admin column | restore the withholding |

## Not done

No change to the `/manage` route declarations, the power-action list, the recent-sign-in rule, the
homeowner or partner routes, the 8-hour limit or the factor rule itself. No new error code. No client
change (the staff console already meets the factor and age rules on `/manage`; it is now also asked on a
shared-key route, with the same refusal codes it already handles). The apps/worker has no authoriser
adapter yet (only the API composes `createIdentityAuthorizer`); when one is added it gets the wrapper
from `platform/auth` the same way.

**Relationship bootstrap (H-S1 HIGH review M-1, security L-2).** The rule follows the allowing grant,
and the Authorizer names a relationship before a staff grant (D4). So a staff member who obtains a
customer or partner relationship for themselves is thereafter allowed through that relationship at
whatever session strength. Proven on the real stack, two ways:
- *Household (fixed in this change).* Staff with a strong session granted a victim's property to a
  household the staff member had created and belonged to, then used it with one factor. The privileged
  grant (`GrantPropertyAccess`, the `/manage` route) now refuses, fail-closed and before any write, a
  grantee household the acting user is an active member of (`AUTH_FORBIDDEN`, 403, nothing written).
  There is no legitimate use of staff granting their own household access; staff act through `/manage`
  with staff authority. The check keys on the acting user of the privileged command, not on the
  household: another staff member can grant to a household the first one belongs to, and an unrelated
  household is unaffected. Tests: `staff-routes.integration.test.ts`.
- *Organization invitation (recorded, not fixed).* Staff issues an invitation and accepts it
  themselves. Founder register row OD-SEC-H-S1-01 (`docs/execution/wave-3/founder-decisions-needed.md`
  section 6e), recommendation: refuse self-acceptance. An audit marker (record when a staff-created
  relationship is accepted by its creator) belongs to that future requirement, not to this one.
- *Household, joined after the grant (recorded; reopens with household invitations).* The guard checks
  membership at the moment of the grant, and today nobody can join a household afterwards (household
  invitations answer `IDENTITY_INVITATIONS_UNAVAILABLE`, and a membership ends only with account
  closure — both verified in the fix-range security check). When household invitations ship, the
  sequence "staff grants a victim's property to an accomplice's household, is invited, accepts, then
  acts with one factor" reopens this path. The invitations requirement carries the matching check
  (for example: refuse an acceptance into a household holding grants the accepting staff user
  issued), alongside OD-SEC-H-S1-01's self-acceptance question.

**Hardening from the reviews.** The wrapper reads the decision once and hands on the frozen read value
(an unreadable value is the 503 path at the wrapper), snapshots the authentication facts before the
inner authoriser runs, and `authorize` snapshots them through `readAuthenticationFacts`. The Customer &
Identity Authorizer applies the staff rule before it counts, so a refused allow is counted as
`strength_refused` (decisions and visibility counters), never `allow`; the pipeline wrapper stays as
the floor. `authorizer.integration.test.ts` pins that a bare allow (no `allowedBy`) occurs only for the
two own-context keys across every permission key; `staff-routes.integration.test.ts` proves a newly
seeded staff role is covered with no code change; `staff-routes.test.ts` asserts the exact refusal code
wherever a route reaches authorisation.

**Notes.** Both refusal codes answer 401 (pre-existing, consistent with the `/manage` rules). The first
`platform/database` `migrations.integration` run during this work showed 13 failures that did not
reproduce on rerun (the HIGH reviewer reproduced it only as two suites sharing one database, or stale
`dist`); environmental, not a code defect.

**Residual.** The rule is applied to what the provider reported at the request; a staff session that
downgrades mid-session is not re-evaluated until the next request (same as `/manage`).

## Completion log

Branch `security/staff-grant-authorization`, stacked on `security/technician-session-age` (5412ba36).
Not pushed. Test database `fixora_test_hs1`, Redis db 4.

- **Closes** FIX-SEC-004 hand-off H-S1, finding F-1 (HIGH review M-C) and the `/me/permissions`
  record. The F-1 gap class (a shared key reached through a staff grant) is closed for every current and
  **future** shared key: the staff rule is derived from the allowing grant in the one authoriser every
  request passes, so a new key a staff role shares with a homeowner or partner role needs no per-route
  declaration, no key list and no review memory to be covered. **Not closed:** a staff member who
  creates a customer or partner relationship for themselves (see "Relationship bootstrap" below). The
  household path is guarded; the organization-invitation path is a recorded residual.
- **Withheld keys:** retired (D5). No migration (0041 not created; ledger still ends at 0040); no
  seed, role-permission or household-permission count changes, so the identity census
  (`seeds.integration.test.ts`) needs no edit and passes unchanged.
- **Checks (real numbers):** `platform/auth` 168 tests (13 files); `apps/api` unit 662 (39 files);
  `domains/customer-identity` unit 201 (19 files) and integration 277 (23 files, includes the grant
  naming test and the seeds census); `apps/api` full integration 485 passed + 1 todo (58 files);
  `platform/database` integration 54 (6 files, migration gate); `pnpm test` all 70 tasks;
  `pnpm lint` and `pnpm typecheck` all tasks green; `pnpm test:architecture` 27; `contracts:validate`,
  `db:validate`, `workspace:validate`, `bundles:check` OK.
- **Review focus for the reviewer:** (1) `authorize` now passes the provider's authentication facts to
  the request an authoriser decides (D2), which every `Authorizer` implementation can now see;
  (2) D4's order (relationship before staff grant); (3) the error catalog change on 85 operations (D6a).

## Review chain and completion (2026-11-10)

Independent HIGH review (read-only, detached at `cf897a89`): **ACCEPTED WITH NOTES** — no bypass found across routes, streams, probes, resource functions and handler calls; `roleKind` proven mechanical by seeding a brand-new staff role with no code change; 12 of 12 malformed-decision shapes failed closed; the four uncovered stub-table routes proven refused on the real stack. Its one Major was the pre-existing relationship bootstrap, fixed and recorded as above. Independent security review (detached at the same head): **no High or Medium**; a 132-route sweep showed a weak staff session never succeeding where a stranger fails, and the restored 7 keys gated everywhere with nothing written on refusal.

Fix round `1387ce85` (lead read passed): the household self-grant guard (the reviewer's exact chain now dies at the grant with 403 and zero rows, replay included; unrelated-household and other-staff grants unaffected), read-once in the wrapper with the facts snapshot (the stateful-getter and mutated-facts probes now 503/401 with nothing written), `strength_refused` counted before `allow`, the bare-allow own-context pin, the new-staff-role case, and exact refusal codes in the whole-table test. The fix range was verified by the security reviewer on the real stack: verdict one Low — the household-join-after-grant reopening, recorded above and in OD-SEC-H-S1-01's row (this commit).

Evidence at `1387ce85`: platform/auth 171, apps/api unit 662, apps/api full integration 488 + 1 todo, customer-identity 201 + 279 (census unchanged), contracts:validate 135 unchanged (this round touched no contracts), architecture 27, lint 85/85, typecheck 83/83.

# Technician session age (server enforcement) - plan

Not a catalog row: a security mechanic. **Source:** founder round 10, decision 3 (2026-11-09),
`docs/execution/wave-3/founder-decisions-needed.md` section 8; value from OD-HO-001-04 item 7
(12 hours, never invented here). **Closes** FIX-TECH-001 hand-off H-4. **Mechanism:** the staff
precedent, FIX-SEC-004 (`platform/auth/src/recent.ts`, `apps/api/src/http/pipeline.ts`).

## Decisions

- **D1. The rule.** `SESSION_AGE_RULES` gains `technician` = `TECHNICIAN_SESSION_MAX_AGE_MS`
  (12 h = 720 min). Same helper (`requireSessionWithin`), same refusal (`AUTH_SESSION_TOO_OLD`, 401,
  not retryable), same fail-closed reading, same pipeline position (age first). The client already
  handles that code for the staff console and requests 720 minutes (`TECHNICIAN_SESSION_MINUTES`).
- **D2. Which routes (my design decision).** The technician *self* surface: the routes whose
  permission is a `technician.self.*` key, which are `getMyTechnician`, `createTechnicianProfile` and
  `submitTechnicianProfile`. They are the only routes only a technician-role person uses. Not
  covered, on purpose: contractor-administrator routes (an administrator's own 12 hours is
  OD-CON-001-01, a separate decision), `contractor.read` routes the technician role shares with
  administrators, staff routes (own rule), homeowner routes (30 days).
- **D3. No factor requirement.** The technician rule is age only; technicians sign in with one factor.
- **D4. Declaration.** `apps/api/src/routes/supply.ts` derives `access.sessionAge: 'technician'` from a
  permission key starting `technician.self.` (no opt-in flag); the route-error list gains `AUTH_SESSION_TOO_OLD` automatically
  (`route-errors.ts`). `staff-routes.test.ts` asserts the key pattern over the whole composed table (a route mounted in any
  module) and includes a negative probe: an unflagged `technician.self.*` route is reported.
- **D5. Docs.** ADR-0014 dated note (2026-11-09); H-4 row closed in the FIX-TECH-001 plan; READMEs.

## Tests, and what breaks them

| Claim | Test | Break by hand |
|---|---|---|
| The limit is 720 minutes, a closed rule | `platform/auth/src/recent.test.ts` "the technician limit is 12 hours" | change the constant |
| At the limit passes, a minute past, 29 days, missing or unreadable start refused | `recent.test.ts` technician cases | change `<=`/limit, or drop fail-closed |
| 9-hour session passes technician rule, fails staff rule | `recent.test.ts` | make technician = staff |
| Pipeline refuses before the handler runs; fresh passes | `apps/api/src/http/step-up.test.ts` "technician session age" | make the pipeline use the staff limit for every rule |
| Exactly the three self routes declare it; no staff or other route | `apps/api/src/staff-routes.test.ts` | remove the key derivation |
| The rule name is closed | `apps/api/src/http/router.test.ts` | accept any string |
| Real stack: 13 h and 29-day tokens get 401 on all three routes with no write; 11 h passes; administrator surface unaffected | `apps/api/src/supply-routes.integration.test.ts` | remove the declaration |

## Not done

No change to staff, homeowner or administrator routes; no new error code (the staff code is reused);
no provider-side change (the client already requests 720 minutes); no cut-off of a removed technician
(a separate control, as for staff).

**Recorded residual.** The technician role also reaches the shared `contractor.read` routes with any
session age; the administrator surface's own enforcement follows OD-CON-001-01's server-side decision
when it comes.

## Reviews (completion)

Independent review (HIGH tier, combined correctness and security): **CHANGES REQUIRED** — the one blocker was the guard resting on an opt-in flag: the reviewer's probe proved an unflagged future `technician.self.*` route would accept a 30-day token, the exact bypass this change closes. Fixed at `de061dd0` the mechanical way: the rule derives from the permission key itself, a whole-table test requires it for every route whose key matches, and the probe is now a real negative test; the ADR-0014 note describes the mechanics. Boundaries (the inclusive 12-hour edge mirroring staff), the refusal semantics, the untouched homeowner/staff/administrator surfaces and the three-operation contract change were all verified by execution. The recorded residual stands: the technician role reaches the shared `contractor.read` routes with any session age until OD-CON-001-01's server-side half is decided. Lead read of the fix diff passed. Coverage: pre-flight + CI gate (owner decision 2026-11-08).

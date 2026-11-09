# FIX-CON-003 - Implementation Plan (Technician roster) - BLOCKED, hand-off recorded

**Requirement:** `docs/requirements/wave-3/FIX-CON-003.md` (Wave 3, sequence 12, P0). Review tier STANDARD.
**Branch:** `req/FIX-CON-003-technician-roster` from `origin/main` at `4fb283ed`.

## 1. Check before building

| Source | Finding |
| --- | --- |
| Roster list route | **Missing.** `contracts/api/openapi.yaml` has `/api/v1/contractors/{contractorId}/technicians` with `post` (`inviteTechnician`) only, and `/contractors/{contractorId}/technicians/me` (`getMyTechnician`, the caller's own record). `apps/api/src/routes/supply.ts` registers the same two. No operation lists the technicians of a contractor |
| Detail route | `GET /api/v1/technicians/{technicianId}` (`getTechnician`), plus `/skills`, `/eligibility`, `/credentials`, `/service-zones`, `/availability`, exist, but each needs a technician id the app cannot obtain without a list |
| Client-side workaround | None acceptable: the id list cannot come from `getContractor` (id, legal_name, version only) or from memberships (person-level, opaque role keys), and the client must not filter by organization |

## 2. Decision

| ID | Topic | Adopted | Alternatives |
| --- | --- | --- | --- |
| D-1 | Missing list route | STOP per the lane rules: no contract or API change here. Hand-off: add `listTechnicians` (`GET /api/v1/contractors/{contractorId}/technicians`, permission `technician.read` or `technician.list`, organization confirmed by Supply before the permission as `getContractor` does, paged, same `TechnicianResponse` items) to FIX-SUP-002 by amendment or as a small follow-up requirement owned by `platform`; then FIX-CON-003 builds on it | Build against a guessed route (refused) |

## 3. Design once unblocked (not built)

- Roster route `/technicians` and detail `/technicians/[id]` in `apps/contractor`, reusing `Protected`, `AppShell`, `StateView`, `useLoad`, reporting; nav row in `NAV` with `roles: ['contractor_admin']`.
- Status copy: a closed table keyed by the `TechnicianResponse.status` enum with a pinning test that fails when the OpenAPI enum and the table differ; no invented values.
- Technician-role users: nav hidden, server refuses, 403 renders the shared forbidden state. Empty roster: calm empty state.
- Tests: unit (copy/table pinning), e2e per `con-001-context.spec.ts`, axe on roster and detail; each key rule broken by hand once.

## 4. Evidence / Completion

Evidence: pending. Completion: pending (blocked on D-1).

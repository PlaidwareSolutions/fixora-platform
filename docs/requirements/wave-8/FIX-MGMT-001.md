# FIX-MGMT-001 - Privileged authentication/session shell

**Status:** IN PROGRESS
**Wave:** 8 - Operations Hardening
**Sequence:** 06 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`). First in lane C; may start beside lane A (OD-W8-02).
**Priority:** P0
**Owner:** platform
**Participating domains:** Customer & Identity (current user and permissions)
**Client applications:** Management
**Dependencies:** FIX-OPSW-001, FIX-SEC-002, FIX-SEC-004, FIX-ID-005, ADR-0013, ADR-0014, ADR-0015; live: FIX-SEC-005 (approved, W8-C3); a management role: OD-0012-3 (ADR-0012, via OD-W8-03)
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); `docs/requirements/wave-2/FIX-OPSW-001.md`, `docs/requirements/wave-2/FIX-SEC-004.md` and their records; ADR-0013 (with the amendment of 2026-11-07, option C), ADR-0014, ADR-0015; `platform/security/edge/baseline.json`; `docs/runbooks/staff-second-factor.md`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

> **Rule R-1 applies to this application too** (ADR-0015 covers `management-web`): the shell may be built and proven on stubs, but no administrator uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Give the Management application the front door FIX-OPSW-001 gave Operations: only a signed-in staff account the server approves gets in, with two factors, the 8-hour staff session, the recent sign-in for power actions, safe drafts and a shell that every later Management screen sits inside.

## User / Actor

Fixora staff holding Management permissions (today `platform_admin`).

## Preconditions

- Every dependency is DONE (they are).
- OD-W8-28 decided or its placeholder accepted (copy the gate).
- OD-0012-3 (ADR-0012: a distinct read-mostly `management` role, "blocks FIX-MGMT-001") answered through OD-W8-03 in founder round 23 (2026-11-27): not now. No `management` role is seeded and the gate admits `platform_admin` only.

## Primary Flow

1. An access gate in the root layout (the `gate()` pattern of `apps/operations/src/lib/gate.ts`): sign-in configured, session state, `GET /api/v1/me` and `GET /api/v1/me/permissions`; nothing renders until the server says yes.
2. The second-factor enrolment and challenge screens of FIX-SEC-004 Part 3, reused or shared (OD-W8-28).
3. The shell: navigation from the effective permissions (ADR-0012 R19), never role names; `/manage` home with no data.
4. Safe drafts in memory above the gate, cleared on sign-out and on a denial (the A-43 pattern).
5. Health route, security headers and the content security policy as `apps/operations` has them.

## Business Rules / Invariants

- Pages hold no data; protected data comes only through the API, which authorises it (`apps/operations/README.md`, "Pages hold no data").
- "No secret re-display" (section 17).
- The client decides nothing about who is staff; it shows the server's answer.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

`getCurrentUserContext`, `getPermissions`, `confirmRecentSignIn` (existing).

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None. `.env.example` names the public values the shell needs; the manifest carries them when the owner sets them (OD-W8-13).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-only for authoritative actions: "If disconnected, all mutation controls become unavailable. After reconnect, refetch the current version before allowing edits or activation" (specification section 11).
- Every high-impact change states what it will change, asks for a reason and confirmation (section 17), and is idempotent with an expected version; a conflict refetches.
- Accessibility, analytics (section 15, actor and action accountability) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [ ] A non-staff account, an account without a second factor and a session older than the staff limit are each refused, in browser tests against the stubbed API and provider.
- [ ] Nothing of the application renders outside the gate, including for an unknown path.
- [ ] No secret, session or permission list is stored in browser storage.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Every Management screen (later rows).
- The backend-for-frontend (FIX-SEC-005).
- Hostnames and Cloudflare Access (OD-W8-13).

## Hand-offs Carried In

- OD-OPSW-001-01 and -02 (hostnames, CORS and the provider allow-list) are open (`docs/execution/wave-2/founder-decisions-needed.md`); for `management-web` they are OD-W8-13.
- FIX-OPSW-001 F2: "a page holds no data, protected data comes only through the API ... FIX-OPSW-005 and later must follow it" (`docs/implementation/FIX-OPSW-001-plan.md`).

## Open Decisions

OD-W8-03 (with the carried OD-0012-3), OD-W8-13, OD-W8-26, OD-W8-28.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

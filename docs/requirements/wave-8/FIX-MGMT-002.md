# FIX-MGMT-002 - Market/service-region management

**Status:** READY
**Wave:** 8 - Operations Hardening
**Sequence:** 08 of 30 (approved, founder round 23 (2026-11-27); see `docs/execution/wave-8/execution-sequence.md`).
**Priority:** P0
**Owner:** platform
**Participating domains:** Home Intelligence (geography)
**Client applications:** Management
**Dependencies:** FIX-MGMT-001, FIX-HOME-006
**Required reading:** Management App Specification (`docs/03-apps/management-app-specification.md`); Client Experience Standard (`docs/03-apps/client-experience-standard.md`); `apps/management/README.md`; the FIX-OPSW-001 record (the gate pattern); journey 4 ("Configure Market"); Home Intelligence Domain Specification (geography) with the amendment of 2026-11-26; `docs/implementation/FIX-HOME-006-plan.md`; `docs/implementation/home-market-after-coverage-change-plan.md`; `docs/01-business/founder-decisions/FD-01-launch-corridor.md`; `docs/execution/wave-8/outline.md`; `docs/execution/wave-8/founder-decisions-needed.md`

> Early draft from the Wave 8 outline (`docs/execution/wave-8/outline.md`). **READY for planning: the owner approved the Wave 8 sequence in founder round 23 (2026-11-27), and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 7 drafts did.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W8-C1, approved in founder round 23 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W8-nn` stub in `docs/execution/wave-8/founder-decisions-needed.md` with a fail-closed placeholder.

> **Rule R-1 applies** (`apps/operations/README.md`): this screen may be built, merged and proven on stubs, as FIX-OPSW-005 was, but no staff member uses real data in it before FIX-SEC-005 (correction W8-C3, approved in founder round 23) is merged and its live proof is recorded.

## Business Objective

Let administrators see and maintain markets, service regions, their ZIP coverage lists and communities through the governed geography commands, including re-applying a region's list so homes created before their ZIP was covered get their market.

## User / Actor

Staff holding `geography.manage` (and `waitlist.read-demand` for demand, under OD-W8-11).

## Preconditions

- Every dependency is DONE.
- OD-W8-09 decided or its placeholder accepted (existing markets only).
- OD-W8-11 decided in founder round 23 (2026-11-27) (a): no waitlist count is shown until the founder names a minimum count; the minimum is not named, so no demand count is shown.

## Primary Flow

1. `/manage/markets`: markets and their regions and communities (`listMarkets`).
2. Rename a market or update its time zone (`updateMarket`), rename a region (`renameServiceRegion`), open or close it (`openServiceRegion`, `closeServiceRegion`), rename a community (`renameCommunity`).
3. Replace a region's ZIP list (`updateServiceRegionCoverage`) with the change shown as added and removed ZIPs before confirmation; re-applying the current list is offered as the documented repair for homes with no market (plan M5).
4. Waitlist demand (`getWaitlistDemand`) only as OD-W8-11 allows.

## Business Rules / Invariants

- "Market configuration should not hardcode unapproved commercial/risk thresholds" (journey 4).
- A coverage change re-resolves only homes with no market; a removal keeps recorded markets (FIX-HOME-006 D2 as amended).
- Which markets open is the founder's (Constitution section 33).

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The access gate admits only a staff account the server approves (FIX-MGMT-001); every action is authorized by its route with the staff factor and session rules and, for power actions, a sign-in within 15 minutes; the client hides what the server refuses and never grants.

## API Contracts

`listMarkets`, `updateMarket`, `renameServiceRegion`, `updateServiceRegionCoverage`, `openServiceRegion`, `closeServiceRegion`, `renameCommunity`, `getWaitlistDemand` (all existing under `/api/v1/manage/`).

## Events Published

None (the server publishes).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

- Online-only for authoritative actions: "If disconnected, all mutation controls become unavailable. After reconnect, refetch the current version before allowing edits or activation" (specification section 11).
- Every high-impact change states what it will change, asks for a reason and confirmation (section 17), and is idempotent with an expected version; a conflict refetches.
- Accessibility, analytics (section 15, actor and action accountability) and observability are set by the plan against OD-W8-26.

## Acceptance Criteria

- [ ] Every geography operation that exists can be done from the screen against the stubbed API.
- [ ] A coverage change shows the added and removed ZIPs before it is sent and the server's answer after.
- [ ] With OD-W8-09 on its placeholder there is no create or activate control; with OD-W8-11 on its placeholder no demand count is shown.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Creating or activating a market or creating a region (no command exists; OD-W8-09, follow-up HMC-F2).
- The homeowner's address edit (a homeowner screen over `updatePropertyAddress`, not a staff screen).
- Market analytics (FIX-MGMT-011, W8-C10).

## Hand-offs Carried In

- FIX-VS-004 finding 1: "A home created before its ZIP was covered never gets a market ... Needs a re-resolution on coverage change and an address edit" (`docs/implementation/FIX-VS-004-plan.md`, section 10.6); the re-resolution merged; the repair is "A `platform_admin` re-applies the region's current list" (`docs/implementation/home-market-after-coverage-change-plan.md`, M5).
- HMC-F2: "The requirement that adds a market-status or region-creation command must apply the M1 rule in that command" (same plan, M8).
- HOME6-F2: minimum cell size for waitlist demand (`docs/execution/wave-1/backlog.md`): OD-W8-11.

## Open Decisions

OD-W8-09, OD-W8-11, OD-W8-26.

Register: `docs/execution/wave-8/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-OPSW-001 and FIX-OPSW-005 records: plan recorded, independent review at tier HIGH (staff authority and protected data), `/security-review` before ready, CI on the exact head, contracts and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

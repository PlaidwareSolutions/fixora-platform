# Wave 3 early start: hand-over

**Status:** in progress, batteries re-running. **Reports to:** the Wave 2 lead. Nothing here is merged, ready or DONE. The owner has been asked nothing.

| Item | Branch | PR | Head | State |
| --- | --- | --- | --- | --- |
| Planning drafts | `docs/wave-3-plan` | #230 | see PR | All 25 requirement files, sequence, decision list. All DRAFT. Catalog unchanged |
| FIX-SUP-001 | `req/FIX-SUP-001-supply-foundation` | #231 | `e45a9f7` | Built, reviewed, re-run of battery and CI under way |
| FIX-SUP-003 | `req/FIX-SUP-003-supply-state-machines` | #232 | `7d556f2` | Built, reviewed, stacked on #231; battery queued |

Merge order: #230 first. The progress metrics tool reads requirement files, and a merged implementation commit needs its file; set each requirement's status on its branch at merge, it is DRAFT now. Then #231, then retarget #232 to `main` before deleting the SUP-001 branch.

Migration: `0029_supply-foundation.sql`, the only one. FIX-SUP-003 has none. The system-actor registry is unchanged.

## Check before building

Nothing stops FIX-SUP-001 or FIX-SUP-003. OD-W3-07 does not block the schema or invariant 4: see `founder-decisions-needed.md` section 1.

## Blocked

Nothing in scope. Recording a revoked credential waits on OD-SUP-003-01.

## Built behaviour to expect

With no active policy, requirement set, Identity membership or block query, nobody is eligible and nobody activates. FIX-SUP-002 supplies those. It also inherits the obligations in its requirement draft.

## Decisions needed

See `founder-decisions-needed.md` section 2. The ones that shape later work: OD-W3-07 with the R9 amendment and OD-SUP-001-02 (they gate FIX-SUP-002); OD-SUP-003-01 and 02 (before any real technician); W3-C1 to W3-C5.

## Accept or drop at merge

Two dated amendments in `docs/04-domains/04-marketplace-supply.md`, and the plan decisions the reviews singled out: FIX-SUP-001 D-5, D-24, D-25; FIX-SUP-003 D-2, D-3, D-7, G-5.

## Worktrees to remove afterwards

`fixora-w3plan`, `fixora-sup001`, `fixora-sup003`, `fixora-sup001-review`, `fixora-sup003-review`.

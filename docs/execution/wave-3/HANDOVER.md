# Wave 3 early start: hand-over

**Status:** at hand-over. **Reports to:** the Wave 2 lead. Nothing here is merged, ready or DONE. The owner has been asked nothing.

| Item | Branch | PR | Head | CI on the head | Battery on the head |
| --- | --- | --- | --- | --- | --- |
| Planning drafts | `docs/wave-3-plan` | #230 | see PR | see PR | Not applicable. All 25 requirement files, sequence, decision list, all DRAFT. Catalog unchanged |
| FIX-SUP-001 | `req/FIX-SUP-001-supply-foundation` | #231 | `e45a9f7` | Pass, after one re-run of the failed job | 16 of 16 on run 3. Run 1 failed PostgreSQL 18, run 2 failed local integration; see below |
| FIX-SUP-003 | `req/FIX-SUP-003-supply-state-machines` | #232 | `7d556f2` | Pass | 16 of 16, stacked on #231 |

Both code heads were branched from `main` at `af4963a`. Completion evidence is here, not in the plans, so the tested heads stay unchanged.

## Failures along the way

- FIX-SUP-001 battery run 1, PostgreSQL 18: Trust & Risk hit a 60-second hook timeout, then later packages refused to run. The Mac slept in that window, the likely cause, not proven. The Supply suite passed 45 of 45. Later runs used `caffeinate`.
- FIX-SUP-001 battery run 2, local integration: `apps/api` `idempotency.integration.test.ts` got a 401 twice. **Unexplained.** The branch changes nothing under `apps/`, the test uses a fixed fake token, and it passed on PostgreSQL 18 in the same run, in run 1, in run 3 and on FIX-SUP-003.
- FIX-SUP-001 CI, first attempt: `ho-004-intake.spec.ts` axe `document-title`; passed on re-run of the failed job. Not diagnosed.
- FIX-SUP-003 CI at `d12c312`: Diagnosis `release-gate.test.ts` matched the factory name. Real; Turbo's cache hid it locally. Fixed by renaming ours, plan section 10.

Merge order: #230 first. The progress metrics tool reads requirement files, and a merged implementation commit needs its file; set each requirement's status on its branch at merge, it is DRAFT now. Then #231, then retarget #232 to `main` before deleting the SUP-001 branch.

Migration: `0029_supply-foundation.sql`, the only one. FIX-SUP-003 has none. The system-actor registry is unchanged.

## Check before building

Nothing stops FIX-SUP-001 or FIX-SUP-003. OD-W3-07 does not block the schema or invariant 4: see `founder-decisions-needed.md` section 1.

## Blocked

Nothing in scope. Recording a revoked credential waits on OD-SUP-003-01.

## Built behaviour to expect

With no active policy, requirement set, Identity membership or block query, nobody is eligible and nobody activates. FIX-SUP-002 supplies those. It also inherits the obligations in its requirement draft.

## Decisions needed

See `founder-decisions-needed.md` section 2. The ones that shape later work: OD-W3-07 with the R9 amendment and OD-SUP-001-02 (they gate FIX-SUP-002); OD-SUP-003-01 and 02 (before any real technician); W3-C1 to W3-C5. *Update 2026-11-07:* the sequence and outline are approved; OD-SUP-001-02 and OD-W3-07 are decided (rounds 6 and 7); W3-C1 is applied as `FIX-ID-007`; W3-C2 to W3-C5 stay proposals; OD-SUP-003-01 to 03 were adopted by the lead, not decided by the founder.

## Accept or drop at merge

Two dated amendments in `docs/04-domains/04-marketplace-supply.md`, and the plan decisions the reviews singled out: FIX-SUP-001 D-5, D-24, D-25; FIX-SUP-003 D-2, D-3, D-7, G-5.

## Worktrees to remove afterwards

`fixora-w3plan`, `fixora-sup001`, `fixora-sup003`, `fixora-sup001-review`, `fixora-sup003-review`.

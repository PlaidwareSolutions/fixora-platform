# Founder Round 16: Optimistic Interims for Counsel-Bound Items

| Record | |
| --- | --- |
| Date | 2026-11-14 |
| Decided by | The owner (founder decision interview, round 16) |
| Related | Counsel round 14 (`counsel-round-14.md`), round 15 (`founder-round-15.md`), OD-W3-01/02/03/09, OD-W2-04, OD-W2-09, OD-0010-1 |

Counsel approved every approach and implemented safe default in round 14 and owes only concrete values and wording. The owner decided not to hold the build on those returns: each gets an owner-set **interim**, clearly labeled, carried as a governed policy version or gated draft, and **superseded by counsel's answer when it arrives**. The owner adopted the recommended option on all four questions.

## The standing policy

- **Scope of interims:** Development, Staging and the internal alpha (the founders' own use). Real invited users and real customer data stay behind the existing counsel-approval gates: a release composition still refuses interim wording, lists and templates, and no customer media flows to the AI provider before counsel confirms the terms.
- **Supersession:** when counsel or the broker returns a value, the interim version is retired and the returned value activated through the same governed mechanism. Every interim artifact carries the label "INTERIM — pending counsel review".
- **Mechanics note:** activating a policy version on Staging requires an approver other than its creator (OD-0010-1, ADR-0010 PE-19), so Staging activation waits for the second platform-administrator human — folded into the owner's activation session. Development may be self-approved by the sole holder with a recorded reason.

## Decisions

### OD-W3-02 and OD-W3-03 — interim credential list and insurance minimums — INTERIM ADOPTED

The interim credential list is the published Texas licensing requirements for the launch trades (TDLR and TSBPE license types), researched and committed as a cited evidence file in the style of the background-check table; counsel and the broker confirm completeness later. Interim general-liability minimums: $1,000,000 per occurrence / $2,000,000 aggregate. No real technician is activated on interim values.

### OD-W3-01 — interim contractor agreement — INTERIM ADOPTED

An agreement version labeled "INTERIM — pending counsel review", drafted by engineering and reviewed by the owner before activation, active in test environments so onboarding flows and the FIX-VS-003 Part 2 proof work end to end. No real contractor ever sees or accepts interim wording; counsel's wording arrives as the next governed version.

### OD-W2-04 remainder — interim safety wording — INTERIM ADOPTED

Owner-reviewed interim stop-answer mappings, recommendation-code list and result templates, active in test environments. The release gate for invited users is unchanged: an empty counsel-approved list still approves nothing.

### OD-W2-09 — Anthropic vendor terms — OWNER SELF-REVIEW

Engineering prepares a checklist of Anthropic's published commercial terms against the five written criteria (US processing, a data-processing agreement, no training on inputs, a documented deletion route, a modelable price); the owner reviews and accepts the terms directly. Only synthetic test media flows until counsel confirms. This unblocks FIX-VS-002's real-provider half.

### OD-W3-09 — document retention — NO INTERIM NEEDED

The fail-closed default (keep everything, delete nothing) blocks no feature and is itself the safe optimistic assumption. Counsel's retention value lands later through the retention registry.

## What this does not change

- OD-W3-01 classification approach, the erasure semantics (OD-0011-2), the export approach (OD-W2-08) and the deletion-protocol defaults remain counsel-approved as recorded in rounds 14 and 15.
- The queued counsel confirmations (privileged closure opens a deletion request; the round-15 values) still go to counsel — as confirmations, not blockers.

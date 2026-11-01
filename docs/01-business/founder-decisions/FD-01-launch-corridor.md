# FD-01 Launch Corridor and Initial Communities

| Record | |
|---|---|
| ID | FD-01 |
| Register timing | Required before pilot (`master-business-plan.md` section 16) |
| Decided | 2026-11-01 |
| Decided by | Founder (Nawaz) |
| How | Structured interview: each question gave the background, the options and their trade-offs; the founder chose one option per question |
| Status | DECIDED; the two pilot communities are still to be named (follow-up F-1) |

## Background

The business plan already set the direction: "Launch corridor -> Greater Houston -> Texas -> beyond", "winning the neighborhood before widening the map and launching one ZIP/trade cluster at a time" (`master-business-plan.md:151-153`), with a pilot in "1-2 communities" (`:514-515`, `:1024-1027`). The architecture holds markets as data: "Fixora must not encode 'Houston' as an assumption" (`docs/02-architecture/revised-roadmap.md:302`), and "Market configuration MUST NOT require source-code forks" (`docs/02-architecture/day4-target-architecture.md:2081`). This decision therefore sets data and business direction; it changes no architecture.

## Decision

1. **Corridor.** The launch corridor is West / Southwest Greater Houston: Katy, Fulshear, Richmond and Sugar Land (Fort Bend County and the neighbouring parts of Harris and Waller counties).
2. **Pilot shape.** The pilot runs in two communities in that corridor: one newer master-planned community with an HOA and one established neighbourhood.
3. **Spacing.** The two communities are in the same corridor, close enough for the same technicians to serve both.
4. **Shortlist criteria.** Candidate communities are ranked by: an HOA or community partner willing to promote Fixora; licensed, insured supply available within a short drive; similar housing stock (few builders and eras); and the founders' or advisers' personal network in the community.
5. **Naming deadline.** The two communities are named before Wave 3 supply onboarding begins. Waves 1 and 2 are built and tested against a placeholder market in the corridor.
6. **Service-zone shape.** A service zone is defined as a list of ZIP codes for now; drawn map boundaries may be added later.
7. **Out-of-area homeowners.** A homeowner outside the open zones can create an account and join a waitlist for their area; the waitlist is demand evidence for expansion decisions. Keeping their details follows the consent rules of FD-14.

## Options considered

| Question | Options offered | Chosen |
|---|---|---|
| Kind of pilot community | Newer master-planned; established neighbourhoods; one of each | One of each |
| Specific communities | Shortlist later; Aliana (named only in a segmentation example, `holistic-business-capabilities.md:1150`); founder names them | Shortlist later |
| Service-zone shape | ZIP list now, maps later; drawn map areas; radius from a centre | ZIP list now, maps later |
| Out-of-area homeowner | Waitlist; account without service; turned away | Waitlist |
| Spacing of the two communities | Same corridor; separate parts of the metro | Same corridor |
| Side of Greater Houston | West / Southwest; North; South / Southeast; decide later | West / Southwest |
| Shortlist criteria (several allowed) | HOA or community partner; supply available; similar housing; personal network | All four |
| When to name the communities | By Wave 3 supply; by the Wave 0 exit; before the pilot | By Wave 3 supply |

## Consequences (engineering reading)

- **Wave 1 seed data.** Home Intelligence's Market, ServiceRegion and Community records (`docs/04-domains/02-home-intelligence.md:41-43`; FIX-HOME-001 to 005) are seeded with one placeholder market for the corridor, in Texas, time zone America/Chicago. The time zone is market data, never a code constant.
- **Property onboarding.** FIX-HO-002 and FIX-VS-001 check a homeowner's address against the open zones and offer the waitlist when it is outside them. The waitlist is new scope for those requirements; no catalog requirement names it yet.
- **Service zones.** Marketplace & Supply's ServiceZone (`docs/04-domains/04-marketplace-supply.md:50,90,110`; FIX-SUP-001 to 005, FIX-CON-007) is a ZIP-code list. The geospatial port `ServiceZoneEvaluator` (`docs/02-architecture/initial-deployment-specification.md:1905-1916`) answers "is this address in the zone" by ZIP first; polygons are a later, additive change.
- **Policy scope.** Policies scoped by jurisdiction and market (`docs/04-domains/08-trust-risk.md:88`) start with one jurisdiction, Texas, and one market. FD-06 (licences), FD-07 (insurance), FD-08 (background checks), FD-12 (pricing and refunds) and FD-15 (support hours, time zone) can now be decided for Texas and these counties.
- **Feature flags and events.** Flags target the market (`platform/feature-flags/src/state.ts`) and the event envelope carries `market_id`; both need only the seeded market's identifier. No Wave 0 code changes.

## Follow-ups

| ID | Follow-up | Owner | Needed by |
|---|---|---|---|
| F-1 | Shortlist and name the two pilot communities against criteria 4 | Founder | Before Wave 3 supply onboarding |
| F-2 | Geography and the market model have no requirement ID of their own (no FIX-GEO rows); place them, the waitlist and the seeded market in the Wave 1 requirements | Engineering, Wave 1 planning | When Wave 1 requirements are written |
| F-3 | Sales tax and other tax obligations for home services in the corridor (`master-business-plan.md:186`) | Founder with a tax adviser | Before the paid pilot (with FD-11, FD-12) |
| F-4 | The ZIP codes of each zone once the communities are named | Founder and operations | With F-1 |

## Counsel status

No legal review is needed for the corridor itself. Tax treatment (F-3) goes to a tax adviser. The waitlist's handling of personal data follows FD-14.

# Fixora Platform - Claude Engineering Instructions

> Day-4 capable, Day-1 operable.

## Authority
1. Founder/legal/commercial approved decisions
2. `docs/00-governance/architecture-constitution.md`
3. `docs/02-architecture/day4-target-architecture.md`
4. Approved ADRs
5. `docs/02-architecture/initial-deployment-specification.md`
6. `docs/03-apps/client-experience-standard.md`
7. `docs/04-domains/`
8. `docs/05-platform/`
9. App specifications
10. Master Requirements Catalog
11. Individual requirement
12. Matching Claude prompt
13. Local notes/comments

Lower-level sources may not silently override higher-level sources.

## Core Rules
- One monorepo; five clients + three backend deployables.
- Thirteen logical domains are ownership boundaries, not thirteen initial microservices.
- No cross-domain table writes or repository/infrastructure imports.
- State changes through owning-domain operations.
- Critical events use transactional outbox; consumers are idempotent.
- Vendor SDKs behind adapters.
- Authorization/policy server-side.
- Client/Redis/cache/search/analytics state is non-authoritative.
- Sensitive R2 objects private.
- Do not invent unresolved founder/legal/commercial thresholds.
- Material architecture changes require ADR.

## Process
Read the detailed requirement and required architecture sources, then the matching Claude prompt. Produce Phase 1 plan before editing. Implement only that requirement and minimum supporting work. Validate, test, update contracts/manifests/docs, and provide completion evidence.

Current phase: Wave 0 - Platform Foundation.
Execution order: `docs/execution/wave-0/execution-sequence.md`
Progress report: keep `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` current per Operating Manual section 24. DONE there means merged to `main`; a feature branch never marks itself DONE.
Approval and merge authority: `docs/00-governance/automation-risk-policy.md` (founder decision). LOW RISK work may be approved, marked DONE and merged automatically after independent review; HIGH RISK work needs the founder. Merging never authorizes deployment.

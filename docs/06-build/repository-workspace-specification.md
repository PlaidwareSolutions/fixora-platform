# FIXORA
# Repository & Workspace Specification

**Status:** Implementation baseline  
**Repository count:** 1  
**Repository:** `fixora`  
**Strategy:** TypeScript-first monorepo; exact framework/tool versions are pinned at repository initialization and changed by controlled dependency updates.

# 1. Objective

Create one workspace in which Claude can change a vertical slice atomically while architecture tests prevent cross-domain erosion.

# 2. Top-Level Layout

```text
fixora/
├── apps/
│   ├── homeowner/
│   ├── technician/
│   ├── operations/
│   ├── contractor/
│   ├── management/
│   ├── api/
│   ├── worker/
│   └── ai-worker/
├── domains/
│   ├── customer-identity/
│   ├── home-intelligence/
│   ├── diagnosis-ai/
│   ├── marketplace-supply/
│   ├── marketplace-fulfillment/
│   ├── service-execution/
│   ├── commerce/
│   ├── trust-risk/
│   ├── engagement/
│   ├── growth/
│   ├── operations/
│   ├── intelligence/
│   └── ecosystem/
├── platform/
│   ├── auth/
│   ├── database/
│   ├── events/
│   ├── outbox/
│   ├── queues/
│   ├── audit/
│   ├── policy/
│   ├── idempotency/
│   ├── observability/
│   ├── storage/
│   ├── ai/
│   ├── payments/
│   ├── notifications/
│   ├── realtime/
│   ├── geospatial/
│   ├── config/
│   ├── feature-flags/
│   ├── business-settings/
│   ├── security/
│   └── errors/
├── contracts/
│   ├── api/
│   ├── events/
│   ├── schemas/
│   └── generated/
├── packages/
│   ├── ui/
│   ├── design-system/
│   ├── auth-client/
│   ├── api-client/
│   ├── event-types/
│   ├── validation/
│   ├── observability/
│   ├── shared-types/
│   ├── eslint-config/
│   ├── tsconfig/
│   └── test-utils/
├── docs/
│   ├── architecture/
│   ├── domains/
│   ├── apps/
│   ├── adr/
│   ├── requirements/
│   ├── runbooks/
│   └── implementation/
├── tests/
│   ├── architecture/
│   ├── integration/
│   ├── contract/
│   ├── e2e/
│   └── failure/
├── scripts/
├── CLAUDE.md
├── package.json
├── pnpm-workspace.yaml
└── turbo.json
```

# 3. Workspace Tooling Baseline

Recommended initial baseline:

- Node.js current supported LTS pinned in repo.
- `pnpm` workspaces.
- Turborepo for task graph/caching.
- TypeScript strict mode.
- ESLint + formatting.
- Next.js for five web/PWA clients.
- Node/TypeScript API framework selected once during Wave 0; preserve domain/application/infrastructure layering independent of framework.
- PostgreSQL migration/query layer selected once during Wave 0.
- BullMQ over Redis.
- Vitest/Jest-equivalent unit/integration runner selected consistently.
- Playwright for browser E2E.
- OpenAPI contract validation.
- JSON Schema for canonical events.

Tool choice may be adjusted by ADR before repository initialization; architecture must not depend on a particular framework.

# 4. Package Naming

Internal packages use a consistent scope, for example:

```text
@fixora/ui
@fixora/design-system
@fixora/api-client
@fixora/auth-client
@fixora/event-types
@fixora/validation
@fixora/observability
@fixora/domain-customer-identity
...
```

Domain package names are not published externally.

# 5. Domain Internal Layout

```text
domains/service-execution/
├── domain/
│   ├── aggregates/
│   ├── entities/
│   ├── value-objects/
│   ├── state-machines/
│   └── errors/
├── application/
│   ├── commands/
│   ├── queries/
│   └── ports/
├── infrastructure/
│   ├── repositories/
│   └── projections/
├── contracts/
│   ├── public.ts
│   └── events.ts
├── tests/
└── manifest.yaml
```

`src/policies/` - the domain's code policy definitions (`definePolicy`), frozen from their first merge to `main` and checked by `ARCH_POLICY_PURITY` and the definition snapshot (ADR-0010 PE-17, PE-23).

# 6. Dependency Rules

Allowed:

```text
apps -> domain public contracts/application facade
apps -> platform
apps -> packages
domain -> own internals
domain -> other domain public interface only
domain -> platform abstractions
platform adapter -> vendor SDK
```

Forbidden:

```text
domain A -> domain B repository
domain A -> domain B infrastructure
domain A -> domain B tables
controller -> provider SDK
client -> database
client -> secret
```

Architecture tests enforce these rules.

# 7. Client Rules

All five clients use generated/typed API contracts. Business invariants stay server-side.

Homeowner and Technician are PWAs. Service worker/cache logic lives in client infrastructure modules and cannot become business truth.

Technician offline mutations carry operation ID/idempotency and expected version.

# 8. Environment Files

Committed templates:

```text
.env.example
apps/*/.env.example
```

Never commit:

```text
.env
.env.local
.env.production
provider secrets
private keys
production credentials
```

Typed config validates required variables at process startup.

# 9. Root Commands

Target command contract:

```text
pnpm install
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:architecture
pnpm test:integration
pnpm test:contract
pnpm test:e2e
pnpm build
pnpm dev
pnpm db:migrate
pnpm db:validate
pnpm contracts:validate
pnpm events:validate
```

Affected-project commands may optimize CI, but full checks remain available.

# 10. Generated Code

Generated clients/types go under `contracts/generated` or a generated package. Generated files are reproducible and not manually edited.

# 11. Documentation Placement

Authoritative implementation docs are version-controlled beside code.

Requirement files:

```text
docs/requirements/<wave>/<requirement-id>.md
```

Implementation plans:

```text
docs/implementation/<requirement-id>-plan.md
```

ADRs:

```text
docs/adr/ADR-####-short-title.md
```

# 12. Branching

Recommended:

```text
main
req/FIX-...-short-title
adr/ADR-...-short-title
```

Protect `main`. Require CI before merge.

# 13. Commit Convention

Requirement ID first:

```text
FIX-DIAG-002 add signed diagnostic upload
FIX-SVC-003 enforce scope-version approval conflict
```

# 14. CI Architecture Checks

CI must reject:

- Forbidden domain imports.
- Repository access outside owner.
- Direct cross-domain table access in command paths.
- Vendor SDK imports outside adapters.
- Unregistered canonical events.
- Circular domain dependencies.
- Missing manifest for domain changes.
- OpenAPI/schema breakage.
- Migration ordering errors.

# 15. Repository Definition of Done

Wave 0 repository foundation is done when all eight deployables compile/build, architecture tests run, contracts validate, root commands are documented and a trivial request can trace client -> API -> domain -> outbox -> worker.

# Amendment 2026-11-24: `packages/money` (FIX-COM-001; ADR-0018)

Recorded as ADR-0018's consequence for FIX-COM-001 (`docs/adr/ADR-0018-money-representation.md`, rule M-14, accepted by the owner on 2026-11-24). The text above is unchanged and reads together with this note. The `packages/` tree of section 2 gains one shared package, `packages/money` (`@fixora/money`, section 4 naming): the browser-safe money value (an integer count of minor units with an ISO 4217 currency code), its currency table, rates, rounding modes, fee split, allocation, exact decimal parsing and wire conversion. It has no runtime dependency and imports no domain, so the section 6 dependency rules hold unchanged: domains, platform packages, deployables and the five clients may depend on it, and no domain imports another to obtain money behaviour (ADR-0011 S2). Implementation record: `docs/implementation/FIX-COM-001-plan.md`.

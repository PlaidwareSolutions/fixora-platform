# FIXORA
# Wave 0 Execution Sequence

**Requirements:** 41

## Execution Method

```text
requirement
-> Claude prompt
-> review plan
-> implementation
-> tests / Definition of Done
-> merge
-> next requirement
```

Do not run all 41 in one Claude session.

## Ordered Sequence

| Seq | Requirement | Title | Dependencies |
|---:|---|---|---|
| 01 | `FIX-REPO-001` | Initialize pnpm/Turborepo monorepo | - |
| 02 | `FIX-REPO-003` | Create shared packages and TypeScript configuration | FIX-REPO-001 |
| 03 | `FIX-REPO-002` | Create eight deployable app workspaces | FIX-REPO-001, FIX-REPO-003 |
| 04 | `FIX-REPO-004` | Implement domain package skeletons and manifests | FIX-REPO-001, FIX-REPO-003 |
| 05 | `FIX-REPO-005` | Implement architecture dependency tests | FIX-REPO-004 |
| 06 | `FIX-PLAT-001` | Typed configuration and environment validation | FIX-REPO-003 |
| 07 | `FIX-PLAT-003` | Stable error taxonomy and error middleware | FIX-REPO-003 |
| 08 | `FIX-PLAT-002` | Structured logging and correlation context | FIX-PLAT-001, FIX-PLAT-003 |
| 09 | `FIX-DATA-001` | Provision PostgreSQL and logical schemas | FIX-PLAT-001 |
| 10 | `FIX-DATA-002` | Migration framework and validation | FIX-DATA-001 |
| 11 | `FIX-DATA-003` | Repository transaction foundation | FIX-DATA-002, FIX-REPO-004 |
| 12 | `FIX-SEC-001` | Secret management and browser-bundle guardrails | FIX-PLAT-001 |
| 13 | `FIX-PLAT-004` | Authentication provider abstraction and auth context | FIX-PLAT-001, FIX-PLAT-003 |
| 14 | `FIX-PLAT-005` | Authorization/permission framework | FIX-PLAT-004 |
| 15 | `FIX-SEC-003` | Audit event foundation | FIX-DATA-003, FIX-PLAT-004 |
| 16 | `FIX-PLAT-006` | Policy engine foundation | FIX-DATA-003, FIX-SEC-003 |
| 17 | `FIX-PLAT-007` | Feature flag foundation | FIX-PLAT-001 |
| 18 | `FIX-PLAT-008` | Provider adapter conventions | FIX-REPO-003 |
| 19 | `FIX-EVT-001` | Canonical event registry and schema validation | FIX-REPO-003 |
| 20 | `FIX-EVT-002` | Transactional outbox | FIX-DATA-003, FIX-EVT-001 |
| 21 | `FIX-EVT-004` | Consumer idempotency/dedupe foundation | FIX-DATA-003, FIX-EVT-001 |
| 22 | `FIX-DATA-005` | Redis namespace/cache/lock foundation | FIX-PLAT-001 |
| 23 | `FIX-EVT-003` | Outbox dispatcher and retry visibility | FIX-EVT-002, FIX-EVT-004, FIX-DATA-005 |
| 24 | `FIX-API-001` | API server and /api/v1 routing foundation | FIX-PLAT-001, FIX-PLAT-002, FIX-PLAT-003, FIX-PLAT-004 |
| 25 | `FIX-API-002` | OpenAPI contract pipeline | FIX-API-001 |
| 26 | `FIX-API-003` | Idempotency middleware/store | FIX-API-001, FIX-DATA-003 |
| 27 | `FIX-API-004` | Optimistic concurrency/version conflict standard | FIX-API-001, FIX-DATA-003 |
| 28 | `FIX-API-005` | Inbound webhook verification/dedupe framework | FIX-API-001, FIX-PLAT-008, FIX-DATA-003 |
| 29 | `FIX-API-006` | SSE foundation for selected status streams | FIX-API-001, FIX-PLAT-005 |
| 30 | `FIX-DATA-004` | R2 private object metadata and signed access | FIX-PLAT-001, FIX-PLAT-008 |
| 31 | `FIX-OBS-001` | Health/live/readiness endpoints | FIX-API-001, FIX-DATA-001, FIX-DATA-005 |
| 32 | `FIX-OBS-002` | Metrics/error tracking/tracing abstraction | FIX-PLAT-002 |
| 33 | `FIX-OBS-003` | Business workflow health metrics foundation | FIX-OBS-002, FIX-EVT-003 |
| 34 | `FIX-SEC-002` | WAF/rate-limit/Turnstile baseline | FIX-API-001 |
| 35 | `FIX-DEP-006` | CI pipeline and protected main branch | FIX-REPO-001, FIX-REPO-005 |
| 36 | `FIX-DEP-001` | Create Railway Development project and ten resources | FIX-REPO-002, FIX-PLAT-001, FIX-DATA-001, FIX-DATA-005 |
| 37 | `FIX-DEP-004` | Configure Cloudflare DNS/TLS/WAF routing | FIX-DEP-001, FIX-SEC-002 |
| 38 | `FIX-DEP-005` | Configure environment-isolated private R2 | FIX-DEP-001, FIX-DATA-004 |
| 39 | `FIX-DEP-002` | Create Railway Staging project and ten resources | FIX-DEP-001, FIX-DEP-005 |
| 40 | `FIX-DEP-007` | CD staging promotion and smoke checks | FIX-DEP-002, FIX-DEP-004, FIX-DEP-006, FIX-OBS-001 |
| 41 | `FIX-DATA-006` | Backup/restore runbook and restore drill framework | FIX-DEP-002, FIX-DATA-002 |

## Controlled Parallelism

After repository/shared contracts are stable, independent tasks may run in parallel. Never let two agents independently define the same API/event/database/shared contract.

## Wave 0 Exit Gate

- One deterministic monorepo.
- Five clients + three backend deployables build.
- 13 domain modules/manifests and architecture tests.
- Typed config/errors/logging/correlation/auth/authz/audit/policy/flags/adapters.
- PostgreSQL schemas/migrations/transactions; Redis; private R2.
- Event registry/outbox/dispatcher/consumer idempotency.
- API/OpenAPI/idempotency/concurrency/webhook/SSE foundations.
- Health/telemetry/workflow-health metrics.
- CI architecture gates.
- Railway Development + Staging ten-resource topology.
- Non-production Cloudflare routing/WAF and R2 isolation.
- Staging deployment/smoke flow.
- Backup/restore drill framework.

## Wave 1 Readiness Proof

Run a synthetic foundation path:

```text
test request
-> API request/auth context
-> platform transaction
-> audit + outbox
-> worker dispatch/consume
-> correlated logs/metrics
```

This proves the platform pattern without inventing a homeowner business feature.

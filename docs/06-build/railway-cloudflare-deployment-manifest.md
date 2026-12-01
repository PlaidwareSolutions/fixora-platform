# FIXORA
# Railway + Cloudflare Deployment Manifest

**Status:** Initial physical deployment baseline  
**Environments:** Development, Staging, Production  
**Railway projects:** 3  
**Services/resources per Railway project:** 10

# 1. Railway Projects

```text
Fixora Development
Fixora Staging
Fixora Production
```

No production database, Redis, secret or provider credential is shared with lower environments.

# 2. Services per Project

| Service | Type | Public ingress | Primary responsibility |
|---|---|---|---|
| `homeowner-web` | Web | Yes via Cloudflare | Homeowner PWA |
| `technician-web` | Web | Yes via Cloudflare | Technician PWA |
| `operations-web` | Web | Restricted public via Cloudflare | Internal operations |
| `contractor-web` | Web | Yes/authenticated via Cloudflare | Contractor portal |
| `management-web` | Web | Highly restricted via Cloudflare | Privileged management |
| `fixora-api` | API | Yes via Cloudflare | Transactional/query API |
| `fixora-worker` | Worker | No | Outbox/general jobs/scheduler |
| `fixora-ai-worker` | Worker | No | Media/AI processing |
| `postgres` | Data | No | Transactional system of record |
| `redis` | Data | No | BullMQ/cache/locks/ephemeral coordination |

# 3. Deployment Dependencies

```text
postgres ----\
redis --------> fixora-api
R2/config ----/

postgres ----\
redis --------> fixora-worker
providers ----/

postgres ----\
redis --------> fixora-ai-worker
R2/AI --------/

fixora-api -> five clients at runtime
```

Web clients may build independently but production readiness requires the compatible API contract.

# 4. Cloudflare Responsibilities

- DNS.
- TLS.
- WAF.
- CDN for safe static/public assets.
- Turnstile for selected abuse-sensitive unauthenticated flows.
- Private R2.
- Environment-aware host routing.
- Stronger controls for Operations and Management.

# 5. Illustrative Hostnames

Production:

```text
app.fixora.<tld>          -> homeowner-web
tech.fixora.<tld>         -> technician-web
ops.fixora.<tld>          -> operations-web
contractor.fixora.<tld>   -> contractor-web
manage.fixora.<tld>       -> management-web
api.fixora.<tld>          -> fixora-api
```

Development/staging use environment-prefixed or separate non-production hostnames.

Exact public domain is a deployment configuration decision.

# 6. Health Checks

Web clients:

```text
/health
```

API:

```text
/health/live
/health/ready
```

Workers expose health only through private/approved mechanisms if Railway requires an HTTP health endpoint.

Readiness checks dependencies needed to safely serve work. Liveness does not perform expensive dependency checks.

# 7. API Environment Variables

Representative categories:

```text
NODE_ENV
APP_ENV
SERVICE_NAME
SERVICE_VERSION
DATABASE_URL
REDIS_URL
AUTH_PROVIDER_*
R2_*
PAYMENT_PROVIDER_*
AI_PROVIDER_*
EMAIL_PROVIDER_*
SMS_PROVIDER_*
MAPS_PROVIDER_*
OBSERVABILITY_*
FEATURE_FLAG_*
```

Exact variable names are defined in typed config during Wave 0.

# 8. Worker Variables

General worker requires database, Redis, notification/payment/integration adapters and observability.

AI worker requires database, Redis, R2, AI provider configuration, media-processing limits and observability.

# 9. Client Variables

Only public/non-secret build/runtime configuration may reach browser bundles:

```text
PUBLIC_API_BASE_URL
PUBLIC_APP_ENV
PUBLIC_AUTH_CLIENT_CONFIG
PUBLIC_OBSERVABILITY_CLIENT_CONFIG
PUBLIC_TURNSTILE_SITE_KEY
```

No provider secret or database credential is ever exposed.

# 10. Secrets

Environment-separated secrets:

- Database/Redis generated connection credentials.
- Auth provider secrets.
- R2 access credentials.
- Payment API/webhook secrets.
- AI provider keys.
- Email/SMS keys.
- Maps keys where server-side.
- Observability tokens.
- Partner/integration secrets.

Rotate and least-privilege.

# 11. Networking

- PostgreSQL/Redis private.
- Workers private.
- API public only through intended ingress.
- Cloudflare fronts public HTTP surfaces.
- Provider webhooks enter dedicated API routes with signature verification.
- Internal service calls use private networking where supported.
- Management receives the strictest access posture.

# 12. R2

Private buckets or environment-isolated prefixes/buckets.

No production object namespace shared with development/staging.

Signed upload/read is authorized by API.

# 13. Build Mapping

| Repo app | Railway service |
|---|---|
| `apps/homeowner` | `homeowner-web` |
| `apps/technician` | `technician-web` |
| `apps/operations` | `operations-web` |
| `apps/contractor` | `contractor-web` |
| `apps/management` | `management-web` |
| `apps/api` | `fixora-api` |
| `apps/worker` | `fixora-worker` |
| `apps/ai-worker` | `fixora-ai-worker` |

# 14. Deployment Order

Typical:

```text
migration validation
-> backward-compatible migrations
-> API/workers
-> smoke checks
-> clients
-> post-deploy workflow checks
```

For compatible frontend-only changes, independent deployment is allowed.

# 15. Production Promotion

```text
merge main
-> CI
-> immutable build
-> Development/preview as configured
-> Staging
-> integration/E2E/smoke
-> approval
-> Production
-> health/business checks
```

# 16. Rollback

Application deploys must be reversible. Database changes use expand/migrate/contract so an app rollback remains compatible.

Feature flags are preferred for risky behavior rollout.

# 17. Scaling

- Web clients: HTTP concurrency.
- API: request rate/latency.
- Worker: queue depth/oldest age.
- AI worker: AI queue depth/duration/provider limits/CPU-memory/cost.
- PostgreSQL: tune/index/pool/vertical first.
- Redis: queue/memory/latency.

# 18. Scheduled Work

Initially executed by `fixora-worker` with idempotency and locking/leader protection.

Create a dedicated scheduler service only when operational evidence justifies it.

# 19. Backup/Recovery

Production PostgreSQL backup and restore testing is mandatory before paid production.

Redis is reconstructible.

R2 retention/deletion/legal-hold strategy must be configured.

# 20. Deployment Definition of Done

Each environment can deploy all eight code services; data services are private; health checks work; secrets are isolated; Cloudflare routes work; R2 signed upload works; migrations are controlled; logs identify service/version/environment; staging proves the critical smoke path before production.

# Amendment 2026-12-01: sections 14 to 16 in Production (FIX-DEP-008)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) and correction W11-C10 (founder round 28, 2026-11-28; outline section 11, wording closed at planning). The text above is unchanged and reads together with this note.

- **Section 14.** In Production the order is: migration validation and the migration plan, backward-compatible migrations applied by the API's pre-deploy step with the migration login, the API and the workers (each refusing to start while a migration its build carries is pending, `DATABASE_MIGRATION_PENDING`, and in Production also when the ledger holds one its build does not know, `DATABASE_MIGRATION_AHEAD`), smoke checks, clients. Development and Staging keep the FIX-DEP-007 order (`deploy/railway/README.md`, "Release order on Development and Staging"; OD-DEP-007-03).
- **Section 15.** "Approval" is a record of the owner's approval of one commit, added to `deploy/railway/promotions/production/` by a pull request the owner merges, and checked by `node scripts/railway/promote.mjs check`; "immutable build" stays open as OD-W11-07.
- **Section 16.** The rollback procedure is `deploy/railway/README.md`, "Production promotion and rollback (FIX-DEP-008)": redeploy the previous commit when no migration lies between; otherwise roll forward.

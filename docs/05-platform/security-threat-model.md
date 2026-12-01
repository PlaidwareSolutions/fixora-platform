# Fixora Security Threat Model (FIX-PROD-002)

**Status:** Part 1, the infrastructure half, written 2026-12-01 from the configuration on `main` and the
Production configuration of FIX-DEP-003 Part 1. The application half (the pilot journeys) is Part 2
and waits for the pilot's features (FIX-PROD-002 preconditions). Production does not exist yet
(OD-W11-03): every statement about Production describes `deploy/railway/production.json`,
`deploy/cloudflare/production.json` and `deploy/cloudflare/r2/production.json`, and is reviewed
again against the Production deployment as created (FIX-DEP-003 Part 2).
**Method (OD-W11-18 A):** STRIDE per trust boundary (Spoofing, Tampering, Repudiation, Information
disclosure, Denial of service, Elevation of privilege). Four severities: **Critical** (real personal
data or money exposed or changed by an outsider with no precondition), **High** (the same with one
precondition, or an insider reaching beyond their role), **Medium** (a control weakened, with no direct
exposure), **Low** (hygiene). Critical and High are fixed before the pilot or accepted in writing by
the owner, per finding; Medium and Low are tracked with an owner and a date. **No finding is accepted
until the owner accepts it.**
**Record:** `docs/implementation/FIX-PROD-002-plan.md`. No secret, token, ID or personal data appears
here.

## 1. The deployment

Ten Railway resources in one Production project (Deployment Manifest section 2): five Next.js web
clients, `fixora-api`, `fixora-worker`, `fixora-ai-worker`, PostgreSQL 16 and Redis. Public traffic
reaches the API and the three public web clients through Cloudflare on the product domain
(OD-W11-04); the two staff clients have no public address (ADR-0015 rule R-1). Private objects live
in one R2 bucket of Production's own account. The repository is public on GitHub; CI is GitHub
Actions. Engineering is an AI agent acting through tokens the owner creates (OD-W11-15).

## 2. Trust boundaries

| # | Boundary | Crossing | Where it is controlled |
| --- | --- | --- | --- |
| TB-1 | Internet to the Cloudflare edge | Browsers and webhook senders to the product hostnames | `platform/security/edge/baseline.json` (FIX-SEC-002), `deploy/cloudflare/production.json` |
| TB-2 | Edge to the Railway origin | Cloudflare to each public service's custom domain | Origin lock (ADR-0015, OD-SEC-002-07); Railway custom domains only, no Railway-generated domain (`RAILWAY_INGRESS`) |
| TB-3 | Railway private network | Services to PostgreSQL and Redis over `*.railway.internal` | No TCP proxy and no domain on either database (`RAILWAY_INGRESS`); references `${{postgres.DATABASE_URL}}`, `${{redis.REDIS_URL}}` only (`RAILWAY_VARIABLE_REFERENCE`) |
| TB-4 | Application to PostgreSQL | The API and workers' login; the migration login | FIX-DEP-008 D-2 (two logins), `platform/database/src/roles.ts` |
| TB-5 | Application to R2 | Server-signed links to browsers; the workers' bucket credential | `platform/storage`, FIX-DEP-005 D10, FIX-DIAG-009 section 3a |
| TB-6 | Inside the AI worker | The media tool (FFmpeg) on untrusted uploads | FIX-DIAG-009 whitelists and caps; switched off in Production (outline R-4) |
| TB-7 | Application to providers | Identity (Stytch), email, the AI provider | Adapters off in Production (`RAILWAY_PRODUCTION`, FIX-DEP-003 D-5); each switched on by FIX-PROD-008 |
| TB-8 | Secrets | Sealed Railway variables; keychain-held admin tokens | Manifests hold names only (`RAILWAY_VARIABLE_SEALED`, `RAILWAY_VARIABLE_SECRET`); FIX-SEC-001 scan |
| TB-9 | Repository and CI | Pull requests, Actions, the merge path to `main` and the deploy that follows | Branch protection on `main`; workflow permissions; FIX-DEP-008 promotion check |
| TB-10 | Operator access | The owner, engineering sessions, staff consoles | OD-W11-15; ADR-0015; FIX-SEC-004 |

## 3. Findings register (infrastructure)

Status values: **open** (no decision yet), **mitigated** (closed by code or configuration on `main`,
evidence named), **owner decision** (waits for a named register item), **accepted** (the owner's
written acceptance, per finding, with its date). Owner is the role that closes it.

| ID | Boundary | STRIDE | Finding | Severity | Status and evidence | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| TM-I-01 | TB-2 | S, I | **The origin is reachable around Cloudflare.** Until origin lock-down, a Railway custom domain answers requests that did not pass the edge, so the WAF, rate limits and body limits of TB-1 can be bypassed by anyone who learns the origin hostname. Today this is the standing `CLOUDFLARE_ORIGIN_UNLOCKED` finding, accepted for Development and Staging only (OD-DEP-004-05, OD-DEP-002-01). Production accepts no interim control (`deploy/cloudflare/production.json`, no `interimAcceptance`) and binds no host until the baseline covers Production (G-DEP-003-1) | High | owner decision: OD-SEC-002-07 (origin lock for the public roles; ADR-0015 decides it for the staff roles only) before any Production host is bound | Owner, platform |
| TM-I-02 | TB-1 | D, E | **The edge baseline does not cover Production**, and its thresholds (WAF sensitivity and action, rate limits, body limits, secure headers, Turnstile) are unresolved for every environment (OD-SEC-002-01, -02, -11, -14, -15) | High | owner decision: G-DEP-003-1 and the OD-SEC-002 thresholds; fails closed today (no Production host can be bound, `CLOUDFLARE_ENVIRONMENT`) | Owner, security |
| TM-I-03 | TB-5 | I, E | **Bucket-wide storage credentials (H-12).** An R2 runtime token is scoped to a bucket, not a prefix. Every service that holds the bucket's key reaches every object: diagnosis media, Supply credential documents and privacy exports. The privacy export and the media worker share that reach | High | owner decision: before Production, a prefix-limited credential or separate buckets per object class (`account-erasure.md`, activation record; `FIX-DIAG-009-plan.md` section 3a). Fails closed today: Production has no storage key (`RAILWAY_PRODUCTION`) | Owner, platform |
| TM-I-04 | TB-6 | E, I | **The media tool runs unconfined (FIX-DIAG-009 L-1).** An exploit in FFmpeg runs as the worker's user and can read the worker's environment (`/proc/<ppid>/environ`), which holds the R2 key and `DATABASE_URL` | High | owner decision: a sandbox (separate uid, seccomp or namespace) or a separate media bucket before processing is switched on in Production. Fails closed today: processing must not be on in Production (`processing-config.ts`, outline R-4; `RAILWAY_PRODUCTION`) | Platform, diagnosis-ai |
| TM-I-05 | TB-4 | E, T | **One login for application and migrations** would let a compromised API alter tables, disable append-only triggers or edit the migration ledger | High | mitigated for Production by FIX-DEP-008 Part 1: separate migration and application logins, the application login with DML only and `SELECT` on `platform.schema_versions` (`roles.ts`, `least-privilege.integration.test.ts`); `db:migrate` refuses Production without `DATABASE_MIGRATION_URL` or with the application's login (`cli.test.ts`); the Production API must seal it (`RAILWAY_PRODUCTION`). Development and Staging keep one login on synthetic data (OD-DEP-002-02) | Platform |
| TM-I-06 | TB-4, TB-8 | I | **The migration credential sits in the API service's environment** (Railway runs the pre-deploy step inside `fixora-api`), so a process compromise of the API reaches it although no runtime code reads it | Medium | owner decision: G-DEP-008-1 (A for the pilot, a separate migration job before scale-up) | Owner, platform |
| TM-I-07 | TB-9 | S, E | **The owner's GitHub account is also the engineering sessions' account.** `main` requires the `checks` status (admins included, no force push, no deletion) but no approving review, and an engineering session can merge. A merge to `main` deploys Development and Staging; a Production promotion requires an approval record merged by the owner's account, which a session using the owner's token can also produce (G-DEP-008-2) | High | owner decision: G-DEP-008-2 (a separate engineering account) and OD-W11-15 (who may deploy). Fails closed today: no Production release before OD-W11-15 names who deploys | Owner |
| TM-I-08 | TB-9 | I, T | **The repository is public.** Configuration, rules, runbooks and IDs are readable by anyone. No secret is committed (FIX-SEC-001 scan on every CI run, `pnpm run secrets:scan`); Railway, Cloudflare zone and R2 account IDs are not secrets (FIX-DEP-005 D3) but name the targets | Low | mitigated: secret scan in CI; manifests hold names only; approval records name the role `owner`, never a person (FIX-DEP-008 D-1) | Platform |
| TM-I-09 | TB-9 | E | **Workflows that carry secrets.** `merge-queue.yml` runs on `pull_request_target` and `workflow_run` with `MERGE_QUEUE_TOKEN` (contents, pull requests, issues and workflows write); `engineering-phase1-review.yml` carries `OPENAI_API_KEY` on `workflow_dispatch` from `main` only. Both check out `main` only, never pull-request code, and only writers can add the `queue` label | Medium | mitigated by design (checked out ref `main`, `persist-credentials: false` on the review job); tracked: a workflow change that checks out a pull request's head under `pull_request_target` would be Critical, so any edit to these two files is a HIGH-tier review (operating model section 13.3) | Platform |
| TM-I-10 | TB-8 | I, R | **No rotation schedule for sealed secrets.** Stytch, provider, R2 and migration credentials are sealed by the owner; R2 tokens carry an expiry (FIX-DEP-005 D10); nothing records when each Production secret was set or is due | Medium | open: the Production manifest's notes record each sealed name's owner, creation date and expiry at the owner's sealing session (FIX-DEP-003 Part 2); a rotation runbook joins FIX-PROD-006 | Owner, platform |
| TM-I-11 | TB-10 | E, I | **Engineering access to Production is undecided (OD-W11-15).** A Railway or Cloudflare token for Production reaches real personal data and every secret's presence | High | owner decision: OD-W11-15. Fails closed: the lead holds no Production token; every Production apply refuses until the owner's values are set (FIX-DEP-003 D-2 to D-4) | Owner |
| TM-I-12 | TB-10 | E, I | **Staff use of real data (H-16, ADR-0015 rule R-1).** The staff consoles have no public address; staff authentication (two factors, eight-hour session, recent sign-in) is built, the staff session transport (FIX-SEC-004 Part 4) is not, and the owner's Part 2 is not done | High | owner decision: FIX-SEC-005 and the OD-W8-13 actions; fails closed (R-14: no staff hostname) | Owner, platform |
| TM-I-13 | TB-3 | I, T | **Private-network trust.** Services reach PostgreSQL and Redis over Railway's private network without TLS, and Redis is one instance per environment with its password in `REDIS_URL`; any compromised service in the project can reach both | Low | open: a property of the platform's private network, not accepted by the owner; limited by no TCP proxy or domain on either (`RAILWAY_INGRESS`) and one project per environment (`RAILWAY_ISOLATION`). Tracked with the Redis key convention (DEP2-1), review date: FIX-DEP-003 Part 2 | Platform |
| TM-I-14 | TB-1, TB-3 | D | **No alert on availability or abuse.** No alert exists for readiness, error rate, outbox backlog or edge rate (OD-W11-22); an attack or outage is seen only by people | Medium | owner decision: OD-W11-22 (the telemetry sink is a vendor, OD-W11-06); the runbooks name the signals (FIX-PROD-006) | Owner, platform |
| TM-I-15 | TB-5 | I | **Signed-link lifetime.** Signed upload and read links live `STORAGE_SIGNED_URL_TTL_SECONDS` (900 s on Staging); a link copied from a browser works for anyone until it expires | Low | mitigated: links are issued after server-side authorization on the owning domain's metadata (FIX-DATA-004), `PUT` is create-only (`if-none-match`), reads are short-lived; Production's value is set with storage (TM-I-03) | Platform |
| TM-I-16 | TB-7 | S, I | **Provider adapters in Production.** Each live provider (identity, email, AI, payment) is a new boundary with its own keys and webhooks | Medium | mitigated for Part 1: every adapter is off in the Production manifest (`RAILWAY_PRODUCTION`) and in code (outline section 5, R-2 to R-15); each switch reopens this model for its boundary (FIX-PROD-008) | Platform |
| TM-I-17 | TB-9 | T | **The release step trusts `main`.** Development and Staging deploy every green `main` commit; Production deploys only an approved commit (FIX-DEP-008 D-1) checked read-only by `promote.mjs check`; the Staging smoke in the approval record is the owner's attestation, not a proof of a run | Medium | mitigated in design (FIX-DEP-008 Part 1); the rehearsal on Staging is FIX-DEP-008 Part 2 | Platform |

## 4. The "before Production" items (AC-3)

| Item | Finding | Decision |
| --- | --- | --- |
| H-12 bucket-wide credentials (`account-erasure.md`, activation record; `FIX-ID-006-plan.md`) | TM-I-03 | Owner decision before any Production storage key; fails closed until then |
| FIX-DIAG-009 L-1, the media worker's reach and confinement (`FIX-DIAG-009-plan.md` section 3a) | TM-I-04 | Owner decision before processing is on in Production; fails closed until then |
| H-13 item 19 of the beta entry checklist (`diagnosis-slice.md`) | TM-I-03, TM-I-04, TM-I-12 | Carried into FIX-PROD-007's checklist (W11-C9) |
| H-16 staff access, ADR-0015 rule R-1 | TM-I-12 | FIX-SEC-005 and OD-W8-13; fails closed until then |

## 5. Not covered here

- The application half: each pilot journey (diagnose, book, execute, scope change, pay, complete,
  notify, export and erase), authorization per route, webhooks, uploads and personal data in logs,
  events and messages. Part 2, once the pilot's features are merged.
- An outside penetration test: the owner's decision (OD-W11-08); its scope is drafted once Production
  exists.
- The Production deployment as created: reviewed again at FIX-DEP-003 Part 2.

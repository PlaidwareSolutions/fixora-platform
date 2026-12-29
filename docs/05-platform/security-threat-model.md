# Fixora Security Threat Model (FIX-PROD-002)

**Status:** Part 1, the infrastructure half, written 2026-12-01 from the configuration on `main` and the
Production configuration of FIX-DEP-003 Part 1. Part 2, the application half, was written
2026-12-28 for the journeys merged by then (section 5). The payment journey is left out until pull
requests #869 and #781 are merged. Production does not exist yet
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

## 5. The application half: the merged journeys

**Written 2026-12-28 from the code on `main` at `e75cee2e8`.** Seven journeys are covered: diagnose,
book, execute, scope change, complete, notify, and export and erase. **The payment journey is not covered.**
Taking money, the payment after completion and the payout to a contractor stay out until pull requests
#869 and #781 are merged; this half says nothing, good or bad, about them.

How to read the tables:

- Every control named here was read in the code on that commit, and the test named beside it was read
  as well. The tests were not run again for this document; CI runs them on every head of `main`. A
  control that only a document describes is not listed as a control.
- **Severity** uses the scale at the top of this document. A row that is `mitigated` keeps the severity it
  would have without its control. The scale speaks of data and money only. Two findings are about
  a person's bodily safety instead (TM-A-08, TM-A-18); they are rated by engineering
  judgement, and the owner may rate them differently.
- **Status** uses the values of section 3. A finding that is held back by a closed gate today is still open.
- **Detail.** The repository is public (TM-I-08). Where a row says "Detail with the engineering lead",
  it names the area only.
- Nothing here is accepted by the owner, and no limit, period or rule is proposed as a value.

Two boundaries are added to section 2 for this half:

| # | Boundary | Crossing | Where it is controlled |
| --- | --- | --- | --- |
| TB-11 | One signed-in person to another person's record | A homeowner, a technician or a staff member asks the API for a record by its id | `platform/auth/src/authorize.ts`, the owning domain's own check of who takes part |
| TB-12 | The API's answers to the person's own device | What the browser keeps after the screen is closed or the person signs out | `apps/homeowner/src/lib/offline/kept-reads.ts`, `apps/technician/src/lib/pending-intents.ts`, `apps/technician/src/lib/offline-queue.ts` |

### 5.1 Every journey

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-01 | TB-1, TB-11 | S, E | Somebody without a valid session, or signed in without the right, uses a route | One order of checks for every route (`apps/api/src/http/pipeline.ts`): session, session age and recent sign-in where the route asks for them, the right, then the work. No answer from the permission check means no access (`platform/auth/src/authorize.ts`). Tests: `apps/api/src/http/access.test.ts`, `apps/api/src/http/step-up.test.ts`, `platform/auth/src/authorize.test.ts`, `apps/api/src/authorization-matrix.integration.test.ts` | Nothing found | High | mitigated | Platform |
| TM-A-02 | TB-11 | I | Somebody learns from an error whether another household's record exists | An unknown record and somebody else's record get the same answer. Tests: `apps/api/src/diagnosis-matrix.integration.test.ts`, `apps/api/src/home-access.integration.test.ts`, `apps/api/src/fulfillment-matrix.integration.test.ts`, `apps/api/src/service-matrix.integration.test.ts`, `apps/api/src/engagement-matrix.integration.test.ts` | Nothing found | High | mitigated | Each owning domain |
| TM-A-03 | TB-1 | D | So many requests are made that others are not served, or cost rises | Label reading has a limit per person (`apps/api/src/routes/diagnosis.ts`; `apps/api/src/label-read.integration.test.ts`). A case holds a limited number of files (`domains/diagnosis-ai/src/application/commands/media-commands.ts`; `domains/diagnosis-ai/src/application/commands/application.integration.test.ts`). Edge rules are described for every route (`platform/security/edge/baseline.json`; `apps/api/src/edge-coverage.test.ts`) | Limits for the other routes are not complete (OD-SEC-002-01, TM-I-02). Detail with the engineering lead | Medium | owner decision: OD-SEC-002-01 | Owner; platform |
| TM-A-04 | TB-8 | I | Names, addresses, tokens or typed words end up in the logs | The request log holds no name, address, sign-in subject, path id, body or token; it does hold the person's internal id (`apps/api/src/http/request-log.ts`; `apps/api/src/http/request-log.test.ts`). The journeys scan their own logs (`apps/api/src/diagnosis-safety.integration.test.ts`, `apps/api/src/vs-005-service-execution.integration.test.ts`, `apps/api/src/vs-010-notifications.integration.test.ts`) | How long logs with the internal id are kept is not decided (FD-14) | High | mitigated | Platform |
| TM-A-05 | TB-12 | I | The next person at the same phone or computer sees what the last one saw | Answers are marked not to be stored (`apps/api/src/http/server.test.ts`). The homeowner app keeps only a home summary and history text, tied to the person and removed at sign-out (`apps/homeowner/src/lib/offline/kept-reads.ts`; `apps/homeowner/src/lib/offline/kept-reads.test.ts`, `apps/homeowner/src/lib/offline/kept-controller.test.ts`). The technician app keeps only unsent actions, tied to the person and removed at sign-out (`apps/technician/src/lib/offline-queue.ts`; `apps/technician/src/lib/offline-queue.test.ts`, `apps/technician/src/lib/owner.test.ts`) | An unsent finding holds the technician's own words, not encrypted by the app, until it is sent, forgotten or the person signs out. How long a device may keep it is not decided (FD-14, period F-4) | Low | owner decision: FD-14 | Owner with counsel |
| TM-A-06 | TB-10, TB-11 | R | A staff member reads a job and nobody can see later who looked | Reading a contact address, a case's photos or a staff list writes an audit row (`domains/customer-identity/src/application/queries/staff-reads.integration.test.ts`, `apps/api/src/diagnosis-access.integration.test.ts`, `domains/service-execution/src/application/commands/exception-records.integration.test.ts`) | A few single staff reads are not audited yet. Detail with the engineering lead | Low | open | The owning domains |
| TM-A-36 | TB-11 | E, I | One company, or somebody who left it, reaches the technicians, papers or jobs of another | A company route is decided for that one company, on every request. A removed member and a suspended person are refused on the next request (`domains/customer-identity/src/application/queries/organization-authorizer.integration.test.ts`, `domains/customer-identity/src/application/commands/organization.integration.test.ts`). Another company and an unknown one get the same answer (`apps/api/src/supply-routes.integration.test.ts`, `apps/api/src/supply-matrix.integration.test.ts`) | Nothing found | High | mitigated | Customer-identity, marketplace-supply |
| TM-A-37 | TB-11 | S | An invitation link to a company is used by the wrong person | The link is shown once and only its hash is stored; a used, ended or withdrawn link gets one answer (`domains/customer-identity/src/domain/value-objects/invitation-secret.ts`; `domains/customer-identity/src/application/commands/organization.integration.test.ts`, `apps/api/src/organization.integration.test.ts`). Inviting an administrator needs a recent sign-in | How a link is tied to the invited person is to be reviewed. Detail with the engineering lead | Medium | open | Customer-identity; owner |
| TM-A-38 | TB-11 | E, I | A household member sees or does more than the owner of the home wants | Nobody can be invited into a household today: the commands refuse before they read anything (`domains/customer-identity/src/application/commands/invitations.ts`). What a member may do with a home is tested (`apps/api/src/home-access.integration.test.ts`) | This row is read again when invitations are built (OD-ID-002-01, OD-ID-003-01) | Medium | owner decision: OD-ID-002-01, OD-ID-003-01 | Owner; customer-identity |
| TM-A-39 | TB-4, TB-7 | I | Events and messages between the parts of the platform carry names, addresses or typed words | The form of each event has no room for them (`domains/customer-identity/src/application/commands/identity-events.contract.test.ts`, `domains/diagnosis-ai/src/application/commands/diagnosis-events.contract.test.ts`, `domains/marketplace-fulfillment/src/application/commands/fulfillment-events.contract.test.ts`, `domains/service-execution/src/application/commands/service-events.contract.test.ts`, `domains/engagement/src/application/commands/engagement-events.contract.test.ts`) | Payment events are read with the payment journey | High | mitigated | Each owning domain |
| TM-A-40 | TB-4 | I | A stored answer is read later by somebody who should not have it | A repeated request gets the stored answer only for the same person (`apps/api/src/http/idempotency.test.ts`). An upload link ends after a short time and cannot replace a file (`platform/storage/src/storage.test.ts`). An invitation link is not stored (`apps/api/src/organization.integration.test.ts`), and handing out an export link stores no answer (`apps/api/src/routes/identity.test.ts`) | What stored answers keep of an upload link is to be reviewed. Detail with the engineering lead | Low | open | Platform |
| TM-A-41 | TB-10, TB-11 | I | A staff screen keeps receiving live updates after the right to them has ended | A live update names a kind, an id and a version, never content (`apps/api/src/operations-streams.integration.test.ts`). The connection ends after a set time and is checked again (`apps/api/src/http/stream.ts`; `apps/api/src/http/stream.test.ts`) | The right is checked again when the connection is opened again, not in between | Low | mitigated | Platform |
| TM-A-42 | TB-1, TB-12 | S | A phone is lost, or a session is stolen | Every request asks the sign-in provider whether the session is still good (`platform/auth-stytch/src/provider.ts`; `platform/auth-stytch/src/provider.test.ts`). Important changes need a recent sign-in; staff also need two factors and a session that is not too old (`apps/api/src/http/step-up.test.ts`) | What a person can do after a loss is to be reviewed. Detail with the engineering lead | Medium | open | Customer-identity; owner |
| TM-A-43 | TB-10 | E | Somebody gives themselves or a friend staff rights | One staff person proposes and another decides; neither the proposer nor the person concerned can approve a new right, and the database refuses it as well (`domains/customer-identity/src/application/commands/role-change.integration.test.ts`) | How the first staff people are set up on Production belongs to TM-I-11 and TM-I-12 | High | mitigated | Customer-identity; owner |

### 5.2 Diagnose

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-07 | TB-5, TB-11 | I, T | Somebody opens or replaces another household's photos or video | A link is given only after the check of who may see the case; the server chooses the place, and a link cannot replace a stored file (`platform/storage/src/r2.ts`, `domains/diagnosis-ai/src/application/commands/media-commands.ts`). Tests: `platform/storage/src/storage.test.ts`, `apps/api/src/diagnosis-safety.integration.test.ts`, `apps/api/src/diagnosis-access.integration.test.ts` | Nothing found beyond TM-I-03 and TM-I-15 | High | mitigated | Diagnosis-ai |
| TM-A-08 | TB-11 | T | **A homeowner answers "yes" to a safety question and nothing happens.** The case goes on, nobody is told, and the person who reviews it does not see the answer | A yes always brings the case to a person, first in the lists and with a notice on the staff home, whatever the policy or a model says, and the reviewer reads the answers (amendment A-58; `domains/diagnosis-ai/src/application/commands/safety-answers.integration.test.ts`). No answer stops a case (the check that keeps the gate honest: `scripts/release-gates/check.test.mjs`) | Which answers stop a case and what the person is then told (G-HO-004-1, gate RG-36); nobody is paged (G-OPS-004-10) | High (bodily safety, by judgement) | owner decision: OD-W2-04 | Owner with counsel; diagnosis-ai builds it |
| TM-A-09 | TB-6 | T, E | A file made to harm the tool that opens it is uploaded | The media tool runs with fixed arguments, an empty environment, no shell and hard limits, and never opens a photo (`apps/ai-worker/src/media/toolkit/ffmpeg-args.ts`, `apps/ai-worker/src/media/toolkit/probe-rules.ts`; `apps/ai-worker/src/media/toolkit/toolkit.integration.test.ts`). Production refuses to switch it on (`apps/ai-worker/src/media/processing-config.test.ts`) | The confinement of TM-I-04. File content checks depend on the tool of TM-I-04. Detail with the engineering lead | High | owner decision: see TM-I-04 | Platform, diagnosis-ai |
| TM-A-10 | TB-7 | T, E | Words in a photo or a video try to give the AI orders, or the AI answers with something that is not a diagnosis | The instruction text is pinned and says that everything in a picture is data (`apps/ai-worker/src/analysis/real-provider/prompt.ts`; `apps/ai-worker/src/analysis/real-provider/prompt.test.ts`). An answer outside the closed form is refused, and consent is read again before each sending (`apps/ai-worker/src/analysis/orchestrator.part2.test.ts`). The real provider is not switched on (`apps/ai-worker/src/analysis/not-switched-on.test.ts`) | How well this holds against real attempts is not measured. To be tried before the provider is switched on (TM-I-16, FIX-PROD-008) | Medium | open | Diagnosis-ai |
| TM-A-11 | TB-7, TB-11 | I | A photo carries hidden data from the phone to somebody who does not need it | Label photos lose this data before they are stored or sent (`domains/diagnosis-ai/src/domain/value-objects/label-photo.ts`; `domains/diagnosis-ai/src/domain/value-objects/label-photo.test.ts`, `apps/api/src/label-read.integration.test.ts`). The AI provider gets no original photo (`apps/ai-worker/src/analysis/real-provider/anthropic.test.ts`). A reviewer's reading is limited in time and audited (`apps/api/src/diagnosis-access.integration.test.ts`) | Hidden data in the original files of a case is to be reviewed. Detail with the engineering lead | Medium | open | Diagnosis-ai; owner |
| TM-A-12 | TB-11 | E, R | A reviewer's own interest | The review routes are for staff reviewers only, and every decision is audited (`apps/api/src/diagnosis-safety.integration.test.ts`) | The rule about a reviewer's own interest is not decided for this journey. Detail with the engineering lead | Medium | open | Owner; diagnosis-ai |
| TM-A-44 | TB-11 | T | **The AI is wrong without anybody attacking it** | The result is labelled as preliminary and holds no figures. An answer outside the closed form, a failure and a safety warning go to a person (`domains/diagnosis-ai/src/application/commands/application.integration.test.ts`, `apps/ai-worker/src/analysis/orchestrator.integration.test.ts`, `domains/diagnosis-ai/src/application/commands/diagnosis-events.integration.test.ts`). The technician records their own finding, apart from it (`tests/e2e/src/specs/tech-007-findings.spec.ts`) | How often it is wrong is not measured. To be decided before the provider is switched on (FIX-PROD-008) | Medium | open | Diagnosis-ai; owner |

### 5.3 Book

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-13 | TB-11 | S | **The link between a person and a home** | Only a person with rights on a home in the app can book for it, and the case must belong to that home (`apps/api/src/fulfillment-access.integration.test.ts`, `domains/marketplace-fulfillment/src/application/commands/application.integration.test.ts`) | How a home is linked to a person is to be reviewed. Detail with the engineering lead | Medium | open | Owner; home-intelligence |
| TM-A-14 | TB-11 | I | Technicians learn a household's address from an offer they never take | An offer shows the area only (`domains/marketplace-fulfillment/src/application/commands/part-b.integration.test.ts`, `apps/api/src/fulfillment-part-b-access.integration.test.ts`) | Nothing found. What a technician may see later is with counsel (OD-W4-09). The recommended rule, the address for the assigned technician only, is built and off, and refused in Production (gate RG-37) | High | mitigated | Marketplace-fulfillment; owner (OD-W4-09) |
| TM-A-15 | TB-11 | E | A person decides about a job in which that person has an interest | Staff cannot send a job to themselves, and the right to do the work is checked again when an offer is made (`apps/api/src/fulfillment-matrix.integration.test.ts`, `domains/marketplace-fulfillment/src/application/commands/application.integration.test.ts`). A technician is not matched with a job of their own household, and staff are told when it turns out later (`domains/marketplace-fulfillment/src/application/commands/own-household.integration.test.ts`). Decisions about scope, sign-off and complaints by a person on both sides are refused (`domains/service-execution/src/application/commands/authorization-matrix.integration.test.ts`; OD-SVC-005-01) | Where else the rule applies is open. Detail with the engineering lead | Medium | owner decision: OD-SVC-005-01 | Owner; marketplace-fulfillment |
| TM-A-16 | TB-11 | D, T | A request is cancelled while a visit is under way | Cancelling the visit is refused from that moment (`apps/api/src/fulfillment-part-b-access.integration.test.ts`), and so is cancelling the whole request (`domains/marketplace-fulfillment/src/application/commands/takeover.integration.test.ts`); staff end the visit instead (`apps/api/src/end-visit.integration.test.ts`) | Nothing found | Medium | mitigated | Marketplace-fulfillment |
| TM-A-17 | TB-11 | D | A technician is suspended while on the way, and the homeowner waits for nobody | The technician loses access at once (`apps/api/src/routes/technician-brief-proof.test.ts`), and staff can take the job over before the technician sets out (`domains/marketplace-fulfillment/src/application/commands/takeover.integration.test.ts`), and they can end the visit after that too (`apps/api/src/end-visit.integration.test.ts`) | A staff screen for it, and no-shows (OD-W4-10) | Medium | owner decision: OD-W4-10 | Owner |

### 5.4 Execute

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-18 | TB-11 | S | **Somebody else stands at the door and says they are the technician** | None for the homeowner. The app shows that a technician is coming, not who | What the homeowner may see about the technician (gate RG-29), and any way to prove the arrival. Location sharing is refused until decided (gate RG-27) | Medium (bodily safety, by judgement) | owner decision: gates RG-29 and RG-27 | Owner with counsel |
| TM-A-19 | TB-11 | E, I | A technician who was taken off a job still reads it or writes to it | Access ends with the assignment, for reading and writing (`apps/api/src/vs-005-service-execution.integration.test.ts`, `domains/service-execution/src/application/commands/live-assignment.test.ts`, `apps/api/src/tech-006-brief.integration.test.ts`) | A displaced technician's job stays in that technician's own list, with its ids, state, time of the last change and version only; every other read of it refuses (`domains/service-execution/src/application/queries/queries.ts`; `apps/api/src/service-routes.integration.test.ts`) | High | mitigated | Service-execution |
| TM-A-20 | TB-11 | R | A technician says they arrived or started, and that is not true | Every step is stored with the person and the server's time (`domains/service-execution/src/application/commands/audit.integration.test.ts`) | The step is the technician's word only; the homeowner does not confirm it | Low | owner decision: with TM-A-18 | Owner |

### 5.5 Scope change

The price is part of this journey only as text that a person agrees to. How it is paid is not covered.

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-21 | TB-11 | S, T | Somebody else agrees to extra work, or the homeowner agrees to one text and another one counts | Only the person who asked for the work can answer, after a recent sign-in, naming the exact version (`domains/service-execution/src/application/commands/homeowner-commands.ts`; `apps/api/src/vs-006-scope-change.integration.test.ts`, `domains/service-execution/src/application/commands/concurrency.integration.test.ts`, `apps/api/src/service-routes.integration.test.ts`). Extra work is refused while an answer is open | What happens when one person is on both sides is not decided (OD-SVC-005-01) | High | mitigated | Service-execution |
| TM-A-22 | TB-11 | R, T | **Agreement to the first scope** | The price must exist and is shown to the person who asked for the work (`domains/service-execution/src/application/commands/scope-price.integration.test.ts`) | Agreement to the first scope is read again with the payment journey (OD-W6-04). Detail with the engineering lead | Medium | open: with the payment journey | Service-execution with commerce; owner for the rule (OD-W6-04) |

### 5.6 Complete

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-23 | TB-11 | T, R | A job is called finished without the photos or checks that are required | With no approved list, finishing is refused; with one, every item is checked (`apps/api/src/service-completion-policy.integration.test.ts`, `domains/service-execution/src/application/commands/refused-completion.test.ts`) | Nothing found | Medium | mitigated | Service-execution; owner (the list, OD-W5-08) |
| TM-A-24 | TB-5, TB-11 | R | **A homeowner says the work is bad, and nobody can look at the photos.** | The file must exist in the store with the stated size and type (`domains/service-execution/src/application/commands/evidence-commands.ts`; `domains/service-execution/src/application/commands/application.integration.test.ts`, `domains/service-execution/src/application/commands/failures.integration.test.ts`) | No screen or link shows the photos to anybody, staff included, and nobody checks what a photo shows. Who may look is a privacy decision (OD-W5-10). How many files a job may hold is not decided (OD-SVC-002-01) | Medium | owner decision: OD-W5-10, OD-SVC-002-01 | Owner with counsel |
| TM-A-25 | TB-10, TB-11 | E, R | A staff member signs a job off in a homeowner's name, or decides a complaint about their own job | Sign-off and complaint belong to the person who asked for the work, after a recent sign-in. Staff may sign off only on a recorded instruction, never as the job's technician or as the person who asked for it, and records cannot be changed (`domains/service-execution/src/application/commands/authorization-matrix.integration.test.ts`, `domains/service-execution/src/application/commands/homeowner-signoff.integration.test.ts`, `domains/service-execution/src/application/commands/homeowner-concern.integration.test.ts`, `domains/service-execution/src/application/commands/exception-records.integration.test.ts`) | How a homeowner's instruction to staff is confirmed is to be reviewed. The result of a job cannot be recorded yet (gate RG-35). Detail with the engineering lead | Medium | open | Service-execution |

### 5.7 Notify

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-26 | TB-7, TB-11 | I | A message tells a stranger something about a household | A person reads only their own messages (`apps/api/src/engagement-matrix.integration.test.ts`). Email goes only to a confirmed address, read at the time of sending (`domains/engagement/src/application/commands/email-channel.ts`; `domains/engagement/src/application/commands/email-channel.integration.test.ts`) | Email is off. Nobody can confirm an address yet (OD-ID-008-01, gate RG-30) | High | mitigated | Engagement; owner (OD-ID-008-01) |
| TM-A-27 | TB-7 | S, T | A false report from outside says that an email arrived, or a report is sent twice | Reports are signed and counted once (`apps/api/src/http/webhook.test.ts`, `apps/api/src/email-webhook.integration.test.ts`) | Nothing found | Medium | mitigated | Engagement |
| TM-A-28 | TB-7 | D, R | A message about a visit never arrives and nobody notices | A failed sending is stored (`domains/engagement/src/application/commands/failures.integration.test.ts`, `domains/engagement/src/application/commands/provider-outage-drill.integration.test.ts`) | Sending it again, and telling staff when the result is unknown (G-PROD-004-2, G-PROD-004-3) | Low | open: G-PROD-004-2, G-PROD-004-3 | Engagement |
| TM-A-29 | TB-1 | T, D | Somebody switches off another person's messages, or misuses the unsubscribe route | Only a signed link works, it is checked before the database is asked, and every answer looks the same (`domains/engagement/src/domain/value-objects/unsubscribe-token.ts`; `domains/engagement/src/domain/value-objects/unsubscribe-token.test.ts`, `apps/api/src/engagement-unsubscribe.integration.test.ts`) | A limit by sender address (G-ENG-007-8). Detail with the engineering lead | Low | owner decision: G-ENG-007-8 | Owner, platform |

### 5.8 Export and erase

| ID | Boundary | STRIDE | What could happen | Control today, with its test | What is missing | Severity | Status | Who decides |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-A-30 | TB-5, TB-11 | I, S | Somebody downloads another person's whole file | Only the person's own account, after a recent sign-in, with a short link; the export ends after its window and is removed with the account (`domains/customer-identity/src/application/commands/privacy-export.ts`; `domains/customer-identity/src/application/commands/privacy-export.integration.test.ts`, `apps/api/src/identity-export.integration.test.ts`, `apps/worker/src/privacy-export.integration.test.ts`) | The credential that reaches the whole bucket (TM-I-03) | High | mitigated, except for TM-I-03 | Customer-identity |
| TM-A-31 | TB-11 | R | A person asks for all their data and gets only a part without knowing it | The file has four parts: account, homes, diagnoses, messages (`apps/worker/src/privacy-export.integration.test.ts`) | Bookings, jobs, payments and a technician's own records are not in it. Whether the law asks for them is not judged here (FD-14) | Medium | owner decision: FD-14 | Owner with counsel |
| TM-A-32 | TB-4 | I | **A person asks to be erased and it does not happen** | The machinery is built, stops when anything is unclear and is tried on test data (`domains/customer-identity/src/application/commands/erase-user.ts`; `apps/worker/src/deletion-protocol.integration.test.ts`, `apps/worker/src/identity-deletion.integration.test.ts`, `apps/worker/src/privacy-drill.integration.test.ts`) | It is switched off: the waiting time is not decided and nothing starts it (`domains/customer-identity/src/application/commands/account-deletion-workflow.ts`; gate RG-32) | Medium | owner decision: gate RG-32, FD-14 | Owner with counsel |
| TM-A-33 | TB-4 | I | After an erasure, what stays still leads to the person | The account's own data goes, and the drill lists what stays (`apps/worker/src/privacy-drill.integration.test.ts`) | Many tables keep rows under the old internal id, and through that id a home address, a technician and a job can still be found. The periods are not decided (G-ID-RET-1, G-HOME-RET-1, G-DIAG-RET-1, OD-W5-11, OD-FUL-RET-01). A reason typed by staff can hold a name (G-PROD-005-2) | Medium | owner decision: the items named | Owner with counsel |
| TM-A-34 | TB-4 | T, R | Records needed for a dispute are erased | A hold on the account stops the erasure (`domains/customer-identity/src/application/commands/erasure.integration.test.ts`) | A hold on one job does not stop it (OD-ENG-004-02; shown by `apps/worker/src/privacy-drill.integration.test.ts`) | Medium | owner decision: OD-ENG-004-02 | Owner with counsel |
| TM-A-35 | TB-5 | I | Files of uploads that were refused or not finished stay in the store | A refused file is not shown to anybody (`domains/diagnosis-ai/src/application/commands/review-fixes.integration.test.ts`) | Cleaning up and its period are not decided (OD-W5-11) | Low | owner decision: OD-W5-11 | Owner with counsel; platform |

## 6. The application half in order of severity

No Critical finding. In the code read for the journeys listed in
section 5, no case was found in which one person reads another person's data without the right to.

| Severity | Not closed | Closed by a control on `main` |
| --- | --- | --- |
| High | TM-A-08, 09 | TM-A-01, 02, 04, 07, 14, 19, 21, 26, 30, 36, 39, 43 |
| Medium | TM-A-03, 10, 11, 12, 13, 15, 16, 17, 18, 22, 24, 25, 31, 32, 33, 34, 37, 38, 42, 44 | TM-A-23, 27 |
| Low | TM-A-05, 06, 20, 28, 29, 35, 40 | TM-A-41 |

TM-A-08 and TM-A-09 must be fixed before the pilot, or accepted in writing by the owner, each on its own
(OD-W11-18). The infrastructure findings TM-I-03, TM-I-04 and TM-I-12 touch these journeys as well and stay open in
section 3.

## 7. Not covered here

- **The payment journey**: agreeing to a price as a payment, taking the money, refunds and payouts, and
  the messages of the payment provider. Added after pull requests #869 and #781 are merged; the agreement to the
  first scope is read again with it.
- The other journeys of the platform that are not part of the pilot's list (partners, campaigns,
  management reports, insurance claims). Messages from partners are signed and counted once
  (`apps/api/src/integrations-webhook.integration.test.ts`); nothing more was read there.
- A second look at the journeys above when the rows named in the requirement as preconditions are all
  DONE; not all of them are on this date.
- An outside penetration test: the owner's decision (OD-W11-08); its scope is drafted once Production
  exists.
- The Production deployment as created: reviewed again at FIX-DEP-003 Part 2.

#!/usr/bin/env node
/**
 * FIX-DEP-007, decisions D5 and D6 - the read-only smoke check of one Railway environment at one
 * `main` commit, run by the engineering lead after every merge to `main` that touches a
 * deployable's watched paths (D7), its output posted on the merged pull request.
 *
 *   node scripts/railway/smoke.mjs --environment <staging|development|production> [--sha <commit>] [--root <dir>]
 *   node scripts/railway/smoke.mjs --environment staging --rolled-back --sha <commit>
 *
 * `--rolled-back` says that Staging was put back on purpose to the older commit named by `--sha`
 * (FIX-DEP-008 D-8). Every service is then judged by what serves, as in Production, and every other
 * check stays as it is. It is refused (exit 2) without `--sha`, outside Staging, when no newer commit was
 * deployed, and when a migration lies between that commit and the newest one of `main`. Its SUMMARY line carries `rolled_back=true`, which
 * `promote.mjs` never accepts as the Staging pass of a promotion.
 *
 * Production (FIX-DEP-003, hand-off H-1 of FIX-DEP-008 D-4) is refused, exit 2, before any call while
 * any of its IDs or the owner's region, budget and backup posture is unset. It runs the approved commit, not
 * the newest one of `main`, so check (10) judges it by the commit that is smoked (FIX-DEP-008 D-7).
 *
 * Exit codes: 0 every check passed; 1 a check failed; 2 refused or ambiguous (usage, an off-`main`
 * or CI-failed commit, a superseded context, an unrecognised status description, a waiting budget
 * exhausted, a log lookup with no hit after its retries, a missing gate or start line, a missing
 * `gh` login or Railway link). When checks both fail and stay ambiguous the exit is 1. Never 0 on
 * ambiguity: "never convert ambiguity to success".
 *
 * What it reads, and nothing else (every call through an injectable runner, so the tests never call
 * GitHub, Railway, Cloudflare or the network):
 * - the repository: `deploy/railway/<environment>.json` (the eight code services, the project and
 *   environment IDs, the repository, the API's CORS origins) and `deploy/cloudflare/<environment>.json`
 *   (the bound hosts, the zone); nothing is typed into this tool;
 * - GitHub through `gh api --method GET` with the local login (no new token): the commit, its
 *   comparison with `main`, its `checks` check run, and its combined status (`/status`, the latest
 *   state per context; the raw status list keeps every change of both environments);
 * - Railway through the CLI in the environment's link directory, after the FIX-DEP-001 link guard,
 *   and only `railway deployment list --json` and `railway logs <deploymentId> --deployment|--http
 *   --lines N --json` (the guard admits exactly those reads): always with `--lines` (without it the
 *   CLI streams) and always with a deployment ID (without one the CLI reads the service's latest
 *   successful deployment, whatever the commit);
 * - the public hosts: anonymous `fetch` requests (GET and one CORS preflight; no credential, no
 *   mutation), `node:tls` for the negotiated protocol and `node:dns` for resolution (only "no such
 *   name" counts as not resolving; a resolver failure is ambiguous).
 *
 * The checks (D5), each service first classified at the commit as deployed (its status names a real
 * deployment) or skipped ("No deployment needed"):
 *  (1) deployment: exactly the eight `<project> - <service>` contexts, each terminal and `success`;
 *      a skipped service's current deployment healthy, the commit it runs recorded; a service that a
 *      newer `main` commit has deployed (or is deploying) is superseded (exit 2), terminal or not. A
 *      public service whose deployment at the commit is CRASHED fails. In Production its deployment has to
 *      be the current, healthy one, whatever `main` deployed later: a rollback is a release too;
 *  (2) health through the edge: `/health` on each bound web host, `/health/live` and `/health/ready`
 *      on the API host, TLS 1.2 or 1.3, a `cf-ray` header, `cf-cache-status` never `HIT`, http
 *      redirected to https;
 *  (3) API contract: the success envelope of `GET /api/v1` with `meta.request_id` equal to
 *      `x-request-id`, `API_ROUTE_NOT_FOUND` on an unknown path, a bound origin's preflight allowed
 *      and a foreign origin's refused;
 *  (4) routing: the API host answers with the API envelope and no web host does; each host's
 *      `x-railway-request-id` is found, with that request ID, in the HTTP logs of the deployment the
 *      status (or the current deployment) names; when it is not there, the other routed services'
 *      deployments and the service's own newer and previous ones are read once, so a misroute or an
 *      older deployment answering fails (exit 1) and a newer one is superseded (exit 2); the unbound
 *      role names and one undeclared name do not resolve;
 *  (5) backends without a public host, when deployed at the commit: the deployment their status
 *      names is still the current one and SUCCESS (`railway deployment list`), for `fixora-worker`
 *      (whose status followed its health check once) and `fixora-ai-worker` (no health check);
 *  (6) migrations: the `database migrations current` line of every backend deployed at the commit
 *      (FIX-DEP-007 D4); its absence is ambiguous (exit 2), and named as a build from before the gate
 *      when the start line is there; the API's pre-deploy lines are reported when the log holds them;
 *  (7) version: the start line of every backend deployed at the commit carries the commit as
 *      `service_version` and the environment;
 *  (8) page: a real page (`/`) on the public origin of every web service answers below 500 (a 2xx
 *      or a redirect passes; a 4xx is not a server failure and passes, the status printed). A 5xx or
 *      no answer fails after the cold-start retries; /health alone cannot see a client whose
 *      required configuration is missing. A web service with no public origin (no bound host and no
 *      domain in its manifest) gets a NOTE saying so: never a silent pass. Only the status code is
 *      printed. NOTE (FIX-OPSW-001): operations-web's /health also loads its configuration and answers
 *      503 when it does not, a deviation from FIX-OBS-001 D7; when a host is bound to operations-web
 *      this check must point at /ops (the access gate), as `/` only redirects there;
 *  (9) live configuration: `apply.mjs verify` for the environment, read-only (the same Railway
 *      login and link as the other reads): any finding (a missing required variable is
 *      RAILWAY_DRIFT) fails; names only, no value;
 * (10) currency: every service accepted above serves a build no watched path (and no migration)
 *      has changed since, up to the newest `main` commit (git, fail closed); one behind `main`
 *      fails, unless that newest commit's `checks` run is still going (ambiguous, exit 2). In
 *      Production the same is asked up to the smoked commit: `main` is ahead of it by design.
 * A deployment Railway marked SKIPPED at the commit is accepted only as a proven skip: the running
 * deployment's commit is an ancestor of the commit and no file changed between them matches the
 * service's watch patterns (git, fail closed); checks (4) to (7) then read the running deployment.
 * Checks (6) and (7) never fail a service merely because it did not deploy at the commit.
 *
 * Output: one line per check, then one summary line with the commit and the UTC time; never a
 * header value beyond the fields checked, a cookie, a token, a response body or raw CLI output.
 */
import { spawnSync } from 'node:child_process';
import { promises as dnsPromises } from 'node:dns';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  RAILWAY_CONFIG_PATH,
  createRunner,
  linkDirOf,
  linkGuard,
  main as applyMain,
} from './apply.mjs';
import {
  PRODUCTION,
  RAILWAY_ENVIRONMENTS,
  manifestPathOf,
  missingIds,
  productionUnset,
  sameOrigins,
} from './rules.mjs';

const TAG = 'railway-smoke';

/**
 * The web roles that sit behind Cloudflare Access (ADR-0015; FIX-SEC-005 Part 3b): the restricted
 * and highly restricted roles of the Deployment Manifest YAML (a test holds the two lists together).
 * An unauthenticated visitor to such a host is sent to the team's sign-in and sees nothing of the
 * application, so the smoke judges it by that and never reads `/health` through the edge.
 */
export const STAFF_ROLES = Object.freeze(['operations-web', 'management-web']);

/** The team sign-in an Access redirect points at: the team's own host, under `/cdn-cgi/access/`. */
const ACCESS_PATH = '/cdn-cgi/access/';

/**
 * What an unauthenticated request to a host behind Access must get: a redirect whose location is
 * the team's sign-in. A `200`, an application error or a redirect elsewhere is a host that is not
 * behind Access. Returns the problem, or `undefined`.
 */
export function accessProblem(response, teamDomain) {
  if (response === undefined) return 'no answer';
  if (![301, 302, 303, 307, 308].includes(response.status)) {
    return `answered ${String(response.status)} to a visitor with no Access session: the host is not behind Access (or Cloudflare refused the request)`;
  }
  let target;
  try {
    target = new URL(response.headers.get('location') ?? '');
  } catch {
    target = undefined;
  }
  return target !== undefined &&
    target.hostname === teamDomain?.toLowerCase() &&
    target.pathname.startsWith(ACCESS_PATH)
    ? undefined
    : `redirected a visitor with no Access session somewhere other than the team sign-in (${String(response.status)})`;
}
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The waiting budgets and retries (D6, engineering values the owner may change, OD-DEP-007-06). */
export const BUDGETS = Object.freeze({
  /** How long the statuses may stay pending. */
  statusMs: 15 * 60 * 1000,
  /** The pause between two status reads. */
  statusPollMs: 15 * 1000,
  /** Attempts on a web host's `/health`, for a sleeping client's cold start, and their pauses. */
  coldStartAttempts: 3,
  coldStartBackoffMs: Object.freeze([10 * 1000, 30 * 1000]),
  /** Attempts on a log lookup, for Railway's ingestion delay, and the pause between them. */
  logAttempts: 5,
  logPauseMs: 15 * 1000,
  /** Lines read from a deployment's log or the HTTP log. */
  deployLogLines: 1000,
  httpLogLines: 20,
  /** One HTTP request's deadline. */
  requestMs: 20 * 1000,
  /** The newest `main` commits read when no `--sha` is given, and when looking for a newer one. */
  commitWindow: 20,
  /**
   * Check (10): how long after the newest `main` commit's `checks` run passed a service still behind
   * it counts as a deploy in progress (ambiguous) rather than a skipped one (CI speed, 2026-12).
   */
  currencyGraceMs: 15 * 60 * 1000,
});

/** The backends whose logs carry the gate and start lines (FIX-DEP-007 D4, FIX-OBS-001). */
export const BACKENDS = Object.freeze(['fixora-api', 'fixora-worker', 'fixora-ai-worker']);

/** The two without a public host: check (5) asks for their current deployment, check (1) for the rest. */
const WORKERS = Object.freeze(['fixora-worker', 'fixora-ai-worker']);

/** Each backend's start line (its bootstrap's `logger.info` after a successful start). */
export const START_LINES = Object.freeze({
  'fixora-api': 'fixora-api started: listening',
  'fixora-worker': 'fixora-worker started: outbox dispatcher running',
  'fixora-ai-worker': 'fixora-ai-worker started (placeholder: no AI or media processing)',
});

/**
 * The AI worker's start line with case processing switched on (`DIAGNOSIS_PROCESSING=on`,
 * FIX-DIAG-009 D-4). Either line is a successful start: which one the environment should run is
 * the manifest's business, checked by (9).
 */
export const AI_WORKER_PROCESSING_START_LINE = 'fixora-ai-worker started (media processing)';

/** Every message that counts as a backend's start line. */
export const startLinesOf = (service) =>
  service === 'fixora-ai-worker'
    ? [START_LINES[service], AI_WORKER_PROCESSING_START_LINE]
    : [START_LINES[service]];

/** The gate line of `Database.awaitMigrations` (FIX-DEP-007 D4). */
export const GATE_LINE = 'database migrations current';

/** The pre-deploy runner's summary lines (FIX-DATA-002), reported when the deployment log has them. */
export const PRE_DEPLOY_LINES = Object.freeze([
  'database migrations up to date',
  'database migrations applied',
]);

/**
 * Railway's commit-status descriptions (undocumented UI text, D6 risk 1). A `success` whose
 * description matches none of these is ambiguous (exit 2), so a wording change stops the smoke
 * instead of passing it; a newly observed wording is added here in a reviewed change.
 */
export const STATUS_DESCRIPTIONS = Object.freeze({
  skipped: Object.freeze([/^No deployment needed\b/]),
  deployed: Object.freeze([/^Deployment (?:succeeded|successful|completed?)\b/i, /^Success\b/i]),
});

/** Railway deployment states that count as running for a skipped service or a backend. */
export const HEALTHY_DEPLOYMENT = Object.freeze(['SUCCESS']);
/** A web client with `sleepApplication` may be asleep; that is its normal running state. */
export const SLEEPING_DEPLOYMENT = 'SLEEPING';
/**
 * The states of a service's current deployment: the one Railway routes to, healthy, asleep or
 * crashed after it went live. A newer deployment becomes current only once it succeeds.
 */
const CURRENT_DEPLOYMENT = Object.freeze(['SUCCESS', 'SLEEPING', 'CRASHED']);
/**
 * The states of a deployment that is not, or not yet, the current one: still on its way (the
 * previous one keeps serving), failed before going live (the previous one keeps serving), or gone.
 */
const NOT_CURRENT_DEPLOYMENT = Object.freeze([
  'QUEUED',
  'WAITING',
  'NEEDS_APPROVAL',
  'INITIALIZING',
  'BUILDING',
  'DEPLOYING',
  'FAILED',
  'REMOVING',
  'REMOVED',
  'SKIPPED',
]);

/** Of those, the ones on their way to take the traffic (`NEEDS_APPROVAL` waits for a person). */
const COMING_DEPLOYMENT = Object.freeze([
  'QUEUED',
  'WAITING',
  'INITIALIZING',
  'BUILDING',
  'DEPLOYING',
]);

/** The `checks` check run's conclusions that make Railway's Wait for CI skip the commit. */
const CI_REFUSED = Object.freeze([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale',
  'skipped',
  'neutral',
]);

/** The foreign origin of the refused preflight (never a bound one). */
export const FOREIGN_ORIGIN = 'https://smoke-foreign-origin.invalid';

/** The name of the required CI check (FIX-DEP-006: branch protection requires `checks`). */
export const CI_CHECK = 'checks';

/** One value of a Railway call: an ID, a service name or a number, never another flag. */
const VALUE = Symbol('value');
const SCOPE = Object.freeze(['--project', VALUE, '--environment', VALUE]);
const LINES = Object.freeze(['--lines', VALUE, '--json']);
const isValue = (word) => typeof word === 'string' && word !== '' && !word.startsWith('-');

/** Whether an argv is one of the forms, word for word: nothing left out, nothing added. */
const hasForm = (args, forms) =>
  Array.isArray(args) &&
  forms.some(
    (form) =>
      form.length === args.length &&
      form.every((word, index) => (word === VALUE ? isValue(args[index]) : args[index] === word)),
  );

/** The link guard's two calls (`linkGuard` of `apply.mjs`). */
const LINK_FORMS = Object.freeze([
  Object.freeze(['link', '--workspace', VALUE, ...SCOPE]),
  Object.freeze(['status', '--json']),
]);

/**
 * The Railway CLI calls this tool may make, each as its whole form: the link guard's two, then reads
 * only. The first words alone would also admit a write that a flag adds to a read.
 */
const READ_ONLY_RAILWAY = Object.freeze([
  ...LINK_FORMS,
  Object.freeze(['deployment', 'list', '--service', VALUE, ...SCOPE, '--limit', VALUE, '--json']),
  Object.freeze(['logs', VALUE, '--deployment', '--service', VALUE, ...SCOPE, ...LINES]),
  Object.freeze([
    ...['logs', VALUE, '--http', '--request-id', VALUE, '--service', VALUE],
    ...SCOPE,
    ...LINES,
  ]),
]);

/** Whether a Railway argv is one of the calls this tool may make (`READ_ONLY_RAILWAY`). */
export function isReadOnlyRailway(args) {
  return hasForm(args, READ_ONLY_RAILWAY);
}

/**
 * What `apply.mjs verify` may ask Railway in check (9): the link guard's two calls and its four reads.
 * `apply` and `plan` share its code, so the smoke holds the line itself and does not rely on the mode.
 */
const READ_ONLY_VERIFY = Object.freeze([
  ...LINK_FORMS,
  Object.freeze(['service', 'list', ...SCOPE, '--json']),
  Object.freeze(['environment', 'config', '--environment', VALUE, '--json']),
  Object.freeze(['domain', 'list', '--service', VALUE, ...SCOPE, '--json']),
  Object.freeze(['tcp-proxy', 'list', '--service', VALUE, ...SCOPE, '--json']),
]);

/** Whether a Railway argv is one `apply.mjs verify` may make (`READ_ONLY_VERIFY`). */
export function isReadOnlyVerify(args) {
  return hasForm(args, READ_ONLY_VERIFY);
}

/**
 * Whether a `gh` argv is one of the two this tool may make: `auth status`, or `api --method GET <path>`
 * and nothing after the path (a field or an input would be a body).
 */
export function isReadOnlyGh(args) {
  if (!Array.isArray(args)) return false;
  if (args.length === 2) return args[0] === 'auth' && args[1] === 'status';
  return (
    args.length === 4 &&
    args[0] === 'api' &&
    args[1] === '--method' &&
    args[2] === 'GET' &&
    /^repos\/[^\s-]/.test(args[3])
  );
}

/** A refusal or an ambiguity that ends the run at once with exit 2. */
class Refusal extends Error {
  constructor(message) {
    super(message);
    this.exitCode = 2;
  }
}

// ---------------------------------------------------------------------------------------------
// What the repository declares
// ---------------------------------------------------------------------------------------------

/**
 * Everything the smoke compares against, from the two configurations of one environment: the
 * project, environment and repository, the status context prefix, the eight code services (each
 * with its type and whether it sleeps), the bound web hosts and the API host, the bound origins,
 * and the names that must not resolve (the unbound roles' names in the bound hosts' pattern, and one
 * undeclared name). Throws a refusal when the two disagree or a needed value is missing.
 */
export function smokeTargets(manifest, edge, environment) {
  if (manifest?.environment?.name !== environment || edge?.environment !== environment) {
    throw new Refusal(`the configurations are not ${environment}'s`);
  }
  const projectName = manifest.project?.name;
  const projectId = manifest.project?.id;
  const environmentId = manifest.environment?.id;
  if (typeof projectName !== 'string' || typeof projectId !== 'string') {
    throw new Refusal('the manifest names no provisioned project');
  }
  if (typeof environmentId !== 'string') {
    throw new Refusal('the manifest names no provisioned environment');
  }
  const services = (manifest.services ?? [])
    .filter((service) => service?.source !== undefined && typeof service.name === 'string')
    .map((service) => ({
      name: service.name,
      type: service.type,
      sleeps: service.deploy?.sleepApplication === true,
      watchPatterns: Array.isArray(service.build?.watchPatterns) ? service.build.watchPatterns : [],
    }));
  const repos = new Set((manifest.services ?? []).map((s) => s?.source?.repo).filter(Boolean));
  if (repos.size !== 1) throw new Refusal('the code services do not share one repository');
  const [repo] = repos;
  const byName = new Map(services.map((service) => [service.name, service]));
  const hosts = edge.hosts !== null && typeof edge.hosts === 'object' ? edge.hosts : {};
  const apiHost = hosts['fixora-api'];
  if (typeof apiHost !== 'string') throw new Refusal('the API host is not bound');
  const web = Object.entries(hosts)
    .filter(([role, host]) => byName.get(role)?.type === 'web' && typeof host === 'string')
    .map(([role, host]) => ({
      role,
      host,
      gated: STAFF_ROLES.includes(role),
      teamDomain: (manifest.services ?? []).find((service) => service?.name === role)?.variables
        ?.STAFF_EDGE_ACCESS_TEAM_DOMAIN,
    }));
  // the API's CORS origins are the bound web roles' that call it from a browser: not a staff role's
  const origins = web.filter(({ gated }) => !gated).map(({ host }) => `https://${host}`);
  // web services with no bound host: their own manifest domain is the only other public origin
  const unboundWeb = Object.entries(hosts)
    .filter(([role, host]) => host === null && byName.get(role)?.type === 'web')
    .map(([role]) => {
      const declared = (manifest.services ?? []).find((service) => service?.name === role);
      const hostname = (declared?.customDomains ?? [])
        .map((domain) => (typeof domain === 'string' ? domain : domain?.hostname))
        .find((name) => typeof name === 'string' && name.length > 0);
      return { role, origin: hostname === undefined ? undefined : `https://${hostname}` };
    });
  const api = (manifest.services ?? []).find((service) => service?.name === 'fixora-api');
  if (!sameOrigins(api?.variables?.API_CORS_ALLOWED_ORIGINS, origins.join(','))) {
    throw new Refusal(
      "fixora-api's API_CORS_ALLOWED_ORIGINS is not exactly the bound web origins; run apply.mjs verify first",
    );
  }
  for (const backend of BACKENDS) {
    if (!byName.has(backend)) throw new Refusal(`the manifest has no ${backend}`);
  }
  const zone = edge.zone?.name;
  if (typeof zone !== 'string') throw new Refusal('the edge configuration names no zone');
  // the label pattern of the bound role names: fixora-staging-<role>, fixora-<role> in Development
  const prefixes = new Set(
    web
      .map(({ role, host }) => ({ label: host.split('.')[0], short: role.replace(/-web$/, '') }))
      .filter(({ label, short }) => label.endsWith(short) && label !== short)
      .map(({ label, short }) => label.slice(0, -short.length)),
  );
  if (prefixes.size !== 1) {
    throw new Refusal('the bound web hosts follow no single name pattern to derive unbound names');
  }
  const [prefix] = prefixes;
  const unbound = Object.entries(hosts)
    .filter(([role, host]) => host === null && byName.get(role)?.type === 'web')
    .map(([role]) => `${prefix}${role.replace(/-web$/, '')}.${zone}`);
  return Object.freeze({
    environment,
    projectName,
    projectId,
    environmentId,
    repo,
    contextPrefix: `${projectName} - `,
    services: Object.freeze(services),
    apiHost,
    web: Object.freeze(web),
    origins: Object.freeze(origins),
    unboundWeb: Object.freeze(unboundWeb),
    mustNotResolve: Object.freeze([...unbound, `${prefix}smoke-undeclared.${zone}`]),
  });
}

// ---------------------------------------------------------------------------------------------
// Statuses
// ---------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The deployment a status's `target_url` names, and the project in it: Railway links a status to
 * `https://railway.com/project/<project>/service/<service>?environmentId=<env>&id=<deployment>`.
 * Anything else yields `undefined` fields, never a guess.
 */
export function deploymentOfUrl(targetUrl) {
  let url;
  try {
    url = new URL(targetUrl);
  } catch {
    return { project: undefined, deployment: undefined };
  }
  if (!/(^|\.)railway\.(com|app)$/.test(url.hostname)) {
    return { project: undefined, deployment: undefined };
  }
  const parts = url.pathname.split('/').filter(Boolean);
  const after = (word) => {
    const at = parts.indexOf(word);
    return at === -1 ? undefined : parts[at + 1];
  };
  const project = after('project');
  const candidates = [url.searchParams.get('id'), after('deployments'), after('deployment')];
  const deployment = candidates.find((value) => typeof value === 'string' && UUID.test(value));
  return {
    project: typeof project === 'string' && UUID.test(project) ? project : undefined,
    deployment,
  };
}

/**
 * One context's latest status, classified: `deployed` (a success naming a real deployment),
 * `skipped` (no deployment needed), `pending`, `failed` (`failure` or `error`), or `unknown` (a
 * state or success description this tool does not recognise, or a deployment it cannot identify).
 */
export function classifyStatus(status, projectId) {
  const description = typeof status?.description === 'string' ? status.description : '';
  const { project, deployment } = deploymentOfUrl(status?.target_url ?? '');
  const base = { description, deployment, updatedAt: status?.updated_at };
  if (project !== undefined && project !== projectId) {
    return { ...base, kind: 'unknown', reason: "its link names another project's deployment" };
  }
  switch (status?.state) {
    case 'pending':
      return { ...base, kind: 'pending' };
    case 'failure':
    case 'error':
      return { ...base, kind: 'failed', reason: `state ${status.state}` };
    case 'success': {
      if (STATUS_DESCRIPTIONS.skipped.some((pattern) => pattern.test(description))) {
        return { ...base, kind: 'skipped' };
      }
      if (!STATUS_DESCRIPTIONS.deployed.some((pattern) => pattern.test(description))) {
        return { ...base, kind: 'unknown', reason: 'an unrecognised success description' };
      }
      if (deployment === undefined) {
        return { ...base, kind: 'unknown', reason: 'its link names no deployment' };
      }
      return { ...base, kind: 'deployed' };
    }
    default:
      return { ...base, kind: 'unknown', reason: `an unrecognised state ${String(status?.state)}` };
  }
}

/**
 * The environment's contexts in a combined status (`GET /commits/{sha}/status`): one classified
 * status per manifest service, plus the services with no context and the contexts of this
 * environment's prefix that name no manifest service. The other environment's contexts are ignored.
 */
export function readContexts(combined, targets) {
  const statuses = Array.isArray(combined?.statuses) ? combined.statuses : [];
  const names = new Set(targets.services.map((service) => service.name));
  const byService = new Map();
  const extra = [];
  for (const status of statuses) {
    const context = typeof status?.context === 'string' ? status.context : '';
    if (!context.startsWith(targets.contextPrefix)) continue;
    const service = context.slice(targets.contextPrefix.length);
    if (!names.has(service)) {
      extra.push(context);
      continue;
    }
    // the combined status holds one entry per context; a second one is ambiguous
    if (byService.has(service)) {
      byService.set(service, {
        kind: 'unknown',
        reason: 'two statuses for one context',
        description: '',
      });
      continue;
    }
    byService.set(service, classifyStatus(status, targets.projectId));
  }
  const missing = [...names].filter((name) => !byService.has(name));
  return { byService, missing, extra };
}

/** Whether a combined status holds a real deployment (deployed or deploying) for `service`. */
function realDeploymentFor(combined, targets, service) {
  const { byService } = readContexts(combined, targets);
  const status = byService.get(service);
  return (
    status !== undefined &&
    (status.kind === 'deployed' || (status.kind === 'pending' && status.deployment !== undefined))
  );
}

/** Whether a combined status holds at least one real deployment of this environment. */
export function hasRealDeployment(combined, targets) {
  return targets.services.some((service) => realDeploymentFor(combined, targets, service.name));
}

/** The newest `check_runs[]` entry named `checks`, or `undefined`. */
export function latestCheckRun(json) {
  const runs = Array.isArray(json?.check_runs) ? json.check_runs : [];
  return runs
    .filter((run) => run?.name === CI_CHECK)
    .sort((a, b) => Number(b?.id ?? 0) - Number(a?.id ?? 0))[0];
}

// ---------------------------------------------------------------------------------------------
// Railway reads
// ---------------------------------------------------------------------------------------------

/** The deployments of `railway deployment list --json`, in its array or wrapped shapes. */
export function deploymentEntries(json) {
  const list = Array.isArray(json)
    ? json
    : Array.isArray(json?.deployments)
      ? json.deployments
      : [];
  return list
    .filter((entry) => typeof entry?.id === 'string')
    .map((entry) => ({
      id: entry.id,
      status: typeof entry.status === 'string' ? entry.status.toUpperCase() : undefined,
      commit: entry.meta?.commitHash ?? entry.commitHash ?? entry.meta?.commitSha,
      createdAt: entry.createdAt,
    }));
}

/**
 * The service's current deployment in a newest-first list: the newest one in a current state
 * (`CURRENT_DEPLOYMENT`), passing over newer ones still on their way or failed before going live,
 * which never took the traffic. `{ active, newer }` (`newer` the entries passed over), or
 * `{ unrecognised }` when an entry before the current one has a state this tool does not know, which
 * is ambiguous; `{ newer }` alone when no deployment is current.
 */
export function activeDeployment(entries) {
  const newer = [];
  for (const entry of entries) {
    if (CURRENT_DEPLOYMENT.includes(entry.status)) return { active: entry, newer };
    if (!NOT_CURRENT_DEPLOYMENT.includes(entry.status)) return { unrecognised: entry, newer };
    newer.push(entry);
  }
  return { newer };
}

/**
 * The records of `railway logs ... --json`: one JSON object per line, its `attributes` (an object or
 * a `[{ key, value }]` list) merged in, and a `message` that is itself a JSON log line parsed and
 * merged, so a Fixora log line's fields are read whichever way Railway carries them. Lines that are
 * not JSON are ignored.
 */
export function logRecords(stdout) {
  const records = [];
  for (const line of String(stdout ?? '').split('\n')) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      continue;
    }
    if (record === null || typeof record !== 'object') continue;
    let merged = { ...record };
    const { attributes } = record;
    if (Array.isArray(attributes)) {
      for (const item of attributes) {
        if (typeof item?.key === 'string') merged[item.key] = parseValue(item.value);
      }
    } else if (attributes !== null && typeof attributes === 'object') {
      merged = { ...merged, ...attributes };
    }
    if (typeof merged.message === 'string' && merged.message.trim().startsWith('{')) {
      try {
        const inner = JSON.parse(merged.message);
        if (inner !== null && typeof inner === 'object') merged = { ...merged, ...inner };
      } catch {
        // a message that only looks like JSON stays as it is
      }
    }
    records.push(merged);
  }
  return records;
}

function parseValue(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** The deployment ID an HTTP log record names, whichever key Railway uses. */
export function httpLogDeployment(record) {
  for (const key of ['deploymentId', 'deployment_id', '@deploymentId']) {
    if (typeof record?.[key] === 'string') return record[key];
  }
  return undefined;
}

/** The request ID an HTTP log record names, whichever key Railway uses. */
export function httpLogRequestId(record) {
  for (const key of ['requestId', 'request_id', '@requestId']) {
    if (typeof record?.[key] === 'string') return record[key];
  }
  return undefined;
}

/**
 * The deployment that answered request `id`, from the HTTP log of deployment `queried`: only a record
 * carrying exactly that request ID counts, whatever filter the CLI applied; its own deployment ID
 * when it names one, else the deployment read. `undefined` when no record is the request's.
 */
export function httpAnswer(records, id, queried) {
  const record = records.find((candidate) => httpLogRequestId(candidate) === id);
  if (record === undefined) return undefined;
  return httpLogDeployment(record) ?? queried;
}

// ---------------------------------------------------------------------------------------------
// The runners (injected by the tests)
// ---------------------------------------------------------------------------------------------

/** `gh` with its stdout captured and stderr discarded; never the terminal. */
export function createGhRunner() {
  return (args) => {
    const result = spawnSync('gh', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
    return { status: result.status ?? 1, stdout: result.stdout ?? '' };
  };
}

/** The TLS protocol a host negotiates on 443 with its own name as SNI, or `undefined`. */
export function tlsProtocolOf(host, timeoutMs = BUDGETS.requestMs) {
  return new Promise((resolvePromise) => {
    const socket = tlsConnect({ host, port: 443, servername: host, timeout: timeoutMs }, () => {
      const protocol = socket.getProtocol();
      socket.end();
      resolvePromise(protocol ?? undefined);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolvePromise(undefined);
    });
    socket.on('error', () => {
      resolvePromise(undefined);
    });
  });
}

/** The resolver answers that prove a name absent (no such name, or no address for it). */
const ABSENT_NAME = Object.freeze(['ENOTFOUND', 'ENODATA']);

/**
 * Whether a name resolves to any address (A or AAAA, CNAMEs followed): `true`, `false` only when the
 * resolver says the name does not exist (`ABSENT_NAME`), and `undefined` for any other error (a
 * timeout, `EAI_AGAIN`, SERVFAIL, no network), which proves nothing and is never read as absent.
 */
export async function nameResolves(
  name,
  lookup = (host) => dnsPromises.lookup(host, { all: true }),
) {
  try {
    await lookup(name);
    return true;
  } catch (error) {
    return ABSENT_NAME.includes(error?.code) ? false : undefined;
  }
}

const realSleep = (ms) =>
  new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });

// ---------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------

function createReport(out) {
  const counts = { pass: 0, fail: 0, refused: 0, provenSkips: 0 };
  const line = (word, check, subject, detail) =>
    out(`${TAG} ${word} (${String(check)}) ${subject}: ${detail}`);
  return {
    counts,
    pass(check, subject, detail) {
      counts.pass += 1;
      line('PASS', check, subject, detail);
    },
    /** A proven watch-path skip: a PASS that the summary also counts on its own. */
    provenSkip(check, subject, detail) {
      counts.pass += 1;
      counts.provenSkips += 1;
      line('PASS', check, subject, detail);
    },
    fail(check, subject, detail) {
      counts.fail += 1;
      line('FAIL', check, subject, detail);
    },
    refuse(check, subject, detail) {
      counts.refused += 1;
      line('REFUSED', check, subject, detail);
    },
    note(check, subject, detail) {
      line('NOTE', check, subject, detail);
    },
    exitCode() {
      if (counts.fail > 0) return 1;
      if (counts.refused > 0) return 2;
      return 0;
    },
  };
}

/**
 * The summary line: environment, commit, result, counts and the UTC time, ready to paste. The pass of a
 * Staging that was rolled back says so.
 */
export function summaryLine({ environment, sha, code, counts, at, rolledBack = false }) {
  const result = code === 0 ? 'PASS' : code === 1 ? 'FAIL' : 'REFUSED';
  return `${TAG} SUMMARY environment=${environment} sha=${sha ?? 'none'} result=${result} passed=${String(counts.pass)} failed=${String(counts.fail)} refused=${String(counts.refused)}${counts.provenSkips > 0 ? ` proven_skips=${String(counts.provenSkips)}` : ''}${rolledBack ? ' rolled_back=true' : ''} at=${new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z')}`;
}

// ---------------------------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------------------------

function ghJson(gh, path) {
  const result = gh(['api', '--method', 'GET', path]);
  if (result.status !== 0) {
    throw new Refusal(`gh api GET ${path.split('?')[0]} failed (is gh logged in?)`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Refusal(`gh api GET ${path.split('?')[0]} returned output that is not JSON`);
  }
}

function railwayJson(railway, args, label) {
  const result = railway(args, { input: '' });
  if (result.status !== 0) throw new Refusal(`${label} exited ${String(result.status)}`);
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Refusal(`${label} returned output that is not JSON`);
  }
}

function railwayText(railway, args, label) {
  const result = railway(args, { input: '' });
  if (result.status !== 0) throw new Refusal(`${label} exited ${String(result.status)}`);
  return result.stdout;
}

/** The full SHA of `--sha`, or the newest `main` commit with a real deployment of the environment. */
function resolveSha(gh, targets, requested) {
  const repo = targets.repo;
  if (requested !== undefined) {
    if (!/^[0-9a-f]{7,40}$/i.test(requested))
      throw new Refusal('--sha must be a hexadecimal commit');
    const commit = ghJson(gh, `repos/${repo}/commits/${requested}`);
    if (typeof commit?.sha !== 'string' || !/^[0-9a-f]{40}$/.test(commit.sha)) {
      throw new Refusal(`the commit ${requested} cannot be resolved`);
    }
    return commit.sha;
  }
  const commits = ghJson(
    gh,
    `repos/${repo}/commits?sha=main&per_page=${String(BUDGETS.commitWindow)}`,
  );
  for (const commit of Array.isArray(commits) ? commits : []) {
    if (typeof commit?.sha !== 'string') continue;
    const combined = ghJson(gh, `repos/${repo}/commits/${commit.sha}/status?per_page=100`);
    if (hasRealDeployment(combined, targets)) return commit.sha;
  }
  throw new Refusal(
    `none of the newest ${String(BUDGETS.commitWindow)} main commits has a deployment in ${targets.projectName}; name one with --sha`,
  );
}

/**
 * Refuses a commit that is not on `main`; returns the newer `main` commits, oldest first. GitHub lists a
 * limited number of them, the oldest: after a rollback (D-8) the newest one has to be known, so a list cut
 * short is refused.
 */
function onMain(gh, targets, sha) {
  const comparison = ghJson(gh, `repos/${targets.repo}/compare/${sha}...main`);
  if (comparison?.status !== 'ahead' && comparison?.status !== 'identical') {
    throw new Refusal(
      `${sha} is not an ancestor of main (comparison ${String(comparison?.status)}); Railway deploys main only`,
    );
  }
  const commits = Array.isArray(comparison.commits) ? comparison.commits : [];
  if (targets.rolledBack && comparison.ahead_by > commits.length) {
    throw new Refusal(
      `main is ${String(comparison.ahead_by)} commits ahead of ${sha}, more than GitHub lists at once; its newest commit cannot be compared`,
    );
  }
  return commits.map((commit) => commit?.sha).filter((value) => typeof value === 'string');
}

/** The `checks` conclusion: `success`, `pending`, or a refusal naming why Railway skips the commit. */
function ciState(gh, targets, sha) {
  const run = latestCheckRun(
    ghJson(
      gh,
      `repos/${targets.repo}/commits/${sha}/check-runs?check_name=${CI_CHECK}&per_page=100`,
    ),
  );
  if (run === undefined || run.status !== 'completed') return 'pending';
  if (run.conclusion === 'success') return 'success';
  if (CI_REFUSED.includes(run.conclusion)) {
    throw new Refusal(
      `the ${CI_CHECK} check of ${sha} concluded ${String(run.conclusion)}; Railway's Wait for CI skips this commit`,
    );
  }
  throw new Refusal(`the ${CI_CHECK} check of ${sha} has an unrecognised conclusion`);
}

/** Whether a newer `main` commit has a real deployment for `service`; the newest such commit. */
function supersededBy(gh, targets, newer, service) {
  for (const sha of [...newer].reverse().slice(0, BUDGETS.commitWindow)) {
    const combined = ghJson(gh, `repos/${targets.repo}/commits/${sha}/status?per_page=100`);
    if (realDeploymentFor(combined, targets, service)) return sha;
  }
  return undefined;
}

/**
 * The services a newer `main` commit has deployed, or is deploying, with the newest such commit:
 * each newer commit's combined status read once. Such a service may already run, or soon run, that
 * commit's build, so nothing read from it proves the target commit, terminal or not (D6).
 */
function supersededServices(gh, targets, newer) {
  const superseded = new Map();
  for (const sha of [...newer].reverse().slice(0, BUDGETS.commitWindow)) {
    const combined = ghJson(gh, `repos/${targets.repo}/commits/${sha}/status?per_page=100`);
    for (const service of targets.services) {
      if (!superseded.has(service.name) && realDeploymentFor(combined, targets, service.name)) {
        superseded.set(service.name, sha);
      }
    }
  }
  return superseded;
}

/**
 * Whether the services are judged by what serves, not by what `main` deployed later: Production always
 * (D-7), Staging only when the caller says it was rolled back on purpose (D-8).
 */
const judgedByWhatServes = (targets) =>
  targets.environment === PRODUCTION || targets.rolledBack === true;

/**
 * Proves that `--rolled-back` describes something that can be (D-8), or refuses: a newer `main` commit was
 * deployed to the environment, and no migration lies between the smoked commit and the newest commit of
 * `main`. Up to `main`, not up to the newest deployed commit: a release whose deployment FAILED may have run
 * its migration before that. An older build on a newer database is never a good rollback, however healthy it
 * looks. Returns the newest deployed commit.
 */
function rolledBackFrom(io, targets, sha, newer) {
  const deployed = [...supersededServices(io.gh, targets, newer).values()];
  const latest = newer.filter((commit) => deployed.includes(commit)).at(-1);
  if (latest === undefined) {
    throw new Refusal(
      `--rolled-back, but no newer main commit was deployed in ${targets.projectName} than ${sha}; run the smoke without it`,
    );
  }
  const head = newer.at(-1);
  for (const commit of [sha, head]) {
    if (io.git(['cat-file', '-e', `${commit}^{commit}`]).status !== 0) {
      throw new Refusal(`commit ${commit} is not in the local git; run git fetch origin and rerun`);
    }
  }
  const diff = io.git([
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    sha,
    head,
    '--',
    MIGRATIONS_DIR,
  ]);
  if (diff.status !== 0) throw new Refusal(`git diff ${sha} ${head} failed`);
  const file = diff.stdout.split('\0').find((name) => name !== '');
  if (file !== undefined) {
    throw new Refusal(
      `a migration (${file}) lies between ${sha} and main ${head}, and may have run even if its release failed: never go back over a migration, roll forward (docs/runbooks/bad-deployment-rollback.md, step 3)`,
    );
  }
  return latest;
}

/** `railway deployment list --json` of one service, newest first. */
function readDeploymentList(io, targets, service) {
  return deploymentEntries(
    railwayJson(
      io.railway,
      [
        'deployment',
        'list',
        '--service',
        service,
        '--project',
        targets.projectId,
        '--environment',
        targets.environmentId,
        '--limit',
        '20',
        '--json',
      ],
      `railway deployment list (${service})`,
    ),
  );
}

/**
 * Waits until the `checks` run succeeded and every context of the environment is terminal, then
 * returns the classified contexts. Refuses (exit 2) on a CI conclusion Railway skips, a pending
 * context superseded by a newer commit's deployment, or the status budget running out.
 */
async function awaitStatuses(io, targets, sha, newer) {
  const started = io.now();
  for (;;) {
    const ci = ciState(io.gh, targets, sha);
    const combined = ghJson(io.gh, `repos/${targets.repo}/commits/${sha}/status?per_page=100`);
    const contexts = readContexts(combined, targets);
    const pending = [...contexts.byService].filter(([, status]) => status.kind === 'pending');
    if (ci === 'success' && pending.length === 0) return contexts;
    for (const [service] of pending) {
      const newerSha = supersededBy(io.gh, targets, newer, service);
      if (newerSha !== undefined) {
        throw new Refusal(
          `${service} at ${sha} is superseded by the deployment of the newer main commit ${newerSha}; run the smoke for that commit`,
        );
      }
    }
    if (io.now() - started >= BUDGETS.statusMs) {
      const waiting = ci === 'success' ? pending.map(([service]) => service) : [CI_CHECK];
      throw new Refusal(
        `still pending after ${String(BUDGETS.statusMs / 60000)} minutes: ${waiting.join(', ')}`,
      );
    }
    await io.sleep(BUDGETS.statusPollMs);
  }
}

// ---------------------------------------------------------------------------------------------
// A proven skip: Railway marked the deployment at the commit SKIPPED
// ---------------------------------------------------------------------------------------------

const FULL_SHA = /^[0-9a-f]{40}$/;
const MIGRATIONS_DIR = 'platform/database/migrations';

/**
 * The regular expression of one Railway watch pattern (root-relative, leading `/`, `**` any depth,
 * `*` within a segment), or `undefined` for a pattern this tool does not understand: the caller
 * refuses, never guesses.
 */
export function watchPatternRegex(pattern) {
  if (typeof pattern !== 'string' || !pattern.startsWith('/') || /[?[\]{}!\\]/.test(pattern)) {
    return undefined;
  }
  const body = pattern
    .slice(1)
    .split('**')
    .map((part) =>
      part
        .split('*')
        .map((piece) => piece.replace(/[.+^$()|]/g, '\\$&'))
        .join('[^/]*'),
    )
    .join('.*');
  return new RegExp(`^${body}$`);
}

/** The `git` argv runner: `{ status, stdout }`, in the repository root. */
export function createGitRunner(cwd) {
  return (args) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { status: result.status ?? 1, stdout: result.stdout ?? '' };
  };
}

/**
 * Proves that the SKIPPED deployment at `sha` was legitimate: the running deployment's commit is in
 * the local git, an ancestor of `sha`, and no file changed between them matches a watch pattern of
 * the service. Fails closed: `{ ok: true }`, `{ verdict: 'fail', detail }` (a real deploy was missed)
 * or `{ verdict: 'refuse', detail }` (not provable here).
 */
function proveSkip(git, service, running, sha) {
  const commit = running.commit;
  if (typeof commit !== 'string' || !FULL_SHA.test(commit)) {
    return {
      verdict: 'refuse',
      detail: `the running deployment ${running.id} records no full commit, so the skip cannot be proven`,
    };
  }
  const change = watchedChange(git, service, commit, sha);
  if (change.verdict !== 'changed') return change;
  return {
    verdict: 'fail',
    detail: change.migration
      ? `deployment skipped at ${sha}, but a migration (${change.file}) changed since ${commit} and no watch pattern covers it`
      : `deployment skipped at ${sha}, but ${change.file} changed since the running commit ${commit} and matches ${change.pattern}: a real deploy was missed`,
  };
}

/**
 * Whether a file the service watches (or a migration) changed from `commit` to `sha`, where `commit`
 * must be an ancestor of `sha` in the local git. `{ ok: true }`, `{ verdict: 'changed', file,
 * pattern, migration }`, or `{ verdict: 'refuse', detail }` when it cannot be established.
 */
function watchedChange(git, service, commit, sha) {
  const refuse = (detail) => ({ verdict: 'refuse', detail });
  for (const value of [commit, sha]) {
    if (git(['cat-file', '-e', `${value}^{commit}`]).status !== 0) {
      return refuse(`commit ${value} is not in the local git; run git fetch origin and rerun`);
    }
  }
  const ancestry = git(['merge-base', '--is-ancestor', commit, sha]);
  if (ancestry.status !== 0) {
    return refuse(
      ancestry.status === 1
        ? `the running commit ${commit} is not an ancestor of ${sha}; the skip cannot be proven`
        : `git could not relate ${commit} to ${sha}`,
    );
  }
  const diff = git(['diff', '--name-only', '--no-renames', '-z', commit, sha]);
  if (diff.status !== 0) return refuse(`git diff ${commit} ${sha} failed`);
  const files = diff.stdout.split('\0').filter((file) => file !== '');
  const compiled = [];
  for (const pattern of service.watchPatterns) {
    const regex = watchPatternRegex(pattern);
    if (regex === undefined)
      return refuse(`the watch pattern "${String(pattern)}" is not understood`);
    compiled.push({ pattern, regex });
  }
  if (compiled.length === 0) return refuse(`${service.name} declares no watch patterns`);
  for (const file of files) {
    const hit = compiled.find(({ regex }) => regex.test(file));
    if (hit !== undefined) {
      return { verdict: 'changed', file, pattern: hit.pattern, migration: false };
    }
    if (file.startsWith(`${MIGRATIONS_DIR}/`)) {
      return { verdict: 'changed', file, pattern: undefined, migration: true };
    }
  }
  return { ok: true };
}

/**
 * Check (10), currency (CI speed, 2026-12; the hand-over's gap "the smoke does not notice a skipped
 * deployment of an earlier commit when the newest commit is documentation only"): every service the
 * earlier checks accepted serves a build that is current with the newest `main` commit, that is, no
 * file it watches (and no migration) changed between the commit it serves and `main`. A service
 * behind `main` FAILS: a cancelled or failed CI run, or a skipped deploy, left it on an older build
 * while a later commit (often documentation only) made the newest status look clean. While the
 * newest `main` commit's own `checks` run has not finished, its deploy may still come: REFUSED
 * (exit 2), never a pass. Services the earlier checks failed, refused or found superseded are not
 * judged again.
 *
 * Production releases one approved commit at a time, so `main` is ahead of it by design: there every
 * service is asked up to the smoked commit itself. A service that serves an older build although a file
 * it watches changed was left out of the release, and nothing will deploy it by itself: FAIL. A Staging
 * that was rolled back on purpose is asked in the same way, up to the commit it was put back to (D-8).
 */
function checkCurrency(report, io, targets, facts, sha, newer) {
  const released = judgedByWhatServes(targets);
  const head = released ? sha : (newer.at(-1) ?? sha);
  const release = targets.rolledBack ? 'rollback' : 'release';
  const target = targets.rolledBack
    ? 'the commit rolled back to'
    : released
      ? 'the released commit'
      : 'the newest main commit';
  let headCi;
  const headSettled = () => {
    if (headCi === undefined) {
      const run = latestCheckRun(
        ghJson(
          io.gh,
          `repos/${targets.repo}/commits/${head}/check-runs?check_name=${CI_CHECK}&per_page=100`,
        ),
      );
      if (run === undefined || run.status !== 'completed') headCi = { state: 'pending' };
      else {
        const finished = Date.parse(String(run.completed_at));
        headCi = {
          state: String(run.conclusion),
          // the hosting platform starts the deploy only after the run; give its status time to land
          recent: !Number.isFinite(finished) || io.now() - finished < BUDGETS.currencyGraceMs,
        };
      }
    }
    return headCi;
  };
  for (const service of targets.services) {
    const fact = facts.get(service.name);
    if (fact === undefined) continue;
    const serving = fact.deployed ? sha : fact.commit;
    if (serving === head) {
      report.pass(10, service.name, `serves ${target} ${head}`);
      continue;
    }
    if (typeof serving !== 'string' || !FULL_SHA.test(serving)) {
      report.refuse(
        10,
        service.name,
        `its running deployment ${fact.deployment} records no full commit, so its currency with ${target} (${head}) cannot be proven`,
      );
      continue;
    }
    const change = watchedChange(io.git, service, serving, head);
    if (change.verdict === 'refuse') {
      report.refuse(10, service.name, `currency with ${target} ${head}: ${change.detail}`);
      continue;
    }
    if (change.verdict !== 'changed') {
      report.pass(
        10,
        service.name,
        `serves ${serving}; no watched path changed up to ${target} ${head}`,
      );
      continue;
    }
    const cause = change.migration
      ? `a migration (${change.file})`
      : `${change.file} (watched by ${change.pattern})`;
    if (released) {
      report.fail(
        10,
        service.name,
        `left out of the ${release}: serves ${serving}, but ${cause} changed up to ${target} ${head}; deploy that commit to it`,
      );
      continue;
    }
    const ci = headSettled();
    if (ci.state === 'pending') {
      report.refuse(
        10,
        service.name,
        `serves ${serving}, but ${cause} changed up to main ${head}, whose ${CI_CHECK} run has not finished; rerun the smoke once it has deployed`,
      );
      continue;
    }
    if (ci.state === 'success' && ci.recent) {
      report.refuse(
        10,
        service.name,
        `serves ${serving}, but ${cause} changed up to main ${head}, whose ${CI_CHECK} run finished less than ${String(BUDGETS.currencyGraceMs / 60_000)} minutes ago; its deploy may still be starting, rerun the smoke`,
      );
      continue;
    }
    report.fail(
      10,
      service.name,
      ci.state === 'success'
        ? `behind main: serves ${serving}, but ${cause} changed up to the newest main commit ${head}, whose ${CI_CHECK} run passed and no deploy followed; redeploy main`
        : `behind main: serves ${serving}, but ${cause} changed up to the newest main commit ${head}, whose ${CI_CHECK} run concluded ${ci.state}: main is red, so it was not deployed; fix main`,
    );
  }
}

/** The highest migration version in the repository at `sha` (the build the target expects). */
function expectedLedger(git, sha) {
  const listing = git(['ls-tree', '--name-only', sha, `${MIGRATIONS_DIR}/`]);
  if (listing.status !== 0) throw new Refusal(`git cannot list the migrations at ${sha}`);
  const versions = listing.stdout
    .split('\n')
    .map((name) => /\/(\d{4})_[^/]*\.sql$/.exec(name)?.[1])
    .filter((version) => version !== undefined);
  if (versions.length === 0) throw new Refusal(`no migration found at ${sha}`);
  return versions.sort().at(-1);
}

/**
 * A deployment that Railway marked SKIPPED at the commit: finds the deployment actually serving (the
 * newest SUCCESS, or a SLEEPING web client), proves the skip with git, and records the running
 * deployment as the one the later checks read. Any other state of the commit's deployment is not a
 * skip and never reaches here.
 */
function provenSkippedService(report, io, targets, service, sha, entries, facts) {
  const { active, newer, unrecognised } = activeDeployment(entries);
  const fail = (detail) => report.fail(1, service.name, detail);
  if (unrecognised !== undefined) {
    report.refuse(
      1,
      service.name,
      `skipped at ${sha}; its deployment ${unrecognised.id} has the unrecognised state ${String(unrecognised.status)}`,
    );
    return;
  }
  const healthy =
    active !== undefined &&
    (HEALTHY_DEPLOYMENT.includes(active.status) ||
      (service.sleeps && active.status === SLEEPING_DEPLOYMENT));
  if (!healthy) {
    fail(
      `skipped at ${sha}, and its active deployment is ${active === undefined ? 'missing' : `${String(active.status)} (${active.id})`}`,
    );
    return;
  }
  const proof = proveSkip(io.git, service, active, sha);
  if (proof.verdict === 'fail') {
    fail(proof.detail);
    return;
  }
  if (proof.verdict === 'refuse') {
    report.refuse(1, service.name, `skipped at ${sha}; ${proof.detail}`);
    return;
  }
  facts.set(service.name, {
    deployed: false,
    provenSkip: true,
    deployment: active.id,
    commit: active.commit,
  });
  report.provenSkip(
    1,
    service.name,
    `skipped at ${sha}, serving ${active.commit} (deployment ${active.id}, ${active.status}), no watched path changed`,
  );
  for (const entry of newer) {
    if (entry.status === 'SKIPPED') continue;
    report.note(
      1,
      service.name,
      `a newer deployment ${entry.id} is ${String(entry.status)} and not serving; ${active.id} still is`,
    );
  }
}

/**
 * Whether the deployment a status names is still the current one of its service, and healthy
 * (SUCCESS, or SLEEPING where the service may sleep). `{ current }` with no word when it is;
 * otherwise `word` is `refuse` (it is not in the list, a newer one runs, an unknown state) or `fail`.
 */
function standingOf(entries, id, sleeps) {
  const at = entries.findIndex((entry) => entry.id === id);
  if (at === -1)
    return { word: 'refuse', detail: `deployment ${id} is not in its deployment list` };
  const current = entries[at];
  const { active, unrecognised } = activeDeployment(entries);
  if (unrecognised !== undefined && entries.indexOf(unrecognised) <= at) {
    return {
      word: 'refuse',
      detail: `deployment ${unrecognised.id} has the unrecognised state ${String(unrecognised.status)}`,
    };
  }
  if (active !== undefined && entries.indexOf(active) < at) {
    return {
      word: 'refuse',
      detail: `deployment ${current.id} of the commit is ${String(current.status)}; the newer deployment ${active.id} of commit ${typeof active.commit === 'string' ? active.commit : 'unrecorded'} now runs; run the smoke for that commit`,
    };
  }
  if (
    HEALTHY_DEPLOYMENT.includes(current.status) ||
    (sleeps && current.status === SLEEPING_DEPLOYMENT)
  ) {
    return { current };
  }
  return {
    word: 'fail',
    current,
    detail: `deployment ${current.id} is ${String(current.status)}`,
  };
}

/**
 * Check (1); returns each service's deployment facts for the later checks.
 *
 * A public service's status stays green when its deployment crashes or is replaced later, and a staff app
 * cannot be asked from outside (Cloudflare Access answers for it). So for a public service deployed at the
 * commit the list is read as well: a crash of the running deployment fails everywhere, and in Production anything
 * but the current, healthy one is no pass (D-7).
 *
 * Production is judged by what serves, not by what `main` deployed later (D-7): after a rollback the
 * older commit is the release again, and Railway may have made a new deployment of it. A Staging rolled
 * back on purpose (`--rolled-back`, D-8) is judged in the same way.
 */
function checkDeployments(report, io, targets, contexts, superseded, sha) {
  const facts = new Map();
  const released = judgedByWhatServes(targets);
  if (contexts.extra.length > 0) {
    report.fail(
      1,
      'deployment',
      `contexts that name no manifest service: ${contexts.extra.join(', ')}`,
    );
  }
  for (const service of contexts.missing) {
    report.fail(1, service, `no "${targets.contextPrefix}${service}" status on the commit`);
  }
  for (const service of targets.services) {
    const status = contexts.byService.get(service.name);
    if (status === undefined) continue;
    if (status.kind === 'failed') {
      report.fail(1, service.name, `Railway reported ${status.reason} (${status.description})`);
      continue;
    }
    if (status.kind === 'unknown') {
      report.refuse(
        1,
        service.name,
        `ambiguous status: ${status.reason} ("${status.description}")`,
      );
      continue;
    }
    const newerSha = superseded.get(service.name);
    if (newerSha !== undefined) {
      report.refuse(
        1,
        service.name,
        `superseded by the deployment of the newer main commit ${newerSha}; run the smoke for that commit`,
      );
      continue;
    }
    const entries = readDeploymentList(io, targets, service.name);
    if (released) {
      // of any commit, this one too: what it replaces is not what will serve
      const coming = activeDeployment(entries).newer.find((entry) =>
        COMING_DEPLOYMENT.includes(entry.status),
      );
      if (coming !== undefined) {
        report.refuse(
          1,
          service.name,
          `a newer deployment ${coming.id} is ${String(coming.status)}; run the smoke once it has ended`,
        );
        continue;
      }
    }
    if (status.kind === 'deployed') {
      if (entries.find((entry) => entry.id === status.deployment)?.status === 'SKIPPED') {
        provenSkippedService(report, io, targets, service, sha, entries, facts);
        continue;
      }
      const { active } = activeDeployment(entries);
      // a rollback to this commit: Railway made a new deployment of it, the status names the first
      const deployment = released && active?.commit === sha ? active.id : status.deployment;
      if (!WORKERS.includes(service.name)) {
        const { word, detail } = standingOf(entries, deployment, service.sleeps);
        if (released && word !== undefined) {
          report[word](1, service.name, detail);
          continue;
        }
        // elsewhere only the running deployment's crash counts, also after a redeploy by hand
        if (!released && active?.status === 'CRASHED') {
          report.fail(1, service.name, `deployment ${active.id} is CRASHED`);
          continue;
        }
      }
      facts.set(service.name, { deployed: true, deployment });
      report.pass(1, service.name, `deployed at the commit, deployment ${deployment}`);
      continue;
    }
    // skipped: the service runs an older deployment, which must be healthy
    const { active, newer, unrecognised } = activeDeployment(entries);
    if (unrecognised !== undefined) {
      report.refuse(
        1,
        service.name,
        `skipped at the commit; its deployment ${unrecognised.id} has the unrecognised state ${String(unrecognised.status)}`,
      );
      continue;
    }
    const healthy =
      active !== undefined &&
      (HEALTHY_DEPLOYMENT.includes(active.status) ||
        (service.sleeps && active.status === SLEEPING_DEPLOYMENT));
    if (!healthy) {
      report.fail(
        1,
        service.name,
        `skipped at the commit, and its active deployment is ${active === undefined ? 'missing' : `${String(active.status)} (${active.id})`}`,
      );
      continue;
    }
    facts.set(service.name, { deployed: false, deployment: active.id, commit: active.commit });
    report.pass(
      1,
      service.name,
      `skipped (no watched path changed); running deployment ${active.id} (${active.status}) of commit ${typeof active.commit === 'string' ? active.commit : 'unrecorded'}`,
    );
    for (const entry of newer) {
      report.note(
        1,
        service.name,
        `a newer deployment ${entry.id} is ${String(entry.status)} and not serving; ${active.id} still is`,
      );
    }
  }
  return facts;
}

async function request(io, url, init = {}) {
  return io.fetch(url, {
    redirect: 'manual',
    ...init,
    signal: AbortSignal.timeout(BUDGETS.requestMs),
  });
}

/** A GET with retries for a sleeping client's cold start; the last response or `undefined`. */
async function getWithColdStart(io, url) {
  let last;
  for (let attempt = 0; attempt < BUDGETS.coldStartAttempts; attempt += 1) {
    try {
      last = await request(io, url);
      if (last.status === 200) return last;
    } catch {
      last = undefined;
    }
    const pause = BUDGETS.coldStartBackoffMs[attempt];
    if (pause !== undefined && attempt < BUDGETS.coldStartAttempts - 1) await io.sleep(pause);
  }
  return last;
}

/** A GET retried only while there is no answer or a server error; the last response or `undefined`. */
async function getUntilAnswered(io, url) {
  let last;
  for (let attempt = 0; attempt < BUDGETS.coldStartAttempts; attempt += 1) {
    try {
      last = await request(io, url);
      if (last.status < 500) return last;
    } catch {
      last = undefined;
    }
    const pause = BUDGETS.coldStartBackoffMs[attempt];
    if (pause !== undefined && attempt < BUDGETS.coldStartAttempts - 1) await io.sleep(pause);
  }
  return last;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** Whether a body is the API's success or error envelope. */
function isApiEnvelope(body) {
  return (
    body !== null &&
    typeof body === 'object' &&
    (Object.hasOwn(body, 'data') || Object.hasOwn(body, 'error')) &&
    typeof body.meta?.request_id === 'string'
  );
}

/** The edge facts every response must carry (check 2). */
function edgeProblems(response) {
  const problems = [];
  if (!response.headers.get('cf-ray')) problems.push('no cf-ray header');
  if ((response.headers.get('cf-cache-status') ?? '').toUpperCase() === 'HIT') {
    problems.push('cf-cache-status HIT');
  }
  return problems;
}

/**
 * Checks (2) and (3), and the HTTP half of (4); returns one request ID per role answered, and the
 * roles whose host did not answer (their routing lookup is not attempted: (2) already failed them).
 */
async function checkHosts(report, io, targets) {
  const requestIds = new Map();
  const unreachable = new Set();
  const allHosts = [...targets.web.map(({ host }) => host), targets.apiHost];
  for (const host of allHosts) {
    const protocol = await io.tlsProtocol(host);
    if (protocol === 'TLSv1.2' || protocol === 'TLSv1.3') {
      report.pass(2, host, `TLS ${protocol}`);
    } else {
      report.fail(2, host, `TLS ${protocol ?? 'handshake failed'}, not 1.2 or 1.3`);
    }
    let redirect;
    try {
      redirect = await request(io, `http://${host}/`);
    } catch {
      redirect = undefined;
    }
    const location = redirect?.headers.get('location') ?? '';
    if (
      redirect !== undefined &&
      [301, 302, 307, 308].includes(redirect.status) &&
      location.startsWith(`https://${host}`)
    ) {
      report.pass(2, host, `http redirected to https (${String(redirect.status)})`);
    } else {
      report.fail(
        2,
        host,
        `http not redirected to https (${redirect === undefined ? 'no answer' : String(redirect.status)})`,
      );
    }
  }

  for (const { role, host, gated, teamDomain } of targets.web) {
    if (gated) {
      // behind Access (FIX-SEC-005 Part 3b): Cloudflare answers, so there is no application answer to
      // read and no Railway request id to look up (check (4)'s routing lookup skips the role)
      const answer = await getUntilAnswered(io, `https://${host}/health`);
      const problem = accessProblem(answer, teamDomain);
      if (problem === undefined) {
        report.pass(2, host, '/health sends a visitor with no session to the Access sign-in');
      } else {
        report.fail(2, host, `/health ${problem}`);
      }
      unreachable.add(role);
      continue;
    }
    const response = await getWithColdStart(io, `https://${host}/health`);
    if (response === undefined || response.status !== 200) {
      report.fail(
        2,
        host,
        `/health answered ${response === undefined ? 'nothing' : String(response.status)} after ${String(BUDGETS.coldStartAttempts)} attempts`,
      );
      unreachable.add(role);
      continue;
    }
    const problems = edgeProblems(response);
    if (problems.length > 0) report.fail(2, host, `/health: ${problems.join(', ')}`);
    else report.pass(2, host, '/health 200 through the edge');
    const body = await readJson(response);
    if (isApiEnvelope(body)) {
      report.fail(4, host, `answered with the API envelope; ${role} is not the service behind it`);
    } else {
      report.pass(4, host, 'answered by a web client, not the API');
    }
    const id = response.headers.get('x-railway-request-id');
    if (id) requestIds.set(role, id);
  }

  const api = targets.apiHost;
  for (const path of ['/health/live', '/health/ready']) {
    let response;
    try {
      response = await request(io, `https://${api}${path}`);
    } catch {
      response = undefined;
    }
    if (response?.status !== 200) {
      report.fail(
        2,
        api,
        `${path} answered ${response === undefined ? 'nothing' : String(response.status)}`,
      );
      continue;
    }
    const problems = edgeProblems(response);
    if (problems.length > 0) report.fail(2, api, `${path}: ${problems.join(', ')}`);
    else report.pass(2, api, `${path} 200 through the edge`);
  }

  let root;
  try {
    root = await request(io, `https://${api}/api/v1`);
  } catch {
    root = undefined;
  }
  const rootBody = root === undefined ? undefined : await readJson(root);
  const headerId = root?.headers.get('x-request-id');
  if (root?.status !== 200 || !isApiEnvelope(rootBody)) {
    report.fail(
      4,
      api,
      `GET /api/v1 did not answer with the API envelope (${root === undefined ? 'no answer' : String(root.status)}); another service may sit behind the API host`,
    );
  } else if (rootBody.data?.service_name !== 'fixora-api') {
    report.fail(3, api, 'GET /api/v1 names another service');
  } else if (rootBody.meta.request_id !== headerId) {
    report.fail(3, api, 'meta.request_id differs from x-request-id');
  } else {
    report.pass(3, api, 'GET /api/v1 success envelope of fixora-api, request ID consistent');
    report.pass(4, api, 'answered by fixora-api');
    const problems = edgeProblems(root);
    if (problems.length > 0) report.fail(2, api, `/api/v1: ${problems.join(', ')}`);
  }
  const railwayId = root?.headers.get('x-railway-request-id');
  if (railwayId) requestIds.set('fixora-api', railwayId);
  if (root === undefined) unreachable.add('fixora-api');

  let unknown;
  try {
    unknown = await request(io, `https://${api}/api/v1/smoke-check-unknown-route`);
  } catch {
    unknown = undefined;
  }
  const unknownBody = unknown === undefined ? undefined : await readJson(unknown);
  if (unknown?.status === 404 && unknownBody?.error?.code === 'API_ROUTE_NOT_FOUND') {
    report.pass(3, api, 'unknown route 404 API_ROUTE_NOT_FOUND');
  } else {
    report.fail(
      3,
      api,
      `unknown route answered ${unknown === undefined ? 'nothing' : String(unknown.status)} without API_ROUTE_NOT_FOUND`,
    );
  }

  const preflight = async (origin) => {
    try {
      return await request(io, `https://${api}/api/v1`, {
        method: 'OPTIONS',
        headers: { origin, 'access-control-request-method': 'GET' },
      });
    } catch {
      return undefined;
    }
  };
  for (const origin of targets.origins) {
    const response = await preflight(origin);
    if (response?.headers.get('access-control-allow-origin') === origin) {
      report.pass(3, api, `preflight from the bound origin ${origin} allowed`);
    } else {
      report.fail(3, api, `preflight from the bound origin ${origin} not allowed`);
    }
  }
  const foreign = await preflight(FOREIGN_ORIGIN);
  if (foreign === undefined) {
    report.refuse(3, api, 'the foreign-origin preflight had no answer');
  } else if (foreign.headers.get('access-control-allow-origin') !== null) {
    report.fail(3, api, 'a foreign origin preflight was allowed');
  } else {
    report.pass(3, api, `preflight from a foreign origin refused (${String(foreign.status)})`);
  }

  for (const name of targets.mustNotResolve) {
    const resolved = await io.resolves(name);
    if (resolved === true) report.fail(4, name, 'resolves, but no role is bound to it');
    else if (resolved === false) report.pass(4, name, 'does not resolve');
    else report.refuse(4, name, 'the resolver failed without proving the name absent; rerun');
  }
  return { requestIds, unreachable };
}

/**
 * Check (8): a real page on each web service's public origin. (operations-web: see the note at
 * check (8) above; its `/health` also loads the configuration.) `/health` answers from the server
 * process alone, so a client that fails on a missing required variable still looks healthy; its
 * pages answer 5xx. A 5xx or no answer is retried like a cold start (the bounded attempts), then
 * fails. Only the status code is printed.
 */
async function checkPages(report, io, targets) {
  const pages = [
    ...targets.web.map(({ role, host, gated, teamDomain }) => ({
      role,
      origin: `https://${host}`,
      gated,
      teamDomain,
    })),
    ...targets.unboundWeb.filter(({ origin }) => origin !== undefined),
  ];
  for (const { role, origin, gated, teamDomain } of pages) {
    let last;
    for (let attempt = 0; attempt < BUDGETS.coldStartAttempts; attempt += 1) {
      try {
        last = await request(io, `${origin}/`);
      } catch {
        last = undefined;
      }
      if (last !== undefined && last.status < 500) break;
      const pause = BUDGETS.coldStartBackoffMs[attempt];
      if (pause !== undefined && attempt < BUDGETS.coldStartAttempts - 1) await io.sleep(pause);
    }
    if (gated === true && last !== undefined && last.status < 500) {
      // a page of a host behind Access is the sign-in redirect; anything else is not behind Access
      const problem = accessProblem(last, teamDomain);
      if (problem === undefined)
        report.pass(8, role, `/ answered ${String(last.status)} (Access sign-in)`);
      else report.fail(8, role, `/ ${problem}`);
    } else if (last !== undefined && last.status < 500) {
      report.pass(8, role, `/ answered ${String(last.status)}`);
    } else {
      report.fail(
        8,
        role,
        `/ answered ${last === undefined ? 'nothing' : String(last.status)} after ${String(BUDGETS.coldStartAttempts)} attempts; the service is up but its page does not load (a missing required variable?)`,
      );
    }
  }
  for (const { role, origin } of targets.unboundWeb) {
    if (origin === undefined) {
      report.note(
        8,
        role,
        'no public origin (host not bound in the edge configuration, no domain in the manifest): a real page could not be checked',
      );
    }
  }
}

/**
 * Check (9): `apply.mjs verify` for the environment, read-only. Its findings fail the smoke; a
 * refusal or a crash is ambiguous.
 */
function checkLiveConfiguration(report, io, environment, base) {
  const lines = [];
  let code;
  try {
    code = io.verify(environment, base, (line) => lines.push(line));
  } catch {
    report.refuse(9, environment, 'apply.mjs verify stopped unexpectedly; rerun');
    return;
  }
  const detail = (line) => line.replace(/^railway-apply\s+(?:FAIL|REFUSED|ERROR)?\s*/, '');
  const findings = lines.filter((line) => /^railway-apply (FAIL|REFUSED|ERROR)\b/.test(line));
  if (code === 0) {
    report.pass(9, environment, 'live configuration matches the manifest (apply.mjs verify)');
  } else if (code === 2) {
    report.refuse(9, environment, findings.map(detail).join('; ') || 'apply.mjs verify refused');
  } else if (findings.length === 0) {
    report.fail(9, environment, 'apply.mjs verify failed without a finding');
  } else {
    for (const line of findings) report.fail(9, environment, detail(line));
  }
}

/** Retries a log read until `found` returns a value, Railway's ingestion delay allowing. */
async function withLogRetries(io, read, found) {
  for (let attempt = 1; attempt <= BUDGETS.logAttempts; attempt += 1) {
    const value = found(read());
    if (value !== undefined) return value;
    if (attempt < BUDGETS.logAttempts) await io.sleep(BUDGETS.logPauseMs);
  }
  return undefined;
}

/** `railway logs <deployment> --http --request-id <id>` of one service, as records. */
function readHttpLogs(io, targets, service, deployment, id) {
  return logRecords(
    railwayText(
      io.railway,
      [
        'logs',
        deployment,
        '--http',
        '--request-id',
        id,
        '--service',
        service,
        '--project',
        targets.projectId,
        '--environment',
        targets.environmentId,
        '--lines',
        String(BUDGETS.httpLogLines),
        '--json',
      ],
      `railway logs --http (${service})`,
    ),
  );
}

/**
 * The deployments read once when a request is not in the expected deployment's HTTP log: every
 * other routed service's (a misroute), then the service's own newer ones and the one just before the
 * expected (a newer deployment, or the previous one still answering during the overlap).
 */
function routingCandidates(role, expected, owner, own) {
  const candidates = [...owner]
    .filter(([, service]) => service !== role)
    .map(([deployment, service]) => ({ service, deployment }));
  const at = own.findIndex((entry) => entry.id === expected);
  const mine = at === -1 ? own.slice(0, 2) : own.slice(0, at + 2);
  for (const entry of mine) {
    if (entry.id !== expected) candidates.push({ service: role, deployment: entry.id });
  }
  return candidates;
}

/** The rest of check (4): each host's request ID in the intended service's HTTP logs. */
async function checkRouting(report, io, targets, facts, { requestIds, unreachable }) {
  const routed = [...targets.web.map(({ role }) => role), 'fixora-api'];
  const owner = new Map(
    routed.filter((role) => facts.has(role)).map((role) => [facts.get(role).deployment, role]),
  );
  for (const role of routed) {
    const fact = facts.get(role);
    const id = requestIds.get(role);
    // check (1) or (2) already reported the service or its host
    if (fact === undefined || unreachable.has(role)) continue;
    if (id === undefined) {
      report.refuse(4, role, 'no x-railway-request-id on its response to look up');
      continue;
    }
    const expected = fact.deployment;
    let answered = await withLogRetries(
      io,
      () => readHttpLogs(io, targets, role, expected, id),
      (records) => httpAnswer(records, id, expected),
    );
    let own;
    if (answered === undefined) {
      // after the ingestion delay: one read of every deployment that could have answered instead
      own = readDeploymentList(io, targets, role);
      for (const candidate of routingCandidates(role, expected, owner, own)) {
        const records = readHttpLogs(io, targets, candidate.service, candidate.deployment, id);
        answered = httpAnswer(records, id, candidate.deployment);
        if (answered !== undefined) break;
      }
    }
    if (answered === undefined) {
      report.refuse(
        4,
        role,
        `request ${id} not found in the HTTP logs of deployment ${expected} after ${String(BUDGETS.logAttempts)} attempts, nor of any other routed deployment`,
      );
      continue;
    }
    const other = owner.get(answered);
    if (answered === expected) {
      report.pass(4, role, `request ${id} answered by deployment ${answered}`);
    } else if (other !== undefined && other !== role) {
      report.fail(4, role, `request ${id} was answered by ${other} (deployment ${answered})`);
    } else {
      own ??= readDeploymentList(io, targets, role);
      const at = own.findIndex((entry) => entry.id === answered);
      const expectedAt = own.findIndex((entry) => entry.id === expected);
      if (at !== -1 && expectedAt !== -1 && at < expectedAt) {
        report.refuse(
          4,
          role,
          `request ${id} was answered by the newer deployment ${answered}; run the smoke for the commit it runs`,
        );
      } else {
        report.fail(
          4,
          role,
          `request ${id} was answered by deployment ${answered}, not ${expected}`,
        );
      }
    }
  }
}

/**
 * Check (5) for a backend deployed at the commit: the deployment its status names must still be the
 * current one and SUCCESS. A newer current deployment supersedes it (exit 2); any other state fails.
 */
function checkCurrentDeployment(report, io, targets, service, fact) {
  const entries = readDeploymentList(io, targets, service);
  const { word, current, detail } = standingOf(entries, fact.deployment, false);
  if (word === undefined) {
    report.pass(5, service, `deployment ${current.id} ${current.status}, the current one`);
    return;
  }
  const retired =
    word === 'fail' &&
    service === 'fixora-ai-worker' &&
    ['CRASHED', 'FAILED'].includes(current.status)
      ? '; the previous AI worker was retired (no health check), redeploy after a fix (D9)'
      : '';
  report[word](5, service, `${detail}${retired}`);
}

/** Checks (5) to (7) for the backends. */
async function checkBackends(report, io, targets, facts, sha) {
  for (const service of BACKENDS) {
    const fact = facts.get(service);
    if (fact === undefined) continue; // check (1) already reported it
    if (!fact.deployed && !fact.provenSkip) {
      if (service !== 'fixora-api') {
        report.pass(5, service, 'skipped; its current deployment is healthy (1)');
      }
      report.note(6, service, 'not deployed at the commit; nothing to read');
      continue;
    }
    // a proven skip is read as the deployment that serves: its own commit is the version it carries
    const version = fact.provenSkip ? fact.commit : sha;
    const read = () =>
      logRecords(
        railwayText(
          io.railway,
          [
            'logs',
            fact.deployment,
            '--deployment',
            '--service',
            service,
            '--project',
            targets.projectId,
            '--environment',
            targets.environmentId,
            '--lines',
            String(BUDGETS.deployLogLines),
            '--json',
          ],
          `railway logs --deployment (${service})`,
        ),
      );
    const own = (records) => records.filter((record) => record.service_name === service);
    const gate = await withLogRetries(io, read, (records) =>
      own(records).find((record) => record.message === GATE_LINE),
    );
    const start = await withLogRetries(io, read, (records) =>
      own(records).find((record) => startLinesOf(service).includes(record.message)),
    );
    if (gate === undefined) {
      // the gate logs before the start line: a start line without it is a build from before the
      // gate (FIX-DEP-007 D4 not yet on main, the expected pre-merge result, D11) or a lost line
      const why =
        start === undefined
          ? ''
          : '; its start line is there, so a build from before the migration gate (FIX-DEP-007 D4) or a lost log line';
      report.refuse(
        6,
        service,
        `no "${GATE_LINE}" line in deployment ${fact.deployment} after ${String(BUDGETS.logAttempts)} attempts${why}`,
      );
    } else if (
      // both run a build that is not the newest: its ledger has to be exactly the target's
      (fact.provenSkip || targets.rolledBack) &&
      !(
        gate.ledger_version === gate.bundled_version &&
        gate.bundled_version === expectedLedger(io.git, sha)
      )
    ) {
      report.fail(
        6,
        service,
        `${GATE_LINE} reads ledger ${String(gate.ledger_version)}, build ${String(gate.bundled_version)}, but the target ${sha} expects ${expectedLedger(io.git, sha)}`,
      );
    } else {
      report.pass(
        6,
        service,
        `${GATE_LINE} (ledger ${String(gate.ledger_version)}, build ${String(gate.bundled_version)})`,
      );
    }
    if (start === undefined) {
      report.refuse(
        7,
        service,
        `no start line in deployment ${fact.deployment} after ${String(BUDGETS.logAttempts)} attempts`,
      );
    } else if (start.service_version !== version || start.environment !== targets.environment) {
      report.fail(
        7,
        service,
        `start line carries version ${String(start.service_version)} and environment ${String(start.environment)}, not ${version} and ${targets.environment}`,
      );
    } else {
      report.pass(
        7,
        service,
        `start line carries version ${version} and environment ${targets.environment}`,
      );
    }
    if (service === 'fixora-api') {
      const preDeploy = own(read()).find(
        (record) => PRE_DEPLOY_LINES.includes(record.message) && record.service_version === version,
      );
      if (preDeploy === undefined) {
        report.note(
          6,
          service,
          'the pre-deploy lines are not in the deployment log; record them from the Railway dashboard (D11)',
        );
      } else {
        report.note(
          6,
          service,
          `pre-deploy: ${String(preDeploy.message)} (ledger ${String(preDeploy.ledger_version)}, ${String(preDeploy.environment)}, ${version})`,
        );
      }
    }
    if (service !== 'fixora-api') checkCurrentDeployment(report, io, targets, service, fact);
  }
}

/**
 * Runs the smoke; returns the exit code. Every outside call is injected: `gh` and `railway` (argv
 * in, `{ status, stdout }` out), `fetch`, `tlsProtocol(host)`, `resolves(name)`, `sleep(ms)` and
 * `now()`; `out` is the only output channel.
 */
export async function main(
  argv,
  {
    out = console.log,
    root = REPO_ROOT,
    gh: injectedGh = createGhRunner(),
    railway: injectedRailway,
    railwayConfig = RAILWAY_CONFIG_PATH,
    fetch: fetchImpl = globalThis.fetch,
    tlsProtocol = tlsProtocolOf,
    resolves = nameResolves,
    git: injectedGit,
    sleep = realSleep,
    now = Date.now,
    manifests,
    verify = applyMain,
    proveLink = linkGuard,
  } = {},
) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        environment: { type: 'string' },
        sha: { type: 'string' },
        root: { type: 'string' },
        'rolled-back': { type: 'boolean' },
      },
    });
  } catch (error) {
    out(`${TAG} ERROR ${error.message}`);
    return 2;
  }
  const environment = parsed.values.environment;
  if (environment === undefined || !RAILWAY_ENVIRONMENTS.includes(environment)) {
    out(
      `${TAG} ERROR usage: smoke.mjs --environment ${RAILWAY_ENVIRONMENTS.join('|')} [--sha <commit>] [--root <dir>] [--rolled-back]`,
    );
    return 2;
  }
  const rolledBack = parsed.values['rolled-back'] === true;
  if (rolledBack && (environment !== 'staging' || parsed.values.sha === undefined)) {
    out(
      `${TAG} ERROR --rolled-back is for Staging only and needs --sha <the commit it was rolled back to>`,
    );
    return 2;
  }
  const base = resolve(parsed.values.root ?? root);
  const report = createReport(out);
  let sha;
  const gh = (args) => {
    if (!isReadOnlyGh(args)) throw new Refusal('a gh call is not a read this tool may make');
    return injectedGh(args);
  };
  const finish = (code) => {
    out(summaryLine({ environment, sha, code, counts: report.counts, at: now(), rolledBack }));
    return code;
  };
  try {
    let manifest;
    let edge;
    try {
      manifest =
        manifests?.railway ??
        JSON.parse(readFileSync(resolve(base, manifestPathOf(environment)), 'utf8'));
      edge =
        manifests?.cloudflare ??
        JSON.parse(readFileSync(resolve(base, `deploy/cloudflare/${environment}.json`), 'utf8'));
    } catch {
      throw new Refusal('the Railway manifest or the Cloudflare configuration cannot be read');
    }
    // FIX-DEP-003 hand-off H-1 of FIX-DEP-008 (D-4): Production is smoked only once it exists as the
    // manifest describes it; until then the run is refused before any call
    if (environment === PRODUCTION) {
      const unset = [
        ...missingIds(manifest).map((field) => `${field} ID`),
        ...productionUnset(manifest),
      ];
      if (unset.length > 0) {
        throw new Refusal(
          `the Production manifest's ${unset.join(', ')} are not set; Production is not provisioned (FIX-DEP-003)`,
        );
      }
    }
    const targets = {
      ...smokeTargets(structuredClone(manifest), structuredClone(edge), environment),
      rolledBack,
    };

    if (gh(['auth', 'status']).status !== 0) throw new Refusal('gh is not logged in');
    sha = resolveSha(gh, targets, parsed.values.sha);
    // the refusals before any wait
    const newer = onMain(gh, targets, sha);
    ciState(gh, targets, sha);

    const linkDir = linkDirOf(base, environment);
    const railwayRunner =
      injectedRailway ?? createRunner(linkDir, { createDir: environment !== 'development' });
    const railway = (args, options) => {
      if (!isReadOnlyRailway(args)) {
        throw new Refusal(
          `railway ${String(args[0])} ${String(args[1])} is not a read this tool may make`,
        );
      }
      return railwayRunner(args, options);
    };
    try {
      proveLink(manifest, railway, {
        root: linkDir,
        configPath: railwayConfig,
        protect: environment === 'development' ? undefined : base,
      });
    } catch (error) {
      if (typeof error?.exitCode === 'number') {
        throw new Refusal(`the Railway link is not proven: ${error.message}`);
      }
      throw error;
    }

    const io = {
      gh,
      railway,
      git: injectedGit ?? createGitRunner(base),
      fetch: fetchImpl,
      tlsProtocol,
      resolves,
      sleep,
      now,
      verify: (env, dir, write) =>
        verify(['verify', '--environment', env, '--root', dir], {
          runner: (args, options) => {
            if (!isReadOnlyVerify(args)) {
              throw new Refusal(
                `railway ${String(args[0])} ${String(args[1])} is not a read verify may make`,
              );
            }
            return railwayRunner(args, options);
          },
          out: write,
          railwayConfig,
        }),
    };
    if (rolledBack) {
      const from = rolledBackFrom(io, targets, sha, newer);
      out(`${TAG} ${targets.projectName} is rolled back on purpose from ${from} to ${sha}`);
    }
    out(`${TAG} ${targets.projectName} at ${sha}: waiting for every status to be terminal`);
    const contexts = await awaitStatuses(io, targets, sha, newer);
    const facts = checkDeployments(
      report,
      io,
      targets,
      contexts,
      judgedByWhatServes(targets) ? new Map() : supersededServices(gh, targets, newer),
      sha,
    );
    const answered = await checkHosts(report, io, targets);
    await checkRouting(report, io, targets, facts, answered);
    await checkBackends(report, io, targets, facts, sha);
    await checkPages(report, io, targets);
    checkLiveConfiguration(report, io, environment, base);
    checkCurrency(report, io, targets, facts, sha, newer);
    return finish(report.exitCode());
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    report.refuse('-', 'smoke', error.message);
    return finish(report.counts.fail > 0 ? 1 : 2);
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.log(`${TAG} ERROR ${error instanceof Error ? error.message : 'unexpected failure'}`);
      process.exitCode = 2;
    },
  );
}

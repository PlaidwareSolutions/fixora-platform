/**
 * FIX-DEP-007, decisions D5 and D6 (AC-03): `smoke.mjs` against an in-memory fake of GitHub (`gh
 * api`), Railway (the CLI), the public hosts (`fetch`), TLS and DNS, with a fake clock. Each refusal
 * and each failure of the plan's table is a deliberate case giving its exit code and naming the
 * check, host or service; the passing cases cover a commit deployed everywhere, a commit touching no
 * watched path (all eight skipped), an API-only commit, the default commit skipping a newer commit
 * with skipped statuses only, and a combined status holding both environments. The real Staging and
 * Development configurations give the targets. No test calls GitHub, Railway, Cloudflare or the
 * network; every Railway call is a read, every log read has `--lines` and names its deployment (an
 * HTTP log read of the fake answers only for the deployment that answered the request, as the CLI's
 * deployment and `--request-id` filters do).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from '../manifest-yaml.mjs';
import { linkDirOf } from './apply.mjs';
import { PRE_DEPLOY_COMMAND, manifestPathOf } from './rules.mjs';
import {
  BUDGETS,
  FOREIGN_ORIGIN,
  GATE_LINE,
  START_LINES,
  AI_WORKER_PROCESSING_START_LINE,
  activeDeployment,
  classifyStatus,
  deploymentOfUrl,
  httpAnswer,
  isReadOnlyGh,
  isReadOnlyRailway,
  isReadOnlyVerify,
  logRecords,
  STAFF_ROLES,
  accessProblem,
  main,
  nameResolves,
  smokeTargets,
  summaryLine,
} from './smoke.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const readJson = (path) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));
const STAGING = readJson(manifestPathOf('staging'));
const STAGING_EDGE = readJson('deploy/cloudflare/staging.json');
const DEVELOPMENT = readJson(manifestPathOf('development'));
const DEVELOPMENT_EDGE = readJson('deploy/cloudflare/development.json');

/**
 * Staging as it was before the staff hosts were bound (FIX-SEC-005 Part 3b): Operations and
 * Management with no host and no custom domain, for the paths a web service without an origin takes.
 */
function staffUnbound() {
  const railway = structuredClone(STAGING);
  const cloudflare = structuredClone(STAGING_EDGE);
  for (const role of STAFF_ROLES) {
    cloudflare.hosts[role] = null;
    const service = railway.services.find((candidate) => candidate.name === role);
    delete service.customDomains;
    delete service.variables.PORT;
  }
  return { railway, cloudflare };
}

/** The environment a `world` stands for: Staging as committed, unless a test brings its own. */
const STAGING_STAND = Object.freeze({ railway: STAGING, edge: STAGING_EDGE });

/**
 * Production as it could look once the owner has created it: the committed configurations with every
 * open value filled in with a **made-up** one. Nothing here is a decision (OD-W11-03, -04, -05) and no
 * host, ID or team exists.
 */
function productionStand() {
  const railway = readJson(manifestPathOf('production'));
  const edge = readJson('deploy/cloudflare/production.json');
  const uuid = (last) => `11111111-1111-4111-8111-${String(last).padStart(12, '0')}`;
  railway.workspace = { name: 'Made-up workspace', id: uuid(1) };
  railway.project.id = uuid(2);
  railway.environment.id = uuid(3);
  railway.budget = { monthlyDollars: 1, enforcement: 'monitored' };
  railway.recovery = { ...railway.recovery, providerBackups: 'made-up', pitr: true };
  edge.zone = { ...edge.zone, name: 'fixora.example', id: 'f'.repeat(32) };
  for (const role of Object.keys(edge.hosts)) {
    edge.hosts[role] =
      `live-${role === 'fixora-api' ? 'api' : role.replace(/-web$/, '')}.fixora.example`;
  }
  for (const service of railway.services) {
    service.region = 'us-east4-eqdc4a';
    if (STAFF_ROLES.includes(service.name)) {
      service.variables.STAFF_EDGE_ACCESS_TEAM_DOMAIN = 'made-up.cloudflareaccess.com';
    }
  }
  railway.services.find(({ name }) => name === 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS =
    Object.entries(edge.hosts)
      .filter(([role]) => role !== 'fixora-api' && !STAFF_ROLES.includes(role))
      .map(([, host]) => `https://${host}`)
      .join(',');
  return { railway, edge };
}

const tempDir = mkdtempSync(join(tmpdir(), 'fixora-railway-smoke-test-'));
after(() => rmSync(tempDir, { recursive: true, force: true }));

const REPO = 'PlaidwareSolutions/fixora-platform';
const SHA = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const NEWER = 'c'.repeat(40);
const OFF_MAIN = 'd'.repeat(40);
const PROJECT = STAGING.project.id;
const ENVIRONMENT = STAGING.environment.id;
const SERVICES = STAGING.services.filter((s) => s.source !== undefined).map((s) => s.name);
const WEB = Object.entries(STAGING_EDGE.hosts).filter(([, host]) => typeof host === 'string');
const API_HOST = STAGING_EDGE.hosts['fixora-api'];
// the API's CORS origins: the bound web roles whose browsers call it, never a staff role's
const BOUND_ORIGINS = WEB.filter(
  ([role]) => role !== 'fixora-api' && !STAFF_ROLES.includes(role),
).map(([, h]) => `https://${h}`);
const DEPLOYED = 'Deployment succeeded';
const SKIPPED = 'No deployment needed - watched paths not modified';

/** A stable UUID per service and generation, so a deployment ID names its service. */
const deploymentId = (service, generation = 1) => {
  const index = SERVICES.indexOf(service) + 1;
  return `00000000-0000-4000-8${String(generation).padStart(3, '0')}-${String(index).padStart(12, '0')}`;
};
const targetUrl = (service, id, project = PROJECT, environment = ENVIRONMENT) =>
  `https://railway.com/project/${project}/service/${deploymentId(service, 9)}?environmentId=${environment}&id=${id}`;

function status(
  service,
  { state = 'success', description = DEPLOYED, id, prefix, project, environment } = {},
) {
  return {
    context: `${prefix ?? 'Fixora Staging'} - ${service}`,
    state,
    description,
    target_url: targetUrl(service, id ?? deploymentId(service), project, environment),
    updated_at: '2026-11-01T21:43:52Z',
  };
}

/** The combined status of a commit: the eight Staging contexts, each deployed unless overridden. */
function combined(overrides = {}, { extra = [], drop = [] } = {}) {
  const statuses = SERVICES.filter((s) => !drop.includes(s)).map(
    (service) => overrides[service] ?? status(service),
  );
  return { state: 'success', statuses: [...statuses, ...extra], total_count: statuses.length };
}
const allSkipped = () =>
  combined(Object.fromEntries(SERVICES.map((s) => [s, status(s, { description: SKIPPED })])));

/** One deployment log, as `railway logs --deployment --json` prints it (three record shapes). */
function deployLog(
  service,
  { version = SHA, gate = true, start = true, startLine, environment = 'staging' } = {},
) {
  const fields = { service_name: service, service_version: version, environment };
  const lines = [];
  const line = (message, extra = {}) => {
    const record = { ...fields, ...extra, level: 'info', message };
    if (service === 'fixora-api') {
      // attributes as an object
      lines.push(
        JSON.stringify({
          timestamp: '2026-11-01T21:44:00Z',
          message,
          attributes: { ...fields, ...extra },
        }),
      );
    } else if (service === 'fixora-worker') {
      lines.push(JSON.stringify({ timestamp: '2026-11-01T21:44:00Z', ...record }));
    } else {
      // the message itself a JSON log line
      lines.push(
        JSON.stringify({ timestamp: '2026-11-01T21:44:00Z', message: JSON.stringify(record) }),
      );
    }
  };
  line('database migrations up to date', { ledger_version: 5 });
  if (gate) line(GATE_LINE, { ledger_version: '0005', bundled_version: '0005' });
  if (start) line(startLine ?? START_LINES[service]);
  lines.push('not json');
  return `${lines.join('\n')}\n`;
}

/**
 * The fake world: GitHub, Railway, the hosts, TLS, DNS and a clock. `options` changes one thing at a
 * time; `calls` records every gh and Railway argv, `sleeps` every pause.
 */
function world(options = {}) {
  const {
    sha = SHA,
    commits = [SHA, OLD],
    statuses = { [SHA]: combined() },
    compare = { [SHA]: { status: 'identical', commits: [] } },
    checkRuns = { [SHA]: { conclusion: 'success', status: 'completed' } },
    deployments = {},
    deployLogs = {},
    httpAnswers = {},
    httpRaw = () => undefined,
    fetchOverride = () => undefined,
    tls = () => 'TLSv1.3',
    // git proves a skipped deployment and each service's currency with main (10); by default every
    // fixture commit is known, each an ancestor of the next, and no file changed between them
    git = (args) => {
      if (args[0] === 'cat-file') return { status: 0, stdout: '' };
      if (args[0] === 'merge-base') return { status: 0, stdout: '' };
      if (args[0] === 'diff') return { status: 0, stdout: '' };
      throw new Error(`unexpected git call ${args.join(' ')}`);
    },
    resolvesNames = [],
    unresolvable = [],
    ghLoggedIn = true,
    linkFails = false,
    statusSequence,
    verify = () => 0,
    proveLink,
    verifyLines = [],
    realVerify = false,
    stand = STAGING_STAND,
    ghFails = () => false,
    railwayFails = () => false,
  } = options;
  const environmentName = stand.railway.environment.name;
  const project = stand.railway.project;
  const standHosts = Object.entries(stand.edge.hosts).filter(([, host]) => host !== null);
  const calls = { gh: [], railway: [], fetch: [], requests: [], verify: [] };
  const sleeps = [];
  let clock = Date.parse('2026-11-01T22:00:00Z');
  let statusReads = 0;

  const ok = (value) => ({ status: 0, stdout: JSON.stringify(value) });
  const gh = (args) => {
    calls.gh.push(args);
    if (ghFails(args)) return { status: 1, stdout: '' };
    if (args[0] === 'auth') return { status: ghLoggedIn ? 0 : 1, stdout: '' };
    assert.deepEqual(args.slice(0, 3), ['api', '--method', 'GET']);
    const path = args[3];
    assert.ok(path.startsWith(`repos/${REPO}/`), path);
    const rest = path.slice(`repos/${REPO}/`.length);
    assert.ok(!rest.includes('/statuses'), 'the raw status list is never read');
    let match;
    if ((match = /^commits\?sha=main&per_page=(\d+)$/.exec(rest))) {
      return ok(commits.map((value) => ({ sha: value })));
    }
    if ((match = /^commits\/([0-9a-f]+)\/status\?per_page=100$/.exec(rest))) {
      statusReads += match[1] === sha ? 1 : 0;
      if (statusSequence !== undefined && match[1] === sha) {
        return ok(statusSequence[Math.min(statusReads - 1, statusSequence.length - 1)]);
      }
      return ok(statuses[match[1]] ?? { statuses: [] });
    }
    if ((match = /^commits\/([0-9a-f]+)\/check-runs\?check_name=checks&per_page=100$/.exec(rest))) {
      const run = checkRuns[match[1]];
      return ok({ check_runs: run === undefined ? [] : [{ id: 7, name: 'checks', ...run }] });
    }
    if ((match = /^commits\/([0-9a-f]+)$/.exec(rest))) {
      const full = [SHA, OLD, NEWER, OFF_MAIN].find((value) => value.startsWith(match[1]));
      return full === undefined ? { status: 1, stdout: '' } : ok({ sha: full });
    }
    if ((match = /^compare\/([0-9a-f]+)\.\.\.main$/.exec(rest))) {
      return ok(compare[match[1]] ?? { status: 'diverged', commits: [] });
    }
    throw new Error(`unexpected gh call ${path}`);
  };

  const configPath = join(tempDir, `railway-config-${String(Math.random()).slice(2)}.json`);
  writeFileSync(
    configPath,
    JSON.stringify({
      projects: {
        [repoRoot]: { project: DEVELOPMENT.project.id, environment: DEVELOPMENT.environment.id },
        [linkDirOf(repoRoot, environmentName)]: {
          project: project.id,
          environment: stand.railway.environment.id,
        },
      },
    }),
  );
  const flag = (args, name) => args[args.indexOf(name) + 1];
  const railway = (args) => {
    calls.railway.push(args);
    if (railwayFails(args)) return { status: 1, stdout: '' };
    const [command] = args;
    if (command === 'link') return { status: linkFails ? 1 : 0, stdout: '' };
    if (command === 'status') {
      return ok({
        id: project.id,
        name: project.name,
        workspaceId: stand.railway.workspace.id,
        environments: {
          edges: [{ node: { id: stand.railway.environment.id, name: environmentName } }],
        },
      });
    }
    if (realVerify && args[1] === 'list' && ['service', 'domain', 'tcp-proxy'].includes(command)) {
      return ok(command === 'service' ? SERVICES.map((name) => ({ id: `svc-${name}`, name })) : []);
    }
    if (realVerify && command === 'environment' && args[1] === 'config') {
      return ok({ services: {} });
    }
    if (command === 'deployment' && args[1] === 'list') {
      const service = flag(args, '--service');
      return ok(
        deployments[service] ?? [
          { id: deploymentId(service), status: 'SUCCESS', meta: { commitHash: SHA } },
          { id: deploymentId(service, 0), status: 'REMOVED', meta: { commitHash: OLD } },
        ],
      );
    }
    if (command === 'logs') {
      assert.ok(args.includes('--lines'), 'every log read has --lines');
      assert.ok(args.includes('--json'));
      const id = args[1];
      assert.match(id, /^[0-9a-f-]{36}$/, 'every log read names its deployment');
      if (args.includes('--http')) {
        const requestId = flag(args, '--request-id');
        const raw = httpRaw(id, requestId);
        if (raw !== undefined) return { status: 0, stdout: raw };
        // the request `req-<role>` was answered by that role's deployment unless overridden
        const answeredBy = httpAnswers[requestId] ?? deploymentId(requestId.replace(/^req-/, ''));
        const stdout =
          answeredBy === id
            ? `${JSON.stringify({ requestId, deploymentId: id, httpStatus: 200 })}\n`
            : '';
        return { status: 0, stdout };
      }
      assert.ok(args.includes('--deployment'));
      const service = flag(args, '--service');
      return {
        status: 0,
        stdout: deployLogs[id] ?? deployLog(service, { environment: environmentName }),
      };
    }
    throw new Error(`unexpected railway call ${args.join(' ')}`);
  };

  const roleOf = (host) => standHosts.find(([, h]) => h === host)?.[0];
  const allowedOrigins = standHosts
    .filter(([role]) => role !== 'fixora-api' && !STAFF_ROLES.includes(role))
    .map(([, host]) => `https://${host}`);
  const teamOf = (role) =>
    stand.railway.services.find(({ name }) => name === role).variables
      .STAFF_EDGE_ACCESS_TEAM_DOMAIN;
  const edgeHeaders = (role, extra = {}) => ({
    'cf-ray': '8f00000000000000-IAD',
    'cf-cache-status': 'DYNAMIC',
    'x-railway-request-id': `req-${role}`,
    'set-cookie': 'session=never-printed',
    ...extra,
  });
  const json = (value, status, headers) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    });
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    calls.fetch.push(`${method} ${url.href}`);
    calls.requests.push({ host: url.hostname, path: url.pathname, init });
    assert.ok(['GET', 'OPTIONS'].includes(method), 'no mutating request');
    const override = await fetchOverride(url, init, { json, edgeHeaders });
    if (override !== undefined) return override;
    const role = roleOf(url.hostname);
    if (url.protocol === 'http:') {
      return new Response(null, { status: 301, headers: { location: `https://${url.hostname}/` } });
    }
    if (STAFF_ROLES.includes(role)) {
      // behind Access: a visitor with no session is sent to the team's sign-in by Cloudflare itself
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://${teamOf(role)}/cdn-cgi/access/login/${url.hostname}`,
          'cf-ray': '8f00000000000000-IAD',
        },
      });
    }
    if (role !== 'fixora-api') {
      return json({ status: 'ok' }, 200, edgeHeaders(role));
    }
    if (url.pathname.startsWith('/health/')) {
      return json(
        { data: { status: 'ok' }, meta: { request_id: 'r-health' } },
        200,
        edgeHeaders(role),
      );
    }
    if (method === 'OPTIONS') {
      const origin = init.headers?.origin;
      return allowedOrigins.includes(origin)
        ? new Response(null, {
            status: 204,
            headers: { 'access-control-allow-origin': origin, ...edgeHeaders(role) },
          })
        : new Response(null, { status: 403, headers: edgeHeaders(role) });
    }
    if (url.pathname === '/api/v1') {
      return json(
        { data: { service_name: 'fixora-api', api_version: 'v1' }, meta: { request_id: 'r-root' } },
        200,
        edgeHeaders(role, { 'x-request-id': 'r-root' }),
      );
    }
    return json(
      { error: { code: 'API_ROUTE_NOT_FOUND', retryable: false }, meta: { request_id: 'r-404' } },
      404,
      edgeHeaders(role, { 'x-request-id': 'r-404' }),
    );
  };

  const lines = [];
  const run = (argv = ['--environment', environmentName, '--sha', sha]) =>
    main(argv, {
      out: (line) => lines.push(line),
      root: repoRoot,
      ...(options.manifests === undefined && stand === STAGING_STAND
        ? {}
        : { manifests: options.manifests ?? { railway: stand.railway, cloudflare: stand.edge } }),
      gh,
      railway,
      railwayConfig: configPath,
      git,
      fetch: fetchImpl,
      ...(realVerify
        ? {}
        : {
            verify: (argv, { runner, out }) => {
              const [mode, , environment, , dir] = argv;
              assert.equal(mode, 'verify');
              calls.verify.push([environment, dir]);
              for (const line of verifyLines) out(line);
              return verify(environment, runner);
            },
          }),
      ...(proveLink === undefined ? {} : { proveLink }),
      tlsProtocol: async (host) => tls(host),
      resolves: async (name) =>
        unresolvable.includes(name) ? undefined : resolvesNames.includes(name),
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    });
  return { run, lines, calls, sleeps, text: () => lines.join('\n') };
}

/** The line(s) of one word and check, for assertions naming the subject. */
const linesOf = (w, word, check) =>
  w.lines.filter((line) => line.startsWith(`railway-smoke ${word} (${String(check)})`));

function assertReadOnlyRailway(w) {
  for (const args of w.calls.railway) {
    assert.ok(['link', 'status', 'deployment', 'logs'].includes(args[0]), args.join(' '));
    if (args[0] === 'deployment') assert.equal(args[1], 'list');
  }
}

function assertNoLeak(w) {
  const text = w.text();
  assert.doesNotMatch(text, /never-printed|set-cookie|8f00000000000000/);
}

describe('smokeTargets', () => {
  test('the real Staging configurations give eight contexts, five web hosts (two behind Access), one API host and three CORS origins', () => {
    const targets = smokeTargets(STAGING, STAGING_EDGE, 'staging');
    assert.equal(targets.contextPrefix, 'Fixora Staging - ');
    assert.equal(targets.repo, REPO);
    assert.deepEqual(
      targets.services.map((s) => s.name),
      [
        'homeowner-web',
        'technician-web',
        'operations-web',
        'contractor-web',
        'management-web',
        'fixora-api',
        'fixora-worker',
        'fixora-ai-worker',
      ],
    );
    assert.deepEqual(
      targets.web.map((w) => w.host),
      [
        'fixora-staging-homeowner.nawazcoded.me',
        'fixora-staging-technician.nawazcoded.me',
        'fixora-staging-operations.nawazcoded.me',
        'fixora-staging-contractor.nawazcoded.me',
        'fixora-staging-management.nawazcoded.me',
      ],
    );
    assert.deepEqual(
      targets.web.filter((w) => w.gated).map((w) => w.role),
      ['operations-web', 'management-web'],
    );
    assert.equal(targets.apiHost, 'fixora-staging-api.nawazcoded.me');
    assert.deepEqual(targets.origins, BOUND_ORIGINS);
    assert.deepEqual(targets.mustNotResolve, ['fixora-staging-smoke-undeclared.nawazcoded.me']);
  });

  test('before the staff hosts were bound their names were the ones that must not resolve', () => {
    const { railway, cloudflare } = staffUnbound();
    const targets = smokeTargets(railway, cloudflare, 'staging');
    assert.deepEqual(targets.mustNotResolve, [
      'fixora-staging-operations.nawazcoded.me',
      'fixora-staging-management.nawazcoded.me',
      'fixora-staging-smoke-undeclared.nawazcoded.me',
    ]);
  });

  test('the staff roles are exactly the restricted public roles of the Deployment Manifest YAML', () => {
    const yaml = parseYamlSubset(
      readFileSync(
        join(repoRoot, 'docs/06-build/railway-cloudflare-deployment-manifest.yaml'),
        'utf8',
      ),
    );
    const restricted = yaml.services
      .filter((service) => service.public === true && service.access !== undefined)
      .map((service) => service.name);
    assert.deepEqual([...STAFF_ROLES].sort(), restricted.sort());
  });

  test('the real Development configurations give its own names, the apex homeowner host included', () => {
    const targets = smokeTargets(DEVELOPMENT, DEVELOPMENT_EDGE, 'development');
    assert.equal(targets.contextPrefix, 'Fixora Development - ');
    assert.equal(targets.web.length, 5);
    assert.deepEqual(targets.mustNotResolve, ['fixora-smoke-undeclared.nawazcoded.me']);
  });

  test('refuses another environment, an unbound API host and CORS origins that differ from the bound ones', () => {
    assert.throws(() => smokeTargets(STAGING, DEVELOPMENT_EDGE, 'staging'), /not staging's/);
    const unbound = structuredClone(STAGING_EDGE);
    unbound.hosts['fixora-api'] = null;
    assert.throws(() => smokeTargets(STAGING, unbound, 'staging'), /API host is not bound/);
    const cors = structuredClone(STAGING);
    cors.services.find((s) => s.name === 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS =
      'https://elsewhere.example';
    assert.throws(() => smokeTargets(cors, STAGING_EDGE, 'staging'), /API_CORS_ALLOWED_ORIGINS/);
  });
});

describe('status classification', () => {
  test('a deployment is named by the status link; a link to another project is never trusted', () => {
    const id = deploymentId('fixora-api');
    assert.deepEqual(deploymentOfUrl(targetUrl('fixora-api', id)), {
      project: PROJECT,
      deployment: id,
    });
    assert.deepEqual(deploymentOfUrl('https://example.com/x?id=' + id), {
      project: undefined,
      deployment: undefined,
    });
    const foreign = classifyStatus(
      { ...status('fixora-api'), target_url: targetUrl('fixora-api', id, DEVELOPMENT.project.id) },
      PROJECT,
    );
    assert.equal(foreign.kind, 'unknown');
  });

  test('deployed, skipped, pending, failed, and unknown for any other state or wording', () => {
    const kind = (s) => classifyStatus(s, PROJECT).kind;
    assert.equal(kind(status('fixora-api')), 'deployed');
    assert.equal(kind(status('fixora-api', { description: SKIPPED })), 'skipped');
    assert.equal(
      kind(status('fixora-api', { state: 'pending', description: 'Building' })),
      'pending',
    );
    assert.equal(kind(status('fixora-api', { state: 'failure' })), 'failed');
    assert.equal(kind(status('fixora-api', { state: 'error' })), 'failed');
    assert.equal(kind(status('fixora-api', { description: 'Shipped it' })), 'unknown');
    assert.equal(kind(status('fixora-api', { state: 'queued' })), 'unknown');
    assert.equal(kind({ ...status('fixora-api'), target_url: null }), 'unknown');
  });

  test('log records: attributes, attribute lists and a JSON message are all read; other lines ignored', () => {
    const records = logRecords(
      [
        JSON.stringify({ message: 'a', attributes: { service_name: 'x' } }),
        JSON.stringify({ message: 'b', attributes: [{ key: 'service_version', value: '"v"' }] }),
        JSON.stringify({ message: JSON.stringify({ message: 'c', environment: 'staging' }) }),
        'plain text',
        '{ not json',
      ].join('\n'),
    );
    assert.deepEqual(
      records.map((r) => [r.message, r.service_name ?? r.service_version ?? r.environment]),
      [
        ['a', 'x'],
        ['b', 'v'],
        ['c', 'staging'],
      ],
    );
  });

  test('the summary line names the environment, the commit, the result, the counts and the UTC time', () => {
    assert.equal(
      summaryLine({
        environment: 'staging',
        sha: SHA,
        code: 0,
        counts: { pass: 30, fail: 0, refused: 0 },
        at: Date.parse('2026-11-01T22:00:00.123Z'),
      }),
      `railway-smoke SUMMARY environment=staging sha=${SHA} result=PASS passed=30 failed=0 refused=0 at=2026-11-01T22:00:00Z`,
    );
  });
});

describe('smoke.mjs passing runs', () => {
  test('a commit deployed to every service passes all seven checks, read-only, leaking nothing', async () => {
    const w = world();
    const code = await w.run();
    assert.equal(code, 0, w.text());
    for (const check of [1, 2, 3, 4, 5, 6, 7])
      assert.ok(linesOf(w, 'PASS', check).length > 0, `check ${String(check)}`);
    assert.equal(linesOf(w, 'PASS', 1).length, 8);
    assert.equal(linesOf(w, 'PASS', 6).length, 3);
    assert.equal(linesOf(w, 'PASS', 7).length, 3);
    assert.match(
      w.lines.at(-1),
      new RegExp(
        `^railway-smoke SUMMARY environment=staging sha=${SHA} result=PASS passed=\\d+ failed=0 refused=0 at=2026-11-01T22:00:00Z$`,
      ),
    );
    assert.match(w.text(), /NOTE \(6\) fixora-api: pre-deploy: database migrations up to date/);
    assertReadOnlyRailway(w);
    assertNoLeak(w);
    // the deployment logs read are exactly the three backends' deployments at the commit
    const deploymentReads = new Set(
      w.calls.railway.filter((a) => a[0] === 'logs' && a.includes('--deployment')).map((a) => a[1]),
    );
    assert.deepEqual(
      [...deploymentReads].sort(),
      ['fixora-api', 'fixora-worker', 'fixora-ai-worker'].map((s) => deploymentId(s)).sort(),
    );
  });

  test('a commit touching no watched path (all eight skipped) passes (1) and reads no deployment log', async () => {
    const w = world({ statuses: { [SHA]: allSkipped() } });
    const code = await w.run();
    assert.equal(code, 0, w.text());
    assert.equal(linesOf(w, 'PASS', 1).length, 8);
    assert.ok(linesOf(w, 'PASS', 1).every((line) => line.includes('skipped')));
    assert.equal(linesOf(w, 'PASS', 6).length, 0);
    assert.equal(linesOf(w, 'PASS', 7).length, 0);
    assert.equal(w.calls.railway.filter((a) => a.includes('--deployment')).length, 0);
  });

  test('an API-only commit passes, recording the older commit each skipped service runs', async () => {
    const overrides = Object.fromEntries(
      SERVICES.filter((s) => s !== 'fixora-api').map((s) => [
        s,
        status(s, { description: SKIPPED }),
      ]),
    );
    const deployments = Object.fromEntries(
      SERVICES.filter((s) => s !== 'fixora-api').map((s) => [
        s,
        [{ id: deploymentId(s), status: 'SUCCESS', meta: { commitHash: OLD } }],
      ]),
    );
    const w = world({ statuses: { [SHA]: combined(overrides) }, deployments });
    const code = await w.run();
    assert.equal(code, 0, w.text());
    assert.match(w.text(), new RegExp(`PASS \\(1\\) fixora-worker: skipped .* of commit ${OLD}`));
    assert.match(w.text(), new RegExp(`PASS \\(1\\) fixora-api: deployed at the commit`));
    assert.equal(linesOf(w, 'PASS', 6).length, 1);
    assert.equal(linesOf(w, 'PASS', 7).length, 1);
  });

  test('a sleeping web client counts as running, and a cold start is retried', async () => {
    const deployments = {
      'homeowner-web': [
        { id: deploymentId('homeowner-web'), status: 'SLEEPING', meta: { commitHash: OLD } },
      ],
    };
    let first = true;
    const w = world({
      statuses: {
        [SHA]: combined({ 'homeowner-web': status('homeowner-web', { description: SKIPPED }) }),
      },
      deployments,
      fetchOverride: (url) => {
        if (
          url.hostname === 'fixora-staging-homeowner.nawazcoded.me' &&
          url.pathname === '/health' &&
          first
        ) {
          first = false;
          return new Response('waking', { status: 502 });
        }
        return undefined;
      },
    });
    assert.equal(await w.run(), 0, w.text());
    assert.deepEqual(w.sleeps, [BUDGETS.coldStartBackoffMs[0]]);
  });

  test('without --sha the newest main commit with a real deployment is chosen, past a newer skipped-only one', async () => {
    const w = world({
      commits: [NEWER, SHA, OLD],
      statuses: { [NEWER]: allSkipped(), [SHA]: combined() },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
    });
    const code = await w.run(['--environment', 'staging']);
    assert.equal(code, 0, w.text());
    assert.match(w.lines.at(-1), new RegExp(`sha=${SHA} `));
  });

  test('a combined status holding both environments keeps the eight contexts of the requested one; the raw list is never read', async () => {
    const development = SERVICES.map((s) =>
      status(s, { prefix: 'Fixora Development', description: SKIPPED }),
    );
    const both = combined({}, { extra: development });
    assert.equal(both.statuses.length, 16);
    const w = world({ statuses: { [SHA]: both } });
    assert.equal(await w.run(), 0, w.text());
    assert.equal(linesOf(w, 'PASS', 1).length, 8);
    assert.ok(w.calls.gh.every((args) => !String(args[3] ?? '').includes('/statuses')));
  });

  test('pending statuses are waited for until terminal', async () => {
    const pending = combined({
      'fixora-api': status('fixora-api', { state: 'pending', description: 'Deploying' }),
    });
    const w = world({ statusSequence: [pending, pending, combined()] });
    assert.equal(await w.run(), 0, w.text());
    assert.deepEqual(w.sleeps, [BUDGETS.statusPollMs, BUDGETS.statusPollMs]);
  });
});

describe('smoke.mjs refusals before any wait (exit 2)', () => {
  test('a commit that is not on main is refused at once, with no Railway call and no wait', async () => {
    const w = world({
      sha: OFF_MAIN,
      compare: { [OFF_MAIN]: { status: 'diverged', commits: [] } },
    });
    assert.equal(await w.run(), 2);
    assert.match(w.text(), /not an ancestor of main/);
    assert.deepEqual(w.calls.railway, []);
    assert.deepEqual(w.sleeps, []);
    assert.match(w.lines.at(-1), /result=REFUSED/);
  });

  for (const conclusion of ['cancelled', 'failure']) {
    test(`a commit whose checks concluded ${conclusion} is refused at once`, async () => {
      const w = world({ checkRuns: { [SHA]: { status: 'completed', conclusion } } });
      assert.equal(await w.run(), 2);
      assert.match(w.text(), new RegExp(`checks check of ${SHA} concluded ${conclusion}`));
      assert.deepEqual(w.calls.railway, []);
      assert.deepEqual(w.sleeps, []);
    });
  }

  test('a missing gh login and an unproven Railway link are refused', async () => {
    const noLogin = world({ ghLoggedIn: false });
    assert.equal(await noLogin.run(), 2);
    assert.match(noLogin.text(), /gh is not logged in/);
    const noLink = world({ linkFails: true });
    assert.equal(await noLink.run(), 2);
    assert.match(noLink.text(), /Railway link is not proven/);
    assert.ok(noLink.calls.railway.every((args) => args[0] === 'link'));
  });

  test('usage: no environment, an unknown one, or a malformed --sha', async () => {
    assert.equal(await world().run([]), 2);
    assert.equal(await world().run(['--environment', 'prod']), 2);
    const bad = world();
    assert.equal(await bad.run(['--environment', 'staging', '--sha', 'not-a-sha']), 2);
    assert.match(bad.text(), /hexadecimal/);
  });
});

describe('smoke.mjs and Production (FIX-DEP-003; hand-off H-1 of FIX-DEP-008 D-4)', () => {
  test('Production is refused before any call while it is not provisioned as the manifest describes', async () => {
    const w = world();
    assert.equal(await w.run(['--environment', 'production', '--sha', SHA]), 2);
    assert.match(
      w.text(),
      /Production manifest's workspace ID, project ID, environment ID, region, budget, recovery\.providerBackups, recovery\.pitr are not set/,
    );
    assert.deepEqual(w.calls.railway, []);
    assert.deepEqual(w.calls.gh, []);
    assert.deepEqual(w.calls.fetch, []);
    assert.deepEqual(w.sleeps, []);
    assert.match(w.lines.at(-1), /environment=production .*result=REFUSED/);
  });

  test('each half of the Production guard refuses on its own (review nit 6)', async () => {
    const manifest = JSON.parse(
      readFileSync(join(repoRoot, 'deploy/railway/production.json'), 'utf8'),
    );
    const ids = structuredClone(manifest);
    for (const service of ids.services) service.region = 'us-east4-eqdc4a';
    ids.budget = { monthlyDollars: 100, enforcement: 'monitored' };
    ids.recovery = { ...ids.recovery, providerBackups: 'daily', pitr: true };
    const decided = structuredClone(ids);
    decided.workspace.id = 'ws';
    decided.project.id = 'prj';
    decided.environment.id = 'env';
    decided.budget = null;
    for (const [label, railway, pattern] of [
      ['only the IDs unset', ids, /workspace ID, project ID, environment ID are not set/],
      ['only the budget unset', decided, /Production manifest's budget are not set/],
    ]) {
      const w = world({ manifests: { railway } });
      assert.equal(await w.run(['--environment', 'production', '--sha', SHA]), 2, label);
      assert.match(w.text(), pattern, label);
      assert.deepEqual(w.calls.gh, [], label);
      assert.deepEqual(w.calls.railway, [], label);
    }
  });
});

describe('the Production smoke on a made-up, filled manifest (FIX-DEP-008 AC-3, D-7)', () => {
  const production = productionStand();
  const inProduction = (overrides = {}) => {
    const { project, environment } = production.railway;
    const all = Object.fromEntries(
      SERVICES.map((service) => [
        service,
        status(service, {
          prefix: project.name,
          project: project.id,
          environment: environment.id,
          ...overrides[service],
        }),
      ]),
    );
    return combined(all);
  };
  const productionWorld = (options = {}) =>
    world({ stand: production, statuses: { [SHA]: inProduction() }, ...options });
  const HOSTS = production.edge.hosts;
  /** `main` moved on after the approval: a change every service watches, never released. */
  const mainMovedOn = {
    compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
    checkRuns: {
      [SHA]: { conclusion: 'success', status: 'completed' },
      [NEWER]: {
        conclusion: 'success',
        status: 'completed',
        completed_at: '2026-11-01T20:00:00Z',
      },
    },
  };

  test('it passes, and every call it makes is a read: Railway, GitHub and the public hosts', async () => {
    const w = productionWorld();
    assert.equal(await w.run(), 0, w.text());
    assert.match(w.lines.at(-1), /SUMMARY environment=production .*result=PASS/);
    for (const args of w.calls.railway) assert.ok(isReadOnlyRailway(args), args.join(' '));
    for (const args of w.calls.gh) {
      assert.ok(
        args.join(' ') === 'auth status' || args.slice(0, 3).join(' ') === 'api --method GET',
        args.join(' '),
      );
      assert.ok(args.length <= 4, 'no field and no input');
    }
    assert.ok(w.calls.railway.length > 0 && w.calls.gh.length > 0);
    assertNoLeak(w);
  });

  test('it writes nothing: no body, no credential, only the known addresses of the declared hosts', async () => {
    const w = productionWorld();
    await w.run();
    assert.ok(w.calls.requests.length > 0);
    for (const { host, init } of w.calls.requests) {
      assert.ok(Object.values(HOSTS).includes(host), host);
      assert.ok(['GET', 'OPTIONS'].includes(init.method ?? 'GET'));
      assert.equal(init.body, undefined);
      const names = Object.keys(init.headers ?? {});
      assert.deepEqual(
        names.filter((name) => !['origin', 'access-control-request-method'].includes(name)),
        [],
      );
    }
    const paths = (hosts) => [
      ...new Set(
        w.calls.requests.filter(({ host }) => hosts.includes(host)).map(({ path }) => path),
      ),
    ];
    assert.deepEqual(paths([HOSTS['fixora-api']]).sort(), [
      '/',
      '/api/v1',
      '/api/v1/smoke-check-unknown-route',
      '/health/live',
      '/health/ready',
    ]);
    assert.deepEqual(
      paths(Object.values(HOSTS).filter((host) => host !== HOSTS['fixora-api'])).sort(),
      ['/', '/health'],
    );
  });

  const down = (matches) => (url) => {
    if (matches(url)) throw new TypeError('fetch failed');
    return undefined;
  };
  const crashed = (service) => ({
    deployments: { [service]: [{ id: deploymentId(service), status: 'CRASHED', meta: {} }] },
  });
  for (const [what, options, named] of [
    [
      'the API host does not answer',
      { fetchOverride: down((url) => url.hostname === HOSTS['fixora-api']) },
      /FAIL \(2\) live-api\.fixora\.example: \/health\/ready answered nothing/,
    ],
    [
      'the database is away, so the API is not ready',
      {
        fetchOverride: (url, _init, { json, edgeHeaders }) =>
          url.pathname === '/health/ready'
            ? json({ error: { code: 'API_NOT_READY' } }, 503, edgeHeaders('fixora-api'))
            : undefined,
      },
      /FAIL \(2\) live-api\.fixora\.example: \/health\/ready answered 503/,
    ],
    [
      'a web app does not answer',
      { fetchOverride: down((url) => url.hostname === HOSTS['homeowner-web']) },
      /FAIL \(2\) live-homeowner\.fixora\.example: \/health answered nothing/,
    ],
    [
      'a staff app does not answer',
      { fetchOverride: down((url) => url.hostname === HOSTS['operations-web']) },
      /FAIL \(2\) live-operations\.fixora\.example: \/health no answer/,
    ],
    [
      'the encrypted connection cannot be made',
      { tls: (host) => (host === HOSTS['fixora-api'] ? undefined : 'TLSv1.3') },
      /FAIL \(2\) live-api\.fixora\.example: TLS handshake failed/,
    ],
    ['the worker is down', crashed('fixora-worker'), /FAIL \(5\) fixora-worker: .*CRASHED/],
    [
      'the AI worker is down',
      crashed('fixora-ai-worker'),
      /FAIL \(5\) fixora-ai-worker: .*CRASHED/,
    ],
  ]) {
    test(`a dependency that cannot be reached is a failure, exit 1: ${what}`, async () => {
      const w = productionWorld(options);
      assert.equal(await w.run(), 1, w.text());
      assert.match(w.text(), named);
      assert.match(w.lines.at(-1), /environment=production .*result=FAIL/);
    });
  }

  for (const [what, options] of [
    ['GitHub stops answering', { ghFails: (args) => /\/status\?/.test(args[3] ?? '') }],
    ['Railway stops answering', { railwayFails: (args) => args[0] === 'deployment' }],
    ['the log cannot be read', { railwayFails: (args) => args[0] === 'logs' }],
    ['the resolver fails', { unresolvable: ['live-smoke-undeclared.fixora.example'] }],
  ]) {
    test(`what the smoke itself needs and cannot reach is never a pass, exit 2: ${what}`, async () => {
      const w = productionWorld(options);
      assert.equal(await w.run(), 2, w.text());
      assert.match(w.lines.at(-1), /environment=production .*result=REFUSED/);
    });
  }

  test('main has moved on since the approval: the released commit still passes (D-7)', async () => {
    const w = productionWorld({
      ...mainMovedOn,
      git: (args) => ({
        status: 0,
        stdout: args[0] === 'diff' ? 'apps/homeowner/src/page.tsx\0' : '',
      }),
    });
    assert.equal(await w.run(), 0, w.text());
    assert.equal(linesOf(w, 'PASS', 10).length, SERVICES.length);
    assert.match(w.text(), new RegExp(`serves the released commit ${SHA}`));
    assert.doesNotMatch(w.text(), /newest main commit/);
  });

  test('a service left out of the release fails (10), and is not excused by a deploy to come', async () => {
    const w = productionWorld({
      ...mainMovedOn,
      statuses: { [SHA]: inProduction({ 'homeowner-web': { description: SKIPPED } }) },
      deployments: {
        'homeowner-web': [
          { id: deploymentId('homeowner-web'), status: 'SUCCESS', meta: { commitHash: OLD } },
        ],
      },
      git: (args) => {
        if (args[0] !== 'diff') return { status: 0, stdout: '' };
        assert.deepEqual(args.slice(-2), [OLD, SHA], 'compared with the release, not with main');
        return { status: 0, stdout: 'apps/homeowner/src/page.tsx\0' };
      },
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(w.text(), /FAIL \(10\) homeowner-web: left out of the release: serves b{40}/);
    assert.equal(linesOf(w, 'FAIL', 10).length, 1);
  });

  const release = (service, status, commit = SHA, generation = 1) => ({
    id: deploymentId(service, generation),
    status,
    meta: { commitHash: commit },
  });
  const PUBLIC_SERVICES = Object.keys(HOSTS);
  test('the services asked below include the staff apps', () => {
    for (const role of STAFF_ROLES) assert.ok(PUBLIC_SERVICES.includes(role), role);
  });
  for (const service of PUBLIC_SERVICES) {
    for (const [what, list, code, line] of [
      ['crashed', [release(service, 'CRASHED')], 1, /FAIL \(1\).* is CRASHED/],
      [
        'serves the older commit again',
        [release(service, 'SUCCESS', OLD, 2), release(service, 'REMOVED')],
        2,
        /REFUSED \(1\).* is REMOVED; the newer deployment .* of commit b{40} now runs/,
      ],
      ['has an empty deployment list', [], 2, /REFUSED \(1\).* is not in its deployment list/],
      [
        'has a state the tool does not know',
        [release(service, 'NEW_STATE', SHA, 2), release(service, 'SUCCESS')],
        2,
        /REFUSED \(1\).* unrecognised state NEW_STATE/,
      ],
      [
        'is about to get another commit',
        [release(service, 'BUILDING', NEWER, 2), release(service, 'SUCCESS')],
        2,
        /REFUSED \(1\).* a newer deployment .* is BUILDING/,
      ],
      ...['QUEUED', 'BUILDING', 'DEPLOYING'].map((state) => [
        `is being deployed again at the same commit, ${state}`,
        [release(service, state, SHA, 2), release(service, 'SUCCESS')],
        2,
        new RegExp(`REFUSED \\(1\\).* a newer deployment .* is ${state}`),
      ]),
    ]) {
      test(`${service} ${what}: no pass, although its status is green (exit ${String(code)})`, async () => {
        const w = productionWorld({ deployments: { [service]: list } });
        assert.equal(await w.run(), code, w.text());
        const named = w.lines.filter((text) => text.includes(`(1) ${service}:`));
        assert.equal(named.length, 1, w.text());
        assert.match(named[0], line);
      });
    }
  }

  test('a web app may be asleep only where its manifest says so', async () => {
    const asleep = { deployments: { 'operations-web': [release('operations-web', 'SLEEPING')] } };
    const w = productionWorld(asleep);
    assert.equal(await w.run(), 0, w.text());
    const awake = structuredClone(production);
    awake.railway.services.find(({ name }) => name === 'operations-web').deploy.sleepApplication =
      false;
    assert.equal(await productionWorld({ ...asleep, stand: awake }).run(), 1);
  });

  /** A rollback: `main` and a newer release exist, and every service serves the smoked commit again. */
  const rolledBack = (overrides = {}) => ({
    ...mainMovedOn,
    statuses: { [SHA]: inProduction(), [NEWER]: inProduction() },
    git: (args) => ({
      // the newer commit is no ancestor of the one that is smoked
      status: args[0] === 'merge-base' && args[2] === NEWER ? 1 : 0,
      stdout: '',
    }),
    deployments: Object.fromEntries(
      SERVICES.map((service) => [
        service,
        overrides[service] ?? [
          release(service, 'SUCCESS', SHA, 3),
          release(service, 'REMOVED', NEWER, 2),
          release(service, 'REMOVED', SHA),
        ],
      ]),
    ),
    httpAnswers: Object.fromEntries(
      SERVICES.map((service) => [`req-${service}`, deploymentId(service, 3)]),
    ),
  });

  test('after a rollback the smoke passes for the commit that serves again (D-7)', async () => {
    const w = productionWorld(rolledBack());
    assert.equal(await w.run(), 0, w.text());
    assert.match(
      w.text(),
      new RegExp(
        `PASS \\(5\\) fixora-worker: deployment ${deploymentId('fixora-worker', 3)} SUCCESS`,
      ),
    );
    assert.doesNotMatch(w.text(), /superseded/);
  });

  for (const service of ['operations-web', 'fixora-worker']) {
    test(`a service the rollback forgot is no pass: ${service} still serves the newer release`, async () => {
      const w = productionWorld(
        rolledBack({
          [service]: [release(service, 'SUCCESS', NEWER, 2), release(service, 'REMOVED', SHA)],
        }),
      );
      assert.equal(await w.run(), 2, w.text());
      assert.match(
        w.text(),
        new RegExp(`REFUSED \\([15]\\) ${service}: .* of commit ${NEWER} now runs`),
      );
    });
    test(`the deployment of the rollback crashed: ${service} fails`, async () => {
      const w = productionWorld(
        rolledBack({
          [service]: [release(service, 'CRASHED', SHA, 3), release(service, 'REMOVED', SHA)],
        }),
      );
      assert.equal(await w.run(), 1, w.text());
      assert.match(w.text(), new RegExp(`FAIL \\([15]\\) ${service}: .* is CRASHED`));
    });
  }

  test('a skipped service that the rollback forgot is no pass either (10)', async () => {
    const w = productionWorld({
      ...rolledBack({
        'homeowner-web': [release('homeowner-web', 'SUCCESS', NEWER, 3)],
      }),
      statuses: {
        [SHA]: inProduction({ 'homeowner-web': { description: SKIPPED } }),
        [NEWER]: inProduction(),
      },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(10\) homeowner-web: .*not an ancestor/);
  });

  test('the live configuration check reads the committed manifest: while its values are open, no pass', async () => {
    const w = productionWorld({ realVerify: true });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(9\) production: .*not set/);
  });
});

describe('a Staging rolled back on purpose: --rolled-back --sha <the older commit> (FIX-DEP-008 D-8)', () => {
  const ARGS = ['--environment', 'staging', '--sha', SHA];
  const BACK = [...ARGS, '--rolled-back'];
  const entry = (service, status, commit = SHA, generation = 1) => ({
    id: deploymentId(service, generation),
    status,
    meta: { commitHash: commit },
  });
  const gitWith =
    ({
      migrations = [],
      changed = [],
      ledger = ['0005_x.sql'],
      fails = () => false,
      seen = [],
    } = {}) =>
    (args) => {
      seen.push(args);
      if (fails(args)) return { status: 1, stdout: '' };
      // the newer commit is no ancestor of the one Staging was put back to
      if (args[0] === 'merge-base') return { status: args[2] === NEWER ? 1 : 0, stdout: '' };
      if (args[0] === 'ls-tree') {
        return {
          status: 0,
          stdout: ledger.map((name) => `platform/database/migrations/${name}\n`).join(''),
        };
      }
      if (args[0] !== 'diff') return { status: 0, stdout: '' };
      const files = args.at(-1) === 'platform/database/migrations' ? migrations : changed;
      return { status: 0, stdout: files.map((name) => `${name}\0`).join('') };
    };
  /** `main` is at NEWER, which Staging deployed; every service was then put back to SHA. */
  const back = ({ lists = {}, ...overrides } = {}) =>
    world({
      statuses: { [SHA]: combined(), [NEWER]: combined() },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
      git: gitWith(),
      deployments: Object.fromEntries(
        SERVICES.map((service) => [
          service,
          lists[service] ?? [
            entry(service, 'SUCCESS', SHA, 3),
            entry(service, 'REMOVED', NEWER, 2),
            entry(service, 'REMOVED'),
          ],
        ]),
      ),
      httpAnswers: Object.fromEntries(
        SERVICES.map((service) => [`req-${service}`, deploymentId(service, 3)]),
      ),
      ...overrides,
    });

  test('it passes for the commit that serves again, and says in the summary what it judged', async () => {
    const w = back();
    assert.equal(await w.run(BACK), 0, w.text());
    assert.match(w.text(), new RegExp(`rolled back on purpose from ${NEWER} to ${SHA}`));
    assert.equal(linesOf(w, 'PASS', 1).length, SERVICES.length);
    assert.equal(linesOf(w, 'PASS', 10).length, SERVICES.length);
    assert.match(w.lines.at(-1), /environment=staging .*result=PASS .* rolled_back=true at=/);
    assertReadOnlyRailway(w);
  });

  test('also when Railway starts the old deployment again instead of making a new one', async () => {
    const w = back({
      lists: Object.fromEntries(
        SERVICES.map((service) => [
          service,
          [entry(service, 'REMOVED', NEWER, 2), entry(service, 'SUCCESS')],
        ]),
      ),
      httpAnswers: {},
    });
    assert.equal(await w.run(BACK), 0, w.text());
  });

  test('without the option the same Staging stays superseded: never a pass', async () => {
    const w = back();
    assert.equal(await w.run(ARGS), 2, w.text());
    assert.equal(linesOf(w, 'REFUSED', 1).length, SERVICES.length);
    assert.match(w.text(), /superseded by the deployment of the newer main commit/);
    assert.doesNotMatch(w.lines.at(-1), /rolled_back/);
  });

  test('the newest commit is no pass while Staging is rolled back', async () => {
    const w = back({
      sha: NEWER,
      compare: { [NEWER]: { status: 'identical', commits: [] } },
      checkRuns: { [NEWER]: { conclusion: 'success', status: 'completed' } },
      deployLogs: Object.fromEntries(
        SERVICES.map((service) => [
          deploymentId(service, 2),
          START_LINES[service] === undefined ? '' : deployLog(service, { version: NEWER }),
        ]),
      ),
      statuses: {
        [NEWER]: combined(
          Object.fromEntries(
            SERVICES.map((service) => [service, status(service, { id: deploymentId(service, 2) })]),
          ),
        ),
      },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(4\) fixora-api: .*answered by the newer deployment/);
  });

  for (const [what, argv] of [
    ['without a commit', ['--environment', 'staging', '--rolled-back']],
    ['for Development', ['--environment', 'development', '--sha', SHA, '--rolled-back']],
    ['for Production', ['--environment', 'production', '--sha', SHA, '--rolled-back']],
  ]) {
    test(`it is refused ${what}, before any call`, async () => {
      const w = back();
      assert.equal(await w.run(argv), 2);
      assert.match(w.text(), /--rolled-back is for Staging only and needs --sha/);
      assert.equal(w.calls.gh.length + w.calls.railway.length, 0);
    });
  }

  test('it is refused when no newer commit was deployed: that is not a rollback', async () => {
    for (const statuses of [{ [SHA]: combined() }, { [SHA]: combined(), [NEWER]: allSkipped() }]) {
      const w = back({ statuses });
      assert.equal(await w.run(BACK), 2, w.text());
      assert.match(w.text(), /no newer main commit was deployed/);
    }
  });

  test('it is refused when a migration lies between: never go back over one', async () => {
    const seen = [];
    const w = back({
      git: gitWith({ migrations: ['platform/database/migrations/0006_new.sql'], seen }),
    });
    assert.equal(await w.run(BACK), 2, w.text());
    assert.match(w.text(), /a migration \(.*0006_new\.sql\) lies between .*roll forward/);
    assert.ok(
      seen.some((args) => args[0] === 'diff' && args.includes(SHA) && args.includes(NEWER)),
    );
    assert.equal(w.calls.fetch.length, 0);
  });

  test('a release that failed counts too: its migration may have run before it did', async () => {
    const BROKEN = 'e'.repeat(40);
    const failed = combined(
      Object.fromEntries(
        SERVICES.map((service) => [
          service,
          status(service, { state: 'failure', description: 'Deployment failed' }),
        ]),
      ),
    );
    const onlyInBroken = (args) =>
      args[0] === 'diff' && args.at(-1) === 'platform/database/migrations' && args.includes(BROKEN)
        ? { status: 0, stdout: 'platform/database/migrations/0006_broken.sql\0' }
        : gitWith()(args);
    const w = back({
      statuses: { [SHA]: combined(), [NEWER]: combined(), [BROKEN]: failed },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }, { sha: BROKEN }] } },
      git: onlyInBroken,
    });
    assert.equal(await w.run(BACK), 2, w.text());
    assert.match(w.text(), /a migration \(.*0006_broken\.sql\).* may have run even if its release/);
    assert.equal(w.calls.fetch.length, 0);
  });

  test('it is refused when GitHub does not list every newer commit', async () => {
    const w = back({
      compare: { [SHA]: { status: 'ahead', ahead_by: 300, commits: [{ sha: NEWER }] } },
    });
    assert.equal(await w.run(BACK), 2, w.text());
    assert.match(w.text(), /300 commits ahead .* cannot be compared/);
  });

  test('it is refused when git cannot answer whether a migration lies between', async () => {
    for (const command of ['cat-file', 'diff']) {
      const w = back({ git: gitWith({ fails: (args) => args[0] === command }) });
      assert.equal(await w.run(BACK), 2, w.text());
      assert.equal(w.calls.fetch.length, 0);
    }
  });

  test('a backend whose database is ahead of its build fails (6), whatever git says', async () => {
    const ahead = deployLog('fixora-worker').replace(
      '"ledger_version":"0005"',
      '"ledger_version":"0007"',
    );
    const w = back({ deployLogs: { [deploymentId('fixora-worker', 3)]: ahead } });
    assert.equal(await w.run(BACK), 1, w.text());
    assert.match(w.text(), /FAIL \(6\) fixora-worker: .*ledger 0007, build 0005/);
  });

  for (const service of ['operations-web', 'fixora-api', 'fixora-ai-worker']) {
    test(`a service the rollback forgot is no pass: ${service}`, async () => {
      const w = back({
        lists: { [service]: [entry(service, 'SUCCESS', NEWER, 2), entry(service, 'REMOVED')] },
      });
      assert.equal(await w.run(BACK), 2, w.text());
      assert.match(
        w.text(),
        new RegExp(`REFUSED \\([15]\\) ${service}: .* of commit ${NEWER} now runs`),
      );
    });
    test(`a service that crashed after the rollback fails: ${service}`, async () => {
      const w = back({
        lists: { [service]: [entry(service, 'CRASHED', SHA, 3), entry(service, 'REMOVED')] },
      });
      assert.equal(await w.run(BACK), 1, w.text());
      assert.match(w.text(), new RegExp(`FAIL \\([15]\\) ${service}: .* is CRASHED`));
    });
  }

  test('a rollback still on its way is no pass', async () => {
    const service = 'management-web';
    const w = back({
      lists: {
        [service]: [entry(service, 'DEPLOYING', SHA, 3), entry(service, 'SUCCESS', NEWER, 2)],
      },
    });
    assert.equal(await w.run(BACK), 2, w.text());
    assert.match(w.text(), /REFUSED \(1\) management-web: .* is DEPLOYING/);
  });

  test('a service put back too far fails (10): a file it watches changed up to the commit', async () => {
    const w = back({
      statuses: {
        [SHA]: combined({ 'homeowner-web': status('homeowner-web', { description: SKIPPED }) }),
        [NEWER]: combined(),
      },
      lists: { 'homeowner-web': [entry('homeowner-web', 'SUCCESS', OLD, 3)] },
      git: gitWith({ changed: ['apps/homeowner/src/page.tsx'] }),
    });
    assert.equal(await w.run(BACK), 1, w.text());
    assert.match(w.text(), /FAIL \(10\) homeowner-web: left out of the rollback: serves b{40}/);
  });

  test('the other checks stay as strict: a silent API, a red page, live drift', async () => {
    for (const [options, line] of [
      [
        {
          fetchOverride: (url) =>
            url.pathname === '/health/ready' ? new Response('', { status: 503 }) : undefined,
        },
        /FAIL \(2\)/,
      ],
      [
        {
          fetchOverride: (url) =>
            url.pathname === '/' && url.protocol === 'https:'
              ? new Response('', { status: 500 })
              : undefined,
        },
        /FAIL \(8\)/,
      ],
      [{ verify: () => 1 }, /FAIL \(9\)/],
    ]) {
      const w = back(options);
      assert.equal(await w.run(BACK), 1, w.text());
      assert.match(w.text(), line);
    }
  });
});

describe('the smoke holds the read-only line itself, whatever calls it', () => {
  test('the real apply.mjs verify makes only its known reads, and the smoke lets no other through', async () => {
    const w = world({ realVerify: true });
    assert.equal(await w.run(), 1, w.text()); // the fake project is empty: findings, not a crash
    const kinds = new Set(w.calls.railway.map((args) => args.slice(0, 2).join(' ')));
    for (const kind of [
      'service list',
      'environment config',
      'domain list',
      'tcp-proxy list',
      'deployment list',
    ])
      assert.ok(kinds.has(kind), `${kind} in ${[...kinds].join(', ')}`);
    for (const args of w.calls.railway) {
      assert.ok(isReadOnlyRailway(args) || isReadOnlyVerify(args), args.join(' '));
    }
  });

  test('a write that verify would make never reaches Railway: ambiguous (9), exit 2', async () => {
    const w = world({ verify: (_environment, runner) => runner(['environment', 'edit']).status });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(9\) staging/);
    assert.equal(
      w.calls.railway.some((args) => args[0] === 'environment'),
      false,
    );
  });

  test('a write that the link check would make never reaches Railway: exit 2', async () => {
    const w = world({
      proveLink: (_manifest, runner) => runner(['environment', 'edit', '--json'], { input: '' }),
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /railway environment edit is not a read this tool may make/);
    assert.deepEqual(w.calls.railway, []);
  });

  test('a gh call that is not a plain read is refused before it is made, exit 2', async () => {
    const stand = structuredClone(STAGING_STAND);
    for (const service of stand.railway.services) {
      if (service.source !== undefined) service.source.repo = '--input=x';
    }
    const w = world({ stand });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /a gh call is not a read/);
    assert.deepEqual(w.calls.gh, [['auth', 'status']]);
  });

  test('isReadOnlyVerify and isReadOnlyGh refuse every write', () => {
    for (const args of [
      // a flag that turns a read into a write
      ['environment', 'config', '--set', 'A=B'],
      // a write in the shape of a read
      ['environment', 'edit', '--environment', 'e', '--json'],
      ['service', 'delete', '--project', 'p', '--environment', 'e', '--json'],
      ['domain', 'delete', '--service', 's', '--project', 'p', '--environment', 'e', '--json'],
      ['tcp-proxy', 'create', '--service', 's', '--project', 'p', '--environment', 'e', '--json'],
      ['environment', 'config', '--environment', 'e', '--json', '--set', 'A=B'],
      ['environment', 'config', '--environment', '--set', '--json'],
      ['domain', 'list', 'delete'],
      ['domain', 'list', '--service', 's', '--project', 'p', '--environment', 'e', 'delete'],
      ['environment', 'edit', '--json'],
      ['environment', 'delete'],
      ['domain', 'live.example', '--port', '80'],
      ['domain', 'delete'],
      ['service', 'source', 'connect'],
      ['tcp-proxy', 'create'],
      ['variables', '--set', 'A=B'],
      ['add', '--database', 'postgres'],
      ['api'],
      [],
      'link',
    ])
      assert.equal(isReadOnlyVerify(args), false, String(args));
    for (const args of [
      ['api', 'repos/a/b/commits'],
      ['api', '--method', 'POST', 'repos/a/b/statuses/c'],
      ['api', '--method', 'GET', 'repos/a/b', '-f', 'x=1'],
      ['api', '--method', 'GET', 'graphql'],
      ['pr', 'merge', '--admin', '1'],
      ['auth', 'token'],
      [],
      'auth status',
    ])
      assert.equal(isReadOnlyGh(args), false, String(args));
    assert.equal(isReadOnlyGh(['api', '--method', 'GET', 'repos/a/b/commits/c']), true);
  });
});

describe('smoke.mjs deliberate failures and ambiguities', () => {
  test('a context superseded by a newer main commit with a real deployment is refused, naming it', async () => {
    const pending = combined({
      'fixora-api': status('fixora-api', { state: 'pending', description: 'Waiting for CI' }),
    });
    const w = world({
      statuses: { [SHA]: pending, [NEWER]: combined() },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
    });
    assert.equal(await w.run(), 2);
    assert.match(w.text(), new RegExp(`fixora-api at ${SHA} is superseded by .* ${NEWER}`));
  });

  test('a status pending past the budget is refused, naming the service, never 0', async () => {
    const pending = combined({
      'fixora-worker': status('fixora-worker', { state: 'pending', description: 'Deploying' }),
    });
    const w = world({ statuses: { [SHA]: pending } });
    assert.equal(await w.run(), 2);
    assert.match(w.text(), /still pending after 15 minutes: fixora-worker/);
    assert.ok(w.sleeps.reduce((a, b) => a + b, 0) >= BUDGETS.statusMs);
  });

  for (const state of ['failure', 'error']) {
    test(`a status ${state} fails (1), naming the service`, async () => {
      const w = world({
        statuses: {
          [SHA]: combined({
            'fixora-worker': status('fixora-worker', { state, description: 'Deployment failed' }),
          }),
        },
      });
      assert.equal(await w.run(), 1);
      assert.match(linesOf(w, 'FAIL', 1).join('\n'), /fixora-worker: Railway reported state/);
    });
  }

  test('a missing context and an extra context each fail (1)', async () => {
    const missing = world({ statuses: { [SHA]: combined({}, { drop: ['technician-web'] }) } });
    assert.equal(await missing.run(), 1);
    assert.match(
      missing.text(),
      /FAIL \(1\) technician-web: no "Fixora Staging - technician-web" status/,
    );
    const extra = world({
      statuses: {
        [SHA]: combined(
          {},
          { extra: [{ ...status('fixora-api'), context: 'Fixora Staging - fixora-extra' }] },
        ),
      },
    });
    assert.equal(await extra.run(), 1);
    assert.match(
      extra.text(),
      /FAIL \(1\) deployment: contexts that name no manifest service: Fixora Staging - fixora-extra/,
    );
  });

  test('a success with an unrecognised description is ambiguous (exit 2), naming the service', async () => {
    const w = world({
      statuses: {
        [SHA]: combined({
          'fixora-api': status('fixora-api', { description: 'All good probably' }),
        }),
      },
    });
    assert.equal(await w.run(), 2);
    assert.match(
      w.text(),
      /REFUSED \(1\) fixora-api: ambiguous status: an unrecognised success description/,
    );
  });

  test('the API host answering with web HTML fails (4), naming the host', async () => {
    const w = world({
      fetchOverride: (url, init, { edgeHeaders }) =>
        url.hostname === API_HOST && url.pathname === '/api/v1' && (init.method ?? 'GET') === 'GET'
          ? new Response('<html></html>', { status: 200, headers: edgeHeaders('homeowner-web') })
          : undefined,
    });
    assert.equal(await w.run(), 1);
    assert.match(
      w.text(),
      new RegExp(`FAIL \\(4\\) ${API_HOST}: GET /api/v1 did not answer with the API envelope`),
    );
  });

  test('a web host answering with the API envelope fails (4), naming the host', async () => {
    const host = 'fixora-staging-technician.nawazcoded.me';
    const w = world({
      fetchOverride: (url, init, { json, edgeHeaders }) =>
        url.hostname === host && url.protocol === 'https:'
          ? json(
              { data: { service_name: 'fixora-api' }, meta: { request_id: 'x' } },
              200,
              edgeHeaders('fixora-api'),
            )
          : undefined,
    });
    assert.equal(await w.run(), 1);
    assert.match(w.text(), new RegExp(`FAIL \\(4\\) ${host}: answered with the API envelope`));
  });

  test('meta.request_id differing from x-request-id fails (3)', async () => {
    const w = world({
      fetchOverride: (url, init, { json, edgeHeaders }) =>
        url.hostname === API_HOST && url.pathname === '/api/v1' && init.method === undefined
          ? json(
              { data: { service_name: 'fixora-api' }, meta: { request_id: 'one' } },
              200,
              edgeHeaders('fixora-api', { 'x-request-id': 'two' }),
            )
          : undefined,
    });
    assert.equal(await w.run(), 1);
    assert.match(w.text(), /FAIL \(3\) .*meta.request_id differs from x-request-id/);
  });

  test("a misrouted host: its request in another service's deployment log fails (4), exit 1, naming it", async () => {
    // the contractor host routed to homeowner-web: the CLI finds the request only in homeowner-web's log
    const w = world({ httpAnswers: { 'req-contractor-web': deploymentId('homeowner-web') } });
    assert.equal(await w.run(), 1);
    assert.match(
      w.text(),
      /FAIL \(4\) contractor-web: request req-contractor-web was answered by homeowner-web/,
    );
    // the expected deployment was read with its retries, every read scoped to one deployment
    const reads = w.calls.railway.filter(
      (a) => a[0] === 'logs' && a.includes('--http') && a.includes('req-contractor-web'),
    );
    assert.equal(
      reads.filter((a) => a[1] === deploymentId('contractor-web')).length,
      BUDGETS.logAttempts,
    );
    assert.ok(reads.some((a) => a[1] === deploymentId('homeowner-web')));
  });

  test("the previous deployment answering (the overlap) fails (4): its deployment differs from the status's", async () => {
    const w = world({ httpAnswers: { 'req-fixora-api': deploymentId('fixora-api', 0) } });
    assert.equal(await w.run(), 1);
    assert.match(
      w.text(),
      new RegExp(
        `FAIL \\(4\\) fixora-api: request req-fixora-api was answered by deployment ${deploymentId('fixora-api', 0)}, not ${deploymentId('fixora-api')}`,
      ),
    );
  });

  test('a newer deployment of the service answering is superseded (exit 2), not a failure', async () => {
    const w = world({
      httpAnswers: { 'req-fixora-api': deploymentId('fixora-api', 2) },
      deployments: {
        'fixora-api': [
          { id: deploymentId('fixora-api', 2), status: 'SUCCESS', meta: { commitHash: NEWER } },
          { id: deploymentId('fixora-api'), status: 'REMOVED', meta: { commitHash: SHA } },
        ],
      },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.equal(linesOf(w, 'FAIL', 4).length, 0);
    assert.match(
      w.text(),
      /REFUSED \(4\) fixora-api: request req-fixora-api was answered by the newer deployment/,
    );
  });

  test('a log record for another request never proves routing, whatever the CLI filter returned', async () => {
    const w = world({
      httpRaw: (deployment, requestId) =>
        requestId === 'req-fixora-api'
          ? `${JSON.stringify({ requestId: 'some-other-request', deploymentId: deployment })}\n`
          : undefined,
    });
    assert.equal(await w.run(), 2, w.text());
    assert.equal(linesOf(w, 'PASS', 4).filter((l) => l.includes('fixora-api: request')).length, 0);
    assert.match(w.text(), /REFUSED \(4\) fixora-api: request req-fixora-api not found/);
  });

  test('a request-ID lookup with no hit after its retries is ambiguous (exit 2)', async () => {
    const w = world({ httpAnswers: { 'req-fixora-api': 'nowhere' } });
    assert.equal(await w.run(), 2);
    assert.match(
      w.text(),
      /REFUSED \(4\) fixora-api: request req-fixora-api not found in the HTTP logs of deployment .* after 5 attempts/,
    );
    assert.equal(
      w.sleeps.filter((ms) => ms === BUDGETS.logPauseMs).length,
      BUDGETS.logAttempts - 1,
    );
  });

  const edgeCases = [
    [
      '/health/ready 503',
      (url) => (url.pathname === '/health/ready' ? new Response('{}', { status: 503 }) : undefined),
      /FAIL \(2\) .*\/health\/ready answered 503/,
    ],
    [
      'no cf-ray',
      (url, init, { json }) =>
        url.pathname === '/health/live'
          ? json({}, 200, { 'cf-cache-status': 'DYNAMIC' })
          : undefined,
      /FAIL \(2\) .*\/health\/live: no cf-ray header/,
    ],
    [
      'cf-cache-status HIT',
      (url, init, { json, edgeHeaders }) =>
        url.pathname === '/health/live'
          ? json({}, 200, edgeHeaders('fixora-api', { 'cf-cache-status': 'HIT' }))
          : undefined,
      /FAIL \(2\) .*cf-cache-status HIT/,
    ],
    [
      'http not redirected',
      (url) =>
        url.protocol === 'http:' && url.hostname === API_HOST
          ? new Response('plain', { status: 200 })
          : undefined,
      /FAIL \(2\) .*http not redirected to https \(200\)/,
    ],
    [
      'a foreign origin allowed',
      (url, init) =>
        init.method === 'OPTIONS' && init.headers.origin === FOREIGN_ORIGIN
          ? new Response(null, {
              status: 204,
              headers: { 'access-control-allow-origin': FOREIGN_ORIGIN },
            })
          : undefined,
      /FAIL \(3\) .*a foreign origin preflight was allowed/,
    ],
  ];
  for (const [name, fetchOverride, expected] of edgeCases) {
    test(`${name} fails, exit 1`, async () => {
      const w = world({ fetchOverride });
      assert.equal(await w.run(), 1);
      assert.match(w.text(), expected);
    });
  }

  test('TLS below 1.2 fails (2), naming the host', async () => {
    const w = world({ tls: (host) => (host === API_HOST ? 'TLSv1.1' : 'TLSv1.3') });
    assert.equal(await w.run(), 1);
    assert.match(w.text(), new RegExp(`FAIL \\(2\\) ${API_HOST}: TLS TLSv1.1, not 1.2 or 1.3`));
  });

  test('a resolver failure on an unbound name is ambiguous (exit 2), never "does not resolve"', async () => {
    const name = 'fixora-staging-smoke-undeclared.nawazcoded.me';
    const w = world({ unresolvable: [name] });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), new RegExp(`REFUSED \\(4\\) ${name}: the resolver failed`));
    assert.doesNotMatch(w.text(), new RegExp(`PASS \\(4\\) ${name}`));
  });

  test('an undeclared name resolving fails (4); so does an unbound staff name, before the staff hosts are bound', async () => {
    const name = 'fixora-staging-smoke-undeclared.nawazcoded.me';
    const w = world({ resolvesNames: [name] });
    assert.equal(await w.run(), 1);
    assert.match(w.text(), new RegExp(`FAIL \\(4\\) ${name}: resolves`));
    const unbound = staffUnbound();
    const staff = 'fixora-staging-operations.nawazcoded.me';
    const v = world({ resolvesNames: [staff], manifests: unbound });
    assert.equal(await v.run(), 1);
    assert.match(v.text(), new RegExp(`FAIL \\(4\\) ${staff}: resolves`));
  });

  for (const state of ['CRASHED', 'FAILED']) {
    test(`fixora-ai-worker deployed at the commit with deployment status ${state} fails (5)`, async () => {
      const w = world({
        deployments: {
          'fixora-ai-worker': [
            { id: deploymentId('fixora-ai-worker'), status: state, meta: { commitHash: SHA } },
          ],
        },
      });
      assert.equal(await w.run(), 1);
      assert.match(
        w.text(),
        new RegExp(`FAIL \\(5\\) fixora-ai-worker: deployment .* is ${state}`),
      );
    });
  }

  for (const state of ['CRASHED', 'FAILED']) {
    test(`fixora-worker deployed at the commit, now ${state}, fails (5): its deployment state is read`, async () => {
      const w = world({
        deployments: {
          'fixora-worker': [
            { id: deploymentId('fixora-worker'), status: state, meta: { commitHash: SHA } },
          ],
        },
      });
      assert.equal(await w.run(), 1, w.text());
      assert.match(
        w.text(),
        new RegExp(`FAIL \\(5\\) fixora-worker: deployment .* is ${state}$`, 'm'),
      );
      const listReads = w.calls.railway.filter(
        (a) => a[0] === 'deployment' && a.includes('fixora-worker'),
      );
      // check (1) reads the list to see whether the commit's deployment was skipped; check (5) rereads
      assert.equal(listReads.length, 2);
    });
  }

  test('Staging: a crashed staff app fails (1); one deployed again by hand stays as it was (D-7)', async () => {
    const service = 'operations-web';
    const crashed = world({
      deployments: {
        [service]: [{ id: deploymentId(service), status: 'CRASHED', meta: { commitHash: SHA } }],
      },
    });
    assert.equal(await crashed.run(), 1, crashed.text());
    assert.match(crashed.text(), /FAIL \(1\) operations-web: deployment .* is CRASHED/);
    const again = world({
      deployments: {
        [service]: [
          { id: deploymentId(service, 2), status: 'SUCCESS', meta: { commitHash: SHA } },
          { id: deploymentId(service), status: 'REMOVED', meta: { commitHash: SHA } },
        ],
      },
    });
    assert.equal(await again.run(), 0, again.text());
    const crashedAgain = world({
      deployments: {
        [service]: [
          { id: deploymentId(service, 2), status: 'CRASHED', meta: { commitHash: SHA } },
          { id: deploymentId(service), status: 'REMOVED', meta: { commitHash: SHA } },
        ],
      },
    });
    assert.equal(await crashedAgain.run(), 1, crashedAgain.text());
    assert.match(
      crashedAgain.text(),
      new RegExp(`FAIL \\(1\\) ${service}: deployment ${deploymentId(service, 2)} is CRASHED`),
    );
  });

  test('Staging: a newer deployment of the same commit does not stand in for the one the status names (D-7)', async () => {
    const service = 'fixora-worker';
    const w = world({
      deployments: {
        [service]: [
          { id: deploymentId(service, 2), status: 'SUCCESS', meta: { commitHash: SHA } },
          { id: deploymentId(service), status: 'REMOVED', meta: { commitHash: SHA } },
        ],
      },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(
      w.text(),
      new RegExp(`REFUSED \\(5\\) ${service}: .* newer deployment ${deploymentId(service, 2)}`),
    );
  });

  for (const service of ['fixora-worker', 'fixora-ai-worker']) {
    test(`${service} replaced by a newer deployment after its status is superseded (5), exit 2`, async () => {
      const w = world({
        deployments: {
          [service]: [
            { id: deploymentId(service, 2), status: 'SUCCESS', meta: { commitHash: NEWER } },
            { id: deploymentId(service), status: 'REMOVED', meta: { commitHash: SHA } },
          ],
        },
      });
      assert.equal(await w.run(), 2, w.text());
      assert.equal(linesOf(w, 'FAIL', 5).length, 0);
      assert.match(
        w.text(),
        new RegExp(
          `REFUSED \\(5\\) ${service}: deployment .* of the commit is REMOVED; the newer deployment ${deploymentId(service, 2)} of commit ${NEWER} now runs`,
        ),
      );
    });
  }

  test('a terminal context superseded by a newer main commit with a real deployment is refused (1), exit 2', async () => {
    const newer = combined(
      Object.fromEntries(
        SERVICES.filter((s) => s !== 'fixora-api').map((s) => [
          s,
          status(s, { description: SKIPPED }),
        ]),
      ),
    );
    const w = world({
      statuses: { [SHA]: combined(), [NEWER]: newer },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.equal(linesOf(w, 'FAIL', 4).length, 0);
    assert.match(
      w.text(),
      new RegExp(
        `REFUSED \\(1\\) fixora-api: superseded by the deployment of the newer main commit ${NEWER}`,
      ),
    );
    // nothing is read from the superseded service
    assert.ok(!w.calls.railway.some((a) => a.includes(deploymentId('fixora-api'))));
    assert.equal(linesOf(w, 'PASS', 1).length, 7);
  });

  test('the AI worker start line with case processing on passes (7)', async () => {
    const id = deploymentId('fixora-ai-worker');
    const w = world({
      deployLogs: {
        [id]: deployLog('fixora-ai-worker', { startLine: AI_WORKER_PROCESSING_START_LINE }),
      },
    });
    assert.equal(await w.run(), 0);
    assert.match(w.text(), /PASS \(7\) fixora-ai-worker: start line carries version/);
  });

  test('a backend start line whose version is not the commit fails (7)', async () => {
    const id = deploymentId('fixora-worker');
    const w = world({ deployLogs: { [id]: deployLog('fixora-worker', { version: OLD }) } });
    assert.equal(await w.run(), 1);
    assert.match(
      w.text(),
      new RegExp(`FAIL \\(7\\) fixora-worker: start line carries version ${OLD}`),
    );
  });

  test('a backend deployed at the commit with no gate line after the retries is ambiguous (exit 2)', async () => {
    const id = deploymentId('fixora-api');
    const w = world({ deployLogs: { [id]: deployLog('fixora-api', { gate: false }) } });
    assert.equal(await w.run(), 2);
    assert.match(
      w.text(),
      /REFUSED \(6\) fixora-api: no "database migrations current" line in deployment .* after 5 attempts; its start line is there, so a build from before the migration gate/,
    );
  });

  test('before the gate is on main (D11): every deployed backend is REFUSED (6), nothing fails, exit 2', async () => {
    const deployLogs = Object.fromEntries(
      ['fixora-api', 'fixora-worker', 'fixora-ai-worker'].map((s) => [
        deploymentId(s),
        deployLog(s, { gate: false }),
      ]),
    );
    const w = world({ deployLogs });
    assert.equal(await w.run(), 2);
    assert.equal(linesOf(w, 'REFUSED', 6).length, 3);
    assert.equal(w.lines.filter((l) => l.startsWith('railway-smoke FAIL')).length, 0);
    for (const check of [1, 2, 3, 4, 5, 7])
      assert.ok(linesOf(w, 'PASS', check).length > 0, `check ${String(check)}`);
    assert.match(w.lines.at(-1), /result=REFUSED passed=\d+ failed=0 refused=3 /);
  });

  for (const state of ['BUILDING', 'DEPLOYING', 'QUEUED', 'FAILED']) {
    test(`a skipped service with a newer ${state} deployment passes on the SUCCESS one still serving`, async () => {
      const w = world({
        statuses: {
          [SHA]: combined({ 'fixora-worker': status('fixora-worker', { description: SKIPPED }) }),
        },
        deployments: {
          'fixora-worker': [
            { id: deploymentId('fixora-worker', 2), status: state, meta: { commitHash: NEWER } },
            { id: deploymentId('fixora-worker'), status: 'SUCCESS', meta: { commitHash: OLD } },
          ],
        },
      });
      assert.equal(await w.run(), 0, w.text());
      assert.match(
        w.text(),
        new RegExp(
          `PASS \\(1\\) fixora-worker: skipped .* running deployment ${deploymentId('fixora-worker')} \\(SUCCESS\\) of commit ${OLD}`,
        ),
      );
      assert.match(
        w.text(),
        new RegExp(`NOTE \\(1\\) fixora-worker: a newer deployment .* is ${state} and not serving`),
      );
    });
  }

  test('a skipped service whose newest deployment has an unrecognised state is ambiguous (1), exit 2', async () => {
    const w = world({
      statuses: {
        [SHA]: combined({ 'fixora-worker': status('fixora-worker', { description: SKIPPED }) }),
      },
      deployments: {
        'fixora-worker': [
          {
            id: deploymentId('fixora-worker', 2),
            status: 'HIBERNATING',
            meta: { commitHash: OLD },
          },
          { id: deploymentId('fixora-worker'), status: 'SUCCESS', meta: { commitHash: OLD } },
        ],
      },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(1\) fixora-worker: .* unrecognised state HIBERNATING/);
  });

  test('a skipped service whose active deployment is not SUCCESS fails (1)', async () => {
    const w = world({
      statuses: {
        [SHA]: combined({ 'fixora-worker': status('fixora-worker', { description: SKIPPED }) }),
      },
      deployments: {
        'fixora-worker': [
          { id: deploymentId('fixora-worker', 2), status: 'CRASHED', meta: { commitHash: OLD } },
          { id: deploymentId('fixora-worker'), status: 'REMOVED', meta: { commitHash: OLD } },
        ],
      },
    });
    assert.equal(await w.run(), 1);
    assert.match(
      w.text(),
      /FAIL \(1\) fixora-worker: skipped at the commit, and its active deployment is CRASHED/,
    );
  });
});

describe('the read-only guard, DNS and the Railway readers', () => {
  const SCOPE = ['--project', 'p', '--environment', 'e'];
  test('the guard admits exactly the link guard and the two reads, never a deployment write', () => {
    for (const args of [
      ['link', '--workspace', 'w', ...SCOPE],
      ['status', '--json'],
      ['deployment', 'list', '--service', 's', ...SCOPE, '--limit', '20', '--json'],
      ['logs', 'd', '--deployment', '--service', 's', ...SCOPE, '--lines', '1', '--json'],
    ])
      assert.equal(isReadOnlyRailway(args), true, args.join(' '));
    for (const args of [
      ['deployment', 'redeploy', '--service', 'fixora-worker', '--yes'],
      // a read with something added, or without its bounds
      ['deployment', 'list', '--service', 's', ...SCOPE, '--limit', '20', '--json', 'redeploy'],
      ['deployment', 'list', '--json'],
      ['logs', 'd', '--deployment', '--service', 's', ...SCOPE, '--json'],
      ['logs', '--deployment', '--service', 's', ...SCOPE, '--lines', '1', '--json'],
      ['status', '--json', '--set'],
      ['deployment', 'up'],
      ['deployment', 'deploy'],
      ['deployment'],
      ['up'],
      ['redeploy'],
      ['variables', '--set', 'A=B'],
      [],
      'logs',
    ])
      assert.equal(isReadOnlyRailway(args), false, String(args));
  });

  test('only "no such name" counts as not resolving; any other resolver error is ambiguous', async () => {
    const failing = (code) => async () => {
      throw Object.assign(new Error(code), { code });
    };
    assert.equal(await nameResolves('a.example', async () => [{ address: '192.0.2.1' }]), true);
    assert.equal(await nameResolves('a.example', failing('ENOTFOUND')), false);
    assert.equal(await nameResolves('a.example', failing('ENODATA')), false);
    for (const code of ['EAI_AGAIN', 'ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED', undefined])
      assert.equal(await nameResolves('a.example', failing(code)), undefined, String(code));
  });

  test('the current deployment passes over newer ones still on their way or failed, never an unknown state', () => {
    const entry = (id, status) => ({ id, status });
    assert.equal(
      activeDeployment([entry('n', 'BUILDING'), entry('f', 'FAILED'), entry('s', 'SUCCESS')]).active
        .id,
      's',
    );
    assert.equal(activeDeployment([entry('c', 'CRASHED'), entry('s', 'REMOVED')]).active.id, 'c');
    assert.equal(activeDeployment([entry('z', 'SLEEPING')]).active.id, 'z');
    assert.equal(activeDeployment([entry('f', 'FAILED')]).active, undefined);
    assert.equal(
      activeDeployment([entry('u', 'MYSTERY'), entry('s', 'SUCCESS')]).unrecognised.id,
      'u',
    );
  });

  test('an HTTP record counts only for its own request ID', () => {
    const d = deploymentId('fixora-api');
    assert.equal(httpAnswer([{ requestId: 'r1', deploymentId: 'x' }], 'r1', d), 'x');
    assert.equal(httpAnswer([{ '@requestId': 'r1' }], 'r1', d), d);
    assert.equal(httpAnswer([{ requestId: 'r2', deploymentId: d }], 'r1', d), undefined);
    assert.equal(httpAnswer([{ deploymentId: d }], 'r1', d), undefined);
  });
});

describe('the release step is unchanged (D2, OD-DEP-007-01)', () => {
  test('the fixora-api pre-deploy command still plans, then applies, as the existing rule requires', () => {
    for (const manifest of [STAGING, DEVELOPMENT]) {
      const api = manifest.services.find((s) => s.name === 'fixora-api');
      assert.equal(api.deploy.preDeployCommand, PRE_DEPLOY_COMMAND);
    }
    assert.match(PRE_DEPLOY_COMMAND, /db:migrate --plan && .* db:migrate$/);
  });
});

describe('a deployment skipped at the commit (proven watch-path skip)', () => {
  const RUNNING = 'e'.repeat(40);
  const MIGRATIONS = [1, 2, 3, 4, 5].map((n) => `platform/database/migrations/000${n}_x.sql`);

  /** A fake `git`: which commits exist, which is an ancestor, the changed files, the migrations. */
  function fakeGit({
    known = [SHA, RUNNING],
    ancestor = true,
    files = ['apps/api/src/x.ts', 'tests/x.test.ts', 'docs/a.md'],
    migrations = MIGRATIONS,
  } = {}) {
    return (args) => {
      if (args[0] === 'cat-file') {
        return { status: known.includes(args[2].replace('^{commit}', '')) ? 0 : 128, stdout: '' };
      }
      if (args[0] === 'merge-base') return { status: ancestor ? 0 : 1, stdout: '' };
      if (args[0] === 'diff') return { status: 0, stdout: files.map((f) => `${f}\0`).join('') };
      if (args[0] === 'ls-tree') return { status: 0, stdout: `${migrations.join('\n')}\n` };
      throw new Error(`unexpected git call ${args.join(' ')}`);
    };
  }

  /** `skipped` services have a SKIPPED deployment at the commit and RUNNING serving. */
  function skipWorld(skipped, { git = fakeGit(), running = RUNNING, ...rest } = {}) {
    const deployments = {};
    const deployLogs = {};
    const httpAnswers = {};
    for (const service of skipped) {
      deployments[service] = [
        { id: deploymentId(service), status: 'SKIPPED', meta: { commitHash: SHA } },
        {
          id: deploymentId(service, 2),
          status: 'SUCCESS',
          meta: running === null ? {} : { commitHash: running },
        },
      ];
      deployLogs[deploymentId(service, 2)] = deployLog(service, { version: RUNNING });
      httpAnswers[`req-${service}`] = deploymentId(service, 2);
    }
    return world({
      git,
      deployments: { ...deployments, ...rest.deployments },
      deployLogs,
      httpAnswers,
      ...Object.fromEntries(Object.entries(rest).filter(([key]) => key !== 'deployments')),
    });
  }

  const ALL_BACKENDS = ['fixora-worker', 'fixora-ai-worker'];

  test('a legitimate skip passes with its own line, the running deployment checked, and the summary counts it', async () => {
    const w = skipWorld(['homeowner-web', ...ALL_BACKENDS]);
    assert.equal(await w.run(), 0, w.text());
    assert.ok(
      w.lines.includes(
        `railway-smoke PASS (1) fixora-worker: skipped at ${SHA}, serving ${RUNNING} (deployment ${deploymentId('fixora-worker', 2)}, SUCCESS), no watched path changed`,
      ),
      w.text(),
    );
    assert.match(w.lines.at(-1), / refused=0 proven_skips=3 at=/);
    // the worker's gate and start line were read from the running deployment, carrying its version
    assert.equal(linesOf(w, 'PASS', 6).filter((l) => l.includes('fixora-worker')).length, 1);
    assert.equal(linesOf(w, 'PASS', 7).filter((l) => l.includes(`version ${RUNNING}`)).length, 2);
    assertReadOnlyRailway(w);
  });

  test('a web service answered by the running deployment passes (4); the commit deployment answering would not', async () => {
    const w = skipWorld(['homeowner-web']);
    assert.equal(await w.run(), 0, w.text());
    assert.ok(
      linesOf(w, 'PASS', 4).some((l) =>
        l.includes(`answered by deployment ${deploymentId('homeowner-web', 2)}`),
      ),
      w.text(),
    );
    const wrong = skipWorld(['homeowner-web'], {
      httpAnswers: { 'req-homeowner-web': deploymentId('homeowner-web') },
    });
    assert.notEqual(await wrong.run(), 0);
  });

  test('a watched file changed since the running commit fails: a real deploy was missed', async () => {
    const w = skipWorld(['homeowner-web'], {
      git: fakeGit({ files: ['tests/x.ts', 'apps/homeowner/src/page.tsx'] }),
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(
      w.text(),
      /FAIL \(1\) homeowner-web: .*apps\/homeowner\/src\/page\.tsx.*real deploy was missed/,
    );
    assert.match(w.lines.at(-1), /result=FAIL/);
    assert.doesNotMatch(w.lines.at(-1), /proven_skips/);
  });

  test('a path the service does not watch passes for it but fails for the service that watches it', async () => {
    const files = ['apps/api/src/server.ts'];
    const web = skipWorld(['homeowner-web'], { git: fakeGit({ files }) });
    assert.equal(await web.run(), 0, web.text());
    const api = skipWorld(['fixora-api'], { git: fakeGit({ files }) });
    assert.equal(await api.run(), 1, api.text());
    assert.match(api.text(), /FAIL \(1\) fixora-api: .*apps\/api\/src\/server\.ts/);
  });

  test('a new migration in the range fails the workers (/platform/** covers it)', async () => {
    const files = ['platform/database/migrations/0006_new.sql'];
    const w = skipWorld(ALL_BACKENDS, { git: fakeGit({ files }) });
    assert.equal(await w.run(), 1, w.text());
    for (const worker of ALL_BACKENDS) {
      assert.match(
        w.text(),
        new RegExp(`FAIL \\(1\\) ${worker}: .*0006_new\\.sql.*/platform/\\*\\*`),
      );
    }
  });

  test('an unknown running commit refuses (exit 2)', async () => {
    for (const running of [null, 'not-a-sha']) {
      const w = skipWorld(['homeowner-web'], { running });
      assert.equal(await w.run(), 2, w.text());
      assert.match(w.text(), /REFUSED \(1\) homeowner-web: .*records no full commit/);
    }
  });

  test('a running commit missing from git refuses (exit 2)', async () => {
    const w = skipWorld(['homeowner-web'], { git: fakeGit({ known: [SHA] }) });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(1\) homeowner-web: .*not in the local git/);
  });

  test('a running commit that is not an ancestor refuses (exit 2)', async () => {
    const w = skipWorld(['homeowner-web'], { git: fakeGit({ ancestor: false }) });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(1\) homeowner-web: .*not an ancestor/);
  });

  test('the running deployment is not trusted blindly: a stale ledger in its gate line fails (6)', async () => {
    const w = skipWorld(ALL_BACKENDS, {
      git: fakeGit({ migrations: [...MIGRATIONS, 'platform/database/migrations/0006_y.sql'] }),
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(w.text(), /FAIL \(6\) fixora-worker: .*expects 0006/);
  });

  for (const state of ['FAILED', 'BUILDING', 'CRASHED', 'REMOVED']) {
    test(`a deployment at the commit that is ${state} is not a skip: git is never read`, async () => {
      const w = world({
        deployments: {
          'homeowner-web': [
            { id: deploymentId('homeowner-web'), status: state, meta: { commitHash: SHA } },
            { id: deploymentId('homeowner-web', 2), status: 'SUCCESS', meta: { commitHash: OLD } },
          ],
        },
      });
      await w.run();
      assert.doesNotMatch(w.text(), /proven|skipped at/);
      assert.doesNotMatch(w.text(), /railway-smoke PASS \(1\) homeowner-web: skipped/);
    });
  }
});

describe('check (8): a real page on each web service, check (9): the live configuration', () => {
  const HOMEOWNER = 'fixora-staging-homeowner.nawazcoded.me';
  const onPage = (host, answer) => (url) =>
    url.hostname === host && url.pathname === '/' && url.protocol === 'https:'
      ? answer(url)
      : undefined;

  test('a 500 on / while /health answers 200 fails (8), naming the service and printing only the status', async () => {
    const w = world({
      fetchOverride: onPage(
        HOMEOWNER,
        () => new Response('PUBLIC_API_BASE_URL is required', { status: 500 }),
      ),
    });
    assert.equal(await w.run(), 1, w.text());
    const failed = linesOf(w, 'FAIL', 8);
    assert.equal(failed.length, 1, w.text());
    assert.match(failed[0], /FAIL \(8\) homeowner-web: \/ answered 500 after 3 attempts/);
    assert.doesNotMatch(w.text(), /PUBLIC_API_BASE_URL/);
    // /health stayed healthy: the old checks alone would have passed
    assert.ok(linesOf(w, 'PASS', 2).some((l) => l.includes(`${HOMEOWNER}: /health 200`)));
    // technician, contractor and the two staff hosts (behind Access) pass
    assert.equal(linesOf(w, 'PASS', 8).length, 4);
    assertNoLeak(w);
  });

  test('a redirect and a 200 pass (8), the status printed', async () => {
    const w = world({
      fetchOverride: onPage(
        HOMEOWNER,
        () => new Response(null, { status: 307, headers: { location: '/sign-in' } }),
      ),
    });
    assert.equal(await w.run(), 0, w.text());
    assert.ok(linesOf(w, 'PASS', 8).some((l) => l.includes('homeowner-web: / answered 307')));
    assert.ok(linesOf(w, 'PASS', 8).some((l) => l.includes('technician-web: / answered 200')));
    assert.equal(linesOf(w, 'FAIL', 8).length, 0);
  });

  test('a web service with no public origin gets a NOTE (8), never a silent pass', async () => {
    const w = world({ manifests: staffUnbound() });
    assert.equal(await w.run(), 0, w.text());
    const notes = linesOf(w, 'NOTE', 8);
    assert.equal(notes.length, 2, w.text());
    assert.match(notes[0], /NOTE \(8\) operations-web: no public origin/);
    assert.match(notes[1], /NOTE \(8\) management-web: no public origin/);
    assert.equal(
      w.calls.fetch.filter((c) => /operations|management/.test(c)).length,
      0,
      'nothing is invented for a service with no origin',
    );
  });

  test('a domain in the manifest of an unbound service is its origin; smokeTargets reads it', () => {
    const before = staffUnbound();
    const none = smokeTargets(before.railway, before.cloudflare, 'staging');
    assert.deepEqual(
      none.unboundWeb.map((u) => [u.role, u.origin]),
      [
        ['operations-web', undefined],
        ['management-web', undefined],
      ],
    );
    const manifest = structuredClone(before.railway);
    manifest.services.find((s) => s.name === 'operations-web').customDomains = [
      { hostname: 'ops.example.test', targetPort: 8080 },
    ];
    const targets = smokeTargets(manifest, before.cloudflare, 'staging');
    assert.equal(targets.unboundWeb[0].origin, 'https://ops.example.test');
  });

  test('no answer on / fails (8) after the bounded attempts and their pauses', async () => {
    const w = world({
      fetchOverride: onPage(HOMEOWNER, () => {
        throw new TypeError('fetch failed');
      }),
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(
      linesOf(w, 'FAIL', 8)[0],
      /FAIL \(8\) homeowner-web: \/ answered nothing after 3 attempts/,
    );
    assert.deepEqual(w.sleeps, [...BUDGETS.coldStartBackoffMs]);
  });

  test('a sleeping service waking with a 502 then answering passes (8) after one pause', async () => {
    let first = true;
    const w = world({
      fetchOverride: onPage(HOMEOWNER, () => {
        if (first) {
          first = false;
          return new Response('waking', { status: 502 });
        }
        return undefined;
      }),
    });
    assert.equal(await w.run(), 0, w.text());
    assert.deepEqual(w.sleeps, [BUDGETS.coldStartBackoffMs[0]]);
  });

  test('apply.mjs verify runs for the environment and its findings fail (9), names only', async () => {
    const w = world({
      verify: () => 1,
      verifyLines: [
        'railway-apply FAIL RAILWAY_DRIFT homeowner-web: variable PUBLIC_API_BASE_URL is not in the live service',
        'railway-apply verify: 1 finding(s)',
      ],
    });
    assert.equal(await w.run(), 1, w.text());
    assert.deepEqual(w.calls.verify, [['staging', repoRoot]]);
    assert.match(
      linesOf(w, 'FAIL', 9)[0],
      /FAIL \(9\) staging: RAILWAY_DRIFT homeowner-web: variable PUBLIC_API_BASE_URL is not in the live service/,
    );
  });

  test('a clean verify passes (9); a refused or crashing verify is ambiguous, exit 2', async () => {
    const clean = world();
    assert.equal(await clean.run(), 0, clean.text());
    assert.equal(linesOf(clean, 'PASS', 9).length, 1);
    const refused = world({
      verify: () => 2,
      verifyLines: ['railway-apply REFUSED link not proven'],
    });
    assert.equal(await refused.run(), 2, refused.text());
    assert.equal(linesOf(refused, 'REFUSED', 9).length, 1);
    const crash = world({
      verify: () => {
        throw new Error('boom');
      },
    });
    assert.equal(await crash.run(), 2, crash.text());
  });
});

describe('check (10): every service is current with the newest main commit (CI speed, 2026-12)', () => {
  // the hand-over's gap: a code commit whose deploy was skipped (its CI cancelled), then a newer
  // documentation-only commit with no deployment of its own
  const docsOnlyNewer = combined(
    Object.fromEntries(SERVICES.map((s) => [s, status(s, { description: SKIPPED })])),
  );
  // the world's clock starts at 2026-11-01T22:00:00Z; main's newest run passed an hour earlier
  const PASSED_LONG_AGO = {
    conclusion: 'success',
    status: 'completed',
    completed_at: '2026-11-01T21:00:00Z',
  };
  const behindWorld = ({ files, headCi = PASSED_LONG_AGO }) =>
    world({
      statuses: { [SHA]: combined(), [NEWER]: docsOnlyNewer },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
      checkRuns: { [SHA]: { conclusion: 'success', status: 'completed' }, [NEWER]: headCi },
      git: (args) => {
        if (args[0] === 'diff') {
          assert.deepEqual(args.slice(-2), [SHA, NEWER]);
          return { status: 0, stdout: files.map((f) => `${f}\0`).join('') };
        }
        return { status: 0, stdout: '' };
      },
    });

  test('serving the newest main commit passes for every service', async () => {
    const w = world();
    assert.equal(await w.run(), 0, w.text());
    assert.equal(linesOf(w, 'PASS', 10).length, SERVICES.length);
  });

  test('only documentation changed up to main: every service is current', async () => {
    const w = behindWorld({ files: ['docs/a.md'] });
    assert.equal(await w.run(), 0, w.text());
    assert.equal(linesOf(w, 'PASS', 10).length, SERVICES.length);
  });

  test('a watched file changed up to main and its deploy never came: that service fails (10)', async () => {
    const w = behindWorld({ files: ['docs/a.md', 'apps/homeowner/src/page.tsx'] });
    assert.equal(await w.run(), 1, w.text());
    assert.match(
      w.text(),
      new RegExp(
        `FAIL \\(10\\) homeowner-web: behind main: serves ${SHA}, but apps/homeowner.*redeploy main`,
      ),
    );
    assert.equal(linesOf(w, 'FAIL', 10).length, 1, 'only the service that watches the file');
  });

  test('a migration up to main fails every service that watches it', async () => {
    const w = behindWorld({ files: ['platform/database/migrations/0104_x.sql'] });
    assert.equal(await w.run(), 1, w.text());
    assert.ok(
      linesOf(w, 'FAIL', 10).some((line) => line.includes('fixora-api')),
      w.text(),
    );
  });

  test("while main's newest checks run is still going, behind is ambiguous (exit 2), never a pass", async () => {
    const w = behindWorld({
      files: ['apps/homeowner/src/page.tsx'],
      headCi: { status: 'in_progress', conclusion: null },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(10\) homeowner-web: .*has not finished/);
  });

  test('main passed CI moments ago: its deploy may still be starting, ambiguous (exit 2)', async () => {
    const w = behindWorld({
      files: ['apps/homeowner/src/page.tsx'],
      headCi: { ...PASSED_LONG_AGO, completed_at: '2026-11-01T21:55:00Z' },
    });
    assert.equal(await w.run(), 2, w.text());
    assert.match(w.text(), /REFUSED \(10\) homeowner-web: .*may still be starting/);
  });

  test('main red at its newest commit says so, rather than asking for a redeploy', async () => {
    const w = behindWorld({
      files: ['apps/homeowner/src/page.tsx'],
      headCi: { ...PASSED_LONG_AGO, conclusion: 'failure' },
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(w.text(), /FAIL \(10\) homeowner-web: .*concluded failure: main is red/);
  });

  test('a serving commit git cannot relate to main is ambiguous (exit 2)', async () => {
    const w = world({
      statuses: { [SHA]: combined(), [NEWER]: docsOnlyNewer },
      compare: { [SHA]: { status: 'ahead', commits: [{ sha: NEWER }] } },
      git: (args) => ({ status: args[0] === 'merge-base' ? 1 : 0, stdout: '' }),
    });
    assert.equal(await w.run(), 2, w.text());
    assert.equal(linesOf(w, 'REFUSED', 10).length, SERVICES.length);
  });
});

describe('the staff hosts behind Cloudflare Access (FIX-SEC-005 Part 3b, P3b-D6)', () => {
  const OPERATIONS = 'fixora-staging-operations.nawazcoded.me';
  const MANAGEMENT = 'fixora-staging-management.nawazcoded.me';
  const on = (host, answer, path) => (url) =>
    url.hostname === host &&
    url.protocol === 'https:' &&
    (path === undefined || url.pathname === path)
      ? answer(url)
      : undefined;

  test('the Access redirect passes (2) and (8); no Railway request id is looked up for them', async () => {
    const w = world();
    assert.equal(await w.run(), 0, w.text());
    for (const host of [OPERATIONS, MANAGEMENT]) {
      assert.ok(
        linesOf(w, 'PASS', 2).some((l) => l.includes(`${host}: /health sends a visitor`)),
        host,
      );
    }
    assert.ok(linesOf(w, 'PASS', 8).some((l) => l.includes('operations-web: / answered 302')));
    // routing (4) read the logs of the three unrestricted hosts and the API only
    const looked = w.calls.railway.filter((args) => args.includes('--http'));
    assert.equal(
      looked.some((args) => /req-(operations|management)-web/.test(args.join(' '))),
      false,
    );
  });

  test('an unauthenticated 200 on a staff host fails (2): the host is not behind Access', async () => {
    const w = world({
      fetchOverride: on(OPERATIONS, () => new Response('ok', { status: 200 }), '/health'),
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(
      linesOf(w, 'FAIL', 2).join('\n'),
      /operations.*\/health answered 200 to a visitor with no Access session: the host is not behind Access/s,
    );
  });

  test('a redirect to anywhere but the team sign-in fails (2) and (8)', async () => {
    const w = world({
      fetchOverride: on(
        MANAGEMENT,
        () =>
          new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
      ),
    });
    assert.equal(await w.run(), 1, w.text());
    assert.match(linesOf(w, 'FAIL', 2).join('\n'), /somewhere other than the team sign-in/);
    assert.match(linesOf(w, 'FAIL', 8).join('\n'), /management-web: \/ redirected/);
  });

  test('accessProblem judges the answer alone', () => {
    const redirect = (location, status = 302) =>
      new Response(null, { status, headers: location === undefined ? {} : { location } });
    assert.equal(
      accessProblem(
        redirect('https://team.cloudflareaccess.com/cdn-cgi/access/login/x'),
        'team.cloudflareaccess.com',
      ),
      undefined,
    );
    for (const location of [
      undefined,
      'not a url',
      'https://cloudflareaccess.com.evil.example/login',
      'https://evil-cloudflareaccess.com/login',
      'https://other-team.cloudflareaccess.com/cdn-cgi/access/login/x',
      'https://team.cloudflareaccess.com/elsewhere',
    ]) {
      assert.match(
        accessProblem(redirect(location), 'team.cloudflareaccess.com') ?? '',
        /somewhere other than/,
        String(location),
      );
    }
    assert.match(accessProblem(new Response('ok', { status: 200 })) ?? '', /not behind Access/);
    assert.equal(accessProblem(undefined), 'no answer');
  });
});

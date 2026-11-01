/**
 * FIX-DEP-001, decision D13 (AC-03, AC-05): every rule of `rules.mjs` caught by a deliberate
 * violation on a copy of `deploy/railway/development.json`; the same rules on a live-state fixture
 * (a domain on `fixora-worker`, a TCP proxy on `postgres`); the link guard refusing a null or
 * mismatched ID before anything runs; the plan and apply order of `apply.mjs`; and no variable value
 * or credential in any output. Every CLI call goes to an in-memory fake of Railway: the tests never
 * call the real CLI. Credential-shaped fixtures are assembled at runtime (`secret-samples.mjs`).
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from '../manifest-yaml.mjs';
import { contentFindings, templateKeys } from '../secret-patterns.mjs';
import { SAMPLES } from '../test-support/secret-samples.mjs';
import { APPROVED_DEPLOYABLES } from '../validate-workspace.mjs';
import { displayArgs, linkedIds, listCount, main } from './apply.mjs';
import {
  DEPLOYMENT_YAML_PATH,
  MANIFEST_PATH,
  PLATFORM_KEYS,
  PRE_DEPLOY_COMMAND,
  RAILWAY_CODES,
  SECTION_SOURCES,
  checkManifest,
  composedSections,
  loadContext,
  parseSectionFields,
  reference,
} from './rules.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifestText = readFileSync(join(repoRoot, MANIFEST_PATH), 'utf8');
const context = loadContext(repoRoot);
const yaml = parseYamlSubset(readFileSync(join(repoRoot, DEPLOYMENT_YAML_PATH), 'utf8'));

const IDS = Object.freeze({ workspace: 'ws-test', project: 'prj-test', environment: 'env-test' });
const CREDENTIAL_URL = SAMPLES['connection URL with user name and password'];
const PASSWORD = 'not-a-real-password';

/** A fresh copy of the committed manifest, with test IDs when `ids` is given. */
function copy(ids) {
  const manifest = JSON.parse(manifestText);
  if (ids) {
    for (const field of Object.keys(ids)) manifest[field].id = ids[field];
  }
  return manifest;
}

const byName = (manifest, name) => manifest.services.find((service) => service.name === name);

function findingsOf(manifest) {
  return checkManifest(manifest, { ...context }).map((item) => `${item.code} ${item.service}`);
}

// ---------------------------------------------------------------------------------------------
// A fake Railway: the CLI's argv in, JSON out, state in memory.
// ---------------------------------------------------------------------------------------------

function setPath(object, path, value) {
  const parts = path.split('.');
  let target = object;
  for (const part of parts.slice(0, -1)) target = target[part] ??= {};
  target[parts.at(-1)] = value;
}

/** The live state of a fully applied manifest (as `environment config --json` would show it). */
function appliedState(manifest) {
  const services = manifest.services.map((service, index) => ({
    id: `svc-${String(index + 1)}`,
    name: service.name,
  }));
  const config = { services: {} };
  manifest.services.forEach((service, index) => {
    const entry = { deploy: { multiRegionConfig: { [service.region]: { numReplicas: 1 } } } };
    if (service.template === undefined) {
      entry.source = { ...service.source };
      entry.build = structuredClone(service.build);
      for (const [key, value] of Object.entries(service.deploy)) {
        if (value !== null) entry.deploy[key] = value;
      }
      entry.variables = Object.fromEntries(
        Object.entries(service.variables).map(([key, value]) => [key, { value }]),
      );
    } else {
      // A template's own variables carry its generated credential; never read by the rules.
      entry.variables = { DATABASE_URL: { value: CREDENTIAL_URL } };
    }
    config.services[services[index].id] = entry;
  });
  return { services, config, hardLimit: manifest.usageLimit.hardDollars };
}

const emptyState = () => ({ services: [], config: { services: {} }, hardLimit: null });

const READ_ONLY = [
  'link',
  'status',
  'service list',
  'environment config',
  'domain list',
  'tcp-proxy list',
  'usage limit status',
  'deployment list',
];

function fakeRailway(state, options = {}) {
  const {
    linked = IDS,
    apiStatus = 'SUCCESS',
    domains = {},
    proxies = {},
    storeRawStrings = false,
    fail = () => false,
  } = options;
  const calls = [];
  let created = 0;
  const ok = (value) => ({ status: 0, stdout: JSON.stringify(value) });
  const flag = (args, name) => args[args.indexOf(name) + 1];
  const idOf = (name) => state.services.find((service) => service.name === name)?.id;
  const runner = (args) => {
    calls.push(args);
    if (fail(args)) return { status: 1, stdout: `leaked ${CREDENTIAL_URL}` };
    const words = args.filter((arg) => !arg.startsWith('-')).join(' ');
    if (args[0] === 'link') return ok({});
    if (args[0] === 'status') {
      return ok({
        id: linked.project,
        name: 'Fixora Development',
        workspace: { id: linked.workspace },
        environment: { id: linked.environment },
      });
    }
    if (words.startsWith('service list')) return ok(state.services);
    if (words.startsWith('environment config')) return ok(state.config);
    if (words.startsWith('domain list')) return ok(domains[flag(args, '--service')] ?? []);
    if (words.startsWith('tcp-proxy list')) return ok(proxies[flag(args, '--service')] ?? []);
    if (words.startsWith('usage limit status')) {
      return ok({ workspace: { hardLimit: state.hardLimit, softLimit: null } });
    }
    if (words.startsWith('usage limit set')) {
      state.hardLimit = Number(flag(args, '--hard'));
      return ok({});
    }
    if (args[0] === 'add') {
      created += 1;
      const id = `svc-new-${String(created)}`;
      const database = args.includes('--database') ? flag(args, '--database') : undefined;
      // A template is created under its display name, as Railway names it.
      const name = database
        ? database[0].toUpperCase() + database.slice(1)
        : flag(args, '--service');
      state.services.push({ id, name });
      state.config.services[id] = database
        ? { variables: { DATABASE_URL: { value: CREDENTIAL_URL } } }
        : {};
      return ok({ id, name });
    }
    if (args[0] === 'api') {
      const raw = Object.fromEntries(
        args.filter((_, index) => args[index - 1] === '--raw-var').map((pair) => pair.split('=')),
      );
      state.services.find((service) => service.id === raw.id).name = raw.name;
      return ok({ data: { serviceUpdate: { id: raw.id } } });
    }
    if (args[0] === 'scale') {
      const entry = (state.config.services[idOf(flag(args, '--service'))] ??= {});
      for (const pair of args.filter((arg) => /^[\w-]+=\d+$/.test(arg))) {
        const [region, replicas] = pair.split('=');
        setPath(entry, `deploy.multiRegionConfig.${region}`, { numReplicas: Number(replicas) });
      }
      return ok({});
    }
    if (words.startsWith('environment edit')) {
      args.forEach((arg, index) => {
        if (arg !== '--service-config') return;
        const [service, path, value] = args.slice(index + 1, index + 4);
        const entry = (state.config.services[idOf(service)] ??= {});
        let stored = value;
        if (!path.startsWith('variables.') && !storeRawStrings) {
          try {
            stored = JSON.parse(value);
          } catch {
            stored = value;
          }
        }
        setPath(entry, path, stored);
      });
      return ok({});
    }
    if (words.startsWith('service source connect')) {
      const entry = (state.config.services[idOf(flag(args, '--service'))] ??= {});
      setPath(entry, 'source.repo', flag(args, '--repo'));
      setPath(entry, 'source.branch', flag(args, '--branch'));
      return ok({});
    }
    if (words.startsWith('deployment list')) return ok([{ id: 'dep-1', status: apiStatus }]);
    return { status: 1, stdout: '' };
  };
  return { runner, calls, state };
}

/** Runs `apply.mjs <mode>` on an in-memory manifest against the fake; collects every output line. */
function run(mode, manifest, fake) {
  const lines = [];
  const code = main([mode], {
    runner: fake.runner,
    out: (line) => lines.push(line),
    root: repoRoot,
    manifest,
  });
  return { code, lines, output: lines.join('\n') };
}

const isReadOnly = (args) => {
  const words = args.filter((arg) => !arg.startsWith('-')).join(' ');
  return READ_ONLY.some((prefix) => words.startsWith(prefix));
};

// ---------------------------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------------------------

describe('deploy/railway/development.json', () => {
  test('satisfies every rule', () => {
    assert.deepEqual(findingsOf(copy()), []);
  });

  test('names the ten resources of the manifest YAML, with its source paths and types', () => {
    const manifest = copy();
    assert.deepEqual(
      manifest.services.map((service) => service.name),
      yaml.services.map((service) => service.name),
    );
    for (const declared of yaml.services) {
      const service = byName(manifest, declared.name);
      assert.equal(service.type, declared.type, declared.name);
      if (declared.source !== undefined) assert.equal(service.path, declared.source);
    }
    for (const app of APPROVED_DEPLOYABLES) {
      const service = byName(manifest, app.service);
      assert.equal(service.path, `apps/${app.dir}`);
      assert.equal(service.package, app.name);
      assert.equal(service.type, app.kind);
    }
  });

  test('carries no secret-shaped string and no NODE_ENV variable', () => {
    for (const line of manifestText.split('\n')) assert.deepEqual(contentFindings(line), []);
    for (const service of copy().services) {
      assert.equal(Object.hasOwn(service.variables ?? {}, 'NODE_ENV'), false, service.name);
    }
  });

  test('every backend variable is named by its environment template (or is the worker PORT)', () => {
    // A second source for the keys: the committed `.env.example` beside each backend.
    for (const app of APPROVED_DEPLOYABLES) {
      const template = new Set(
        templateKeys(readFileSync(join(repoRoot, 'apps', app.dir, '.env.example'), 'utf8')),
      );
      const extra = PLATFORM_KEYS[app.kind === 'web' ? 'web' : app.service] ?? [];
      for (const key of Object.keys(byName(copy(), app.service).variables)) {
        assert.ok(template.has(key) || extra.includes(key), `${app.service}: ${key}`);
      }
    }
  });

  test('the pre-deploy command is the exact D8 command and has no "--" separator', () => {
    assert.equal(byName(copy(), 'fixora-api').deploy.preDeployCommand, PRE_DEPLOY_COMMAND);
    assert.equal(PRE_DEPLOY_COMMAND.includes(' -- '), false);
  });

  test('required keys are read from the sections each bootstrap composes', () => {
    const api = parseSectionFields(readFileSync(join(repoRoot, 'apps/api/src/config.ts'), 'utf8'));
    const required = api.filter((field) => field.required).map((field) => field.key);
    assert.deepEqual(required, [
      'PORT',
      'API_BODY_LIMIT_BYTES',
      'API_REQUEST_TIMEOUT_MS',
      'API_HEALTH_CHECK_TIMEOUT_MS',
      'API_CORS_ALLOWED_ORIGINS',
    ]);
    assert.equal(api.find((field) => field.key === 'API_BODY_LIMIT_BYTES').min, 1024);
    for (const app of APPROVED_DEPLOYABLES.filter((entry) => entry.kind !== 'web')) {
      const text = readFileSync(join(repoRoot, 'apps', app.dir, 'src/bootstrap.ts'), 'utf8');
      for (const identifier of composedSections(text)) {
        assert.ok(Object.hasOwn(SECTION_SOURCES, identifier), `${app.service}: ${identifier}`);
      }
    }
    assert.ok(context.keys.get('fixora-worker').required.has('OUTBOX_DISPATCH_BATCH_SIZE'));
    assert.ok(context.keys.get('fixora-ai-worker').required.has('REDIS_URL'));
    assert.equal(context.keys.get('fixora-api').allowed.has('R2_SECRET_KEY'), false);
  });

  const violations = [
    [
      'a renamed service',
      (m) => (m.services[0].name = 'homeowner'),
      'RAILWAY_SERVICE_SET homeowner',
    ],
    [
      'an extra service',
      (m) => m.services.push({ ...byName(m, 'redis'), name: 'cache' }),
      'RAILWAY_SERVICE_SET cache',
    ],
    [
      'a duplicate service',
      (m) => m.services.push(byName(m, 'redis')),
      'RAILWAY_SERVICE_SET redis',
    ],
    ['a missing service', (m) => m.services.pop(), 'RAILWAY_SERVICE_SET redis'],
    [
      'another source path',
      (m) => (byName(m, 'fixora-api').path = 'apps/backend'),
      'RAILWAY_SOURCE_PATH fixora-api',
    ],
    [
      'another package',
      (m) => (byName(m, 'fixora-api').package = '@fixora/worker'),
      'RAILWAY_SOURCE_PATH fixora-api',
    ],
    [
      'another type',
      (m) => (byName(m, 'fixora-worker').type = 'api'),
      'RAILWAY_SOURCE_PATH fixora-worker',
    ],
    [
      'variables on a database',
      (m) => (byName(m, 'postgres').variables = {}),
      'RAILWAY_SOURCE_PATH postgres',
    ],
    [
      'a domain on fixora-worker',
      (m) => (byName(m, 'fixora-worker').domains = ['worker']),
      'RAILWAY_INGRESS fixora-worker',
    ],
    [
      'a TCP proxy on postgres',
      (m) => (byName(m, 'postgres').tcpProxies = [5432]),
      'RAILWAY_INGRESS postgres',
    ],
    [
      'a credential URL as a literal',
      (m) => (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS = CREDENTIAL_URL),
      'RAILWAY_VARIABLE_SECRET fixora-api',
    ],
    [
      'a provider token as a literal',
      (m) => (byName(m, 'homeowner-web').variables.PUBLIC_APP_ENV = SAMPLES['GitHub token']),
      'RAILWAY_VARIABLE_SECRET homeowner-web',
    ],
    [
      'the public database URL',
      (m) =>
        (byName(m, 'fixora-worker').variables.DATABASE_URL = reference(
          'postgres.DATABASE_PUBLIC_URL',
        )),
      'RAILWAY_VARIABLE_REFERENCE fixora-worker',
    ],
    [
      'a reference on a literal key',
      (m) =>
        (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS = reference('redis.REDIS_URL')),
      'RAILWAY_VARIABLE_REFERENCE fixora-api',
    ],
    [
      'a missing required key',
      (m) => delete byName(m, 'fixora-api').variables.API_BODY_LIMIT_BYTES,
      'RAILWAY_VARIABLE_MISSING fixora-api',
    ],
    [
      'a missing web key',
      (m) => delete byName(m, 'management-web').variables.PUBLIC_APP_ENV,
      'RAILWAY_VARIABLE_MISSING management-web',
    ],
    [
      'an R2 key on the API',
      (m) => (byName(m, 'fixora-api').variables.R2_BUCKET = 'media'),
      'RAILWAY_VARIABLE_UNKNOWN fixora-api',
    ],
    [
      'REDIS_URL on the API',
      (m) => (byName(m, 'fixora-api').variables.REDIS_URL = reference('redis.REDIS_URL')),
      'RAILWAY_VARIABLE_UNKNOWN fixora-api',
    ],
    [
      'NODE_ENV as a variable',
      (m) => (byName(m, 'fixora-worker').variables.NODE_ENV = 'production'),
      'RAILWAY_NODE_ENV fixora-worker',
    ],
    [
      'a start command without NODE_ENV',
      (m) =>
        (byName(m, 'fixora-ai-worker').deploy.startCommand =
          'pnpm --filter @fixora/ai-worker start'),
      'RAILWAY_NODE_ENV fixora-ai-worker',
    ],
    [
      'PORT not WORKER_HEALTH_PORT',
      (m) => (byName(m, 'fixora-worker').variables.PORT = '3000'),
      'RAILWAY_WORKER_PORT fixora-worker',
    ],
    [
      'an unserved API health path',
      (m) => (byName(m, 'fixora-api').deploy.healthcheckPath = '/healthz'),
      'RAILWAY_HEALTH fixora-api',
    ],
    [
      'an unserved web health path',
      (m) => (byName(m, 'technician-web').deploy.healthcheckPath = '/status'),
      'RAILWAY_HEALTH technician-web',
    ],
    [
      'a health check on the AI worker',
      (m) => (byName(m, 'fixora-ai-worker').deploy.healthcheckPath = '/health/ready'),
      'RAILWAY_HEALTH fixora-ai-worker',
    ],
    [
      'another health timeout',
      (m) => (byName(m, 'fixora-worker').deploy.healthcheckTimeout = 30),
      'RAILWAY_HEALTH fixora-worker',
    ],
    [
      'a pre-deploy command with "--"',
      (m) =>
        (byName(m, 'fixora-api').deploy.preDeployCommand = PRE_DEPLOY_COMMAND.replace(
          'db:migrate --plan',
          'db:migrate -- --plan',
        )),
      'RAILWAY_PRE_DEPLOY fixora-api',
    ],
    [
      'a pre-deploy command on the worker',
      (m) => (byName(m, 'fixora-worker').deploy.preDeployCommand = PRE_DEPLOY_COMMAND),
      'RAILWAY_PRE_DEPLOY fixora-worker',
    ],
    ['no region', (m) => delete byName(m, 'redis').region, 'RAILWAY_REGION redis'],
    [
      'another region',
      (m) => (byName(m, 'fixora-api').region = 'us-west2'),
      'RAILWAY_REGION fixora-api',
    ],
    [
      'restart always',
      (m) => (byName(m, 'fixora-worker').deploy.restartPolicyType = 'ALWAYS'),
      'RAILWAY_RESTART fixora-worker',
    ],
    [
      'no restart retries',
      (m) => (byName(m, 'fixora-worker').deploy.restartPolicyMaxRetries = 0),
      'RAILWAY_RESTART fixora-worker',
    ],
    [
      'the API sleeping',
      (m) => (byName(m, 'fixora-api').deploy.sleepApplication = true),
      'RAILWAY_SLEEP fixora-api',
    ],
    [
      'a web client awake',
      (m) => (byName(m, 'homeowner-web').deploy.sleepApplication = false),
      'RAILWAY_SLEEP homeowner-web',
    ],
    [
      'a database sleeping',
      (m) => (byName(m, 'postgres').deploy = { sleepApplication: true }),
      'RAILWAY_SLEEP postgres',
    ],
    [
      'no CI wait',
      (m) => (byName(m, 'contractor-web').source.checkSuites = false),
      'RAILWAY_SOURCE contractor-web',
    ],
    [
      'no branch',
      (m) => (byName(m, 'contractor-web').source.branch = ''),
      'RAILWAY_SOURCE contractor-web',
    ],
    [
      'a sub-directory root',
      (m) => (byName(m, 'fixora-api').source.rootDirectory = '/apps/api'),
      'RAILWAY_SOURCE fixora-api',
    ],
    [
      'a batch size below its minimum',
      (m) => (byName(m, 'fixora-worker').variables.OUTBOX_DISPATCH_BATCH_SIZE = '0'),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a batch size above its maximum',
      (m) => (byName(m, 'fixora-worker').variables.OUTBOX_DISPATCH_BATCH_SIZE = '2000'),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a non-integer timeout',
      (m) => (byName(m, 'fixora-api').variables.API_REQUEST_TIMEOUT_MS = '10s'),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'a health timeout not below the request timeout',
      (m) =>
        (byName(m, 'fixora-api').variables.API_HEALTH_CHECK_TIMEOUT_MS = byName(
          m,
          'fixora-api',
        ).variables.API_REQUEST_TIMEOUT_MS),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'a backoff maximum below its base',
      (m) => (byName(m, 'fixora-worker').variables.OUTBOX_DISPATCH_BACKOFF_MAX_MS = '500'),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a half-set worker listener',
      (m) => delete byName(m, 'fixora-worker').variables.WORKER_HEALTH_CHECK_TIMEOUT_MS,
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'another APP_ENV',
      (m) => (byName(m, 'fixora-api').variables.APP_ENV = 'production'),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'another SERVICE_NAME',
      (m) => (byName(m, 'operations-web').variables.SERVICE_NAME = 'ops'),
      'RAILWAY_VARIABLE_INVALID operations-web',
    ],
    [
      'a numeric variable',
      (m) => (byName(m, 'fixora-api').variables.API_BODY_LIMIT_BYTES = 1048576),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      "another package's build",
      (m) =>
        (byName(m, 'fixora-worker').build.buildCommand =
          'pnpm turbo run build --filter=@fixora/api...'),
      'RAILWAY_BUILD fixora-worker',
    ],
    [
      'watch patterns without the app',
      (m) => byName(m, 'fixora-api').build.watchPatterns.shift(),
      'RAILWAY_BUILD fixora-api',
    ],
    ['an ID that is not a string', (m) => (m.project.id = 42), 'RAILWAY_IDS project'],
    [
      'a project usage limit',
      (m) => (m.usageLimit.target = 'project'),
      'RAILWAY_USAGE_LIMIT workspace',
    ],
  ];

  for (const [label, mutate, expected] of violations) {
    test(`catches ${label}`, () => {
      const manifest = copy();
      mutate(manifest);
      assert.ok(
        findingsOf(manifest).includes(expected),
        `${expected} in ${findingsOf(manifest).join('; ')}`,
      );
    });
  }

  test('every finding code is exercised by a violation', () => {
    const exercised = new Set(violations.map(([, , expected]) => expected.split(' ')[0]));
    const liveOnly = ['RAILWAY_DRIFT'];
    for (const code of RAILWAY_CODES.filter((entry) => !liveOnly.includes(entry))) {
      assert.ok(exercised.has(code), code);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The link guard (D1)
// ---------------------------------------------------------------------------------------------

describe('the link guard', () => {
  for (const mode of ['plan', 'apply', 'verify']) {
    test(`${mode} refuses with exit 2 and calls nothing while an ID is null`, () => {
      const fake = fakeRailway(emptyState());
      const result = run(mode, copy(), fake);
      assert.equal(result.code, 2);
      assert.deepEqual(fake.calls, []);
      assert.match(result.output, /REFUSED .*workspace, project, environment/);
    });
  }

  test('one null ID is enough to refuse', () => {
    const manifest = copy(IDS);
    manifest.environment.id = null;
    const fake = fakeRailway(emptyState());
    assert.equal(run('verify', manifest, fake).code, 2);
    assert.deepEqual(fake.calls, []);
  });

  for (const field of ['workspace', 'project', 'environment']) {
    test(`refuses a linked ${field} that differs, after link and status only`, () => {
      const fake = fakeRailway(appliedState(copy(IDS)), { linked: { ...IDS, [field]: 'other' } });
      const result = run('apply', copy(IDS), fake);
      assert.equal(result.code, 2);
      assert.deepEqual(
        fake.calls.map((args) => args[0]),
        ['link', 'status'],
      );
      assert.match(result.output, new RegExp(`linked ${field} ID`));
    });
  }

  test('links with the three explicit IDs', () => {
    const fake = fakeRailway(appliedState(copy(IDS)));
    run('verify', copy(IDS), fake);
    assert.deepEqual(fake.calls[0], [
      'link',
      '--workspace',
      IDS.workspace,
      '--project',
      IDS.project,
      '--environment',
      IDS.environment,
    ]);
    assert.deepEqual(fake.calls[1], ['status', '--json']);
  });

  test('refuses when link fails or status is unreadable', () => {
    const linkFails = fakeRailway(emptyState(), { fail: (args) => args[0] === 'link' });
    assert.equal(run('plan', copy(IDS), linkFails).code, 2);
    const statusFails = fakeRailway(emptyState(), { fail: (args) => args[0] === 'status' });
    const result = run('plan', copy(IDS), statusFails);
    assert.equal(result.code, 2);
    assert.equal(result.output.includes(PASSWORD), false);
  });

  test('reads the linked IDs from the status shapes the CLI has used', () => {
    const expected = { workspace: 'w', project: 'p', environment: 'e' };
    assert.deepEqual(
      linkedIds({ id: 'p', workspace: { id: 'w' }, environment: { id: 'e' } }),
      expected,
    );
    assert.deepEqual(linkedIds({ id: 'p', team: { id: 'w' }, environmentId: 'e' }), expected);
    assert.deepEqual(
      linkedIds({ project: { id: 'p', workspaceId: 'w' }, environment: { id: 'e' } }),
      expected,
    );
    assert.equal(linkedIds({ id: 'p' }).environment, undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// plan and apply
// ---------------------------------------------------------------------------------------------

describe('plan', () => {
  test('on an empty project lists every call, with no secret-shaped string and no variable value', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState());
    const result = run('plan', manifest, fake);
    assert.equal(result.code, 0, result.output);
    assert.ok(fake.calls.every(isReadOnly), 'plan only reads');
    for (const line of result.lines) assert.deepEqual(contentFindings(line), [], line);
    assert.equal(result.output.includes('${{'), false);
    assert.ok(result.output.includes('variables.API_BODY_LIMIT_BYTES.value <redacted>'));
    assert.ok(
      result.output.includes(
        `railway usage limit set --workspace ${IDS.workspace} --target workspace --hard 50 --json`,
      ),
    );
    assert.ok(
      result.output.includes(
        `railway scale --project ${IDS.project} --environment ${IDS.environment} --service postgres us-east4-eqdc4a=1`,
      ),
    );
    assert.ok(result.output.includes('railway add --database postgres --json'));
    assert.ok(result.output.includes('railway add --service fixora-api --json'));
    assert.match(
      result.output,
      /--service fixora-worker .*# after fixora-api's first healthy deployment/,
    );
    assert.doesNotMatch(result.output, /railway (?:domain|tcp-proxy) (?!list)/);
  });

  test('on the applied project has nothing to do', () => {
    const manifest = copy(IDS);
    const result = run('plan', manifest, fakeRailway(appliedState(manifest)));
    assert.equal(result.code, 0);
    assert.match(result.output, /plan: 0 call\(s\)/);
  });

  test('redacts every variable value it shows', () => {
    const args = [
      'environment',
      'edit',
      '--service-config',
      'fixora-api',
      'variables.X.value',
      'v1',
    ];
    assert.deepEqual(displayArgs(args).slice(-1), ['<redacted>']);
  });
});

describe('apply', () => {
  test('sets the limit first, stages one service, waits for the API, then connects the workers', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState(), { apiStatus: 'BUILDING' });
    const first = run('apply', manifest, fake);
    assert.equal(first.code, 1, first.output);
    assert.match(first.output, /INCOMPLETE fixora-worker, fixora-ai-worker/);

    const commands = fake.calls.map((args) => args.slice(0, 2).join(' '));
    const firstMutation = fake.calls.findIndex((args) => !isReadOnly(args));
    assert.deepEqual(fake.calls[firstMutation].slice(0, 3), ['usage', 'limit', 'set']);
    assert.ok(firstMutation < fake.calls.findIndex((args) => args[0] === 'add'));

    const edits = fake.calls
      .map((args, index) => ({ args, index }))
      .filter(({ args }) => args[0] === 'environment' && args[1] === 'edit');
    const services = (args) => new Set(args.filter((_, i) => args[i - 1] === '--service-config'));
    assert.deepEqual([...services(edits[0].args)], ['fixora-api']);
    assert.ok(
      commands.slice(edits[0].index + 1, edits[1].index).includes('environment config'),
      'the staged service is read back before the next edit',
    );
    assert.equal(
      fake.state.services.filter((s) => s.name === 'postgres').length,
      1,
      'template renamed',
    );
    const connected = fake.calls
      .filter((args) => args[0] === 'service' && args[2] === 'connect')
      .map((args) => args[args.indexOf('--service') + 1]);
    assert.equal(connected.includes('fixora-worker'), false);
    assert.ok(connected.includes('fixora-api'));

    const second = fakeRailway(fake.state, { apiStatus: 'SUCCESS' });
    const rerun = run('apply', manifest, second);
    assert.equal(rerun.code, 0, rerun.output);
    assert.equal(
      second.calls.filter((args) => args[0] === 'add').length,
      0,
      'nothing created twice',
    );
    const verified = run('verify', manifest, fakeRailway(fake.state));
    assert.equal(verified.code, 0, verified.output);
  });

  test('stops after the first service when Railway stores a type differently', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState(), { storeRawStrings: true });
    const result = run('apply', manifest, fake);
    assert.equal(result.code, 1);
    assert.match(result.output, /fixora-api: stored types differ for .*build\.watchPatterns/);
    const edits = fake.calls.filter((args) => args[0] === 'environment' && args[1] === 'edit');
    assert.equal(edits.length, 1);
  });

  test('stops before creating anything when the hard limit does not read back', () => {
    const fake = fakeRailway(emptyState(), {
      fail: (args) => args.slice(0, 3).join(' ') === 'usage limit set',
    });
    const result = run('apply', copy(IDS), fake);
    assert.equal(result.code, 1);
    assert.equal(
      fake.calls.some((args) => args[0] === 'add'),
      false,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// verify on the live state
// ---------------------------------------------------------------------------------------------

describe('verify', () => {
  const liveFindings = (state, options) => {
    const fake = fakeRailway(state, options);
    const result = run('verify', copy(IDS), fake);
    assert.ok(fake.calls.every(isReadOnly), 'verify only reads');
    return result;
  };

  test('passes on the applied project', () => {
    const result = liveFindings(appliedState(copy(IDS)));
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /verify: pass \(10 services\)/);
  });

  test('catches a domain on fixora-worker and a TCP proxy on postgres', () => {
    const result = liveFindings(appliedState(copy(IDS)), {
      domains: { 'fixora-worker': [{ domain: 'fixora-worker-dev.up.railway.app' }] },
      proxies: { postgres: { tcpProxies: [{ port: 5432 }] } },
    });
    assert.equal(result.code, 1);
    assert.match(result.output, /RAILWAY_INGRESS fixora-worker: has a public domain/);
    assert.match(result.output, /RAILWAY_INGRESS postgres: has a TCP proxy/);
    assert.equal(result.output.includes('up.railway.app'), false);
  });

  test('catches a generated domain in the environment configuration', () => {
    const state = appliedState(copy(IDS));
    const id = state.services.find((service) => service.name === 'fixora-api').id;
    state.config.services[id].networking = { serviceDomains: { 'api.up.railway.app': {} } };
    assert.match(liveFindings(state).output, /RAILWAY_INGRESS fixora-api/);
  });

  test('catches drift, an extra service and the limit, naming keys only', () => {
    const state = appliedState(copy(IDS));
    const id = state.services.find((service) => service.name === 'fixora-worker').id;
    state.config.services[id].variables.OUTBOX_DISPATCH_BATCH_SIZE = { value: '51' };
    state.config.services[id].variables.EXTRA_FLAG = { value: 'on' };
    state.config.services[id].deploy.multiRegionConfig['us-west2'] = { numReplicas: 1 };
    state.services.push({ id: 'svc-x', name: 'scratch' });
    state.hardLimit = 500;
    const result = liveFindings(state);
    assert.equal(result.code, 1);
    for (const expected of [
      'RAILWAY_DRIFT fixora-worker: variable OUTBOX_DISPATCH_BATCH_SIZE differs',
      'RAILWAY_DRIFT fixora-worker: variable EXTRA_FLAG is not in the manifest',
      'RAILWAY_VARIABLE_UNKNOWN fixora-worker: EXTRA_FLAG',
      'RAILWAY_REGION fixora-worker',
      'RAILWAY_SERVICE_SET scratch',
      'RAILWAY_USAGE_LIMIT workspace',
    ]) {
      assert.ok(result.output.includes(expected), expected);
    }
    assert.equal(/\b51\b/.test(result.output), false, 'no value printed');
  });

  test('a missing resource is a finding', () => {
    const state = appliedState(copy(IDS));
    state.services = state.services.filter((service) => service.name !== 'redis');
    assert.match(liveFindings(state).output, /RAILWAY_SERVICE_SET redis: is missing/);
  });

  test('counts list output in the shapes the CLI may use', () => {
    assert.equal(listCount([]), 0);
    assert.equal(listCount([{}, {}]), 2);
    assert.equal(listCount({ serviceDomains: [{}], customDomains: [{}] }), 2);
    assert.equal(listCount({}), 0);
  });
});

// ---------------------------------------------------------------------------------------------
// No value leaves the process
// ---------------------------------------------------------------------------------------------

describe('a URL with a password', () => {
  const leakyState = () => {
    const state = appliedState(copy(IDS));
    const id = state.services.find((service) => service.name === 'fixora-api').id;
    state.config.services[id].variables.DATABASE_URL = { value: CREDENTIAL_URL };
    return state;
  };
  const leakyDomains = { 'fixora-worker': [{ domain: CREDENTIAL_URL }] };

  for (const mode of ['plan', 'apply', 'verify']) {
    test(`never appears in ${mode} output`, () => {
      const result = run(mode, copy(IDS), fakeRailway(leakyState(), { domains: leakyDomains }));
      assert.equal(result.output.includes(PASSWORD), false);
      for (const line of result.lines) assert.deepEqual(contentFindings(line), [], line);
    });
  }

  test('verify names the key that holds it', () => {
    const result = run('verify', copy(IDS), fakeRailway(leakyState()));
    assert.match(result.output, /RAILWAY_VARIABLE_SECRET fixora-api: DATABASE_URL/);
  });

  test('a failing call prints its command words, never its output', () => {
    const fake = fakeRailway(leakyState(), {
      fail: (args) => args[0] === 'environment' && args[1] === 'config',
    });
    const result = run('verify', copy(IDS), fake);
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL environment config exited 1/);
    assert.equal(result.output.includes(PASSWORD), false);
  });
});

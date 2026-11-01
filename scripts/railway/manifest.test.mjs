/**
 * FIX-DEP-001, decision D13 (AC-03, AC-05): every rule of `rules.mjs` caught by a deliberate
 * violation on a copy of `deploy/railway/development.json`; the same rules on a live-state fixture
 * (a domain on `fixora-worker`, a TCP proxy on `postgres`); the link guard refusing a null or
 * mismatched ID before anything runs; the plan and apply order of `apply.mjs`; the budget and the
 * resource ceilings (D15), and no `railway usage` call in any mode; every edit as one stdin patch
 * per service that must be committed, the region included (never `--service-config`, never
 * `railway scale`); and no variable value or credential in any output. FIX-DEP-004 (D8, D12): the
 * custom domains bound in `deploy/cloudflare/development.json`, by hostname and kind, created
 * with `--port` set to the declared target port (equal to the service's literal `PORT`, amended at
 * provisioning) and updated when a live target port differs (`null` included), only while the
 * edge configuration passes its own rules, and the CORS origins of the bound web roles. Every CLI call goes to an in-memory fake of Railway: the tests never call
 * the real CLI. Credential-shaped fixtures are assembled at runtime (`secret-samples.mjs`).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { parseYamlSubset } from '../manifest-yaml.mjs';
import { contentFindings, templateKeys } from '../secret-patterns.mjs';
import { SAMPLES } from '../test-support/secret-samples.mjs';
import { APPROVED_DEPLOYABLES } from '../validate-workspace.mjs';
import {
  displayEdit,
  domainEntries,
  linkRecord,
  linkedIds,
  listCount,
  main,
  mergeDomains,
  STORED_DEFAULTS,
  storedTypeMatches,
  templateOrphans,
} from './apply.mjs';
import {
  DEPLOYMENT_YAML_PATH,
  LIMIT_SETTINGS,
  MANIFEST_PATH,
  PLATFORM_KEYS,
  PORT_KEY,
  PRE_DEPLOY_COMMAND,
  RAILWAY_CODES,
  SECTION_SOURCES,
  SHARED_WATCH_PATTERNS,
  checkManifest,
  composedSections,
  isCanonicalPath,
  loadContext,
  parseSectionFields,
  reference,
  sameOrigins,
  templateOfImage,
} from './rules.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifestText = readFileSync(join(repoRoot, MANIFEST_PATH), 'utf8');
const edgeText = readFileSync(join(repoRoot, 'deploy/cloudflare/development.json'), 'utf8');
const context = loadContext(repoRoot);

/** The hostnames `deploy/cloudflare/development.json` binds, by role (FIX-DEP-004 D8). */
const BOUND = Object.freeze(
  Object.fromEntries(
    Object.entries(JSON.parse(edgeText).hosts).filter(([, host]) => typeof host === 'string'),
  ),
);
/**
 * The target port the fake Railway gives a custom domain created without `--port`: `null`, as the
 * real one did on Fixora Development (2026-11-01).
 */
const DOMAIN_PORT = null;
/** Railway's ownership token in a create answer; it must never be printed. */
const VERIFY_TOKEN = 'railway-verify-token-never-printed';
const yaml = parseYamlSubset(readFileSync(join(repoRoot, DEPLOYMENT_YAML_PATH), 'utf8'));

const IDS = Object.freeze({ workspace: 'ws-test', project: 'prj-test', environment: 'env-test' });
const CREDENTIAL_URL = SAMPLES['connection URL with user name and password'];
const PASSWORD = 'not-a-real-password';

/** The images Railway's templates deploy, as `environment config --json` records them. */
const TEMPLATE_IMAGE = Object.freeze({
  postgres: 'ghcr.io/railwayapp-templates/postgres-ssl:16',
  redis: 'redis:8.2.1',
});

// Each fake Railway CLI keeps its link records in its own config file here, never in ~/.railway.
const configDir = mkdtempSync(join(tmpdir(), 'fixora-railway-test-'));
after(() => rmSync(configDir, { recursive: true, force: true }));
let configFiles = 0;
let createdIds = 0;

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
    const entry = {
      deploy: {
        multiRegionConfig: { [service.region]: { numReplicas: 1 } },
        limitOverride: { containers: { ...service.limits } },
      },
    };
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
      entry.source = { image: TEMPLATE_IMAGE[service.template] };
      entry.variables = { DATABASE_URL: { value: CREDENTIAL_URL } };
    }
    config.services[services[index].id] = entry;
  });
  // The custom domains FIX-DEP-004 binds, as `domain list --json` reports them.
  const domains = {};
  for (const service of manifest.services) {
    for (const { hostname, targetPort } of service.customDomains ?? []) {
      (domains[service.name] ??= []).push({ domain: hostname, type: 'custom', targetPort });
    }
  }
  return { services, config, domains };
}

const emptyState = () => ({ services: [], config: { services: {} }, domains: {} });

const READ_ONLY = [
  'link',
  'status',
  'service list',
  'environment config',
  'domain list',
  'tcp-proxy list',
  'deployment list',
];

/**
 * A fake Railway CLI. `link` writes the CLI's link record (`projects[<dir>]` of its config file) for
 * `recordDir` (the repository root unless a test says otherwise) with `recorded` IDs; `status`
 * answers in the CLI 5.71.0 shape (`id`, `workspaceId`, `environments.edges`, no linked
 * environment). A new service starts in the workspace's default region (`sfo`). `environment edit`
 * behaves as CLI 5.71.0 without a terminal: it applies the stdin patch, keyed by service ID (a
 * `null` removes a key), answers `committed: true`, and with no input answers "No changes to apply";
 * `--service-config` and `scale` throw, as the script must never use them. `dropDefaults` leaves
 * `false` settings out of the stored configuration, as Railway may; `fail` fails a matching call.
 * `domain <host>` records `--port` as the target port (`domainPort` without it); `domain update`
 * sets it on an existing domain of that service; `ignorePort` makes both leave `domainPort`, as a
 * Railway that dropped the port would.
 * `inputs[i]` is the stdin given with `calls[i]`.
 */
function fakeRailway(state, options = {}) {
  const {
    linked = IDS,
    environments = [linked.environment],
    recordDir = repoRoot,
    recorded = linked,
    apiStatus = 'SUCCESS',
    domains = {},
    domainPort = DOMAIN_PORT,
    proxies = {},
    storeRawStrings = false,
    dropDefaults = false,
    ignorePort = false,
    fail = () => false,
  } = options;
  configFiles += 1;
  const configPath = join(configDir, `config-${String(configFiles)}.json`);
  // An ancestor's link to another project, which the CLI would inherit but the guard ignores.
  writeFileSync(
    configPath,
    JSON.stringify({
      projects: {
        [dirname(repoRoot)]: { project: 'prj-other-client', environment: 'env-other-client' },
      },
    }),
  );
  const calls = [];
  const inputs = [];
  const ok = (value) => ({ status: 0, stdout: JSON.stringify(value) });
  const flag = (args, name) => args[args.indexOf(name) + 1];
  const idOf = (name) => state.services.find((service) => service.name === name)?.id;
  const merge = (target, patch, prefix) => {
    for (const [key, value] of Object.entries(patch)) {
      const path = prefix === '' ? key : `${prefix}.${key}`;
      if (value === null) {
        Reflect.deleteProperty(target, key);
      } else if (typeof value === 'object' && !Array.isArray(value)) {
        merge((target[key] ??= {}), value, path);
      } else if (dropDefaults && (value === false || STORED_DEFAULTS[path] === value)) {
        // Railway may store the default by leaving the setting out (the restart policy does).
        Reflect.deleteProperty(target, key);
      } else {
        const raw = storeRawStrings && !path.startsWith('variables.') && typeof value !== 'string';
        target[key] = raw ? JSON.stringify(value) : value;
      }
    }
  };
  const runner = (args, { input } = {}) => {
    calls.push(args);
    inputs.push(input);
    if (args.includes('--service-config')) throw new Error('--service-config was passed');
    if (args[0] === 'scale') throw new Error('railway scale was called');
    if (fail(args)) return { status: 1, stdout: `leaked ${CREDENTIAL_URL}` };
    const words = args.filter((arg) => !arg.startsWith('-')).join(' ');
    if (args[0] === 'link') {
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      config.projects[recordDir] = {
        environment: recorded.environment,
        environmentName: 'development',
        name: 'Fixora Development',
        project: recorded.project,
        projectPath: recordDir,
        service: null,
      };
      writeFileSync(configPath, JSON.stringify(config));
      return ok({});
    }
    if (args[0] === 'status') {
      return ok({
        buckets: { edges: [] },
        deletedAt: null,
        environments: {
          edges: environments.map((id) => ({ node: { id, name: 'development' } })),
        },
        id: linked.project,
        name: 'Fixora Development',
        services: { edges: state.services.map((service) => ({ node: service })) },
        workspace: { name: 'Fixora' },
        workspaceId: linked.workspace,
      });
    }
    if (words.startsWith('service list')) return ok(state.services);
    if (words.startsWith('environment config')) return ok(state.config);
    if (words.startsWith('domain list')) {
      const name = flag(args, '--service');
      return ok({ domains: [...(state.domains?.[name] ?? []), ...(domains[name] ?? [])] });
    }
    const portOf = () =>
      args.includes('--port') && !ignorePort ? Number(flag(args, '--port')) : domainPort;
    if (args[0] === 'domain' && args[1] === 'update') {
      const entry = (state.domains?.[flag(args, '--service')] ?? []).find(
        (domain) => domain.domain === args[2],
      );
      if (entry === undefined) return { status: 1, stdout: '' };
      entry.targetPort = portOf();
      return ok({ id: `dom-${args[2]}`, domain: args[2], targetPort: entry.targetPort });
    }
    if (args[0] === 'domain' && !['list', 'status', 'delete'].includes(args[1])) {
      // CLI 5.71.0 prints the raw customDomainCreate answer, verification token included.
      const name = flag(args, '--service');
      const port = portOf();
      (state.domains ??= {})[name] ??= [];
      state.domains[name].push({ domain: args[1], type: 'custom', targetPort: port });
      return ok({
        customDomainCreate: {
          id: `dom-${args[1]}`,
          domain: args[1],
          targetPort: port,
          status: { verificationToken: VERIFY_TOKEN, verificationDnsHost: `_railway.${args[1]}` },
        },
      });
    }
    if (words.startsWith('tcp-proxy list')) return ok(proxies[flag(args, '--service')] ?? []);
    if (args[0] === 'add') {
      // Unique across fakes sharing one state, as Railway's service IDs are.
      createdIds += 1;
      const id = `svc-new-${String(createdIds)}`;
      const database = args.includes('--database') ? flag(args, '--database') : undefined;
      // A template is created under its display name, as Railway names it.
      const name = database
        ? database[0].toUpperCase() + database.slice(1)
        : flag(args, '--service');
      state.services.push({ id, name });
      // Created in the workspace's default region, whose key Railway records as `sfo`.
      const deploy = { multiRegionConfig: { sfo: { numReplicas: 1 } } };
      state.config.services[id] = database
        ? {
            source: { image: TEMPLATE_IMAGE[database] },
            deploy,
            variables: { DATABASE_URL: { value: CREDENTIAL_URL } },
          }
        : { deploy };
      return ok({ id, name });
    }
    if (args[0] === 'api') {
      const raw = Object.fromEntries(
        args.filter((_, index) => args[index - 1] === '--raw-var').map((pair) => pair.split('=')),
      );
      state.services.find((service) => service.id === raw.id).name = raw.name;
      return ok({ data: { serviceUpdate: { id: raw.id } } });
    }
    if (words.startsWith('environment edit')) {
      if ((input ?? '').trim() === '') {
        return ok({ committed: false, message: 'No changes to apply', staged: false });
      }
      const patch = JSON.parse(input);
      for (const [id, servicePatch] of Object.entries(patch.services)) {
        if (!state.services.some((service) => service.id === id)) {
          throw new Error(`environment edit: the patch is keyed by ${id}, not a service ID`);
        }
        merge((state.config.services[id] ??= {}), servicePatch, '');
      }
      return ok({
        committed: true,
        environmentId: flag(args, '--environment'),
        environmentName: 'development',
        message: flag(args, '--message'),
        staged: true,
      });
    }
    if (words.startsWith('service source connect')) {
      const entry = (state.config.services[idOf(flag(args, '--service'))] ??= {});
      setPath(entry, 'source.repo', flag(args, '--repo'));
      setPath(entry, 'source.branch', flag(args, '--branch'));
      return ok({});
    }
    if (words.startsWith('deployment list')) {
      // newest first; an array status lists several deployments
      const statuses = Array.isArray(apiStatus) ? apiStatus : [apiStatus];
      return ok(statuses.map((status, index) => ({ id: `dep-${String(index + 1)}`, status })));
    }
    return { status: 1, stdout: '' };
  };
  return { runner, calls, inputs, state, configPath };
}

const isEdit = (args) => args[0] === 'environment' && args[1] === 'edit';

/** The service names an edit's stdin patch is keyed by (its keys are service IDs). */
const patchedNames = (fake, index) =>
  Object.keys(JSON.parse(fake.inputs[index]).services).map(
    (id) => fake.state.services.find((service) => service.id === id)?.name ?? id,
  );

/** Runs `apply.mjs <mode>` on an in-memory manifest against the fake; collects every output line. */
function run(mode, manifest, fake, edge = {}) {
  const lines = [];
  const code = main([mode], {
    runner: fake.runner,
    out: (line) => lines.push(line),
    root: repoRoot,
    manifest,
    railwayConfig: fake.configPath,
    edge,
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

  test('carries no secret-shaped string and no NODE_ENV or SERVICE_VERSION variable', () => {
    for (const line of manifestText.split('\n')) assert.deepEqual(contentFindings(line), []);
    for (const service of copy().services) {
      for (const key of ['NODE_ENV', 'SERVICE_VERSION']) {
        assert.equal(Object.hasOwn(service.variables ?? {}, key), false, `${service.name} ${key}`);
      }
      const start = service.deploy?.startCommand;
      if (start)
        assert.ok(start.startsWith('SERVICE_VERSION=$RAILWAY_GIT_COMMIT_SHA '), service.name);
    }
  });

  test('every variable is named by its environment template, or is a declared PORT', () => {
    // A second source for the keys: the committed `.env.example` beside each deployable. PORT is
    // the worker's health port (D9) or, on a service with a custom domain, its declared port
    // (FIX-DEP-004 D8); nowhere else.
    for (const app of APPROVED_DEPLOYABLES) {
      const service = byName(copy(), app.service);
      const template = new Set(
        templateKeys(readFileSync(join(repoRoot, 'apps', app.dir, '.env.example'), 'utf8')),
      );
      const extra = [
        ...(PLATFORM_KEYS[app.kind === 'web' ? 'web' : app.service] ?? []),
        ...((service.customDomains ?? []).length > 0 ? [PORT_KEY] : []),
      ];
      for (const key of Object.keys(service.variables)) {
        if (key === PORT_KEY) {
          assert.ok(extra.includes(key), `${app.service}: PORT without a custom domain`);
        } else {
          assert.ok(template.has(key) || extra.includes(key), `${app.service}: ${key}`);
        }
      }
    }
  });

  test('each service with a custom domain declares PORT 8080, and each domain targets it', () => {
    for (const service of copy().services) {
      const domains = service.customDomains ?? [];
      if (domains.length === 0) {
        if (service.name !== 'fixora-worker') {
          assert.equal(service.variables?.PORT, undefined, service.name);
        }
        continue;
      }
      assert.equal(service.variables.PORT, '8080', service.name);
      for (const domain of domains) assert.equal(domain.targetPort, 8080, domain.hostname);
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
      'a custom domain on fixora-worker',
      (m) =>
        (byName(m, 'fixora-worker').customDomains = [
          { hostname: 'fixora-worker.nawazcoded.me', targetPort: 8080 },
        ]),
      'RAILWAY_INGRESS fixora-worker',
    ],
    [
      'a Railway-generated domain on a public service',
      (m) => (byName(m, 'fixora-api').serviceDomains = ['fixora-api-dev.up.railway.app']),
      'RAILWAY_INGRESS fixora-api',
    ],
    [
      'a custom domain that is not the bound one',
      (m) =>
        (byName(m, 'homeowner-web').customDomains = [
          { hostname: 'www.nawazcoded.me', targetPort: 8080 },
        ]),
      'RAILWAY_INGRESS homeowner-web',
    ],
    [
      'a custom domain on an unbound public role',
      (m) =>
        (byName(m, 'operations-web').customDomains = [
          { hostname: 'fixora-operations.nawazcoded.me', targetPort: 8080 },
        ]),
      'RAILWAY_INGRESS operations-web',
    ],
    [
      'a bound role without its custom domain',
      (m) => delete byName(m, 'fixora-api').customDomains,
      'RAILWAY_INGRESS fixora-api',
    ],
    [
      'a custom domain as a bare hostname, without its target port',
      (m) => (byName(m, 'contractor-web').customDomains = ['fixora-contractor.nawazcoded.me']),
      'RAILWAY_INGRESS contractor-web',
    ],
    [
      'a service with a custom domain and no PORT',
      (m) => delete byName(m, 'homeowner-web').variables.PORT,
      'RAILWAY_PORT homeowner-web',
    ],
    [
      'PORT 0 with a custom domain',
      (m) => (byName(m, 'fixora-api').variables.PORT = '0'),
      'RAILWAY_PORT fixora-api',
    ],
    [
      'PORT as a reference with a custom domain',
      (m) => (byName(m, 'fixora-api').variables.PORT = reference('PORT')),
      'RAILWAY_PORT fixora-api',
    ],
    [
      'PORT other than the target port',
      (m) => (byName(m, 'technician-web').variables.PORT = '3000'),
      'RAILWAY_PORT technician-web',
    ],
    [
      'a custom domain without a target port',
      (m) => delete byName(m, 'contractor-web').customDomains[0].targetPort,
      'RAILWAY_PORT contractor-web',
    ],
    [
      'a null target port',
      (m) => (byName(m, 'fixora-api').customDomains[0].targetPort = null),
      'RAILWAY_PORT fixora-api',
    ],
    [
      'PORT on a web client without a custom domain',
      (m) => (byName(m, 'management-web').variables.PORT = '8080'),
      'RAILWAY_PORT management-web',
    ],
    [
      'PORT on the API once its custom domain is gone',
      (m) => delete byName(m, 'fixora-api').customDomains,
      'RAILWAY_PORT fixora-api',
    ],
    [
      'CORS origins missing a bound web role',
      (m) =>
        (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS =
          'https://nawazcoded.me,https://fixora-technician.nawazcoded.me'),
      'RAILWAY_CORS fixora-api',
    ],
    [
      'CORS origins of none while web roles are bound',
      (m) => (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS = 'none'),
      'RAILWAY_CORS fixora-api',
    ],
    [
      'a CORS origin over http',
      (m) =>
        (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS =
          'http://nawazcoded.me,https://fixora-technician.nawazcoded.me,https://fixora-contractor.nawazcoded.me'),
      'RAILWAY_CORS fixora-api',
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
      'SERVICE_VERSION as a variable',
      (m) => (byName(m, 'fixora-api').variables.SERVICE_VERSION = 'v1'),
      'RAILWAY_NODE_ENV fixora-api',
    ],
    [
      'SERVICE_VERSION as the commit reference, which Railway resolves to empty text',
      (m) =>
        (byName(m, 'fixora-worker').variables.SERVICE_VERSION =
          reference('RAILWAY_GIT_COMMIT_SHA')),
      'RAILWAY_NODE_ENV fixora-worker',
    ],
    [
      'a start command without the commit as SERVICE_VERSION',
      (m) =>
        (byName(m, 'fixora-api').deploy.startCommand =
          'NODE_ENV=production pnpm --filter @fixora/api start'),
      'RAILWAY_NODE_ENV fixora-api',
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
      'the API health prefix, which is no route',
      (m) => (byName(m, 'fixora-api').deploy.healthcheckPath = '/health'),
      'RAILWAY_HEALTH fixora-api',
    ],
    [
      'the root path on the API',
      (m) => (byName(m, 'fixora-api').deploy.healthcheckPath = '/'),
      'RAILWAY_HEALTH fixora-api',
    ],
    [
      'the API version prefix',
      (m) => (byName(m, 'fixora-api').deploy.healthcheckPath = '/api/v1'),
      'RAILWAY_HEALTH fixora-api',
    ],
    [
      'a doubled slash on the worker',
      (m) => (byName(m, 'fixora-worker').deploy.healthcheckPath = '//health/ready'),
      'RAILWAY_HEALTH fixora-worker',
    ],
    [
      'a trailing slash on a web client',
      (m) => (byName(m, 'technician-web').deploy.healthcheckPath = '/health/'),
      'RAILWAY_HEALTH technician-web',
    ],
    [
      'a dot segment on a web client',
      (m) => (byName(m, 'technician-web').deploy.healthcheckPath = '/x/../health'),
      'RAILWAY_HEALTH technician-web',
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
      'an SSE heartbeat not shorter than the stream lifetime',
      (m) =>
        Object.assign(byName(m, 'fixora-api').variables, {
          API_SSE_HEARTBEAT_MS: '60000',
          API_SSE_MAX_LIFETIME_MS: '10000',
          API_SSE_MAX_STREAMS: '5',
        }),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'a database without its template',
      (m) => delete byName(m, 'postgres').template,
      'RAILWAY_SOURCE_PATH postgres',
    ],
    [
      'a database with a start command',
      (m) => (byName(m, 'redis').deploy = { startCommand: 'node evil.js' }),
      'RAILWAY_SOURCE_PATH redis',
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
    ['no budget', (m) => delete m.budget, 'RAILWAY_BUDGET budget'],
    [
      'a budget enforced as a hard stop',
      (m) => (m.budget.enforcement = 'hard'),
      'RAILWAY_BUDGET budget',
    ],
    ['a zero budget', (m) => (m.budget.monthlyDollars = 0), 'RAILWAY_BUDGET budget'],
    ['a negative budget', (m) => (m.budget.monthlyDollars = -50), 'RAILWAY_BUDGET budget'],
    ['a budget that is a string', (m) => (m.budget.monthlyDollars = '50'), 'RAILWAY_BUDGET budget'],
    [
      'a budget in fractions of a cent',
      (m) => (m.budget.monthlyDollars = 50.555),
      'RAILWAY_BUDGET budget',
    ],
    [
      'a workspace usage limit',
      (m) => (m.usageLimit = { target: 'workspace', hardDollars: 50 }),
      'RAILWAY_BUDGET budget',
    ],
    ['no ceilings', (m) => delete byName(m, 'fixora-api').limits, 'RAILWAY_LIMITS fixora-api'],
    ['no ceilings on a database', (m) => delete byName(m, 'redis').limits, 'RAILWAY_LIMITS redis'],
    [
      'a zero vCPU ceiling',
      (m) => (byName(m, 'postgres').limits.cpu = 0),
      'RAILWAY_LIMITS postgres',
    ],
    [
      'a vCPU ceiling above 2',
      (m) => (byName(m, 'fixora-worker').limits.cpu = 3),
      'RAILWAY_LIMITS fixora-worker',
    ],
    [
      'a memory ceiling that is not whole bytes',
      (m) => (byName(m, 'homeowner-web').limits.memoryBytes = 536870912.5),
      'RAILWAY_LIMITS homeowner-web',
    ],
    [
      'a memory ceiling below 256 MiB',
      (m) => (byName(m, 'fixora-ai-worker').limits.memoryBytes = 268435455),
      'RAILWAY_LIMITS fixora-ai-worker',
    ],
    [
      'a memory ceiling above 2 GiB',
      (m) => (byName(m, 'fixora-api').limits.memoryBytes = 2147483649),
      'RAILWAY_LIMITS fixora-api',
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

  test('a sound SSE trio passes', () => {
    const manifest = copy();
    Object.assign(byName(manifest, 'fixora-api').variables, {
      API_SSE_HEARTBEAT_MS: '15000',
      API_SSE_MAX_LIFETIME_MS: '300000',
      API_SSE_MAX_STREAMS: '5',
    });
    assert.deepEqual(findingsOf(manifest), []);
  });

  test('every code service watches .npmrc, a build input', () => {
    assert.ok(SHARED_WATCH_PATTERNS.includes('/.npmrc'));
    for (const service of copy().services.filter((entry) => entry.template === undefined)) {
      assert.ok(service.build.watchPatterns.includes('/.npmrc'), service.name);
    }
  });

  test('a health path is canonical: normalised, without a trailing slash', () => {
    for (const path of ['/', '/health', '/health/ready']) assert.ok(isCanonicalPath(path), path);
    for (const path of ['', 'health', '/health/', '//health', '/x/../health', '/./health', 42]) {
      assert.equal(isCanonicalPath(path), false, String(path));
    }
  });

  test("a database's template is read from its image", () => {
    assert.equal(templateOfImage(TEMPLATE_IMAGE.postgres), 'postgres');
    assert.equal(templateOfImage('postgres:16@sha256:abc123'), 'postgres');
    assert.equal(templateOfImage(TEMPLATE_IMAGE.redis), 'redis');
    assert.equal(templateOfImage('bitnami/redis:7.2.5'), 'redis');
    for (const image of ['someone/postgres-evil:1', 'node:24', undefined, null]) {
      assert.equal(templateOfImage(image), undefined, String(image));
    }
  });

  test('a usage limit alone is the finding, with the reason a shared workspace cannot carry one', () => {
    const manifest = copy();
    manifest.usageLimit = { target: 'workspace', hardDollars: 50 };
    const findings = checkManifest(manifest, { ...context });
    assert.deepEqual(
      findings.map((item) => item.code),
      ['RAILWAY_BUDGET'],
    );
    assert.match(findings[0].message, /would stop every project in it/);
  });

  test('the ceilings: 1 vCPU and 1 GiB, 0.5 vCPU and 512 MiB on the AI worker and Redis', () => {
    for (const service of copy().services) {
      const small = ['fixora-ai-worker', 'redis'].includes(service.name);
      assert.deepEqual(
        service.limits,
        small ? { cpu: 0.5, memoryBytes: 536870912 } : { cpu: 1, memoryBytes: 1073741824 },
        service.name,
      );
    }
  });

  test('the budget is $50 a month, monitored; the workspace is the shared one, no limit', () => {
    const manifest = copy();
    assert.deepEqual(manifest.budget, { monthlyDollars: 50, enforcement: 'monitored' });
    assert.equal(Object.hasOwn(manifest, 'usageLimit'), false);
    assert.equal(manifest.workspace.id, 'eece5d7a-956f-48b0-8eb0-fab7422b1cba');
  });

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
      const manifest = copy();
      manifest.project.id = null;
      manifest.environment.id = null;
      const fake = fakeRailway(emptyState());
      const result = run(mode, manifest, fake);
      assert.equal(result.code, 2);
      assert.deepEqual(fake.calls, []);
      assert.match(
        result.output,
        /REFUSED the manifest's project, environment ID\(s\) are not set/,
      );
    });
  }

  test('one null ID is enough to refuse, the workspace included', () => {
    for (const field of ['workspace', 'project', 'environment']) {
      const manifest = copy(IDS);
      manifest[field].id = null;
      const fake = fakeRailway(emptyState());
      assert.equal(run('verify', manifest, fake).code, 2, field);
      assert.deepEqual(fake.calls, [], field);
    }
  });

  const guardCases = [
    [
      'a linked workspace that differs',
      { linked: { ...IDS, workspace: 'other' } },
      /linked workspace ID/,
    ],
    [
      'a linked project that differs',
      { linked: { ...IDS, project: 'other' } },
      /linked project ID/,
    ],
    [
      'an environment the linked project does not have',
      { environments: ['env-other'] },
      /environment ID is not an environment of the linked project/,
    ],
    [
      'a link record with another environment',
      { recorded: { ...IDS, environment: 'env-other' } },
      /link record differs in its environment ID/,
    ],
    [
      'a link record with another project',
      { recorded: { ...IDS, project: 'prj-other' } },
      /link record differs in its project ID/,
    ],
    [
      "only an ancestor's link record (the CLI would inherit it)",
      { recordDir: join(dirname(repoRoot), 'elsewhere') },
      /no link for the repository root itself/,
    ],
  ];
  for (const [label, options, message] of guardCases) {
    test(`refuses ${label}, after link and status only`, () => {
      const fake = fakeRailway(appliedState(copy(IDS)), options);
      const result = run('apply', copy(IDS), fake);
      assert.equal(result.code, 2, result.output);
      assert.deepEqual(
        fake.calls.map((args) => args[0]),
        ['link', 'status'],
      );
      assert.match(result.output, message);
      assert.equal(/prj-|env-|ws-/.test(result.output), false, 'no ID printed');
    });
  }

  test('refuses an unreadable CLI config', () => {
    const fake = fakeRailway(appliedState(copy(IDS)));
    writeFileSync(fake.configPath, 'not json');
    const original = fake.runner;
    // `link` would rewrite the file; keep it unreadable.
    const result = run('verify', copy(IDS), {
      ...fake,
      runner: (args) => (args[0] === 'link' ? { status: 0, stdout: '{}' } : original(args)),
    });
    assert.equal(result.code, 2);
    assert.match(result.output, /link record .* is unreadable/);
  });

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

  test('reads the IDs from the CLI 5.71.0 status shape, which names no linked environment', () => {
    assert.deepEqual(
      linkedIds({
        id: 'p',
        name: 'n',
        workspace: { name: 'w' },
        workspaceId: 'w',
        environments: { edges: [{ node: { id: 'e1' } }, { node: { id: 'e2' } }] },
        services: { edges: [] },
      }),
      { workspace: 'w', project: 'p', environments: ['e1', 'e2'] },
    );
    assert.deepEqual(linkedIds({ id: 'p', environment: { id: 'e' } }), {
      workspace: undefined,
      project: 'p',
      environments: [],
    });
  });

  test("reads the link record of exactly the directory, never an ancestor's", () => {
    const config = {
      projects: {
        '/home/a': { project: 'p0', environment: 'e0', name: 'other client' },
        '/home/a/repo': { project: 'p1', environment: 'e1', service: null },
      },
    };
    assert.deepEqual(linkRecord(config, '/home/a/repo'), { project: 'p1', environment: 'e1' });
    assert.equal(linkRecord(config, '/home/a/repo/sub'), undefined);
    assert.equal(linkRecord({}, '/home/a'), undefined);
  });

  test('passes on the real status shape once the repository root is linked', () => {
    const result = run('verify', copy(IDS), fakeRailway(appliedState(copy(IDS))));
    assert.equal(result.code, 0, result.output);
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
    assert.equal(result.output.includes('--service-config'), false);
    assert.ok(
      result.output.includes(
        `railway environment edit --project ${IDS.project} --environment ${IDS.environment} --message "FIX-DEP-001 apply fixora-api" --json < patch fixora-api: `,
      ),
    );
    assert.match(
      result.output,
      /< patch fixora-api: .*deploy\.limitOverride\.containers\.cpu 1, deploy\.limitOverride\.containers\.memoryBytes 1073741824, deploy\.multiRegionConfig \{"us-east4-eqdc4a":\{"numReplicas":1\}\}, variables\./,
    );
    for (const name of ['postgres', 'redis']) {
      const line = result.lines.find((entry) => entry.includes(`< patch ${name}: `));
      assert.ok(line, `${name}: its ceilings and region are planned`);
      assert.deepEqual(
        [...line.matchAll(/(?:: |, )([\w.]+) /g)].map((match) => match[1]),
        [LIMIT_SETTINGS.cpu, LIMIT_SETTINGS.memoryBytes, 'deploy.multiRegionConfig'],
        `${name}: only its ceilings and region`,
      );
    }
    assert.match(result.output, /< patch redis: deploy\.limitOverride\.containers\.cpu 0\.5, /);
    // the ceilings go in with the settings, never again with the sources
    const sourceLines = result.lines.filter((line) => / source\.checkSuites /.test(line));
    assert.ok(sourceLines.length > 0);
    for (const line of sourceLines) assert.equal(line.includes('limitOverride'), false, line);
    assert.equal(result.output.includes('railway scale'), false);
    assert.ok(result.output.includes('railway add --database postgres --json'));
    assert.ok(result.output.includes('railway add --service fixora-api --json'));
    assert.match(
      result.output,
      /--service fixora-worker .*# after fixora-api's first healthy deployment/,
    );
    // FIX-DEP-004 D8: exactly the bound custom domains, each with its declared target port (amended
    // at provisioning); never a generated domain.
    const domainLines = result.lines.filter((line) => / railway domain /.test(line));
    assert.deepEqual(
      domainLines.map((line) => line.replace(/^railway-apply PLAN /, '')),
      Object.entries(BOUND).map(
        ([name, host]) =>
          `railway domain ${host} --port 8080 --service ${name} --project ${IDS.project} --environment ${IDS.environment} --json`,
      ),
    );
    assert.doesNotMatch(result.output, /railway tcp-proxy (?!list)/);
    // --port only on the bound custom domains, never on anything else
    assert.equal(
      result.lines.filter((line) => line.includes('--port')).length,
      Object.keys(BOUND).length,
    );
  });

  test('refuses a database entry without its template cleanly, before reading the project', () => {
    const manifest = copy(IDS);
    delete byName(manifest, 'postgres').template;
    const fake = fakeRailway(appliedState(copy(IDS)));
    const result = run('plan', manifest, fake);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /RAILWAY_SOURCE_PATH postgres: type is not the postgres template/);
    assert.deepEqual(
      fake.calls.map((args) => args[0]),
      ['link', 'status'],
    );
  });

  test('shows the adoption of an unrenamed template service instead of a second add', () => {
    const manifest = copy(IDS);
    const state = appliedState(manifest);
    state.services.find((service) => service.name === 'postgres').name = 'Postgres';
    const result = run('plan', manifest, fakeRailway(state));
    assert.equal(result.code, 0, result.output);
    assert.equal(result.output.includes('add --database'), false);
    assert.match(result.output, /railway api .*serviceUpdate/);
  });

  test('on the applied project has nothing to do', () => {
    const manifest = copy(IDS);
    const result = run('plan', manifest, fakeRailway(appliedState(manifest)));
    assert.equal(result.code, 0);
    assert.match(result.output, /plan: 0 call\(s\)/);
  });

  test('redacts every variable value it shows', () => {
    const shown = displayEdit({
      name: 'fixora-api',
      pending: [
        ['build.buildCommand', 'pnpm build'],
        ['variables.X.value', 'v1'],
      ],
      args: ['environment', 'edit', '--json'],
    });
    assert.equal(
      shown,
      'railway environment edit --json < patch fixora-api: build.buildCommand "pnpm build", variables.X.value <redacted>',
    );
  });

  test('shows the region patch and redacts every variable value on a live project in sfo', () => {
    const manifest = copy(IDS);
    const state = appliedState(manifest);
    for (const entry of Object.values(state.config.services)) {
      entry.deploy.multiRegionConfig = { sfo: { numReplicas: 1 } };
      // Every variable pending, so every value would show if one were not redacted.
      for (const variable of Object.values(entry.variables ?? {})) variable.value = 'stale';
    }
    const result = run('plan', manifest, fakeRailway(state));
    assert.equal(result.code, 0, result.output);
    const edits = result.lines.filter((line) => line.includes(' < patch '));
    assert.equal(edits.length, 10, 'one edit per service');
    for (const line of edits) {
      assert.ok(
        line.includes('deploy.multiRegionConfig {"us-east4-eqdc4a":{"numReplicas":1},"sfo":null}'),
        line,
      );
    }
    const shownValues = [...result.output.matchAll(/variables\.[\w]+\.value (\S+?)(?:,|$)/gm)];
    assert.ok(shownValues.length > 20);
    for (const [, value] of shownValues) assert.equal(value, '<redacted>');
    const names = new Set(manifest.services.map((service) => service.name));
    for (const service of manifest.services) {
      for (const value of Object.values(service.variables ?? {})) {
        // A SERVICE_NAME value is the service's name, which the plan prints by design.
        if (value.length > 3 && !names.has(value)) {
          assert.equal(result.output.includes(value), false, service.name);
        }
      }
    }
  });
});

describe('apply', () => {
  test('creates first, stages one service, waits for the API, then connects the workers', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState(), { apiStatus: 'BUILDING' });
    const first = run('apply', manifest, fake);
    assert.equal(first.code, 1, first.output);
    assert.match(first.output, /INCOMPLETE fixora-worker, fixora-ai-worker/);

    const commands = fake.calls.map((args) => args.slice(0, 2).join(' '));
    const firstMutation = fake.calls.findIndex((args) => !isReadOnly(args));
    assert.equal(fake.calls[firstMutation][0], 'add');

    const edits = fake.calls
      .map((args, index) => ({ args, index }))
      .filter(({ args }) => isEdit(args));
    assert.deepEqual(patchedNames(fake, edits[0].index), ['fixora-api']);
    assert.ok(
      commands.slice(edits[0].index + 1, edits[1].index).includes('environment config'),
      'the first committed service is read back before the next edit',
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
    const postgres = fake.state.services.find((service) => service.name === 'postgres').id;
    assert.deepEqual(fake.state.config.services[postgres].deploy.limitOverride.containers, {
      cpu: 1,
      memoryBytes: 1073741824,
    });

    const second = fakeRailway(fake.state, { apiStatus: 'SUCCESS' });
    // a newer deployment waiting for CI does not hide an earlier healthy one
    const waiting = run(
      'apply',
      manifest,
      fakeRailway(structuredClone(fake.state), { apiStatus: ['WAITING', 'SUCCESS'] }),
    );
    assert.doesNotMatch(waiting.output, /source waits for fixora-api/);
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

  test('a failed rename leaves no second database: the next run adopts the template service', () => {
    const manifest = copy(IDS);
    const first = fakeRailway(emptyState(), { fail: (args) => args[0] === 'api' });
    assert.equal(run('apply', manifest, first).code, 1);
    assert.deepEqual(
      first.state.services.filter((service) => /^postgres/i.test(service.name)).map((s) => s.name),
      ['Postgres'],
    );

    const second = fakeRailway(first.state);
    const rerun = run('apply', manifest, second);
    assert.equal(rerun.code, 0, rerun.output);
    assert.equal(
      second.calls.filter((args) => args[0] === 'add' && args[1] === '--database').length,
      1,
      'only redis is added',
    );
    assert.deepEqual(
      second.state.services
        .filter((service) => /^(?:postgres|redis)/i.test(service.name))
        .map((s) => s.name)
        .sort(),
      ['postgres', 'redis'],
    );
    assert.equal(run('verify', manifest, fakeRailway(second.state)).code, 0);
  });

  test("finds unmanaged services with a template's display name, any case, with a -N suffix", () => {
    assert.deepEqual(
      templateOrphans(
        ['Postgres', 'postgres-2', 'postgres', 'Postgresql', 'fixora-api', 'REDIS'],
        copy(),
        'postgres',
      ),
      ['Postgres', 'postgres-2'],
    );
    assert.deepEqual(templateOrphans(['REDIS', 'redis'], copy(), 'redis'), ['REDIS']);
  });

  test('refuses (exit 1) to add a database while several unrenamed template services exist', () => {
    const state = emptyState();
    for (const [id, name] of [
      ['svc-a', 'Postgres'],
      ['svc-b', 'postgres-1'],
    ]) {
      state.services.push({ id, name });
      state.config.services[id] = { source: { image: TEMPLATE_IMAGE.postgres } };
    }
    const fake = fakeRailway(state);
    const result = run('apply', copy(IDS), fake);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /postgres: 2 unrenamed postgres template services exist/);
    assert.equal(
      fake.calls.some(
        (args) => args[0] === 'add' && args[1] === '--database' && args[2] === 'postgres',
      ),
      false,
    );
    assert.equal(
      fake.calls.some((args) => args[0] === 'api'),
      false,
    );
  });

  test('connects no source while a database still has its template TCP proxy', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState(), { proxies: { postgres: [{ id: 'proxy-1' }] } });
    const result = run('apply', manifest, fake);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /FAIL postgres: has an undeclared public domain or a TCP proxy/);
    assert.match(result.output, /railway tcp-proxy delete <id> --yes/);
    assert.equal(
      fake.calls.filter((args) => args[0] === 'service' && args[2] === 'connect').length,
      0,
    );
    assert.equal(result.output.includes('proxy-1'), false);
  });

  test('a false setting Railway leaves out is stored, not a type mismatch, and not re-issued', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState(), { dropDefaults: true });
    const result = run('apply', manifest, fake);
    assert.equal(result.code, 0, result.output);
    const plan = run('plan', manifest, fakeRailway(fake.state, { dropDefaults: true }));
    assert.match(plan.output, /plan: 0 call\(s\)/);
  });

  test('the default restart policy Railway does not store reads back as stored, and verify passes', () => {
    const manifest = copy(IDS);
    const fake = fakeRailway(emptyState(), { dropDefaults: true });
    const result = run('apply', manifest, fake);
    assert.equal(result.code, 0, result.output);
    const api = fake.state.services.find((service) => service.name === 'fixora-api').id;
    assert.equal(Object.hasOwn(fake.state.config.services[api].deploy, 'restartPolicyType'), false);
    assert.equal(run('verify', manifest, fakeRailway(fake.state)).code, 0);
  });

  test('a setting turned off by apply and then left out by Railway reads back as stored', () => {
    const manifest = copy(IDS);
    const state = appliedState(manifest);
    const api = state.services.find((service) => service.name === 'fixora-api').id;
    state.config.services[api].deploy.sleepApplication = true;
    const fake = fakeRailway(state, { dropDefaults: true });
    const result = run('apply', manifest, fake);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /stored types confirmed on fixora-api/);
    assert.equal(Object.hasOwn(state.config.services[api].deploy, 'sleepApplication'), false);
  });

  test('reads domains and TCP proxies once, and only the service list after each creation', () => {
    const fake = fakeRailway(emptyState());
    assert.equal(run('apply', copy(IDS), fake).code, 0);
    const count = (prefix) =>
      fake.calls.filter((args) => args.slice(0, prefix.length).join(' ') === prefix.join(' '))
        .length;
    // Twice per bound service (before its custom domain is created, and the read-back of its target
    // port), then every service once.
    assert.equal(count(['domain', 'list']), 2 * Object.keys(BOUND).length + 10);
    assert.equal(count(['tcp-proxy', 'list']), 10);
    // The first read, after creation, the first committed service's read-back, before the sources.
    assert.equal(count(['environment', 'config']), 4);
    // The first read, one after each creation, after creation, before the sources.
    assert.equal(count(['service', 'list']), 1 + 10 + 1 + 1);
  });

  test('stops after the first service when the memory ceiling is not stored as whole bytes', () => {
    const fake = fakeRailway(emptyState());
    const original = fake.runner;
    const runner = (args, options) => {
      const result = original(args, options);
      if (isEdit(args)) {
        for (const entry of Object.values(fake.state.config.services)) {
          const containers = entry.deploy?.limitOverride?.containers;
          if (containers?.memoryBytes !== undefined) containers.memoryBytes += 0.5;
        }
      }
      return result;
    };
    const result = run('apply', copy(IDS), { ...fake, runner });
    assert.equal(result.code, 1, result.output);
    assert.match(
      result.output,
      /fixora-api: stored types differ for deploy\.limitOverride\.containers\.memoryBytes/,
    );
  });

  test('every environment edit carries a stdin patch keyed by service ID, never --service-config', () => {
    const fresh = fakeRailway(emptyState());
    assert.equal(run('apply', copy(IDS), fresh).code, 0);
    const edits = fresh.calls.map((args, index) => ({ args, index })).filter((e) => isEdit(e.args));
    assert.ok(edits.length >= 10);
    const ids = new Set(fresh.state.services.map((service) => service.id));
    for (const { args, index } of edits) {
      assert.equal(args.includes('--service-config'), false);
      assert.equal(args.includes('--stage'), false);
      const keys = Object.keys(JSON.parse(fresh.inputs[index]).services);
      assert.equal(keys.length, 1);
      assert.ok(ids.has(keys[0]), `${keys[0]} is a service ID`);
    }
    assert.equal(
      fresh.calls.some((args) => args[0] === 'scale'),
      false,
    );
  });

  test('every call other than an edit gets empty stdin, in every mode', () => {
    const manifest = copy(IDS);
    const fakes = [fakeRailway(emptyState(), { apiStatus: 'BUILDING' })];
    run('plan', manifest, fakes[0]);
    run('apply', manifest, fakes[0]);
    fakes.push(fakeRailway(fakes[0].state));
    run('apply', manifest, fakes[1]);
    run('verify', manifest, fakes[1]);
    for (const fake of fakes) {
      fake.calls.forEach((args, index) => {
        if (!isEdit(args)) assert.equal(fake.inputs[index], '', args.join(' '));
      });
    }
  });

  test('moves a service out of sfo with a null, and verify then passes the region rule', () => {
    const manifest = copy(IDS);
    const state = appliedState(manifest);
    for (const name of ['fixora-worker', 'postgres']) {
      const id = state.services.find((service) => service.name === name).id;
      state.config.services[id].deploy.multiRegionConfig = { sfo: { numReplicas: 1 } };
    }
    assert.match(run('verify', manifest, fakeRailway(state)).output, /RAILWAY_REGION postgres/);
    const fake = fakeRailway(state);
    const result = run('apply', manifest, fake);
    assert.equal(result.code, 0, result.output);
    const edits = fake.calls.map((args, index) => ({ args, index })).filter((e) => isEdit(e.args));
    assert.deepEqual(
      edits
        .map(({ index }) => patchedNames(fake, index))
        .flat()
        .sort(),
      ['fixora-worker', 'postgres'],
    );
    for (const { index } of edits) {
      const [patch] = Object.values(JSON.parse(fake.inputs[index]).services);
      assert.deepEqual(patch, {
        deploy: { multiRegionConfig: { 'us-east4-eqdc4a': { numReplicas: 1 }, sfo: null } },
      });
    }
    for (const id of Object.keys(state.config.services)) {
      assert.deepEqual(state.config.services[id].deploy.multiRegionConfig, {
        'us-east4-eqdc4a': { numReplicas: 1 },
      });
    }
    const verified = run('verify', manifest, fakeRailway(state));
    assert.equal(verified.code, 0, verified.output);
  });

  test('an edit Railway does not commit fails apply (exit 1), naming the service', () => {
    // A CLI that ignores the patch, as CLI 5.71.0 ignores --service-config without a terminal.
    const ignored = fakeRailway(emptyState());
    const ignoring = (args, options) =>
      ignored.runner(args, isEdit(args) ? { ...options, input: '' } : options);
    const first = run('apply', copy(IDS), { ...ignored, runner: ignoring });
    assert.equal(first.code, 1, first.output);
    assert.match(
      first.output,
      /FAIL fixora-api: railway environment edit committed nothing \("No changes to apply"\)/,
    );
    assert.equal(ignored.calls.filter(isEdit).length, 1, 'no other service is touched');

    // An answer of committed: false on a later service, exit 0 notwithstanding.
    const fake = fakeRailway(emptyState());
    const redisLast = (args, options) => {
      if (
        isEdit(args) &&
        fake.state.services.some(
          (service) => service.name === 'redis' && options.input.includes(service.id),
        )
      ) {
        fake.calls.push(args);
        fake.inputs.push(options.input);
        return { status: 0, stdout: JSON.stringify({ committed: false, staged: true }) };
      }
      return fake.runner(args, options);
    };
    const result = run('apply', copy(IDS), { ...fake, runner: redisLast });
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /FAIL redis: railway environment edit committed nothing;/);
    assert.equal(
      fake.calls.some((args) => args[0] === 'service' && args[2] === 'connect'),
      false,
    );
  });

  test('a stored ceiling is typed: cpu a number, memoryBytes whole bytes', () => {
    assert.ok(storedTypeMatches(LIMIT_SETTINGS.cpu, 0.5, 0.5));
    assert.ok(storedTypeMatches(LIMIT_SETTINGS.cpu, 1, 1));
    assert.equal(storedTypeMatches(LIMIT_SETTINGS.cpu, '1', 1), false);
    assert.equal(storedTypeMatches(LIMIT_SETTINGS.cpu, undefined, 1), false);
    assert.ok(storedTypeMatches(LIMIT_SETTINGS.memoryBytes, 1073741824, 1073741824));
    assert.equal(storedTypeMatches(LIMIT_SETTINGS.memoryBytes, 1073741824.5, 1073741824), false);
    assert.equal(storedTypeMatches(LIMIT_SETTINGS.memoryBytes, '1073741824', 1073741824), false);
    assert.equal(storedTypeMatches(LIMIT_SETTINGS.memoryBytes, undefined, 1073741824), false);
  });
});

// ---------------------------------------------------------------------------------------------
// FIX-DEP-004 D8 and D12: the bound custom domains and the CORS origins
// ---------------------------------------------------------------------------------------------

describe('custom domains (FIX-DEP-004 D8)', () => {
  const edgeConfig = () => JSON.parse(edgeText);
  const domainCalls = (fake) =>
    fake.calls.filter((args) => args[0] === 'domain' && args[1] !== 'list');

  test('the manifest declares exactly the bound hostname on each bound public service', () => {
    const manifest = copy();
    for (const service of manifest.services) {
      const host = BOUND[service.name];
      assert.deepEqual(
        (service.customDomains ?? []).map((domain) => domain.hostname),
        host === undefined ? [] : [host],
        service.name,
      );
    }
    assert.equal(byName(manifest, 'operations-web').customDomains, undefined);
    assert.equal(byName(manifest, 'management-web').customDomains, undefined);
  });

  test('the CORS origins are the https origins of the bound web roles, in the configuration order', () => {
    assert.equal(
      byName(copy(), 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS,
      'https://nawazcoded.me,https://fixora-technician.nawazcoded.me,https://fixora-contractor.nawazcoded.me',
    );
    assert.ok(
      sameOrigins('https://b.example, https://a.example', 'https://a.example,https://b.example'),
    );
    assert.equal(sameOrigins('https://a.example,https://a.example', 'https://a.example'), false);
    assert.equal(sameOrigins('none', 'https://a.example'), false);
    assert.equal(sameOrigins(undefined, 'none'), false);
  });

  test("with every host null, the rules are FIX-DEP-001's: no custom domain, CORS none", () => {
    const edge = edgeConfig();
    for (const role of Object.keys(edge.hosts)) edge.hosts[role] = null;
    delete edge.interimAcceptance;
    edge.cache = [];
    const scoped = loadContext(repoRoot, { edge: { config: edge } });
    const manifest = copy();
    for (const service of manifest.services) {
      // Without a custom domain PORT is Railway's injected one again (the worker keeps its own).
      if (service.customDomains !== undefined) delete service.variables.PORT;
      delete service.customDomains;
    }
    byName(manifest, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS = 'none';
    assert.deepEqual(checkManifest(manifest, scoped), []);
    const withDomain = copy();
    const findings = checkManifest(withDomain, scoped).map(
      (item) => `${item.code} ${item.service}`,
    );
    assert.ok(findings.includes('RAILWAY_INGRESS homeowner-web'), findings.join('; '));
    assert.ok(findings.includes('RAILWAY_CORS fixora-api'), findings.join('; '));
  });

  const updateCalls = (fake) =>
    fake.calls.filter((args) => args[0] === 'domain' && args[1] === 'update');
  const connects = (fake) =>
    fake.calls.filter((args) => args[0] === 'service' && args[2] === 'connect');
  /** The applied state with every listed custom domain's target port set by `port`. */
  const withPorts = (port) => {
    const state = appliedState(copy(IDS));
    for (const list of Object.values(state.domains)) {
      for (const entry of list) port(entry);
    }
    return state;
  };

  test('apply creates each bound custom domain with --port set to its declared target port', () => {
    const fake = fakeRailway(emptyState());
    const result = run('apply', copy(IDS), fake);
    assert.equal(result.code, 0, result.output);
    const created = domainCalls(fake);
    assert.deepEqual(
      created.map((args) => [args[1], args[args.indexOf('--service') + 1]]),
      Object.entries(BOUND).map(([name, host]) => [host, name]),
    );
    for (const args of created) {
      assert.equal(args[args.indexOf('--port') + 1], '8080');
      assert.ok(
        args.includes('--project') && args.includes('--environment') && args.includes('--json'),
      );
    }
    // PORT went in with the service's patch, before its domain was created
    const homeowner = fake.calls.findIndex((args) => args[1] === 'nawazcoded.me');
    const patched = fake.calls.findIndex(
      (args, index) => isEdit(args) && patchedNames(fake, index).includes('homeowner-web'),
    );
    assert.ok(patched !== -1 && patched < homeowner);
    assert.equal(
      JSON.parse(fake.inputs[patched]).services[
        fake.state.services.find((service) => service.name === 'homeowner-web').id
      ].variables.PORT.value,
      '8080',
    );
    assert.equal(result.output.includes(VERIFY_TOKEN), false, 'the create answer is never printed');
    assert.equal(run('verify', copy(IDS), fakeRailway(fake.state)).code, 0);
    // a second run creates and updates nothing
    const again = fakeRailway(fake.state);
    assert.equal(run('apply', copy(IDS), again).code, 0);
    assert.equal(domainCalls(again).length, 0);
  });

  test('an existing domain whose target port Railway left null is updated, then read again', () => {
    const state = withPorts((entry) => (entry.targetPort = null));
    const before = run('verify', copy(IDS), fakeRailway(structuredClone(state)));
    assert.equal(before.code, 1);
    assert.match(
      before.output,
      /RAILWAY_PORT fixora-api: custom domain fixora-api\.nawazcoded\.me has no target port/,
    );
    const planned = run('plan', copy(IDS), fakeRailway(structuredClone(state)));
    assert.equal(planned.code, 0, planned.output);
    assert.match(
      planned.output,
      /PLAN railway domain update fixora-api\.nawazcoded\.me --port 8080 --service fixora-api --project prj-test --environment env-test --json/,
    );
    const fake = fakeRailway(state);
    const result = run('apply', copy(IDS), fake);
    assert.equal(result.code, 0, result.output);
    assert.deepEqual(
      updateCalls(fake).map((args) => [args[2], args[args.indexOf('--service') + 1]]),
      Object.entries(BOUND).map(([name, host]) => [host, name]),
    );
    assert.equal(
      domainCalls(fake).filter((args) => args[1] !== 'update').length,
      0,
      'nothing created',
    );
    assert.match(result.output, /custom domain fixora-api\.nawazcoded\.me on fixora-api updated/);
    assert.equal(run('verify', copy(IDS), fakeRailway(fake.state)).code, 0);
  });

  test('a listed custom domain without a targetPort key is updated, and verify reports it first', () => {
    const state = appliedState(copy(IDS));
    for (const entry of state.domains['fixora-api']) delete entry.targetPort;
    const verified = run('verify', copy(IDS), fakeRailway(structuredClone(state)));
    assert.equal(verified.code, 1);
    assert.match(
      verified.output,
      /RAILWAY_PORT fixora-api: custom domain fixora-api\.nawazcoded\.me has no target port/,
    );
    const fake = fakeRailway(state);
    const applied = run('apply', copy(IDS), fake);
    assert.equal(applied.code, 0, applied.output);
    assert.equal(updateCalls(fake).length, 1);
    assert.deepEqual(domainEntries({ domains: [{ domain: 'a.example', type: 'custom' }] }), [
      { hostname: 'a.example', kind: 'custom', targetPort: undefined },
    ]);
  });

  test('a live target port other than the declared one: verify reports it, apply updates it', () => {
    const state = withPorts((entry) => (entry.targetPort = 3000));
    const verified = run('verify', copy(IDS), fakeRailway(structuredClone(state)));
    assert.equal(verified.code, 1);
    assert.match(
      verified.output,
      /RAILWAY_PORT technician-web: custom domain fixora-technician\.nawazcoded\.me targets a port other than PORT/,
    );
    assert.match(
      verified.output,
      /RAILWAY_DRIFT technician-web: custom domain fixora-technician\.nawazcoded\.me targetPort differs from the manifest/,
    );
    assert.equal(/\b3000\b|\b8080\b/.test(verified.output), false, 'no port value printed');
    const fake = fakeRailway(state);
    assert.equal(run('apply', copy(IDS), fake).code, 0);
    assert.equal(updateCalls(fake).length, Object.keys(BOUND).length);
    assert.equal(run('verify', copy(IDS), fakeRailway(fake.state)).code, 0);
  });

  test('a target port Railway does not take stops apply (exit 1), connecting and deleting nothing', () => {
    // A fresh project: the domain create drops the port.
    const fresh = fakeRailway(emptyState(), { ignorePort: true });
    const created = run('apply', copy(IDS), fresh);
    assert.equal(created.code, 1, created.output);
    assert.match(
      created.output,
      /FAIL homeowner-web \(nawazcoded\.me\), technician-web \(fixora-technician\.nawazcoded\.me\), contractor-web \(fixora-contractor\.nawazcoded\.me\), fixora-api \(fixora-api\.nawazcoded\.me\): the live custom domain's target port is not the declared one/,
    );
    assert.equal(connects(fresh).length, 0);
    assert.equal(
      fresh.calls.some((args) => args.includes('delete')),
      false,
    );
    // An existing null domain: the update drops the port; the stop holds on every run.
    const fake = fakeRailway(
      withPorts((entry) => (entry.targetPort = null)),
      { ignorePort: true },
    );
    const updated = run('apply', copy(IDS), fake);
    assert.equal(updated.code, 1, updated.output);
    assert.equal(connects(fake).length, 0);
    assert.equal(updateCalls(fake).length, Object.keys(BOUND).length);
    const verified = run('verify', copy(IDS), fakeRailway(fake.state));
    assert.match(
      verified.output,
      /RAILWAY_PORT homeowner-web: custom domain nawazcoded\.me has no target port/,
    );
  });

  test('a custom domain only the environment configuration records is reported: its port is unread', () => {
    const state = appliedState(copy(IDS));
    const api = state.services.find((service) => service.name === 'fixora-api');
    const entry = state.config.services[api.id];
    entry.networking = { ...entry.networking, customDomains: { 'fixora-api.nawazcoded.me': {} } };
    delete state.domains['fixora-api'];
    const verified = run('verify', copy(IDS), fakeRailway(state));
    assert.equal(verified.code, 1, verified.output);
    assert.match(
      verified.output,
      /RAILWAY_PORT fixora-api: custom domain fixora-api\.nawazcoded\.me has no target port/,
    );
    assert.doesNotMatch(verified.output, /RAILWAY_INGRESS/);
  });

  for (const [label, change, code] of [
    [
      'without the interim acceptance',
      (edge) => delete edge.interimAcceptance,
      'CLOUDFLARE_UNRESOLVED',
    ],
    [
      'with an acceptance missing a control',
      (edge) => edge.interimAcceptance.controls.pop(),
      'CLOUDFLARE_INTERIM',
    ],
    [
      'binding Operations while its access mechanism is open',
      (edge) => (edge.hosts['operations-web'] = 'fixora-operations.nawazcoded.me'),
      'CLOUDFLARE_ACCESS_UNRESOLVED',
    ],
  ]) {
    test(`apply calls nothing ${label}`, () => {
      const edge = edgeConfig();
      change(edge);
      const fake = fakeRailway(emptyState());
      const result = run('apply', copy(IDS), fake, { config: edge });
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, new RegExp(`FAIL ${code} `));
      assert.match(result.output, /nothing was changed/);
      assert.equal(domainCalls(fake).length, 0);
      assert.ok(fake.calls.every(isReadOnly), 'only the link guard ran');
    });
  }

  test('verify passes the bound custom domain and refuses a generated or unbound one beside it', () => {
    const state = appliedState(copy(IDS));
    assert.equal(run('verify', copy(IDS), fakeRailway(state)).code, 0);
    const result = run(
      'verify',
      copy(IDS),
      fakeRailway(state, {
        domains: {
          'fixora-api': [
            { domain: 'fixora-api-dev.up.railway.app', type: 'service', targetPort: 8080 },
          ],
          'homeowner-web': [{ domain: 'www.nawazcoded.me', type: 'custom', targetPort: 3000 }],
          redis: [{ domain: 'cache.nawazcoded.me', type: 'custom', targetPort: 6379 }],
        },
      }),
    );
    assert.equal(result.code, 1);
    assert.match(result.output, /RAILWAY_INGRESS fixora-api: has a Railway-generated domain/);
    assert.match(
      result.output,
      /RAILWAY_INGRESS homeowner-web: custom domain www\.nawazcoded\.me is not the hostname bound/,
    );
    assert.match(result.output, /RAILWAY_INGRESS redis: a private service gets no custom domain/);
    assert.equal(result.output.includes('up.railway.app'), false);
  });

  test('verify reports a bound custom domain that is missing', () => {
    const state = appliedState(copy(IDS));
    delete state.domains['contractor-web'];
    const result = run('verify', copy(IDS), fakeRailway(state));
    assert.match(
      result.output,
      /RAILWAY_INGRESS contractor-web: has no custom domain fixora-contractor\.nawazcoded\.me/,
    );
  });

  test('reads domains by hostname and kind, de-duplicated, in every shape the CLI may use', () => {
    assert.deepEqual(
      domainEntries({
        domains: [{ id: 'd1', domain: 'a.example', type: 'custom', targetPort: 3000 }],
      }),
      [{ hostname: 'a.example', kind: 'custom', targetPort: 3000 }],
    );
    assert.deepEqual(domainEntries([{ domain: 'x.up.railway.app' }]), [
      { hostname: 'x.up.railway.app', kind: 'service' },
    ]);
    assert.deepEqual(
      domainEntries({ serviceDomains: [{ domain: 's.up.railway.app' }], customDomains: [] }),
      [{ hostname: 's.up.railway.app', kind: 'service' }],
    );
    assert.deepEqual(domainEntries({ domains: [{ domain: 'odd.example' }] }), [
      { hostname: 'odd.example', kind: 'unknown' },
    ]);
    assert.throws(() => domainEntries('text'));
    assert.deepEqual(
      mergeDomains(
        [{ hostname: 'a.example', kind: 'custom', targetPort: 3000 }],
        [
          { hostname: 'a.example', kind: 'custom' },
          { hostname: 'b.up.railway.app', kind: 'service' },
        ],
      ),
      [
        { hostname: 'a.example', kind: 'custom', targetPort: 3000 },
        { hostname: 'b.up.railway.app', kind: 'service' },
      ],
    );
  });
});

describe('the workspace usage limit is never touched', () => {
  test('no call of plan, apply (fresh and re-run) or verify starts with "usage"', () => {
    const manifest = copy(IDS);
    const fakes = [];
    const fresh = fakeRailway(emptyState(), { apiStatus: 'BUILDING' });
    fakes.push(fresh);
    assert.equal(run('plan', manifest, fresh).code, 0);
    assert.equal(run('apply', manifest, fresh).code, 1);
    const rerun = fakeRailway(fresh.state);
    fakes.push(rerun);
    assert.equal(run('apply', manifest, rerun).code, 0);
    const verified = fakeRailway(rerun.state);
    fakes.push(verified);
    assert.equal(run('plan', manifest, verified).code, 0);
    assert.equal(run('verify', manifest, verified).code, 0);
    const calls = fakes.flatMap((fake) => fake.calls);
    assert.ok(calls.length > 50);
    assert.deepEqual(
      calls.filter((args) => args[0] === 'usage'),
      [],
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
    assert.match(result.output, /RAILWAY_INGRESS fixora-worker: has a Railway-generated domain/);
    assert.match(result.output, /RAILWAY_INGRESS postgres: has a TCP proxy/);
    assert.equal(result.output.includes('up.railway.app'), false);
  });

  test('catches a generated domain in the environment configuration', () => {
    const state = appliedState(copy(IDS));
    const id = state.services.find((service) => service.name === 'fixora-api').id;
    state.config.services[id].networking = { serviceDomains: { 'api.up.railway.app': {} } };
    assert.match(liveFindings(state).output, /RAILWAY_INGRESS fixora-api/);
  });

  test('catches drift, an extra service and a changed ceiling, naming keys only', () => {
    const state = appliedState(copy(IDS));
    const id = state.services.find((service) => service.name === 'fixora-worker').id;
    state.config.services[id].variables.OUTBOX_DISPATCH_BATCH_SIZE = { value: '51' };
    state.config.services[id].variables.EXTRA_FLAG = { value: 'on' };
    state.config.services[id].deploy.multiRegionConfig['us-west2'] = { numReplicas: 1 };
    state.services.push({ id: 'svc-x', name: 'scratch' });
    state.config.services[id].deploy.limitOverride.containers.cpu = 2;
    const result = liveFindings(state);
    assert.equal(result.code, 1);
    for (const expected of [
      'RAILWAY_DRIFT fixora-worker: variable OUTBOX_DISPATCH_BATCH_SIZE differs',
      'RAILWAY_DRIFT fixora-worker: variable EXTRA_FLAG is not in the manifest',
      'RAILWAY_VARIABLE_UNKNOWN fixora-worker: EXTRA_FLAG',
      'RAILWAY_REGION fixora-worker',
      'RAILWAY_SERVICE_SET scratch',
      'RAILWAY_DRIFT fixora-worker: limits.cpu differs from the manifest',
    ]) {
      assert.ok(result.output.includes(expected), expected);
    }
    assert.equal(/\b51\b/.test(result.output), false, 'no value printed');
  });

  test("catches a database that runs something other than its template, not the template's variables", () => {
    const tamper = (name, change) => {
      const state = appliedState(copy(IDS));
      const id = state.services.find((service) => service.name === name).id;
      change(state.config.services[id]);
      return liveFindings(state).output;
    };
    for (const [label, name, change] of [
      ['a repository', 'postgres', (entry) => (entry.source.repo = 'someone/else')],
      ['another image', 'postgres', (entry) => (entry.source.image = TEMPLATE_IMAGE.redis)],
      ['no image', 'redis', (entry) => delete entry.source],
      ['a build command', 'postgres', (entry) => (entry.build = { buildCommand: 'x' })],
      ['a start command', 'redis', (entry) => (entry.deploy.startCommand = 'node evil.js')],
    ]) {
      assert.match(tamper(name, change), new RegExp(`RAILWAY_SOURCE_PATH ${name}`), label);
    }
    const shipped = tamper('redis', (entry) => {
      entry.deploy.startCommand = 'docker-entrypoint.sh redis-server --save 60 1';
      entry.variables.REDIS_PASSWORD = { value: 'generated' };
    });
    assert.match(shipped, /verify: pass/);
  });

  test('a ceiling missing or out of bounds on a code service or a database is a finding', () => {
    const tamper = (name, change) => {
      const state = appliedState(copy(IDS));
      const id = state.services.find((service) => service.name === name).id;
      change(state.config.services[id].deploy);
      return liveFindings(state).output;
    };
    const unset = tamper('fixora-api', (deploy) => delete deploy.limitOverride);
    // an unset ceiling is one RAILWAY_LIMITS finding, never also a drift
    assert.match(unset, /RAILWAY_LIMITS fixora-api: limits\.cpu/);
    assert.match(unset, /RAILWAY_LIMITS fixora-api: limits\.memoryBytes/);
    assert.match(unset, /verify: 2 finding\(s\)/);
    const redis = tamper('redis', (deploy) => delete deploy.limitOverride.containers.memoryBytes);
    assert.match(redis, /RAILWAY_LIMITS redis: limits\.memoryBytes/);
    assert.doesNotMatch(redis, /RAILWAY_DRIFT/);
    const postgres = tamper('postgres', (deploy) => (deploy.limitOverride.containers.cpu = 8));
    assert.match(postgres, /RAILWAY_LIMITS postgres: limits\.cpu/);
    assert.match(postgres, /RAILWAY_DRIFT postgres: limits\.cpu differs from the manifest/);
    const lower = tamper('postgres', (deploy) => (deploy.limitOverride.containers.cpu = 0.5));
    assert.match(lower, /RAILWAY_DRIFT postgres: limits\.cpu differs from the manifest/);
    assert.doesNotMatch(lower, /RAILWAY_LIMITS/);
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

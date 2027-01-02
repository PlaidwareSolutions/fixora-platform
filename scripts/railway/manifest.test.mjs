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
 * edge configuration passes its own rules, and the CORS origins of the bound web roles. FIX-DEP-002
 * (D2 to D5, D9): `deploy/railway/staging.json` is Development's topology with the environment as a
 * parameter, the cross-file rules (`RAILWAY_ISOLATION`, the shared `RAILWAY_BUDGET`) each caught by
 * a deliberate violation, and a Staging run linking `.railway-link/staging/` without ever changing
 * the repository root's link. Every CLI call goes to an in-memory fake of Railway: the tests never
 * call the real CLI. Credential-shaped fixtures are assembled at runtime (`secret-samples.mjs`).
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { corsOriginsOf, desiredCors } from '../cloudflare/r2-rules.mjs';
import { parseYamlSubset } from '../manifest-yaml.mjs';
import { contentFindings, templateKeys } from '../secret-patterns.mjs';
import { SAMPLES } from '../test-support/secret-samples.mjs';
import {
  STAGING_HOSTS,
  boundStagingEdge,
  boundStagingManifest,
  unboundStagingEdge,
  unboundStagingManifest,
} from '../test-support/staging-binding.mjs';
import { APPROVED_DEPLOYABLES } from '../validate-workspace.mjs';
import {
  LINK_DIR,
  applyMode,
  createRunner,
  displayEdit,
  domainEntries,
  linkDirOf,
  linkRecord,
  linkedIds,
  listCount,
  main,
  mergeDomains,
  pendingSettings,
  planMode,
  readLive,
  STORED_DEFAULTS,
  storedTypeMatches,
  templateOrphans,
  verifyLive,
} from './apply.mjs';
import {
  DEPLOYMENT_YAML_PATH,
  LABEL_READING_DAY_LIMIT_KEYS,
  LABEL_READING_REQUIRED_KEYS,
  checkLabelPhoto,
  LIMIT_SETTINGS,
  MANIFEST_PATH,
  PLATFORM_KEYS,
  REDIS_WEB_DIRS,
  PORT_KEY,
  PRE_DEPLOY_COMMAND,
  RAILWAY_CODES,
  SECTION_SOURCES,
  SHARED_WATCH_PATTERNS,
  checkManifest,
  checkEmailSendBudget,
  checkManifestSet,
  emailSendCapsOf,
  PRODUCTION_ADAPTERS_OFF,
  checkProduction,
  productionUnset,
  composedSections,
  declaredSecretKeys,
  isCanonicalPath,
  loadContext,
  loadManifests,
  parseManifest,
  parseSectionFields,
  reference,
  sameOrigins,
  secretKeysOf,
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

/**
 * The apply-flow tests start from the switched-off AI worker whatever the committed value is: the
 * switch state is set per environment at the owner's cue (FIX-DIAG-009 section 7), and the tests of
 * the switch itself (`switchedOn`) turn it on explicitly. The committed value has its own test.
 */
function withProcessingOff(manifest) {
  const worker = manifest.services.find((service) => service.name === 'fixora-ai-worker');
  if (worker?.variables?.DIAGNOSIS_PROCESSING !== undefined) {
    worker.variables.DIAGNOSIS_PROCESSING = 'off';
  }
  return manifest;
}

/** A fresh copy of the committed manifest, with test IDs when `ids` is given. */
function copy(ids) {
  const manifest = JSON.parse(manifestText);
  withProcessingOff(manifest);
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
      // The owner's sealed variables are set live, as in a real environment, and are known by
      // presence only (FIX-HO-001 D8); a test that wants one missing deletes it.
      for (const key of service.sealedVariables ?? []) {
        entry.variables[key] = { value: 'fixture-sealed-value-never-printed' };
      }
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

/** The sealed names the owner sets live, by service (read from the Development manifest). */
const SEALED_BY_SERVICE = Object.fromEntries(
  JSON.parse(readFileSync(join(repoRoot, 'deploy/railway/development.json'), 'utf8'))
    .services.filter((service) => service.sealedVariables !== undefined)
    .map((service) => [service.name, service.sealedVariables]),
);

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
    preset = {},
    ownerSeals = true,
    names = { project: 'Fixora Development', environment: 'development' },
  } = options;
  configFiles += 1;
  const configPath = join(configDir, `config-${String(configFiles)}.json`);
  // An ancestor's link to another project, which the CLI would inherit but the guard ignores;
  // `preset` adds records already there (the repository root's Development link, FIX-DEP-002 D3).
  writeFileSync(
    configPath,
    JSON.stringify({
      projects: {
        [dirname(repoRoot)]: { project: 'prj-other-client', environment: 'env-other-client' },
        ...preset,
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
        environmentName: names.environment,
        name: names.project,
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
          edges: environments.map((id) => ({ node: { id, name: names.environment } })),
        },
        id: linked.project,
        name: names.project,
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
      (state.config.services ??= {})[id] = database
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
        // The owner sets the sealed variables by hand in the environment (FIX-HO-001 D8); apply
        // never writes them, so the fake has them present by name once the service is configured.
        const named = state.services.find((service) => service.id === id).name;
        for (const key of ownerSeals ? (SEALED_BY_SERVICE[named] ?? []) : []) {
          state.config.services[id].variables ??= {};
          state.config.services[id].variables[key] ??= {
            value: 'fixture-sealed-value-never-printed',
          };
        }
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
function run(mode, manifest, fake, edge = {}, args = []) {
  const lines = [];
  const code = main([mode, ...args], {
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

  test('the decided OD-SUP-002-01 credential document limits are identical in both manifests and carried by fixora-api only (FIX-VS-003)', () => {
    const decided = {
      SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: 'application/pdf,image/jpeg,image/png,image/heic',
      SUPPLY_EVIDENCE_MAX_SIZE_BYTES: '20971520',
    };
    for (const file of ['development.json', 'staging.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const evidence = (name) =>
        Object.fromEntries(
          Object.entries(byName(manifest, name).variables).filter(([key]) =>
            key.startsWith('SUPPLY_EVIDENCE_'),
          ),
        );
      assert.deepEqual(evidence('fixora-api'), decided, `${file} fixora-api`);
      assert.deepEqual(evidence('fixora-ai-worker'), {}, `${file} fixora-ai-worker`);
    }
  });

  test('the decided OD-SVC-001-01 work-order evidence limits are identical in both manifests and carried by fixora-api only (FIX-SVC-002)', () => {
    const decided = {
      SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: 'image/jpeg,image/png,image/heic',
      SERVICE_EVIDENCE_MAX_SIZE_BYTES: '20971520',
    };
    for (const file of ['development.json', 'staging.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const evidence = (name) =>
        Object.fromEntries(
          Object.entries(byName(manifest, name).variables).filter(([key]) =>
            key.startsWith('SERVICE_EVIDENCE_'),
          ),
        );
      assert.deepEqual(evidence('fixora-api'), decided, `${file} fixora-api`);
      assert.deepEqual(evidence('fixora-ai-worker'), {}, `${file} fixora-ai-worker`);
    }
  });

  test('refuses a partial set of the work-order evidence limits, and a repeated type', () => {
    const partial = copy();
    delete byName(partial, 'fixora-api').variables.SERVICE_EVIDENCE_MAX_SIZE_BYTES;
    assert.deepEqual(findingsOf(partial), ['RAILWAY_VARIABLE_INVALID fixora-api']);
    const repeated = copy();
    byName(repeated, 'fixora-api').variables.SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES =
      'image/png,image/png';
    assert.deepEqual(findingsOf(repeated), ['RAILWAY_VARIABLE_INVALID fixora-api']);
  });

  test('the address of a job for its technician is switched on in no manifest; a test environment may say test-data and no other word (OD-W4-09)', () => {
    const KEY = 'TECHNICIAN_CUSTOMER_DISCLOSURE';
    for (const file of ['development.json', 'staging.json', 'production.json']) {
      const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      for (const service of shipped.services) {
        const names = [...Object.keys(service.variables ?? {}), ...(service.sealedVariables ?? [])];
        assert.equal(names.includes(KEY), false, `${file} ${service.name}`);
      }
    }
    const findingsWith = (value) => {
      const manifest = copy();
      byName(manifest, 'fixora-api').variables[KEY] = value;
      return findingsOf(manifest);
    };
    assert.deepEqual(findingsWith('off'), []);
    assert.deepEqual(findingsWith('test-data'), []);
    assert.deepEqual(findingsWith('on'), ['RAILWAY_VARIABLE_INVALID fixora-api']);
  });

  test('the delivery drill names a customer in no manifest; a test environment may name one user id and nothing else (FIX-VS-010 plan section 12)', () => {
    const KEY = 'ENGAGEMENT_DELIVERY_DRILL_RECIPIENT';
    for (const file of ['development.json', 'staging.json', 'production.json']) {
      const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      for (const service of shipped.services) {
        const names = [...Object.keys(service.variables ?? {}), ...(service.sealedVariables ?? [])];
        assert.equal(names.includes(KEY), false, `${file} ${service.name}`);
      }
    }
    const findingsWith = (value, service = 'fixora-api') => {
      const manifest = copy();
      byName(manifest, service).variables[KEY] = value;
      return findingsOf(manifest);
    };
    assert.deepEqual(findingsWith('00000000-0000-4000-8000-00000000d211'), []);
    for (const value of [
      '*',
      'off',
      '00000000-0000-4000-8000-00000000d211,00000000-0000-4000-8000-00000000d212',
    ]) {
      assert.deepEqual(findingsWith(value), ['RAILWAY_VARIABLE_INVALID fixora-api'], value);
    }
    // no other service reads it
    assert.notDeepEqual(findingsWith('00000000-0000-4000-8000-00000000d211', 'fixora-worker'), []);
  });

  test('refuses a partial set of the credential document limits', () => {
    const manifest = copy();
    delete byName(manifest, 'fixora-api').variables.SUPPLY_EVIDENCE_MAX_SIZE_BYTES;
    assert.deepEqual(findingsOf(manifest), ['RAILWAY_VARIABLE_INVALID fixora-api']);
  });

  test('the decided OD-W2-02 media limits are identical in every manifest and both services, the one of a photo in the API only (FIX-VS-002 F-1, B-17)', () => {
    // the decided constants the suites use (apps/api composition.integration test, Staging values)
    const decided = {
      DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES:
        'image/jpeg,image/png,image/heic,video/mp4,video/quicktime',
      DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: '524288000',
      DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: '13',
      DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: '60',
    };
    for (const file of ['development.json', 'staging.json', 'production.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      for (const name of ['fixora-api', 'fixora-ai-worker']) {
        const variables = byName(manifest, name).variables;
        const media = Object.fromEntries(
          Object.entries(variables).filter(([key]) => key.startsWith('DIAGNOSIS_MEDIA_')),
        );
        const photo = { DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES: '15728640' };
        assert.deepEqual(
          media,
          name === 'fixora-api' ? { ...decided, ...photo } : decided,
          `${file} ${name}`,
        );
      }
    }
  });

  test('refuses a photo limit that is no number, above the largest object, or without the other limits', () => {
    const findingsWith = (change) => {
      const manifest = copy();
      change(byName(manifest, 'fixora-api').variables);
      return findingsOf(manifest);
    };
    const refused = ['RAILWAY_VARIABLE_INVALID fixora-api'];
    for (const value of ['0', '524288001']) {
      assert.deepEqual(
        findingsWith((variables) => {
          variables.DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES = value;
        }),
        refused,
        value,
      );
    }
    assert.deepEqual(
      findingsWith((variables) => {
        for (const key of Object.keys(variables)) {
          if (key.startsWith('DIAGNOSIS_MEDIA_') && !key.includes('PHOTO'))
            Reflect.deleteProperty(variables, key);
        }
      }),
      refused,
    );
    // a release that does not have it yet is complete without it
    assert.deepEqual(
      findingsWith((variables) => {
        delete variables.DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES;
      }),
      [],
    );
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
        ...(app.kind === 'web' && REDIS_WEB_DIRS.includes(app.dir) ? ['REDIS_URL'] : []),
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
    // FIX-DATA-007 D10: the retention expiry section, required in both manifests
    const retention = [
      'RETENTION_EXPIRY_INTERVAL_MS',
      'RETENTION_EXPIRY_BATCH_SIZE',
      'RETENTION_EXPIRY_MAX_BATCHES_PER_RUN',
      'RETENTION_EXPIRY_RUN_BOUND_MS',
    ];
    for (const key of retention) {
      assert.ok(context.keys.get('fixora-worker').required.has(key), key);
      assert.equal(context.keys.get('fixora-api').allowed.has(key), false, key);
    }
    for (const file of ['development.json', 'staging.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const worker = manifest.services.find((service) => service.name === 'fixora-worker');
      assert.deepEqual(
        retention.map((key) => worker.variables[key]),
        ['3600000', '500', '100', '600000'],
        file,
      );
    }
    // FIX-RISK-004 D9: the policy effective-date section, required in both manifests
    const policyJob = ['POLICY_EFFECTIVE_DATE_INTERVAL_MS', 'POLICY_EFFECTIVE_DATE_RUN_BOUND_MS'];
    for (const key of policyJob) {
      assert.ok(context.keys.get('fixora-worker').required.has(key), key);
      assert.equal(context.keys.get('fixora-api').allowed.has(key), false, key);
    }
    for (const file of ['development.json', 'staging.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const worker = manifest.services.find((service) => service.name === 'fixora-worker');
      assert.deepEqual(
        policyJob.map((key) => worker.variables[key]),
        ['300000', '60000'],
        file,
      );
    }
    // FIX-ID-004 D16: the consumer runner and account deletion sections, required in both manifests
    const consumerRunner = [
      'EVENT_CONSUMER_CONCURRENCY',
      'EVENT_CONSUMER_MAX_ATTEMPTS',
      'EVENT_CONSUMER_BACKOFF_BASE_MS',
      'EVENT_CONSUMER_BACKOFF_MAX_MS',
      'EVENT_CONSUMER_JOB_TIMEOUT_MS',
      'EVENT_CONSUMER_JOB_RETENTION_MS',
      'ACCOUNT_DELETION_INTERVAL_MS',
      'ACCOUNT_DELETION_RUN_BOUND_MS',
    ];
    for (const key of consumerRunner) {
      assert.ok(context.keys.get('fixora-worker').required.has(key), key);
      assert.equal(context.keys.get('fixora-api').allowed.has(key), false, key);
    }
    for (const file of ['development.json', 'staging.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const worker = manifest.services.find((service) => service.name === 'fixora-worker');
      assert.deepEqual(
        consumerRunner.map((key) => worker.variables[key]),
        ['4', '8', '1000', '60000', '30000', '86400000', '86400000', '60000'],
        file,
      );
    }
    assert.ok(context.keys.get('fixora-ai-worker').required.has('REDIS_URL'));
    // FIX-VS-002 Part 2: the API composes the optional storage section; FIX-ID-006 Part C
    // activation: so does the worker (the privacy export)
    assert.equal(context.keys.get('fixora-api').allowed.has('R2_SECRET_KEY'), true);
    assert.equal(context.keys.get('fixora-api').required.has('R2_SECRET_KEY'), false);
    assert.equal(context.keys.get('fixora-worker').allowed.has('R2_SECRET_KEY'), true);
    assert.equal(context.keys.get('fixora-worker').required.has('R2_SECRET_KEY'), false);
    // FIX-DIAG-009 D-4: the AI worker composes it too, optional, for the media jobs
    assert.equal(context.keys.get('fixora-ai-worker').allowed.has('R2_SECRET_KEY'), true);
    assert.equal(context.keys.get('fixora-ai-worker').required.has('R2_SECRET_KEY'), false);
    assert.equal(context.keys.get('fixora-ai-worker').allowed.has('DIAGNOSIS_PROCESSING'), true);
    assert.equal(context.keys.get('fixora-ai-worker').required.has('DIAGNOSIS_PROCESSING'), false);
    // the export values are optional keys of both, and the job cadence of the worker alone
    for (const service of ['fixora-api', 'fixora-worker']) {
      assert.equal(context.keys.get(service).allowed.has('PRIVACY_EXPORT_FAIL_AFTER_MS'), true);
      assert.equal(context.keys.get(service).required.has('PRIVACY_EXPORT_FAIL_AFTER_MS'), false);
    }
    assert.equal(
      context.keys.get('fixora-worker').allowed.has('PRIVACY_EXPORT_JOB_INTERVAL_MS'),
      true,
    );
    assert.equal(
      context.keys.get('fixora-api').allowed.has('PRIVACY_EXPORT_JOB_INTERVAL_MS'),
      false,
    );
    // FIX-FUL-009 D-2: the automatic-matching switch, a worker key with a default (off), set to off in
    // both manifests until the lead's cue turns Staging on (the run sheet, phase 2)
    assert.equal(
      context.keys.get('fixora-worker').allowed.has('FULFILLMENT_MATCHING_ENABLED'),
      true,
    );
    assert.equal(
      context.keys.get('fixora-worker').required.has('FULFILLMENT_MATCHING_ENABLED'),
      false,
    );
    assert.equal(context.keys.get('fixora-api').allowed.has('FULFILLMENT_MATCHING_ENABLED'), false);
    for (const file of ['development.json', 'staging.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const worker = manifest.services.find((service) => service.name === 'fixora-worker');
      assert.equal(worker.variables.FULFILLMENT_MATCHING_ENABLED, 'false', file);
    }
    // FIX-PROD-005: the account erasure decisions, a worker key with a default (off), off everywhere
    assert.equal(
      context.keys.get('fixora-worker').allowed.has('ACCOUNT_ERASURE_DECISIONS_ENABLED'),
      true,
    );
    assert.equal(
      context.keys.get('fixora-worker').required.has('ACCOUNT_ERASURE_DECISIONS_ENABLED'),
      false,
    );
    assert.equal(
      context.keys.get('fixora-api').allowed.has('ACCOUNT_ERASURE_DECISIONS_ENABLED'),
      false,
    );
    for (const file of ['development.json', 'staging.json', 'production.json']) {
      const manifest = JSON.parse(readFileSync(join(repoRoot, 'deploy/railway', file), 'utf8'));
      const worker = manifest.services.find((service) => service.name === 'fixora-worker');
      assert.equal(worker.variables.ACCOUNT_ERASURE_DECISIONS_ENABLED, 'false', file);
    }
  });

  const violations = [
    [
      'a field of a service that no rule knows',
      (m) => (byName(m, 'fixora-api').env = {}),
      'RAILWAY_FIELD_UNKNOWN fixora-api',
    ],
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
      'a custom domain that is not the hostname bound to the role',
      (m) =>
        (byName(m, 'operations-web').customDomains = [
          { hostname: 'fixora-ops.nawazcoded.me', targetPort: 8080 },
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
      (m) => delete byName(m, 'management-web').customDomains,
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
      'the AI worker image without FFmpeg (FIX-DIAG-009 D-7)',
      (m) => delete byName(m, 'fixora-ai-worker').variables.RAILPACK_DEPLOY_APT_PACKAGES,
      'RAILWAY_BUILD fixora-ai-worker',
    ],
    [
      'another apt package on the AI worker image',
      (m) => (byName(m, 'fixora-ai-worker').variables.RAILPACK_DEPLOY_APT_PACKAGES = 'ffmpeg curl'),
      'RAILWAY_BUILD fixora-ai-worker',
    ],
    [
      'a Railpack apt list on any other service',
      (m) => (byName(m, 'fixora-worker').variables.RAILPACK_DEPLOY_APT_PACKAGES = 'ffmpeg'),
      'RAILWAY_VARIABLE_UNKNOWN fixora-worker',
    ],
    [
      'an R2 bucket on the AI worker without its two sealed credentials named (seal, then apply)',
      (m) => (byName(m, 'fixora-ai-worker').sealedVariables = ['DIAGNOSIS_ANTHROPIC_API_KEY']),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a partial storage set on the AI worker',
      (m) => delete byName(m, 'fixora-ai-worker').variables.STORAGE_SIGNED_URL_TTL_SECONDS,
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a partial processing set on the AI worker',
      (m) => delete byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING_FRAME_COUNT,
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a processing job bound shorter than five steps',
      (m) =>
        (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS = '899999'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a read link longer than the store link lifetime',
      (m) =>
        (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING_READ_LINK_SECONDS = '901'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'processing switched on with an AI provider selected (FIX-DIAG-009 D-5)',
      (m) => {
        const v = byName(m, 'fixora-ai-worker').variables;
        v.DIAGNOSIS_PROCESSING = 'on';
        v.DIAGNOSIS_AI_PROVIDER = 'anthropic';
      },
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'processing switched on without the media limits',
      (m) => {
        const v = byName(m, 'fixora-ai-worker').variables;
        v.DIAGNOSIS_PROCESSING = 'on';
        for (const key of Object.keys(v)) {
          if (key.startsWith('DIAGNOSIS_MEDIA_')) Reflect.deleteProperty(v, key);
        }
      },
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'more than one ai-media job at once on 512 MiB (review m14)',
      (m) => (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING_CONCURRENCY = '2'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a local-development tool directory in a deployed manifest (review m3)',
      (m) => (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING_TOOL_DIR = '/opt/x'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a short edge above the long edge (review m12)',
      (m) =>
        (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE =
          '1921'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a switch value the process refuses',
      (m) => (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING = 'yes'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'an R2 credential set as a manifest variable on the API (FIX-VS-002 Part 2)',
      (m) => (byName(m, 'fixora-api').variables.R2_SECRET_KEY = 'x'),
      'RAILWAY_VARIABLE_SEALED fixora-api',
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
      'FIX-FUL-009: a matching switch that is neither true nor false',
      (m) => (byName(m, 'fixora-worker').variables.FULFILLMENT_MATCHING_ENABLED = 'on'),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'FIX-FUL-009: the matching switch on the API, which does not read it',
      (m) => (byName(m, 'fixora-api').variables.FULFILLMENT_MATCHING_ENABLED = 'false'),
      'RAILWAY_VARIABLE_UNKNOWN fixora-api',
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
      'a retention run bound not shorter than its interval (FIX-DATA-007 D10)',
      (m) =>
        Object.assign(byName(m, 'fixora-worker').variables, {
          RETENTION_EXPIRY_INTERVAL_MS: '600000',
          RETENTION_EXPIRY_RUN_BOUND_MS: '600000',
        }),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a retention batch size above the operation limit (FIX-DATA-007 D10)',
      (m) => (byName(m, 'fixora-worker').variables.RETENTION_EXPIRY_BATCH_SIZE = '10001'),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a policy effective-date run bound not shorter than its interval (FIX-RISK-004 D9)',
      (m) =>
        Object.assign(byName(m, 'fixora-worker').variables, {
          POLICY_EFFECTIVE_DATE_INTERVAL_MS: '300000',
          POLICY_EFFECTIVE_DATE_RUN_BOUND_MS: '300000',
        }),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a missing policy effective-date key (FIX-RISK-004 D9)',
      (m) => delete byName(m, 'fixora-worker').variables.POLICY_EFFECTIVE_DATE_INTERVAL_MS,
      'RAILWAY_VARIABLE_MISSING fixora-worker',
    ],
    [
      'a consumer back-off maximum below its base (FIX-ID-004 D16)',
      (m) =>
        Object.assign(byName(m, 'fixora-worker').variables, {
          EVENT_CONSUMER_BACKOFF_BASE_MS: '2000',
          EVENT_CONSUMER_BACKOFF_MAX_MS: '1000',
        }),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'an account deletion run bound not shorter than its interval (FIX-ID-004 D16)',
      (m) =>
        Object.assign(byName(m, 'fixora-worker').variables, {
          ACCOUNT_DELETION_INTERVAL_MS: '60000',
          ACCOUNT_DELETION_RUN_BOUND_MS: '60000',
        }),
      'RAILWAY_VARIABLE_INVALID fixora-worker',
    ],
    [
      'a missing consumer runner key (FIX-ID-004 D16)',
      (m) => delete byName(m, 'fixora-worker').variables.EVENT_CONSUMER_JOB_TIMEOUT_MS,
      'RAILWAY_VARIABLE_MISSING fixora-worker',
    ],
    [
      'a missing retention expiry key (FIX-DATA-007 D10)',
      (m) => delete byName(m, 'fixora-worker').variables.RETENTION_EXPIRY_RUN_BOUND_MS,
      'RAILWAY_VARIABLE_MISSING fixora-worker',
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
    // FIX-DATA-006 D7: the declared backup posture, exactly.
    ['no recovery block', (m) => delete m.recovery, 'RAILWAY_RECOVERY recovery'],
    [
      'a provider backup schedule',
      (m) => (m.recovery.providerBackups = 'daily'),
      'RAILWAY_RECOVERY recovery',
    ],
    ['point-in-time recovery on', (m) => (m.recovery.pitr = true), 'RAILWAY_RECOVERY recovery'],
    [
      'a Production manifest whose API does not seal the migration login (FIX-DEP-003 D-5)',
      (m) => (m.environment.name = 'production'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    ['an unknown recovery key', (m) => (m.recovery.retentionDays = 7), 'RAILWAY_RECOVERY recovery'],
    [
      'another drill',
      (m) => (m.recovery.drill = 'scripts/recovery/other.mjs'),
      'RAILWAY_RECOVERY recovery',
    ],
    ['a recovery list', (m) => (m.recovery = []), 'RAILWAY_RECOVERY recovery'],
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
    [
      'a shared budget that does not name its own environment',
      (m) => (m.budget.shared = ['staging']),
      'RAILWAY_BUDGET budget',
    ],
    [
      'a shared budget naming production',
      (m) => (m.budget.shared = ['development', 'production']),
      'RAILWAY_BUDGET budget',
    ],
    [
      'a shared budget naming an environment twice',
      (m) => (m.budget.shared = ['development', 'staging', 'staging']),
      'RAILWAY_BUDGET budget',
    ],
    [
      'a shared budget of another amount than Staging carries',
      (m) => (m.budget.monthlyDollars = 60),
      'RAILWAY_BUDGET development.json, staging.json',
    ],
    [
      'an environment that is not its file name',
      (m) => (m.environment.name = 'staging'),
      'RAILWAY_ISOLATION development.json',
    ],
    [
      'a production manifest',
      (m) => (m.environment.name = 'production'),
      'RAILWAY_ISOLATION development.json',
    ],
    [
      'another requirement',
      (m) => (m.requirement = 'FIX-DEP-002'),
      'RAILWAY_ISOLATION development.json',
    ],
    [
      'a shared-variable Railway reference',
      (m) => (m.description = `${m.description} ${reference('shared.API_KEY')}`),
      'RAILWAY_ISOLATION development.json',
    ],
    [
      "Staging's project name",
      (m) => (m.project.name = 'Fixora Staging'),
      'RAILWAY_ISOLATION development.json, staging.json',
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
    [
      'a sealed name also set as a manifest variable (FIX-HO-001 D8)',
      (m) => (byName(m, 'fixora-api').variables.STYTCH_ENV = 'test'),
      'RAILWAY_VARIABLE_SEALED fixora-api',
    ],
    [
      'a sealed name the service does not read',
      (m) => byName(m, 'fixora-api').sealedVariables.push('DIAGNOSIS_ANTHROPIC_API_KEY'),
      'RAILWAY_VARIABLE_SEALED fixora-api',
    ],
    [
      'a sealed name listed twice',
      (m) => byName(m, 'fixora-api').sealedVariables.push('STYTCH_SECRET'),
      'RAILWAY_VARIABLE_SEALED fixora-api',
    ],
    [
      'sealedVariables that is not a list of names',
      (m) => (byName(m, 'homeowner-web').sealedVariables = 'PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN'),
      'RAILWAY_VARIABLE_SEALED homeowner-web',
    ],
    [
      'a web template key neither set nor sealed',
      (m) => (byName(m, 'homeowner-web').sealedVariables = []),
      'RAILWAY_VARIABLE_MISSING homeowner-web',
    ],
    [
      'a partial media-limit set (OD-W2-02)',
      (m) => delete byName(m, 'fixora-api').variables.DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS,
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'an upper-case media type (OD-W2-02)',
      (m) =>
        (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES =
          'Image/JPEG,video/mp4'),
      'RAILWAY_VARIABLE_INVALID fixora-ai-worker',
    ],
    [
      'a duplicate media type (OD-W2-02)',
      (m) =>
        (byName(m, 'fixora-api').variables.DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES =
          'image/jpeg,image/jpeg'),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'an empty media type list (OD-W2-02)',
      (m) => (byName(m, 'fixora-api').variables.DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES = ','),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    [
      'sealed variables on a database',
      (m) => (byName(m, 'postgres').sealedVariables = []),
      'RAILWAY_SOURCE_PATH postgres',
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

  test('the budget is $50 a month, monitored, shared with Staging; the workspace is the shared one, no limit', () => {
    const manifest = copy();
    assert.deepEqual(manifest.budget, {
      monthlyDollars: 50,
      enforcement: 'monitored',
      shared: ['development', 'staging'],
    });
    assert.equal(Object.hasOwn(manifest, 'usageLimit'), false);
    assert.equal(manifest.workspace.id, 'eece5d7a-956f-48b0-8eb0-fab7422b1cba');
  });

  test('declares no provider backups and no point-in-time recovery, and names the drill (FIX-DATA-006 D7)', () => {
    for (const manifest of [
      copy(),
      JSON.parse(readFileSync(join(repoRoot, 'deploy/railway/staging.json'), 'utf8')),
    ]) {
      assert.deepEqual(manifest.recovery, {
        providerBackups: 'none',
        pitr: false,
        drill: 'scripts/recovery/restore-drill.mjs',
      });
      assert.ok(existsSync(join(repoRoot, manifest.recovery.drill)));
    }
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

describe('a secret the owner seals never sits in a manifest, by its name (FIX-VS-012 Part 2b review)', () => {
  // the names the sections declare today; section-secrets.test.mjs compares them with the sections
  const SECRET_KEYS = [
    'DATABASE_MIGRATION_URL',
    'DIAGNOSIS_ANTHROPIC_API_KEY',
    'EMAIL_PROVIDER_SECRET',
    'EMAIL_PROVIDER_WEBHOOK_SECRET',
    'ENGAGEMENT_UNSUBSCRIBE_SIGNING_KEYS',
    'INTEGRATION_SECRET_TEST_RECEIVER',
    'LABEL_READING_PROVIDER_API_KEY',
    'PAYMENT_PROVIDER_SECRET',
    'PAYMENT_WEBHOOK_SECRET',
    'R2_ACCESS_KEY',
    'R2_SECRET_KEY',
    'STYTCH_SECRET',
  ];

  test('the list is read from the configuration sections', () => {
    assert.deepEqual([...declaredSecretKeys(repoRoot)].sort(), SECRET_KEYS);
  });

  test('every declared secret is refused as a variable on every service that reads it, in every environment, also when it is no longer listed as sealed', () => {
    const covered = new Set();
    for (const environment of ['development', 'staging', 'production']) {
      const scoped = loadContext(repoRoot, { environment });
      const committed = scoped.manifests.find((m) => m.fileName === `${environment}.json`).manifest;
      for (const { name } of committed.services) {
        for (const key of SECRET_KEYS) {
          if (scoped.keys.get(name)?.allowed.has(key) !== true) continue;
          const manifest = structuredClone(committed);
          const service = byName(manifest, name);
          service.sealedVariables = (service.sealedVariables ?? []).filter((n) => n !== key);
          service.variables[key] = 'a plain value of no known shape';
          const found = checkManifest(manifest, scoped).filter(
            (item) => item.code === 'RAILWAY_VARIABLE_SECRET',
          );
          assert.deepEqual(
            found.map((item) => [item.service, item.message]),
            [[name, `${key} is a secret the owner seals, never a plain variable`]],
            `${environment} ${name} ${key}`,
          );
          covered.add(key);
        }
      }
    }
    assert.deepEqual([...covered].sort(), SECRET_KEYS);
  });

  test('a mark is seen however it is spaced; one outside the entry of its key refuses the file', () => {
    const section = (entry, before = '') =>
      `${before}\nexport const s = defineSection('s', {\n  PLAIN: field.string(),\n  ${entry}\n});\n`;
    const read = (text) => secretKeysOf(text, 'a/config.ts');
    assert.deepEqual(read(section('A_KEY: field.string({ owner: O }).secret(),')), ['A_KEY']);
    assert.deepEqual(read(section('A_KEY: field.string().secret (),')), ['A_KEY']);
    assert.deepEqual(read(section('A_KEY: field.string()\n    .secret()\n    .optional(),')), [
      'A_KEY',
    ]);
    // a comment marks nothing
    assert.deepEqual(
      read(section('A_KEY: field.string(), // not .secret()', '/* .secret() */')),
      [],
    );
    const shared = 'const shared = field.string().secret();';
    const refused = /^Error: a\/config\.ts marks a secret outside the entry of its key/;
    assert.throws(() => read(section('A_KEY: shared.optional(),', shared)), refused);
    // the two addresses are shared fields with a rule of their own, and no more than those
    assert.deepEqual(read(section('REDIS_URL: shared,', shared)), []);
    assert.throws(
      () => read(section('REDIS_URL: shared,\n  A_KEY: other,', `${shared}\n${shared}`)),
      refused,
    );
  });
});

describe('nothing in a manifest goes unread', () => {
  const committed = (environment) =>
    JSON.parse(readFileSync(join(repoRoot, `deploy/railway/${environment}.json`), 'utf8'));
  const unknown = (manifest, scoped) =>
    checkManifest(manifest, scoped)
      .filter((item) => item.code === 'RAILWAY_FIELD_UNKNOWN')
      .map((item) => [item.service, item.message]);

  for (const environment of ['development', 'staging', 'production']) {
    test(`${environment}: a field no rule knows is refused at every level, and its value is not shown`, () => {
      const scoped = loadContext(repoRoot, { environment });
      assert.deepEqual(unknown(committed(environment), scoped), []);
      const manifest = committed(environment);
      const api = byName(manifest, 'fixora-api');
      manifest.extra = 'CANARY';
      manifest.project.extra = 'CANARY';
      api.env = { ANY: 'CANARY' };
      api.deploy.extra = 'CANARY';
      api['CANARY value'] = 1;
      const found = unknown(manifest, scoped);
      assert.deepEqual(found.sort(), [
        ['fixora-api', 'an unusual name is not a field of services[]'],
        ['fixora-api', 'env is not a field of services[]'],
        ['fixora-api', 'extra is not a field of services[].deploy'],
        ['manifest', 'extra is not a field of a manifest'],
        ['manifest', 'extra is not a field of project'],
      ]);
    });
  }

  test('a name given twice in one object is refused, however it is written', () => {
    const read = (text) => parseManifest(text, 'm.json');
    assert.deepEqual(read('{"a":[{"b":1},{"b":2}],"c":{"b":"b"}}'), {
      a: [{ b: 1 }, { b: 2 }],
      c: { b: 'b' },
    });
    assert.throws(() => read('{"v":{"KEY":"x","KEY":"y"}}'), /^Error: m\.json gives KEY twice$/);
    assert.throws(() => read('{"KEY":{"a":[1]},"\\u004bEY":2}'), /gives KEY twice/);
    // a value that looks like a name is none
    assert.deepEqual(read('{"a":"\\"a\\":","b":["a","a"]}'), { a: '"a":', b: ['a', 'a'] });
    assert.throws(() => read('{'), /^Error: m\.json cannot be read as JSON$/);
  });

  test('the checked files and the file of a run are both read that way', () => {
    const dir = mkdtempSync(join(tmpdir(), 'manifest-twice-'));
    mkdirSync(join(dir, 'deploy', 'railway'), { recursive: true });
    writeFileSync(join(dir, 'deploy', 'railway', 'staging.json'), '{"a":1,"a":2}');
    assert.throws(() => loadManifests(dir), /staging\.json gives a twice/);
    const lines = [];
    const code = main(['plan', '--environment', 'staging'], {
      root: dir,
      out: (line) => lines.push(line),
    });
    assert.deepEqual([code, lines.length], [2, 1]);
    assert.match(lines[0], /ERROR the manifest gives a twice$/);
  });
});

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
        environments: { edges: [{ node: { id: 'e1', name: 'one' } }, { node: { id: 'e2' } }] },
        services: { edges: [] },
      }),
      {
        workspace: 'w',
        project: 'p',
        name: 'n',
        environments: ['e1', 'e2'],
        environmentNames: { e1: 'one', e2: undefined },
      },
    );
    assert.deepEqual(linkedIds({ id: 'p', environment: { id: 'e' } }), {
      workspace: undefined,
      project: 'p',
      name: undefined,
      environments: [],
      environmentNames: {},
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

  test('refuses a database entry without its template cleanly, before any CLI call', () => {
    const manifest = copy(IDS);
    delete byName(manifest, 'postgres').template;
    const fake = fakeRailway(appliedState(copy(IDS)));
    const result = run('plan', manifest, fake);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /RAILWAY_SOURCE_PATH postgres: type is not the postgres template/);
    assert.deepEqual(fake.calls, [], 'the rules run before the link');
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
      /FAIL homeowner-web \(nawazcoded\.me\), technician-web \(fixora-technician\.nawazcoded\.me\), operations-web \(fixora-operations\.nawazcoded\.me\), contractor-web \(fixora-contractor\.nawazcoded\.me\), management-web \(fixora-management\.nawazcoded\.me\), fixora-api \(fixora-api\.nawazcoded\.me\): the live custom domain's target port is not the declared one/,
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
      'binding Operations while its access mechanism is open (the baseline is opened below)',
      (edge) => edge,
      'CLOUDFLARE_ACCESS_UNRESOLVED',
    ],
  ]) {
    test(`apply calls nothing ${label}`, () => {
      const edge = edgeConfig();
      change(edge);
      // the access mechanism of Operations is decided in the committed baseline (FIX-SEC-005 Part 3b):
      // the case opens it again
      const baseline = JSON.parse(
        readFileSync(join(repoRoot, 'platform/security/edge/baseline.json'), 'utf8'),
      );
      if (code === 'CLOUDFLARE_ACCESS_UNRESOLVED') {
        baseline.roles.find((entry) => entry.role === 'operations-web').accessMechanism = {
          unresolved: 'OD-SEC-002-06',
        };
      }
      const fake = fakeRailway(emptyState());
      const result = run('apply', copy(IDS), fake, { config: edge, baseline });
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

  describe('sealed variables (FIX-HO-001 D8)', () => {
    const SEALED_VALUE = 'fixture-sealed-value-never-printed';
    /** Sets the owner's sealed variables of `name` live, as Railway stores them. */
    const seal = (state, name, keys) => {
      const id = state.services.find((service) => service.name === name).id;
      for (const key of keys) state.config.services[id].variables[key] = { value: SEALED_VALUE };
    };
    const unseal = (state, name, keys) => {
      const id = state.services.find((service) => service.name === name).id;
      for (const key of keys) Reflect.deleteProperty(state.config.services[id].variables, key);
    };
    const STYTCH_KEYS = ['STYTCH_PROJECT_ID', 'STYTCH_SECRET', 'STYTCH_ENV'];

    test('a live sealed variable is neither unknown nor drift, and its value is never read', () => {
      const state = appliedState(copy(IDS));
      seal(state, 'fixora-api', STYTCH_KEYS);
      seal(state, 'homeowner-web', ['PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN']);
      const result = liveFindings(state);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.output.includes(SEALED_VALUE), false);
    });

    test('absent while the provider is unselected or none: no finding', () => {
      const manifest = copy(IDS);
      byName(manifest, 'fixora-api').variables.AUTH_PROVIDER = 'unselected';
      byName(manifest, 'homeowner-web').variables.PUBLIC_AUTH_PROVIDER = 'none';
      const state = appliedState(manifest);
      unseal(state, 'fixora-api', STYTCH_KEYS);
      unseal(state, 'homeowner-web', ['PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN']);
      const result = run('verify', manifest, fakeRailway(state));
      assert.equal(result.code, 0, result.output);
    });

    test('absent while AUTH_PROVIDER is stytch: drift per missing name', () => {
      const manifest = copy(IDS);
      assert.equal(byName(manifest, 'fixora-api').variables.AUTH_PROVIDER, 'stytch');
      const state = appliedState(manifest);
      unseal(state, 'fixora-api', ['STYTCH_PROJECT_ID', 'STYTCH_SECRET']);
      const fake = fakeRailway(state);
      const result = run('verify', manifest, fake);
      assert.equal(result.code, 1);
      for (const key of ['STYTCH_PROJECT_ID', 'STYTCH_SECRET']) {
        assert.ok(
          result.output.includes(
            `RAILWAY_DRIFT fixora-api: sealed variable ${key} is not set while AUTH_PROVIDER is stytch`,
          ),
          `${key} in ${result.output}`,
        );
      }
      assert.equal(result.output.includes('sealed variable STYTCH_ENV'), false);
      seal(state, 'fixora-api', STYTCH_KEYS);
      const sealed = run('verify', manifest, fakeRailway(state));
      assert.equal(sealed.code, 0, sealed.output);
    });

    test('a sealed name another selector lists follows that selector only: the email webhook secret may be absent while EMAIL_PROVIDER is none and AUTH_PROVIDER is stytch (FIX-ENG-006)', () => {
      const EMAIL_KEY = 'EMAIL_PROVIDER_WEBHOOK_SECRET';
      const manifest = copy(IDS);
      const api = byName(manifest, 'fixora-api');
      assert.equal(api.variables.AUTH_PROVIDER, 'stytch');
      api.variables.EMAIL_PROVIDER = 'none';
      if (!api.sealedVariables.includes(EMAIL_KEY)) api.sealedVariables.push(EMAIL_KEY);
      const state = appliedState(manifest);
      unseal(state, 'fixora-api', [EMAIL_KEY]);
      const off = run('verify', manifest, fakeRailway(state));
      assert.equal(off.code, 0, off.output);
      // switched on, the same absence is drift, named for its own selector
      api.variables.EMAIL_PROVIDER = 'resend';
      const onState = appliedState(manifest);
      unseal(onState, 'fixora-api', [EMAIL_KEY]);
      const on = run('verify', manifest, fakeRailway(onState));
      assert.equal(on.code, 1);
      assert.ok(
        on.output.includes(
          `RAILWAY_DRIFT fixora-api: sealed variable ${EMAIL_KEY} is not set while EMAIL_PROVIDER is resend`,
        ),
        on.output,
      );
      // and a Stytch secret is still required by AUTH_PROVIDER
      const stytchState = appliedState(manifest);
      unseal(stytchState, 'fixora-api', ['STYTCH_SECRET']);
      const stytch = run('verify', manifest, fakeRailway(stytchState));
      assert.ok(
        stytch.output.includes(
          'RAILWAY_DRIFT fixora-api: sealed variable STYTCH_SECRET is not set while AUTH_PROVIDER is stytch',
        ),
        stytch.output,
      );
    });

    test('the payment provider ships merged and off: unselected on the API and the worker, the keys sealed by name only, and required live only with stripe (FIX-COM-006 Part 2)', () => {
      for (const file of ['development.json', 'staging.json']) {
        const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy', 'railway', file), 'utf8'));
        const shippedApi = byName(shipped, 'fixora-api');
        const shippedWorker = byName(shipped, 'fixora-worker');
        assert.equal(shippedApi.variables.PAYMENT_PROVIDER, 'unselected', file);
        assert.equal(shippedWorker.variables.PAYMENT_PROVIDER, 'unselected', file);
        for (const name of [
          'PAYMENT_PROVIDER_SECRET',
          'PAYMENT_WEBHOOK_SECRET',
          'PAYMENT_PUBLISHABLE_KEY',
        ]) {
          assert.ok(shippedApi.sealedVariables.includes(name), `${file} api seals ${name}`);
          assert.equal(Object.hasOwn(shippedApi.variables, name), false, `${file} ${name}`);
        }
        // the worker seals the server key and the publishable key the owner set on it (2026-12-02),
        // never the webhook secret: it receives no webhook
        assert.ok(shippedWorker.sealedVariables.includes('PAYMENT_PROVIDER_SECRET'), file);
        assert.ok(shippedWorker.sealedVariables.includes('PAYMENT_PUBLISHABLE_KEY'), file);
        assert.equal(shippedWorker.sealedVariables.includes('PAYMENT_WEBHOOK_SECRET'), false);
      }
      const KEY = 'PAYMENT_WEBHOOK_SECRET';
      const manifest = copy(IDS);
      const api = byName(manifest, 'fixora-api');
      api.variables.PAYMENT_PROVIDER = 'unselected';
      if (!api.sealedVariables.includes(KEY)) api.sealedVariables.push(KEY);
      const state = appliedState(manifest);
      unseal(state, 'fixora-api', [KEY]);
      const off = run('verify', manifest, fakeRailway(state));
      assert.equal(off.code, 0, off.output);
      api.variables.PAYMENT_PROVIDER = 'stripe';
      const onState = appliedState(manifest);
      unseal(onState, 'fixora-api', [KEY]);
      const on = run('verify', manifest, fakeRailway(onState));
      assert.equal(on.code, 1);
      assert.ok(
        on.output.includes(
          `RAILWAY_DRIFT fixora-api: sealed variable ${KEY} is not set while PAYMENT_PROVIDER is stripe`,
        ),
        on.output,
      );
    });

    test('label reading ships merged and off: none everywhere, its own sealed key slot, and on only with its limits and Redis (FIX-DIAG-013 step 3)', () => {
      const KEY = 'LABEL_READING_PROVIDER_API_KEY';
      for (const file of ['development.json', 'staging.json', 'production.json']) {
        const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy', 'railway', file), 'utf8'));
        const api = byName(shipped, 'fixora-api');
        assert.equal(api.variables.LABEL_READING_PROVIDER, 'none', file);
        // while it is off nobody decided a limit, and the API holds no Redis address
        for (const name of [KEY, ...LABEL_READING_REQUIRED_KEYS, ...LABEL_READING_DAY_LIMIT_KEYS]) {
          assert.equal(Object.hasOwn(api.variables, name), false, `${file} ${name}`);
        }
        assert.equal(api.sealedVariables.includes(KEY), file !== 'production.json', file);
        // two keys, one per service: neither can spend the other's limit
        const worker = byName(shipped, 'fixora-ai-worker');
        assert.equal((worker.sealedVariables ?? []).includes(KEY), false, file);
        assert.equal(api.sealedVariables.includes('DIAGNOSIS_ANTHROPIC_API_KEY'), false, file);
      }
      const manifest = copy(IDS);
      const api = byName(manifest, 'fixora-api');
      api.variables.LABEL_READING_PROVIDER = 'none';
      if (!api.sealedVariables.includes(KEY)) api.sealedVariables.push(KEY);
      const offState = appliedState(manifest);
      unseal(offState, 'fixora-api', [KEY]);
      const off = run('verify', manifest, fakeRailway(offState));
      assert.equal(off.code, 0, off.output);

      api.variables.LABEL_READING_PROVIDER = 'anthropic';
      const values = {
        REDIS_URL: reference('redis.REDIS_URL'),
        LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: '20000000',
        LABEL_READING_RATE_LIMIT: '7',
        LABEL_READING_RATE_WINDOW_MS: '60000',
      };
      assert.deepEqual([...LABEL_READING_REQUIRED_KEYS].sort(), Object.keys(values).sort());
      for (const missing of LABEL_READING_REQUIRED_KEYS) {
        Object.assign(api.variables, values);
        Reflect.deleteProperty(api.variables, missing);
        const half = run('verify', manifest, fakeRailway(appliedState(manifest)));
        assert.notEqual(half.code, 0);
        assert.ok(
          half.output.includes(`LABEL_READING_PROVIDER is on without ${missing} (`),
          half.output,
        );
      }
      Object.assign(api.variables, values);
      const onState = appliedState(manifest);
      const on = run('verify', manifest, fakeRailway(onState));
      assert.equal(on.code, 0, on.output);
      unseal(onState, 'fixora-api', [KEY]);
      const unsealed = run('verify', manifest, fakeRailway(onState));
      assert.equal(unsealed.code, 1);
      assert.ok(
        unsealed.output.includes(
          `RAILWAY_DRIFT fixora-api: sealed variable ${KEY} is not set while LABEL_READING_PROVIDER is anthropic`,
        ),
        unsealed.output,
      );
    });

    test('the label photo is offered only where the API reads labels: off everywhere today (FIX-HO-023 D-1)', () => {
      for (const file of ['development.json', 'staging.json', 'production.json']) {
        const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy', 'railway', file), 'utf8'));
        assert.equal(byName(shipped, 'homeowner-web').variables.PUBLIC_LABEL_PHOTO, 'off', file);
      }
      const manifest = copy(IDS);
      byName(manifest, 'homeowner-web').variables.PUBLIC_LABEL_PHOTO = 'on';
      const alone = run('verify', manifest, fakeRailway(appliedState(manifest)));
      assert.notEqual(alone.code, 0);
      assert.ok(
        alone.output.includes('homeowner-web: PUBLIC_LABEL_PHOTO is on while'),
        alone.output,
      );
      byName(manifest, 'fixora-api').variables.LABEL_READING_PROVIDER = 'anthropic';
      assert.deepEqual(checkLabelPhoto(manifest), []);
    });

    test('the technician label photo needs the API reader and Development: off everywhere today (FIX-TECH-023 D-1)', () => {
      for (const file of ['development.json', 'staging.json', 'production.json']) {
        const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy', 'railway', file), 'utf8'));
        assert.equal(byName(shipped, 'technician-web').variables.PUBLIC_LABEL_PHOTO, 'off', file);
        byName(shipped, 'technician-web').variables.PUBLIC_LABEL_PHOTO = 'on';
        byName(shipped, 'fixora-api').variables.LABEL_READING_PROVIDER = 'none';
        const outside = file === 'development.json' ? 0 : 1;
        assert.equal(checkLabelPhoto(shipped).length, 1 + outside, file);
        byName(shipped, 'fixora-api').variables.LABEL_READING_PROVIDER = 'anthropic';
        assert.equal(checkLabelPhoto(shipped).length, outside, file);
      }
    });

    test('the scripted partner ships merged and off: off everywhere, its secret by name only and never in Production, and needed live in either mode (FIX-VS-012 Part 2b)', () => {
      const SWITCH = 'INTEGRATION_SCRIPTED_PARTNER';
      const KEY = 'INTEGRATION_SECRET_TEST_RECEIVER';
      const BOTH = ['fixora-api', 'fixora-worker'];
      for (const file of ['development.json', 'staging.json', 'production.json']) {
        const shipped = JSON.parse(readFileSync(join(repoRoot, 'deploy', 'railway', file), 'utf8'));
        for (const service of shipped.services) {
          const wanted = BOTH.includes(service.name);
          const label = `${file} ${service.name}`;
          assert.equal(service.variables?.[SWITCH], wanted ? 'off' : undefined, label);
          assert.equal(Object.hasOwn(service.variables ?? {}, KEY), false, label);
          assert.equal(
            (service.sealedVariables ?? []).includes(KEY),
            wanted && file !== 'production.json',
            label,
          );
        }
      }
      for (const name of BOTH) {
        const manifest = copy(IDS);
        const service = byName(manifest, name);
        service.sealedVariables ??= [];
        if (!service.sealedVariables.includes(KEY)) service.sealedVariables.push(KEY);
        service.variables[SWITCH] = 'off';
        const offState = appliedState(manifest);
        unseal(offState, name, [KEY]);
        const off = run('verify', manifest, fakeRailway(offState));
        assert.equal(off.code, 0, off.output);
        for (const value of ['answering', 'down']) {
          service.variables[SWITCH] = value;
          const state = appliedState(manifest);
          const on = run('verify', manifest, fakeRailway(state));
          assert.equal(on.code, 0, on.output);
          unseal(state, name, [KEY]);
          const unsealed = run('verify', manifest, fakeRailway(state));
          assert.equal(unsealed.code, 1);
          assert.ok(
            unsealed.output.includes(
              `RAILWAY_DRIFT ${name}: sealed variable ${KEY} is not set while ${SWITCH} is ${value}`,
            ),
            unsealed.output,
          );
        }
        service.variables[SWITCH] = 'on';
        const unknown = run('verify', manifest, fakeRailway(appliedState(manifest)));
        assert.notEqual(unknown.code, 0);
        assert.ok(
          unknown.output.includes(`${SWITCH} must be off, answering or down`),
          unknown.output,
        );
      }
    });

    const AI_KEY = 'DIAGNOSIS_ANTHROPIC_API_KEY';

    test('the AI provider ships merged and off in both environments: none, with the sealed key slot named (FIX-DIAG-007 Part 2)', () => {
      for (const file of ['development.json', 'staging.json']) {
        const manifest = JSON.parse(
          readFileSync(join(repoRoot, 'deploy', 'railway', file), 'utf8'),
        );
        const worker = byName(manifest, 'fixora-ai-worker');
        assert.equal(worker.variables.DIAGNOSIS_AI_PROVIDER, 'none', file);
        // FIX-DIAG-009 D-15: and the two R2 credentials the owner seals before the switch goes on
        assert.deepEqual(worker.sealedVariables, [AI_KEY, 'R2_ACCESS_KEY', 'R2_SECRET_KEY'], file);
        assert.equal(Object.hasOwn(worker.variables, AI_KEY), false, file);
        // no version id is a deployed variable: the worker reads the active AI rollout (FIX-DIAG-011)
        for (const key of [
          'DIAGNOSIS_AI_MODEL_VERSION_ID',
          'DIAGNOSIS_AI_PROMPT_VERSION_ID',
          'DIAGNOSIS_AI_RULE_VERSION_ID',
        ]) {
          assert.equal(Object.hasOwn(worker.variables, key), false, `${file} ${key}`);
        }
      }
    });

    test('the AI key absent live while DIAGNOSIS_AI_PROVIDER is none: no finding (merged and off)', () => {
      const manifest = copy(IDS);
      assert.equal(byName(manifest, 'fixora-ai-worker').variables.DIAGNOSIS_AI_PROVIDER, 'none');
      const state = appliedState(manifest);
      unseal(state, 'fixora-ai-worker', [AI_KEY]);
      const result = run('verify', manifest, fakeRailway(state));
      assert.equal(result.code, 0, result.output);
    });

    test('the AI key absent while DIAGNOSIS_AI_PROVIDER is anthropic: drift, the service would refuse to start', () => {
      const manifest = copy(IDS);
      byName(manifest, 'fixora-ai-worker').variables.DIAGNOSIS_AI_PROVIDER = 'anthropic';
      const state = appliedState(manifest);
      unseal(state, 'fixora-ai-worker', [AI_KEY]);
      const result = run('verify', manifest, fakeRailway(state));
      assert.equal(result.code, 1);
      assert.ok(
        result.output.includes(
          `RAILWAY_DRIFT fixora-ai-worker: sealed variable ${AI_KEY} is not set while DIAGNOSIS_AI_PROVIDER is anthropic`,
        ),
        result.output,
      );
      seal(state, 'fixora-ai-worker', [AI_KEY]);
      const sealed = run('verify', manifest, fakeRailway(state));
      assert.equal(sealed.code, 0, sealed.output);
    });

    const R2_KEYS = ['R2_ACCESS_KEY', 'R2_SECRET_KEY'];

    /** The manifest with processing switched on for the AI worker. */
    const switchedOn = () => {
      const manifest = copy(IDS);
      byName(manifest, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING = 'on';
      return manifest;
    };

    test('FIX-DIAG-009 M5: with processing off, the R2 credentials absent live are not drift (seal any time)', () => {
      const manifest = copy(IDS);
      assert.equal(byName(manifest, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING, 'off');
      const state = appliedState(manifest);
      unseal(state, 'fixora-ai-worker', [...R2_KEYS, AI_KEY]);
      const result = run('verify', manifest, fakeRailway(state));
      assert.equal(result.code, 0, result.output);
    });

    test('FIX-DIAG-009 M5: with processing on, drift on the two R2 names only, never the AI key', () => {
      const manifest = switchedOn();
      const state = appliedState(manifest);
      unseal(state, 'fixora-ai-worker', [...R2_KEYS, AI_KEY]);
      const result = run('verify', manifest, fakeRailway(state));
      assert.equal(result.code, 1);
      for (const key of R2_KEYS) {
        assert.ok(
          result.output.includes(
            `RAILWAY_DRIFT fixora-ai-worker: sealed variable ${key} is not set while DIAGNOSIS_PROCESSING is on`,
          ),
          result.output,
        );
      }
      assert.equal(result.output.includes(`sealed variable ${AI_KEY}`), false, result.output);
      seal(state, 'fixora-ai-worker', R2_KEYS);
      assert.equal(run('verify', manifest, fakeRailway(state)).code, 0);
    });

    test('FIX-DIAG-009 M5: the storage values and settings apply before the seal; only switching on waits for it', () => {
      const manifest = copy(IDS);
      const state = appliedState(manifest);
      // the AI worker as it runs today: configured, without storage, the R2 credentials not sealed
      const id = state.services.find((service) => service.name === 'fixora-ai-worker').id;
      for (const key of ['R2_ACCOUNT_ID', 'R2_BUCKET', 'STORAGE_SIGNED_URL_TTL_SECONDS']) {
        Reflect.deleteProperty(state.config.services[id].variables, key);
      }
      unseal(state, 'fixora-ai-worker', R2_KEYS);
      // the fake would otherwise play the owner sealing the names at the first edit
      const plain = run('apply', manifest, fakeRailway(state, { ownerSeals: false }));
      assert.equal(plain.code, 0, plain.output);
      // switching on before the seal is refused, and nothing is edited
      const before = fakeRailway(state, { ownerSeals: false });
      const refused = run('apply', switchedOn(), before);
      assert.equal(refused.code, 1, refused.output);
      assert.match(
        refused.output,
        /seal first: fixora-ai-worker \(R2_ACCESS_KEY, R2_SECRET_KEY\) not set live/,
      );
      assert.equal(
        before.calls.some((args) => args[0] === 'environment' && args[1] === 'edit'),
        false,
        'nothing was edited',
      );
      assert.equal(refused.output.includes(SEALED_VALUE), false);
      seal(state, 'fixora-ai-worker', R2_KEYS);
      const after = run('apply', switchedOn(), fakeRailway(state));
      assert.equal(after.code, 0, after.output);
      assert.equal(run('verify', switchedOn(), fakeRailway(state)).code, 0);
    });

    test('review m-E: the AI provider selected demands its own key only, never the R2 credentials', () => {
      const manifest = copy(IDS);
      byName(manifest, 'fixora-ai-worker').variables.DIAGNOSIS_AI_PROVIDER = 'anthropic';
      const state = appliedState(manifest);
      unseal(state, 'fixora-ai-worker', [...R2_KEYS]);
      const result = run('verify', manifest, fakeRailway(state));
      assert.equal(result.output.includes('sealed variable R2_'), false, result.output);
    });

    test('the AI key as a manifest variable is refused (a sealed value never sits in a manifest)', () => {
      const manifest = copy(IDS);
      byName(manifest, 'fixora-ai-worker').variables[AI_KEY] = 'x';
      const result = run('verify', manifest, fakeRailway(appliedState(manifest)));
      assert.equal(result.code, 1);
      assert.match(result.output, /RAILWAY_VARIABLE_SEALED fixora-ai-worker/);
    });

    test('absent while PUBLIC_AUTH_PROVIDER is stytch live: drift on the web client', () => {
      const state = appliedState(copy(IDS));
      unseal(state, 'homeowner-web', ['PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN']);
      const result = liveFindings(state);
      assert.match(
        result.output,
        /RAILWAY_DRIFT homeowner-web: sealed variable PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN is not set while PUBLIC_AUTH_PROVIDER is stytch/,
      );
    });

    test('plan and apply never write a sealed name', () => {
      const manifest = copy(IDS);
      // the owner has set nothing: whatever apply leaves is what apply wrote
      const fake = fakeRailway(emptyState(), { apiStatus: 'SUCCESS', ownerSeals: false });
      run('apply', manifest, fake);
      const api = fake.state.services.find((service) => service.name === 'fixora-api').id;
      const web = fake.state.services.find((service) => service.name === 'homeowner-web').id;
      const apiVariables = Object.keys(fake.state.config.services[api].variables ?? {});
      const webVariables = Object.keys(fake.state.config.services[web].variables ?? {});
      assert.ok(apiVariables.includes('AUTH_PROVIDER'), apiVariables.join(', '));
      assert.ok(webVariables.includes('PUBLIC_AUTH_PROVIDER'), webVariables.join(', '));
      for (const key of STYTCH_KEYS) assert.equal(apiVariables.includes(key), false, key);
      assert.equal(webVariables.includes('PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN'), false);
      const planned = run('plan', manifest, fakeRailway(emptyState()));
      assert.equal(/STYTCH_|PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN/.test(planned.output), false);
      // defence in depth: even a sealed name in variables is skipped by the patch builder
      assert.deepEqual(
        pendingSettings(
          {
            variables: { STYTCH_SECRET: 'x', AUTH_PROVIDER: 'stytch' },
            sealedVariables: ['STYTCH_SECRET'],
          },
          { variables: {} },
          [],
        ),
        [['variables.AUTH_PROVIDER.value', 'stytch']],
      );
    });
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

// ---------------------------------------------------------------------------------------------
// Fixora Staging (FIX-DEP-002)
// ---------------------------------------------------------------------------------------------

describe('deploy/railway/staging.json (FIX-DEP-002)', () => {
  const stagingText = readFileSync(join(repoRoot, 'deploy/railway/staging.json'), 'utf8');
  const stagingContext = loadContext(repoRoot, { environment: 'staging' });
  const staging = (ids) => {
    const manifest = withProcessingOff(JSON.parse(stagingText));
    if (ids) for (const field of Object.keys(ids)) manifest[field].id = ids[field];
    return manifest;
  };
  const STAGING_IDS = Object.freeze({
    workspace: 'ws-test',
    project: 'prj-staging',
    environment: 'env-staging',
  });
  // Staging deploys from main since #130 merged (D6).
  const BRANCH = 'main';
  // The committed manifest carries the provisioned IDs; the unprovisioned state is tested with nulls.
  const UNPROVISIONED = Object.freeze({ project: null, environment: null });
  const PROVISIONED = Object.freeze({
    project: 'd3f6af9e-bfff-4970-90ca-c711ca8d2613',
    environment: '87749323-a83b-45ef-9d1b-5f3b90aa6a39',
  });
  const stagingFindings = (manifest, scoped = stagingContext) =>
    checkManifest(manifest, { ...scoped }).map((item) => `${item.code} ${item.service}`);
  // The committed files hold the approved binding, applied live (D7); the state before it, nothing
  // bound, is derived from them.
  const stagingEdgeText = readFileSync(join(repoRoot, 'deploy/cloudflare/staging.json'), 'utf8');
  const unboundEdge = () => unboundStagingEdge(JSON.parse(stagingEdgeText));
  const unboundContext = loadContext(repoRoot, {
    environment: 'staging',
    edge: { config: unboundEdge() },
  });
  const unboundStaging = (ids) => unboundStagingManifest(staging(ids));
  /** The API's CORS value once the three Staging web roles are bound. */
  const STAGING_CORS = ['homeowner-web', 'technician-web', 'contractor-web']
    .map((role) => `https://${STAGING_HOSTS[role]}`)
    .join(',');
  const linkDir = linkDirOf(repoRoot, 'staging');
  const rootRecord = Object.freeze({
    project: 'prj-dev-linked',
    environment: 'env-dev-linked',
    name: 'Fixora Development',
  });
  /** A fake whose `link` writes the record for the Staging link directory, the root already linked. */
  const stagingFake = (state, options = {}) =>
    fakeRailway(state, {
      linked: STAGING_IDS,
      recordDir: linkDir,
      preset: { [repoRoot]: rootRecord },
      names: { project: 'Fixora Staging', environment: 'staging' },
      ...options,
    });
  const runStaging = (mode, manifest, fake, edge = {}) =>
    run(mode, manifest, fake, edge, ['--environment', 'staging']);

  test('satisfies every rule, with the provisioned Fixora Staging IDs (null before provisioning)', () => {
    assert.deepEqual(stagingFindings(staging()), []);
    assert.deepEqual(stagingFindings(staging(UNPROVISIONED)), []);
    // And unbound, against the unbound edge.
    assert.deepEqual(stagingFindings(unboundStaging(), unboundContext), []);
    assert.deepEqual(stagingFindings(unboundStaging(UNPROVISIONED), unboundContext), []);
    const manifest = staging();
    assert.deepEqual(
      [manifest.project, manifest.environment],
      [
        { name: 'Fixora Staging', id: PROVISIONED.project },
        { name: 'staging', id: PROVISIONED.environment },
      ],
    );
    assert.equal(manifest.workspace.id, copy().workspace.id, 'the same workspace');
    assert.equal(manifest.requirement, 'FIX-DEP-002');
    assert.match(manifest.description, /synthetic data only/);
  });

  test("is Development's topology with the environment as a parameter, nothing else changed", () => {
    // D2: the only differences are the IDs, the names, the requirement, APP_ENV and PUBLIC_APP_ENV,
    // the source branch (D6) and the binding (D7): each custom domain on the Staging host of its
    // role, the same target port and PORT, and CORS the three Staging web origins; FIX-HO-001 D8
    // adds the homeowner client's PUBLIC_API_BASE_URL, the Staging API domain.
    const expected = copy();
    expected.requirement = 'FIX-DEP-002';
    expected.project = { name: 'Fixora Staging', id: PROVISIONED.project };
    expected.environment = { name: 'staging', id: PROVISIONED.environment };
    for (const service of expected.services) {
      for (const domain of service.customDomains ?? [])
        domain.hostname = STAGING_HOSTS[service.name];
      if (service.source) service.source.branch = BRANCH;
      if (service.variables === undefined) continue;
      for (const key of ['APP_ENV', 'PUBLIC_APP_ENV']) {
        if (service.variables[key] !== undefined) service.variables[key] = 'staging';
      }
      if (service.name === 'fixora-api') {
        service.variables.API_CORS_ALLOWED_ORIGINS = STAGING_CORS;
        // FIX-VS-002 Part 2: each environment's own private bucket (deploy/cloudflare/r2/<env>.json)
        service.variables.R2_BUCKET = 'fixora-staging-private';
      }
      // FIX-ID-006 Part C activation: the worker writes the export sections to the same private bucket
      if (service.name === 'fixora-worker') {
        service.variables.R2_BUCKET = 'fixora-staging-private';
      }
      // FIX-DIAG-009: the AI worker's derived media go to the same private bucket
      if (service.name === 'fixora-ai-worker') {
        service.variables.R2_BUCKET = 'fixora-staging-private';
      }
      // FIX-HO-001 D8, FIX-TECH-001, FIX-CON-001: a client that calls the API uses its own environment's API domain
      if (
        service.name === 'homeowner-web' ||
        service.name === 'technician-web' ||
        service.name === 'contractor-web' ||
        service.name === 'operations-web' ||
        service.name === 'management-web'
      ) {
        service.variables.PUBLIC_API_BASE_URL = `https://${STAGING_HOSTS['fixora-api']}`;
      }
      // FIX-SEC-005 Part 3b: a staff application answers on its own Staging host
      if (service.name === 'operations-web' || service.name === 'management-web') {
        service.variables.STAFF_APP_ORIGIN = `https://${STAGING_HOSTS[service.name]}`;
      }
      // FIX-OPSW-007: the invitation link staff hand over opens on its own environment's contractor app
      if (service.name === 'operations-web') {
        service.variables.PUBLIC_CONTRACTOR_APP_ORIGIN = `https://${STAGING_HOSTS['contractor-web']}`;
      }
      // Invitation acceptance D7 (hand-off H-B): the bounce forwards to its own environment's
      // technician origin.
      if (service.name === 'contractor-web') {
        service.variables.PUBLIC_TECHNICIAN_APP_ORIGIN = `https://${STAGING_HOSTS['technician-web']}`;
      }
    }
    const actual = staging();
    delete expected.description;
    delete actual.description;
    assert.deepEqual(actual, expected);
    assert.deepEqual(actual.budget, copy().budget, 'one shared budget, identical in both');
    // Unbound (before D7): no custom domain, no PORT on a public service and CORS none.
    const unboundExpected = structuredClone(expected);
    for (const service of unboundExpected.services) {
      delete service.customDomains;
      if (service.variables === undefined) continue;
      if (service.name !== 'fixora-worker') delete service.variables.PORT;
      if (service.name === 'fixora-api') service.variables.API_CORS_ALLOWED_ORIGINS = 'none';
    }
    const unbound = unboundStaging();
    delete unbound.description;
    assert.deepEqual(unbound, unboundExpected);
  });

  test('carries no secret-shaped string, and no shared-variable reference', () => {
    for (const line of stagingText.split('\n')) assert.deepEqual(contentFindings(line), [], line);
    assert.doesNotMatch(stagingText, /\{\{\s*shared\./);
  });

  test('keeps the pre-deploy migration bootstrap, as a non-production interim (D5)', () => {
    const api = byName(staging(), 'fixora-api');
    assert.equal(api.deploy.preDeployCommand, PRE_DEPLOY_COMMAND);
    assert.equal(api.variables.DATABASE_URL, reference('postgres.DATABASE_URL'));
  });

  const stagingViolations = [
    [
      'APP_ENV development',
      (m) => (byName(m, 'homeowner-web').variables.APP_ENV = 'development'),
      'RAILWAY_VARIABLE_INVALID homeowner-web',
    ],
    [
      'PUBLIC_APP_ENV development',
      (m) => (byName(m, 'contractor-web').variables.PUBLIC_APP_ENV = 'development'),
      'RAILWAY_VARIABLE_INVALID contractor-web',
    ],
    [
      'CORS origins missing a bound web role',
      (m) =>
        (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS =
          `https://${STAGING_HOSTS['homeowner-web']}`),
      'RAILWAY_CORS fixora-api',
    ],
    [
      'a bound service without its custom domain',
      (m) => delete byName(m, 'contractor-web').customDomains,
      'RAILWAY_INGRESS contractor-web',
    ],
    [
      "Development's environment name",
      (m) => (m.environment.name = 'development'),
      'RAILWAY_ISOLATION staging.json',
    ],
    [
      "Development's requirement",
      (m) => (m.requirement = 'FIX-DEP-001'),
      'RAILWAY_ISOLATION staging.json',
    ],
    [
      "Development's project ID",
      (m) => (m.project.id = copy().project.id),
      'RAILWAY_ISOLATION development.json, staging.json',
    ],
    [
      "Development's environment ID",
      (m) => (m.environment.id = copy().environment.id),
      'RAILWAY_ISOLATION development.json, staging.json',
    ],
    [
      'a shared-variable reference for the database',
      (m) => (byName(m, 'fixora-worker').variables.DATABASE_URL = reference('shared.DATABASE_URL')),
      'RAILWAY_ISOLATION staging.json',
    ],
    [
      'a workspace usage limit',
      (m) => (m.usageLimit = { target: 'workspace', hardDollars: 50 }),
      'RAILWAY_BUDGET budget',
    ],
    [
      'a budget of its own beside the shared one',
      (m) => delete m.budget.shared,
      'RAILWAY_BUDGET development.json, staging.json',
    ],
    ['no recovery block', (m) => delete m.recovery, 'RAILWAY_RECOVERY recovery'],
    ['point-in-time recovery on', (m) => (m.recovery.pitr = true), 'RAILWAY_RECOVERY recovery'],
    [
      'an unknown recovery key',
      (m) => (m.recovery.schedule = 'weekly'),
      'RAILWAY_RECOVERY recovery',
    ],
  ];
  for (const [label, mutate, expected] of stagingViolations) {
    test(`catches ${label}`, () => {
      const manifest = staging();
      mutate(manifest);
      const found = stagingFindings(manifest);
      assert.ok(found.includes(expected), `${expected} in ${found.join('; ')}`);
    });
  }

  // Before the binding (derived from the committed files): nothing bound, so nothing may expose it.
  const unboundViolations = [
    [
      'PORT on fixora-api without a custom domain',
      (m) => (byName(m, 'fixora-api').variables.PORT = '8080'),
      'RAILWAY_PORT fixora-api',
    ],
    [
      'PORT on a web client without a custom domain',
      (m) => (byName(m, 'technician-web').variables.PORT = '8080'),
      'RAILWAY_PORT technician-web',
    ],
    [
      'CORS origins while nothing is bound',
      (m) =>
        (byName(m, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS =
          `https://${STAGING_HOSTS['homeowner-web']}`),
      'RAILWAY_CORS fixora-api',
    ],
    [
      'a custom domain while nothing is bound',
      (m) =>
        (byName(m, 'homeowner-web').customDomains = [
          { hostname: STAGING_HOSTS['homeowner-web'], targetPort: 8080 },
        ]),
      'RAILWAY_INGRESS homeowner-web',
    ],
  ];
  for (const [label, mutate, expected] of unboundViolations) {
    test(`catches ${label}`, () => {
      const manifest = unboundStaging();
      mutate(manifest);
      const found = stagingFindings(manifest, unboundContext);
      assert.ok(found.includes(expected), `${expected} in ${found.join('; ')}`);
    });
  }

  test('FIX-ENG-006 review M-2: the email limits of every environment share one account budget (RAILWAY_EMAIL_BUDGET)', () => {
    const caps = emailSendCapsOf(repoRoot);
    // the caps are the free tier's published limits, read from the section source
    assert.deepEqual(caps, { daily: 100, monthly: 3000 });
    const entries = () => [
      { fileName: 'development.json', manifest: copy() },
      { fileName: 'staging.json', manifest: staging() },
    ];
    assert.deepEqual(
      checkEmailSendBudget(entries(), caps),
      [],
      'the committed manifests set no limit',
    );
    const worker = (entry) => entry.manifest.services.find((s) => s.name === 'fixora-worker');
    const set = (daily, monthly) => {
      const e = entries();
      worker(e[0]).variables.EMAIL_PROVIDER_DAILY_SEND_LIMIT = String(daily[0]);
      worker(e[1]).variables.EMAIL_PROVIDER_DAILY_SEND_LIMIT = String(daily[1]);
      worker(e[0]).variables.EMAIL_PROVIDER_MONTHLY_SEND_LIMIT = String(monthly[0]);
      worker(e[1]).variables.EMAIL_PROVIDER_MONTHLY_SEND_LIMIT = String(monthly[1]);
      return checkEmailSendBudget(e, caps).map(
        (item) => `${item.code} ${item.service} ${item.message}`,
      );
    };
    // at the caps, summed: allowed
    assert.deepEqual(set([60, 40], [2000, 1000]), []);
    // one over, on either period: refused, naming both files and the key, never a value
    const daily = set([60, 41], [2000, 1000]);
    assert.equal(daily.length, 1);
    assert.match(
      daily[0],
      /^RAILWAY_EMAIL_BUDGET development\.json, staging\.json EMAIL_PROVIDER_DAILY_SEND_LIMIT /,
    );
    assert.equal(/\b(60|41)\b/.test(daily[0]), false);
    assert.equal(set([60, 40], [2000, 1001]).length, 1);
    // each environment within the cap alone, over it together
    assert.equal(set([100, 100], [3000, 3000]).length, 2);
    // a value that is not a whole number counts as over
    assert.equal(set(['ten', 1], [1, 1]).length, 1);
    // and checkManifest reports it through the cross-file rules
    const e = entries();
    worker(e[0]).variables.EMAIL_PROVIDER_DAILY_SEND_LIMIT = '100';
    const context = { ...loadContext(repoRoot), manifests: [e[1]] };
    worker(e[1]).variables.EMAIL_PROVIDER_DAILY_SEND_LIMIT = '1';
    assert.ok(
      checkManifest(e[0].manifest, context).some((item) => item.code === 'RAILWAY_EMAIL_BUDGET'),
    );
  });

  test('the cross-file rules name the files, never an ID, and pass the committed pair', () => {
    const entries = () => [
      { fileName: 'development.json', manifest: copy() },
      { fileName: 'staging.json', manifest: staging() },
    ];
    assert.deepEqual(checkManifestSet(entries()), []);
    const same = entries();
    same[1].manifest.project.id = same[0].manifest.project.id;
    const findings = checkManifestSet(same);
    assert.deepEqual(
      findings.map((item) => `${item.code} ${item.service}`),
      ['RAILWAY_ISOLATION development.json, staging.json'],
    );
    assert.equal(JSON.stringify(findings).includes(copy().project.id), false);
    const alone = checkManifestSet([{ fileName: 'development.json', manifest: copy() }]);
    assert.deepEqual(
      alone.map((item) => `${item.code} ${item.service}`),
      ['RAILWAY_BUDGET development.json'],
      'a shared budget naming an environment with no manifest',
    );
  });

  test('once the approved hosts are bound, the bound manifest passes and the unbound one does not', () => {
    const edge = boundStagingEdge(unboundEdge(), JSON.parse(edgeText));
    // The committed files are exactly the approved binding of the unbound state.
    assert.deepEqual(edge, JSON.parse(stagingEdgeText));
    assert.deepEqual(boundStagingManifest(unboundStaging()), staging());
    const scoped = loadContext(repoRoot, { environment: 'staging', edge: { config: edge } });
    assert.deepEqual(stagingFindings(boundStagingManifest(unboundStaging()), scoped), []);
    assert.deepEqual(stagingFindings(staging(), scoped), []);
    const unbound = stagingFindings(unboundStaging(), scoped);
    assert.ok(unbound.includes('RAILWAY_INGRESS fixora-api'), unbound.join('; '));
    assert.ok(unbound.includes('RAILWAY_CORS fixora-api'), unbound.join('; '));
    // And the bound manifest against the unbound edge exposes what nothing binds.
    const early = stagingFindings(staging(), unboundContext);
    assert.ok(early.includes('RAILWAY_INGRESS fixora-api'), early.join('; '));
    assert.ok(early.includes('RAILWAY_CORS fixora-api'), early.join('; '));
    // A Staging binding of a Development hostname is refused.
    const stolen = structuredClone(edge);
    stolen.hosts['fixora-api'] = BOUND['fixora-api'];
    const refused = loadContext(repoRoot, { environment: 'staging', edge: { config: stolen } });
    assert.ok(
      stagingFindings(boundStagingManifest(staging()), refused).includes(
        'RAILWAY_INGRESS fixora-api',
      ),
    );
  });

  test('the link directory: the repository root for development, .railway-link/staging for staging', () => {
    assert.equal(linkDirOf(repoRoot, 'development'), repoRoot);
    assert.equal(linkDirOf(repoRoot, 'staging'), join(repoRoot, LINK_DIR, 'staging'));
    assert.equal(LINK_DIR, '.railway-link');
    assert.match(readFileSync(join(repoRoot, '.gitignore'), 'utf8'), /^\.railway-link\/$/m);
  });

  for (const mode of ['plan', 'apply', 'verify']) {
    test(`${mode} --environment staging refuses with exit 2 and calls nothing while the IDs are null`, () => {
      const fake = stagingFake(emptyState());
      const result = runStaging(mode, staging(UNPROVISIONED), fake);
      assert.equal(result.code, 2, result.output);
      assert.deepEqual(fake.calls, []);
      assert.match(
        result.output,
        /REFUSED the manifest's project, environment ID\(s\) are not set/,
      );
    });
  }

  test('links the Staging link directory, never the root, and plans every call as FIX-DEP-002', () => {
    const fake = stagingFake(emptyState());
    const result = runStaging('plan', staging(STAGING_IDS), fake);
    assert.equal(result.code, 0, result.output);
    const config = JSON.parse(readFileSync(fake.configPath, 'utf8'));
    assert.deepEqual(linkRecord(config, linkDir), {
      project: STAGING_IDS.project,
      environment: STAGING_IDS.environment,
    });
    assert.deepEqual(linkRecord(config, repoRoot), {
      project: rootRecord.project,
      environment: rootRecord.environment,
    });
    const edits = result.lines.filter((line) => line.includes('environment edit'));
    assert.ok(edits.length > 0);
    for (const line of edits) assert.match(line, /--message "FIX-DEP-002 apply [\w-]+"/);
    assert.equal(result.output.includes('FIX-DEP-001'), false);
    // Exactly the four bound Staging custom domains, keyed to Staging, each on its target port.
    const domainLines = result.lines.filter((line) => / railway domain /.test(line));
    assert.deepEqual(
      domainLines.map((line) => line.replace(/^railway-apply PLAN /, '')),
      Object.entries(STAGING_HOSTS).map(
        ([name, host]) =>
          `railway domain ${host} --port 8080 --service ${name} --project ${STAGING_IDS.project} --environment ${STAGING_IDS.environment} --json`,
      ),
    );
    // No domain is planned while nothing is bound.
    const unbound = runStaging('plan', unboundStaging(STAGING_IDS), stagingFake(emptyState()), {
      config: unboundEdge(),
    });
    assert.equal(unbound.code, 0, unbound.output);
    assert.equal(/railway domain /.test(unbound.output), false);
  });

  test('apply then verify on Staging pass, with every edit keyed to Staging', () => {
    const fake = stagingFake(emptyState());
    const applied = runStaging('apply', staging(STAGING_IDS), fake);
    assert.equal(applied.code, 0, applied.output);
    for (const args of fake.calls.filter(isEdit)) {
      assert.equal(args[args.indexOf('--environment') + 1], STAGING_IDS.environment);
      assert.equal(args[args.indexOf('--message') + 1].startsWith('FIX-DEP-002 apply '), true);
    }
    const verified = runStaging('verify', staging(STAGING_IDS), stagingFake(fake.state));
    assert.equal(verified.code, 0, verified.output);
  });

  test('refuses (exit 2) when the link changed the repository root record, naming how to re-link it', () => {
    // A CLI that keyed the link by the repository root would overwrite Development's link.
    const fake = stagingFake(emptyState(), { recordDir: repoRoot });
    const result = runStaging('plan', staging(STAGING_IDS), fake);
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /changed the repository root's CLI link record/);
    assert.match(result.output, /node scripts\/railway\/apply\.mjs plan from the repository root/);
    assert.deepEqual(
      fake.calls.map((args) => args[0]),
      ['link', 'status'],
    );
  });

  test('refuses (exit 2) when the link wrote no record for the link directory itself', () => {
    const fake = stagingFake(emptyState(), { recordDir: join(repoRoot, LINK_DIR) });
    const result = runStaging('verify', staging(STAGING_IDS), fake);
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /no link for the link directory \.railway-link\/staging itself/);
  });

  test('refuses (exit 2) when the root had no link and the Staging link created one there', () => {
    const fake = fakeRailway(emptyState(), {
      linked: STAGING_IDS,
      recordDir: repoRoot,
      names: { project: 'Fixora Staging', environment: 'staging' },
    });
    const result = runStaging('plan', staging(STAGING_IDS), fake);
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /changed the repository root's CLI link record/);
  });

  test('a manifest of another environment than the one named is refused before any call', () => {
    const fake = stagingFake(emptyState());
    const devAsStaging = runStaging('plan', copy(IDS), fake);
    assert.equal(devAsStaging.code, 2);
    assert.match(devAsStaging.output, /the manifest's environment is not staging/);
    const stagingAsDev = run('plan', staging(STAGING_IDS), fake);
    assert.equal(stagingAsDev.code, 2);
    assert.match(stagingAsDev.output, /the manifest's environment is not development/);
    assert.deepEqual(fake.calls, []);
  });

  test('usage errors: an unknown environment, production, or both --environment and --manifest', () => {
    for (const args of [
      ['--environment', 'production'],
      ['--environment', 'qa'],
      ['--environment', 'staging', '--manifest', 'deploy/railway/staging.json'],
    ]) {
      const fake = stagingFake(emptyState());
      const result = run('plan', staging(STAGING_IDS), fake, {}, args);
      assert.equal(result.code, 2, args.join(' '));
      assert.deepEqual(fake.calls, [], args.join(' '));
    }
  });

  test('--environment development is the default: the same calls and output, edits as FIX-DEP-001', () => {
    const plain = run('plan', copy(IDS), fakeRailway(emptyState()));
    const named = run('plan', copy(IDS), fakeRailway(emptyState()), {}, [
      '--environment',
      'development',
    ]);
    assert.equal(named.code, 0, named.output);
    assert.equal(named.output, plain.output);
    for (const line of named.lines.filter((entry) => entry.includes('environment edit'))) {
      assert.match(line, /--message "FIX-DEP-001 apply [\w-]+"/);
    }
  });

  // Review findings on PR #130: another environment's hosts, IDs or a renamed --manifest.
  const devEdge = () => JSON.parse(edgeText);
  const stagingEdge = () => boundStagingEdge(unboundEdge(), devEdge());
  /** The bound Staging edge and manifest with `role` moved to Development's host of that role. */
  const takeDevelopmentHost = (role) => {
    const edge = stagingEdge();
    edge.hosts[role] = BOUND[role];
    const manifest = boundStagingManifest(staging(STAGING_IDS));
    byName(manifest, role).customDomains = [{ hostname: BOUND[role], targetPort: 8080 }];
    const api = byName(manifest, 'fixora-api');
    api.variables.API_CORS_ALLOWED_ORIGINS = corsOf(edge);
    return { edge, manifest };
  };
  const corsOf = (edge) =>
    ['homeowner-web', 'technician-web', 'contractor-web']
      .map((role) => edge.hosts[role])
      .filter((host) => host !== null)
      .map((host) => `https://${host}`)
      .join(',');

  for (const role of ['fixora-api', 'homeowner-web']) {
    test(`a Staging binding of Development's ${role} host is refused by the Railway rules too, before any call`, () => {
      const { edge, manifest } = takeDevelopmentHost(role);
      const scoped = loadContext(repoRoot, { environment: 'staging', edge: { config: edge } });
      const found = checkManifest(manifest, scoped);
      assert.ok(
        found.some(
          (item) =>
            item.code === 'CLOUDFLARE_ZONE_SHARED' &&
            item.message === `is bound here and to ${role} in development.json`,
        ),
        found.map((item) => `${item.code} ${item.service}: ${item.message}`).join('; '),
      );
      const fake = stagingFake(emptyState());
      const result = runStaging('apply', manifest, fake, { config: edge });
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /FAIL CLOUDFLARE_ZONE_SHARED/);
      assert.deepEqual(fake.calls, [], 'no link, no domain, no CORS write');
    });
  }

  test('the approved Staging binding shares the zone with Development without a refusal', () => {
    const scoped = loadContext(repoRoot, {
      environment: 'staging',
      edge: { config: stagingEdge() },
    });
    assert.deepEqual(
      checkManifest(boundStagingManifest(staging(STAGING_IDS)), scoped).filter(
        (item) => item.code === 'CLOUDFLARE_ZONE_SHARED',
      ),
      [],
    );
    // And Development is refused once a Staging configuration binds one of its hosts.
    const stolen = stagingEdge();
    stolen.hosts['fixora-api'] = BOUND['fixora-api'];
    const development = loadContext(repoRoot, {
      environment: 'development',
      edge: {
        siblings: [
          { fileName: 'development.json', config: devEdge() },
          { fileName: 'staging.json', config: stolen },
        ],
      },
    });
    assert.ok(
      checkManifest(copy(IDS), development).some((item) => item.code === 'CLOUDFLARE_ZONE_SHARED'),
    );
  });

  test("refuses (exit 2) Staging's IDs in development.json while staging.json's are null, before any change", () => {
    // Pasted into the wrong manifest at provisioning: the IDs match, the project's name does not.
    const fake = fakeRailway(emptyState(), {
      linked: STAGING_IDS,
      names: { project: 'Fixora Staging', environment: 'staging' },
    });
    const manifest = copy(STAGING_IDS);
    const result = run('plan', manifest, fake);
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /linked project's name is not the manifest's project\.name/);
    assert.deepEqual(
      fake.calls.map((args) => args[0]),
      ['link', 'status'],
    );
    assert.equal(/prj-|env-|ws-/.test(result.output), false, 'no ID printed');
  });

  test('--manifest names a file of any name, checked in the place of its environment file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fixora-railway-manifest-'));
    try {
      for (const [name, manifest, fake] of [
        ['development.edited.json', copy(IDS), fakeRailway(emptyState())],
        ['staging-copy.json', staging(STAGING_IDS), stagingFake(emptyState())],
      ]) {
        const path = join(dir, name);
        writeFileSync(path, JSON.stringify(manifest));
        const lines = [];
        const code = main(['plan', '--manifest', path], {
          runner: fake.runner,
          out: (line) => lines.push(line),
          root: repoRoot,
          railwayConfig: fake.configPath,
        });
        assert.equal(code, 0, lines.join('\n'));
        assert.equal(lines.join('\n').includes('RAILWAY_ISOLATION'), false, name);
      }
      // A renamed copy still meets the cross-file rules: another environment's ID is refused.
      const clash = copy(IDS);
      clash.environment.id = 'env-staging';
      const scoped = loadContext(repoRoot, {
        environment: 'development',
        manifests: [{ fileName: 'staging.json', manifest: staging(STAGING_IDS) }],
      });
      assert.ok(
        checkManifest(clash, scoped).some(
          (item) => item.service === 'development.json, staging.json',
        ),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a refusal before any call leaves no link directory; the real runner creates it at its first call', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fixora-railway-linkdir-'));
    try {
      const lines = [];
      const code = main(['plan', '--environment', 'staging'], {
        out: (line) => lines.push(line),
        root: dir,
        manifest: staging(UNPROVISIONED),
      });
      assert.equal(code, 2, lines.join('\n'));
      assert.match(lines.join('\n'), /ID\(s\) are not set; nothing was run/);
      assert.equal(existsSync(linkDirOf(dir, 'staging')), false);
      // A stub CLI on PATH, never Railway: it prints the directory it ran in.
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'railway'), '#!/bin/sh\npwd -P\n');
      chmodSync(join(bin, 'railway'), 0o755);
      const linkDir = linkDirOf(dir, 'staging');
      const runner = createRunner(linkDir, {
        env: { PATH: `${bin}:/usr/bin:/bin` },
        createDir: true,
      });
      assert.equal(existsSync(linkDir), false, 'not created by building the runner');
      assert.equal(runner(['status']).stdout.trim(), realpathSync(linkDir));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("fixora-api names its environment's private R2 bucket and account, the credentials sealed (FIX-VS-002 Part 2)", () => {
  for (const environment of ['development', 'staging']) {
    const read = (path) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));
    const r2 = read(`deploy/cloudflare/r2/${environment}.json`);
    const api = read(`deploy/railway/${environment}.json`).services.find(
      (service) => service.name === 'fixora-api',
    );
    assert.equal(api.variables.R2_BUCKET, r2.bucket.name, environment);
    assert.equal(api.variables.R2_ACCOUNT_ID, r2.account.id, environment);
    assert.ok(api.sealedVariables.includes('R2_ACCESS_KEY'), environment);
    assert.ok(api.sealedVariables.includes('R2_SECRET_KEY'), environment);
    assert.equal(api.variables.R2_ACCESS_KEY, undefined, environment);
    assert.equal(api.variables.R2_SECRET_KEY, undefined, environment);
  }
});

describe('the public origins a web client names (FIX-TECH-010 H-1, FIX-OPSW-005 H-11)', () => {
  const read = (path) => readFileSync(join(repoRoot, path), 'utf8');
  const storage = ({ r2 }) => `https://${r2.account.id}.r2.cloudflarestorage.com`;
  const hostOf =
    (role) =>
    ({ manifest }) =>
      `https://${byName(manifest, role).customDomains[0].hostname}`;
  /** What each key must hold; the keys themselves are read from the sources below. */
  const ORIGINS = {
    PUBLIC_STORAGE_ORIGIN: storage,
    PUBLIC_EVIDENCE_ORIGIN: storage,
    PUBLIC_TECHNICIAN_APP_ORIGIN: hostOf('technician-web'),
    PUBLIC_CONTRACTOR_APP_ORIGIN: hostOf('contractor-web'),
  };
  // The public configuration of the application decides, so a new client or key is not forgotten:
  // a key this table does not know fails the first test.
  const named = APPROVED_DEPLOYABLES.filter((app) => app.kind === 'web').flatMap((app) =>
    [
      ...read(`apps/${app.dir}/src/lib/public-config.ts`).matchAll(/^\s*(PUBLIC_\w+_ORIGIN):/gm),
    ].map(([, key]) => [app, key]),
  );

  test('the clients and their origin keys, each one known here', () => {
    assert.deepEqual(named.map(([app, key]) => `${app.service} ${key}`).sort(), [
      'contractor-web PUBLIC_STORAGE_ORIGIN',
      'contractor-web PUBLIC_TECHNICIAN_APP_ORIGIN',
      'homeowner-web PUBLIC_STORAGE_ORIGIN',
      'operations-web PUBLIC_CONTRACTOR_APP_ORIGIN',
      'operations-web PUBLIC_EVIDENCE_ORIGIN',
      'technician-web PUBLIC_STORAGE_ORIGIN',
    ]);
    for (const [app, key] of named) {
      assert.ok(Object.hasOwn(ORIGINS, key), key);
      assert.ok(
        templateKeys(read(`apps/${app.dir}/.env.example`)).includes(key),
        `${app.service}: ${key} is a named key of .env.example`,
      );
    }
  });

  for (const environment of ['development', 'staging']) {
    test(`${environment}: every client holds each of its origins, with the right value`, () => {
      const manifest = JSON.parse(read(`deploy/railway/${environment}.json`));
      const r2 = JSON.parse(read(`deploy/cloudflare/r2/${environment}.json`));
      for (const [{ service }, key] of named) {
        assert.equal(
          byName(manifest, service).variables[key],
          ORIGINS[key]({ manifest, r2 }),
          `${environment} ${service} ${key}`,
        );
      }
    });

    test(`${environment}: the bucket admits an upload from the host of each client that uploads`, () => {
      const manifest = JSON.parse(read(`deploy/railway/${environment}.json`));
      const r2 = JSON.parse(read(`deploy/cloudflare/r2/${environment}.json`));
      const cors = desiredCors(r2, corsOriginsOf(repoRoot, environment).origins);
      for (const [{ service }] of named.filter(([, key]) => key === 'PUBLIC_STORAGE_ORIGIN')) {
        const web = byName(manifest, service);
        assert.ok(web.customDomains.length > 0, `${environment} ${service} has a host`);
        for (const { hostname } of web.customDomains) {
          assert.ok(
            cors.some(
              ({ allowed }) =>
                allowed.methods.includes('PUT') && allowed.origins.includes(`https://${hostname}`),
            ),
            `${environment} ${service}: the bucket admits PUT from ${hostname}`,
          );
        }
      }
    });
  }

  test('Production holds none of them', () => {
    const manifest = JSON.parse(read('deploy/railway/production.json'));
    for (const [{ service }, key] of named) {
      assert.equal(Object.hasOwn(byName(manifest, service).variables, key), false, key);
    }
  });
});

describe('the AI worker processing switch as committed (FIX-DIAG-009)', () => {
  test('both manifests carry the same switch state, and only off or on', () => {
    const states = ['development', 'staging'].map((environment) => {
      const manifest = JSON.parse(
        readFileSync(join(repoRoot, 'deploy/railway', `${environment}.json`), 'utf8'),
      );
      return byName(manifest, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING;
    });
    assert.equal(states[0], states[1]);
    assert.ok(['off', 'on'].includes(states[0]));
  });
});

// ---------------------------------------------------------------------------------------------
// deploy/railway/production.json (FIX-DEP-003 Part 1, D-1 to D-6; AC-1, AC-2, AC-4)
// ---------------------------------------------------------------------------------------------

describe('deploy/railway/production.json (FIX-DEP-003)', () => {
  const productionText = readFileSync(join(repoRoot, 'deploy/railway/production.json'), 'utf8');
  const productionContext = loadContext(repoRoot, { environment: 'production' });
  const production = () => JSON.parse(productionText);
  const productionFindings = (manifest, scoped = productionContext) =>
    checkManifest(manifest, { ...scoped }).map((item) => `${item.code} ${item.service}`);
  const otherManifests = ['development', 'staging'].map((environment) =>
    JSON.parse(readFileSync(join(repoRoot, `deploy/railway/${environment}.json`), 'utf8')),
  );
  /** A Production manifest with every owner value filled in for a test, recovery included. */
  const decided = () => {
    const manifest = production();
    manifest.workspace.id = 'ws-production';
    manifest.project.id = 'prj-production';
    manifest.environment.id = 'env-production';
    for (const service of manifest.services) service.region = 'us-east4-eqdc4a';
    manifest.budget = { monthlyDollars: 100, enforcement: 'monitored' };
    manifest.recovery = { ...manifest.recovery, providerBackups: 'daily', pitr: true };
    return manifest;
  };
  const productionFake = (state) =>
    fakeRailway(state, {
      linked: {
        workspace: 'ws-production',
        project: 'prj-production',
        environment: 'env-production',
      },
      recordDir: linkDirOf(repoRoot, 'production'),
      names: { project: 'Fixora Production', environment: 'production' },
    });
  const runProduction = (mode, manifest, fake) =>
    run(mode, manifest, fake, {}, ['--environment', 'production']);

  test('passes every rule with every ID, region, budget and backup decision null (AC-1)', () => {
    const manifest = production();
    assert.deepEqual(productionFindings(manifest), []);
    assert.equal(manifest.requirement, 'FIX-DEP-003');
    assert.equal(manifest.environment.name, 'production');
    assert.equal(manifest.workspace.id, null);
    assert.equal(manifest.project.id, null);
    assert.equal(manifest.environment.id, null);
    assert.equal(manifest.budget, null);
    assert.deepEqual(manifest.recovery, {
      providerBackups: null,
      pitr: null,
      drill: 'scripts/recovery/restore-drill.mjs',
    });
    assert.deepEqual(
      manifest.services.map((service) => service.name).sort(),
      yaml.services.map((service) => service.name).sort(),
    );
    for (const service of manifest.services) {
      assert.equal(service.region, null, service.name);
      assert.equal(service.customDomains, undefined, service.name);
    }
    assert.deepEqual(productionUnset(manifest), [
      'region',
      'budget',
      'recovery.providerBackups',
      'recovery.pitr',
    ]);
  });

  test('every adapter is off and nothing is shared with a test environment (AC-4)', () => {
    const manifest = production();
    const text = JSON.stringify(manifest);
    for (const other of otherManifests) {
      assert.notEqual(manifest.project.name, other.project.name);
      for (const service of other.services) {
        for (const value of Object.values(service.variables ?? {})) {
          // a literal another environment holds that names it, or its account, never appears here
          if (/staging|development|nawazcoded|r2\.cloudflarestorage/.test(value)) {
            assert.equal(text.includes(value), false, value);
          }
        }
      }
    }
    for (const service of manifest.services) {
      const variables = service.variables ?? {};
      for (const [key, off] of Object.entries(PRODUCTION_ADAPTERS_OFF)) {
        if (Object.hasOwn(variables, key))
          assert.equal(variables[key], off, `${service.name} ${key}`);
      }
      for (const key of ['R2_ACCOUNT_ID', 'R2_BUCKET', 'PUBLIC_STORAGE_ORIGIN']) {
        assert.equal(Object.hasOwn(variables, key), false, `${service.name} ${key}`);
      }
      if (variables.APP_ENV !== undefined) assert.equal(variables.APP_ENV, 'production');
    }
    assert.ok(byName(manifest, 'fixora-api').sealedVariables.includes('DATABASE_MIGRATION_URL'));
    assert.equal(byName(manifest, 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS, 'none');
  });

  const AUDIENCE = 'STAFF_EDGE_ACCESS_AUDIENCE';
  const testTag = byName(otherManifests[1], 'operations-web').variables[AUDIENCE];
  const violations = [
    [
      'an evidence origin while there is no object store',
      (m) =>
        (byName(m, 'operations-web').variables.PUBLIC_EVIDENCE_ORIGIN =
          'https://storage.example.com'),
      'RAILWAY_PRODUCTION operations-web',
    ],
    [
      'the contractor origin while the contractor app has no Production host',
      (m) =>
        (byName(m, 'operations-web').variables.PUBLIC_CONTRACTOR_APP_ORIGIN =
          'https://contractor.example.com'),
      'RAILWAY_PRODUCTION operations-web',
    ],
    [
      'an adapter switched on',
      (m) => (byName(m, 'fixora-api').variables.AUTH_PROVIDER = 'stytch'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    [
      'real email',
      (m) => (byName(m, 'fixora-worker').variables.EMAIL_PROVIDER = 'resend'),
      'RAILWAY_PRODUCTION fixora-worker',
    ],
    [
      'a payment provider (FIX-COM-006 Part 2)',
      (m) => (byName(m, 'fixora-api').variables.PAYMENT_PROVIDER = 'stripe'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    [
      'label reading on (FIX-DIAG-013)',
      (m) => (byName(m, 'fixora-api').variables.LABEL_READING_PROVIDER = 'anthropic'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    [
      'label reading on without a decided limit of the day (FIX-DIAG-013 D-47)',
      (m) =>
        Object.assign(byName(m, 'fixora-api').variables, {
          LABEL_READING_PROVIDER: 'anthropic',
          REDIS_URL: reference('redis.REDIS_URL'),
          LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD: '20000000',
          LABEL_READING_RATE_LIMIT: '7',
          LABEL_READING_RATE_WINDOW_MS: '60000',
        }),
      'RAILWAY_VARIABLE_INVALID fixora-api',
    ],
    ...['answering', 'down'].flatMap((value) =>
      ['fixora-api', 'fixora-worker'].map((service) => [
        `the scripted partner ${value} on ${service} (FIX-VS-012 Part 2b)`,
        (m) => (byName(m, service).variables.INTEGRATION_SCRIPTED_PARTNER = value),
        `RAILWAY_PRODUCTION ${service}`,
      ]),
    ),
    [
      'the address of a job told to its technician (OD-W4-09)',
      (m) => (byName(m, 'fixora-api').variables.TECHNICIAN_CUSTOMER_DISCLOSURE = 'test-data'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    [
      'a customer named for the delivery drill (FIX-VS-010)',
      (m) =>
        (byName(m, 'fixora-api').variables.ENGAGEMENT_DELIVERY_DRILL_RECIPIENT =
          '00000000-0000-4000-8000-00000000d211'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    [
      'the label photo offered (FIX-HO-023)',
      (m) => (byName(m, 'homeowner-web').variables.PUBLIC_LABEL_PHOTO = 'on'),
      'RAILWAY_PRODUCTION homeowner-web',
    ],
    [
      'the label photo offered to a technician (FIX-TECH-023)',
      (m) => (byName(m, 'technician-web').variables.PUBLIC_LABEL_PHOTO = 'on'),
      'RAILWAY_PRODUCTION technician-web',
    ],
    [
      'diagnosis processing on',
      (m) => (byName(m, 'fixora-ai-worker').variables.DIAGNOSIS_PROCESSING = 'on'),
      'RAILWAY_PRODUCTION fixora-ai-worker',
    ],
    [
      'automatic matching on',
      (m) => (byName(m, 'fixora-worker').variables.FULFILLMENT_MATCHING_ENABLED = 'true'),
      'RAILWAY_PRODUCTION fixora-worker',
    ],
    [
      'account erasure decisions on',
      (m) => (byName(m, 'fixora-worker').variables.ACCOUNT_ERASURE_DECISIONS_ENABLED = 'true'),
      'RAILWAY_PRODUCTION fixora-worker',
    ],
    [
      'fixture sign-in in a web client',
      (m) => (byName(m, 'homeowner-web').variables.PUBLIC_AUTH_PROVIDER = 'fixture'),
      'RAILWAY_PRODUCTION homeowner-web',
    ],
    [
      'a storage bucket',
      (m) => (byName(m, 'fixora-api').variables.R2_BUCKET = 'fixora-production-private'),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    [
      'the migration login not sealed',
      (m) => (byName(m, 'fixora-api').sealedVariables = []),
      'RAILWAY_PRODUCTION fixora-api',
    ],
    // review M-1: an adapter or storage key moved into sealedVariables escapes no rule
    ...[
      ['fixora-api', 'AUTH_PROVIDER'],
      ['fixora-api', 'EMAIL_PROVIDER'],
      ['fixora-worker', 'EMAIL_PROVIDER'],
      ['fixora-api', 'PAYMENT_PROVIDER'],
      ['fixora-api', 'PAYMENT_PROVIDER_SECRET'],
      ['fixora-api', 'LABEL_READING_PROVIDER'],
      ['fixora-api', 'LABEL_READING_PROVIDER_API_KEY'],
      ['fixora-worker', 'PAYMENT_PROVIDER_SECRET'],
      ['fixora-api', 'INTEGRATION_SCRIPTED_PARTNER'],
      ['fixora-api', 'TECHNICIAN_CUSTOMER_DISCLOSURE'],
      ['fixora-api', 'ENGAGEMENT_DELIVERY_DRILL_RECIPIENT'],
      ['fixora-api', 'INTEGRATION_SECRET_TEST_RECEIVER'],
      ['fixora-worker', 'INTEGRATION_SCRIPTED_PARTNER'],
      ['fixora-worker', 'INTEGRATION_SECRET_TEST_RECEIVER'],
      ['fixora-worker', 'FULFILLMENT_MATCHING_ENABLED'],
      ['fixora-worker', 'ACCOUNT_ERASURE_DECISIONS_ENABLED'],
      ['fixora-ai-worker', 'DIAGNOSIS_PROCESSING'],
      ['fixora-ai-worker', 'DIAGNOSIS_AI_PROVIDER'],
      ['fixora-api', 'R2_ACCOUNT_ID'],
      ['fixora-api', 'R2_BUCKET'],
      ['fixora-api', 'R2_ACCESS_KEY'],
      ['fixora-api', 'R2_SECRET_KEY'],
      ['fixora-api', 'STORAGE_SIGNED_URL_TTL_SECONDS'],
      ['homeowner-web', 'PUBLIC_AUTH_PROVIDER'],
      ['homeowner-web', 'PUBLIC_STORAGE_ORIGIN'],
      ['homeowner-web', 'PUBLIC_API_BASE_URL'],
    ].map(([service, key]) => [
      `${key} sealed on ${service}`,
      (m) => {
        const target = byName(m, service);
        if (target.variables) Reflect.deleteProperty(target.variables, key);
        target.sealedVariables = [...(target.sealedVariables ?? []), key];
      },
      `RAILWAY_PRODUCTION ${service}`,
    ]),
    [
      'an API origin while the API has no Production host',
      (m) => (byName(m, 'homeowner-web').variables.PUBLIC_API_BASE_URL = 'https://api.example.com'),
      'RAILWAY_PRODUCTION homeowner-web',
    ],
    [
      'a region other than the approved one',
      (m) => (byName(m, 'redis').region = 'europe-west4'),
      'RAILWAY_REGION redis',
    ],
    [
      'backups set before the owner decides',
      (m) => (m.recovery.providerBackups = 'none'),
      'RAILWAY_RECOVERY recovery',
    ],
    [
      "the test environments' recovery posture",
      (m) =>
        (m.recovery = {
          providerBackups: 'none',
          pitr: false,
          drill: 'scripts/recovery/restore-drill.mjs',
        }),
      'RAILWAY_RECOVERY recovery',
    ],
    [
      'a budget shared with the test environments',
      (m) =>
        (m.budget = {
          monthlyDollars: 50,
          enforcement: 'monitored',
          shared: ['development', 'staging', 'production'],
        }),
      'RAILWAY_BUDGET budget',
    ],
    [
      "Staging's project name",
      (m) => (m.project.name = 'Fixora Staging'),
      'RAILWAY_ISOLATION production.json, staging.json',
    ],
    [
      "Staging's project ID",
      (m) => (m.project.id = otherManifests[1].project.id),
      'RAILWAY_ISOLATION production.json, staging.json',
    ],
    [
      "Development's environment ID",
      (m) => (m.environment.id = otherManifests[0].environment.id),
      'RAILWAY_ISOLATION development.json, production.json',
    ],
    [
      'a shared-variable reference',
      (m) => (byName(m, 'fixora-api').variables.DATABASE_URL = '${{shared.DATABASE_URL}}'),
      'RAILWAY_ISOLATION production.json',
    ],
    ...['operations-web', 'management-web'].flatMap((name) => [
      [
        `the staff-access audience tag of Development and Staging on ${name}`,
        (m) => (byName(m, name).variables[AUDIENCE] = testTag),
        'RAILWAY_ISOLATION development.json, production.json',
      ],
      [
        `the same tag in capitals on ${name}`,
        (m) => (byName(m, name).variables[AUDIENCE] = ` ${testTag.toUpperCase()} `),
        'RAILWAY_ISOLATION production.json, staging.json',
      ],
    ]),
    [
      'the wrong owner',
      (m) => (m.requirement = 'FIX-DEP-002'),
      'RAILWAY_ISOLATION production.json',
    ],
  ];
  for (const [label, mutate, expected] of violations) {
    test(`refuses ${label}`, () => {
      const manifest = production();
      mutate(manifest);
      const found = productionFindings(manifest);
      assert.ok(found.includes(expected), `${expected} in ${found.join('; ')}`);
    });
  }

  test('a staff-access audience tag of Production alone is no shared tag, on both staff applications too', () => {
    const manifest = production();
    for (const name of ['operations-web', 'management-web']) {
      byName(manifest, name).variables[AUDIENCE] = 'ab'.repeat(32);
    }
    const shared = productionFindings(manifest).filter((f) => f.startsWith('RAILWAY_ISOLATION'));
    assert.deepEqual(shared, []);
  });

  test('a test environment that takes the tag of Production is refused too, and the tag is not printed', () => {
    const own = production();
    const tag = 'cd'.repeat(32);
    byName(own, 'operations-web').variables[AUDIENCE] = tag;
    const staging = structuredClone(otherManifests[1]);
    byName(staging, 'management-web').variables[AUDIENCE] = tag;
    const found = checkManifestSet([
      { fileName: 'development.json', manifest: otherManifests[0] },
      { fileName: 'staging.json', manifest: staging },
      { fileName: 'production.json', manifest: own },
    ]);
    assert.deepEqual(
      found.map((item) => `${item.code} ${item.service}`),
      ['RAILWAY_ISOLATION production.json, staging.json'],
    );
    assert.ok(!JSON.stringify(found).includes(tag));
  });

  describe('while a payment case is unproven (FIX-COM-006 box 4)', () => {
    const PROVIDER = ['PAYMENT', 'PROVIDER'].join('_');
    const reasons = (change, unproven) => {
      const manifest = production();
      change(manifest);
      return checkProduction(manifest, unproven).filter(({ message }) =>
        message.includes('are unproven'),
      );
    };
    const changes = {
      'a provider switched on': (m) => (byName(m, 'fixora-api').variables[PROVIDER] = 'stripe'),
      'a sealed payment key': (m) =>
        byName(m, 'fixora-worker').sealedVariables === undefined
          ? (byName(m, 'fixora-worker').sealedVariables = [`${PROVIDER}_SECRET`])
          : byName(m, 'fixora-worker').sealedVariables.push(`${PROVIDER}_SECRET`),
      'a publishable key as a plain value': (m) =>
        (byName(m, 'fixora-api').variables.PAYMENT_PUBLISHABLE_KEY = 'some-value'),
    };
    for (const [label, change] of Object.entries(changes)) {
      test(`refuses ${label} for that reason, with the list of this repository too`, () => {
        assert.equal(reasons(change, ['capture: DECLINED']).length, 1);
        assert.equal(reasons(change, undefined).length, 1);
        assert.equal(reasons(change, []).length, 0);
      });
    }

    test('the manifest as it is holds none of them', () => {
      assert.deepEqual(
        reasons(() => undefined, undefined),
        [],
      );
    });

    test('an empty list lifts no other rule: a provider stays refused', () => {
      const manifest = production();
      byName(manifest, 'fixora-api').variables[PROVIDER] = 'stripe';
      assert.equal(checkProduction(manifest, []).length, 1);
    });
  });

  test('a test environment may not put Production in its shared budget (FIX-DEP-003 D-3)', () => {
    const staging = otherManifests[1];
    const manifest = structuredClone(staging);
    manifest.budget.shared = ['development', 'staging', 'production'];
    const found = checkManifest(manifest, {
      ...loadContext(repoRoot, { environment: 'staging' }),
    }).map((item) => `${item.code} ${item.service}`);
    assert.ok(found.includes('RAILWAY_BUDGET budget'), found.join('; '));
  });

  for (const mode of ['plan', 'apply', 'verify']) {
    test(`${mode} refuses Production (exit 2, no call) while any ID is null (AC-2)`, () => {
      const fake = productionFake(emptyState());
      const result = runProduction(mode, production(), fake);
      assert.equal(result.code, 2, result.output);
      assert.match(result.output, /ID\(s\) are not set; nothing was run/);
      assert.deepEqual(fake.calls, []);
    });

    test(`${mode} refuses Production (exit 2, no call) while the owner's decisions are unset (AC-2)`, () => {
      const cases = [
        ['region', (m) => (byName(m, 'postgres').region = null)],
        ['budget', (m) => (m.budget = null)],
        ['recovery.providerBackups', (m) => (m.recovery.providerBackups = null)],
        ['recovery.pitr', (m) => (m.recovery.pitr = null)],
      ];
      for (const [field, unset] of cases) {
        const manifest = decided();
        unset(manifest);
        assert.deepEqual(productionUnset(manifest), [field]);
        const fake = productionFake(emptyState());
        const result = runProduction(mode, manifest, fake);
        assert.equal(result.code, 2, `${field}: ${result.output}`);
        assert.match(
          result.output,
          new RegExp(`Production manifest's ${field.replace('.', '\\.')} are not set by the owner`),
        );
        assert.deepEqual(fake.calls, [], field);
      }
    });
  }

  test('with every decision filled in, the rules still refuse backups no owner decision allows (fails closed)', () => {
    // OD-W11-05: the answer amends RAILWAY_RECOVERY under its own decision; no value passes before it
    assert.deepEqual(productionUnset(decided()), []);
    assert.ok(productionFindings(decided()).includes('RAILWAY_RECOVERY recovery'));
    const fake = productionFake(emptyState());
    const result = runProduction('plan', decided(), fake);
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /RAILWAY_RECOVERY recovery/);
    assert.deepEqual(fake.calls, []);
  });

  const CODE = production()
    .services.filter((service) => service.template === undefined)
    .map((service) => service.name);

  test('no Production service names a branch or a wait for checks; Development and Staging still do (G-DEP-008-3)', () => {
    assert.equal(CODE.length, 8);
    for (const name of CODE) {
      assert.deepEqual(byName(production(), name).source, {
        repo: 'PlaidwareSolutions/fixora-platform',
      });
      for (const other of otherManifests) {
        assert.equal(byName(other, name).source.branch, 'main', name);
        assert.equal(byName(other, name).source.checkSuites, true, name);
      }
    }
  });

  for (const [label, change] of [
    ['a branch', { branch: 'main' }],
    ['an empty branch', { branch: '' }],
    ['a wait for checks without a branch', { checkSuites: true }],
    ['a wait for checks as text', { checkSuites: 'true' }],
  ]) {
    test(`refuses ${label} on any Production service (G-DEP-008-3)`, () => {
      for (const name of CODE) {
        const manifest = production();
        Object.assign(byName(manifest, name).source, change);
        assert.deepEqual(productionFindings(manifest), [`RAILWAY_SOURCE ${name}`]);
      }
    });
  }

  describe('on a made-up Production project (G-DEP-008-3)', () => {
    // `main` refuses Production until OD-W11-05 amends RAILWAY_RECOVERY, so the modes run directly
    const ids = {
      workspace: 'ws-production',
      project: 'prj-production',
      environment: 'env-production',
    };
    const direct = (mode, state, options = {}) => {
      const fake = fakeRailway(state, {
        linked: ids,
        recordDir: linkDirOf(repoRoot, 'production'),
        names: { project: 'Fixora Production', environment: 'production' },
        ...options,
      });
      const lines = [];
      const out = (line) => lines.push(line);
      const manifest = decided();
      const live = () => readLive(fake.runner, ids, { ingress: false });
      let code;
      let error;
      try {
        code =
          mode === 'plan'
            ? planMode(fake.runner, live(), ids, manifest, productionContext, out)
            : applyMode(fake.runner, ids, manifest, productionContext, out);
      } catch (caught) {
        error = caught;
      }
      const writes = fake.calls.filter((args) => !isReadOnly(args));
      return { code, error, writes, output: lines.join('\n') };
    };
    const connects = (writes) => writes.filter((args) => args.includes('connect'));
    const serviceConfig = (state, name) =>
      state.config.services[state.services.find((service) => service.name === name).id];
    /** Everything applied, then each source connected by hand without a branch. */
    const connected = () => {
      const state = emptyState();
      assert.equal(direct('apply', state).code, 1);
      for (const name of CODE) {
        serviceConfig(state, name).source = { repo: 'PlaidwareSolutions/fixora-platform' };
      }
      return state;
    };
    const sourceFindings = (state) => {
      const fake = fakeRailway(state, { linked: ids });
      return verifyLive(readLive(fake.runner, ids), decided(), productionContext)
        .filter((item) => item.code === 'RAILWAY_SOURCE' || /source\./.test(item.message))
        .map((item) => `${item.code} ${item.service}`);
    };

    test('plan and apply connect no source, and say who does', () => {
      const plan = direct('plan', emptyState());
      assert.equal(plan.code, 0, plan.output);
      assert.match(plan.output, /NOTE .*fixora-api.*Railway shows no source/);
      assert.doesNotMatch(plan.output, /PLAN .*(source connect|checkSuites|"branch")/);
      const state = emptyState();
      const applied = direct('apply', state);
      assert.equal(applied.code, 1, applied.output);
      assert.match(applied.output, /INCOMPLETE .*Railway shows no source: in Production apply/);
      for (const name of CODE) assert.match(applied.output, new RegExp(`INCOMPLETE .*${name}`));
      assert.ok(applied.writes.length > 0);
      assert.deepEqual(connects(applied.writes), []);
      for (const name of CODE) assert.equal(serviceConfig(state, name).source?.repo, undefined);
    });

    test('with each source connected by hand and no branch, apply writes nothing and verify finds nothing about the source', () => {
      const state = connected();
      const applied = direct('apply', state);
      assert.equal(applied.code, 0, applied.output);
      assert.deepEqual(applied.writes, []);
      assert.deepEqual(sourceFindings(state), []);
      // Railway may answer `null` or `false` for what is not set
      serviceConfig(state, 'fixora-api').source.branch = null;
      serviceConfig(state, 'fixora-api').source.checkSuites = false;
      assert.deepEqual(sourceFindings(state), []);
    });

    /** A state that is wrong in one way, with something else to write, so "nothing written" means it. */
    const wrong = (change) => {
      const state = connected();
      serviceConfig(state, 'fixora-api').deploy.healthcheckTimeout = 1;
      change(state);
      return state;
    };
    const REFUSED = [
      [
        'follows a branch',
        'technician-web',
        (at) => (at.source.branch = 'main'),
        /source\.branch is set/,
      ],
      [
        'has an empty text as its branch',
        'technician-web',
        (at) => (at.source.branch = ''),
        /source\.branch is set/,
      ],
      [
        'waits for checks',
        'technician-web',
        (at) => (at.source.checkSuites = true),
        /source\.checkSuites is set/,
      ],
      ...['triggers', 'autoDeploy', 'branches', 'Branch', 'image'].map((key) => [
        `has the unknown key ${key}`,
        'fixora-worker',
        (at) => (at.source[key] = false),
        new RegExp(`source\\.${key} is not known to be harmless`),
      ]),
      ...['main', ['main'], 7, true].map((source) => [
        `answers ${JSON.stringify(source)} as its source`,
        'fixora-api',
        (at) => (at.source = source),
        /source cannot be read/,
      ]),
      [
        'is a database that follows a branch',
        'postgres',
        (at) => (at.source.branch = 'main'),
        /source\.branch is set/,
      ],
      [
        'is a database with an unknown key',
        'redis',
        (at) => (at.source.autoUpdates = {}),
        /source\.autoUpdates is not/,
      ],
    ].map(([label, name, change, words]) => [
      label,
      name,
      (state) => change(serviceConfig(state, name)),
      words,
    ]);
    const settingsAre = (name, value) => (state) => {
      state.config.services[state.services.find((service) => service.name === name).id] = value;
    };
    REFUSED.push(
      ...[undefined, null, 'text', []].map((value) => [
        `answers ${String(JSON.stringify(value))} as its settings`,
        'homeowner-web',
        settingsAre('homeowner-web', value),
        /its settings cannot be read/,
      ]),
      [
        'is not in the file and follows a branch',
        'left-over',
        (state) => {
          state.services.push({ id: 'svc-left', name: 'left-over' });
          state.config.services['svc-left'] = { source: { repo: 'a/b', branch: 'main' } };
        },
        /source\.branch is set/,
      ],
      [
        'is only in the configuration',
        'svc-hidden',
        (state) => (state.config.services['svc-hidden'] = {}),
        /not in the service list/,
      ],
      ...[undefined, null, 'text', []].map((value) => [
        `cannot be seen: the services are ${String(JSON.stringify(value))}`,
        'environment',
        (state) => (state.config.services = value),
        /its configuration cannot be read/,
      ]),
      ...[null, 'text', []].map((value) => [
        `cannot be seen: the configuration is ${JSON.stringify(value)}`,
        'environment',
        (state) => (state.config = value),
        /its configuration cannot be read/,
      ]),
    );
    for (const [label, name, change, words] of REFUSED) {
      test(`a live service that ${label}: apply writes nothing, plan and verify fail`, () => {
        const applied = direct('apply', wrong(change));
        assert.equal(applied.error?.exitCode, 1, applied.output);
        assert.ok(applied.error.message.startsWith(`${name}: `), applied.error.message);
        assert.match(applied.error.message, words);
        assert.match(applied.error.message, /nothing was changed$/);
        assert.deepEqual(applied.writes, []);
        const plan = direct('plan', wrong(change));
        assert.equal(plan.code, 1, plan.output);
        assert.match(plan.output, new RegExp(`FAIL ${name}: `));
        const fake = fakeRailway(wrong(change), { linked: ids });
        const found = verifyLive(readLive(fake.runner, ids), decided(), productionContext);
        assert.equal(
          found.filter(
            (item) =>
              item.code === 'RAILWAY_SOURCE' && item.service === name && words.test(item.message),
          ).length,
          1,
        );
      });
    }

    test('a source that is absent or null is "not connected", and a service not yet created is no problem', () => {
      for (const source of [undefined, null, {}]) {
        const state = connected();
        serviceConfig(state, 'operations-web').source = source;
        const applied = direct('apply', state);
        assert.equal(applied.code, 1, applied.error?.message);
        assert.match(applied.output, /INCOMPLETE operations-web: Railway shows no source/);
      }
      const state = connected();
      const gone = state.services.findIndex((service) => service.name === 'management-web');
      Reflect.deleteProperty(state.config.services, state.services[gone].id);
      state.services.splice(gone, 1);
      const applied = direct('apply', state);
      assert.match(applied.output, /APPLY created management-web/, applied.error?.message);
      assert.match(applied.output, /INCOMPLETE management-web: Railway shows no source/);
    });

    test('a new, empty project may leave the services out; any other unreadable answer stops it too', () => {
      for (const config of [{}, { services: null }, { services: {} }]) {
        const applied = direct('apply', { ...emptyState(), config });
        assert.equal(applied.code, 1, applied.error?.message);
        assert.match(applied.output, /APPLY created fixora-api/);
        assert.match(applied.output, /INCOMPLETE .*Railway shows no source/);
      }
      for (const config of [null, 'text', [], { services: 'text' }, { services: [] }]) {
        const applied = direct('apply', { ...emptyState(), config });
        assert.equal(applied.error?.exitCode, 1, JSON.stringify(config));
        assert.match(applied.error.message, /^environment: its configuration cannot be read/);
        assert.deepEqual(applied.writes, []);
      }
    });

    test('a branch that appears while apply writes is found on the last read, and apply does not say that nothing was changed', () => {
      const state = wrong(() => undefined);
      const applied = direct('apply', state, {
        // `fail` sees every call: with the first edit somebody connects a branch
        fail: (args) => {
          if (isEdit(args)) serviceConfig(state, 'contractor-web').source.branch = 'main';
          return false;
        },
      });
      assert.equal(applied.writes.length, 1);
      assert.equal(applied.error?.exitCode, 1, applied.output);
      assert.match(applied.error.message, /^contractor-web: source\.branch is set/);
      assert.match(applied.error.message, /may already have written settings$/);
      assert.doesNotMatch(applied.error.message, /nothing was changed/);
      assert.doesNotMatch(applied.output, /apply: done/);
    });

    test('Development still tells an absent branch from the one in its file', () => {
      const manifest = copy();
      const state = emptyState();
      const fake = fakeRailway(state);
      applyMode(fake.runner, IDS, manifest, context, () => undefined);
      serviceConfig(state, 'fixora-api').source.triggers = [];
      const before = verifyLive(readLive(fake.runner, IDS), manifest, context);
      assert.ok(!before.some((item) => /source/.test(item.message)), JSON.stringify(before));
      serviceConfig(state, 'fixora-api').source.branch = null;
      const after = verifyLive(readLive(fake.runner, IDS), manifest, context);
      assert.ok(after.some((item) => item.message === 'source.branch differs from the manifest'));
      // `null` and "not there" are the same answer in Production only
      delete byName(manifest, 'fixora-api').source.branch;
      const unnamed = verifyLive(readLive(fake.runner, IDS), manifest, context);
      assert.ok(unnamed.some((item) => item.message === 'source.branch differs from the manifest'));
    });

    test('an undeclared public domain is named before anyone is told to connect a source', () => {
      const state = emptyState();
      direct('apply', state);
      const applied = direct('apply', state, { proxies: { postgres: [{ id: 'proxy-1' }] } });
      assert.match(applied.error?.message ?? applied.output, /postgres: has an undeclared public/);
      assert.doesNotMatch(applied.output, /INCOMPLETE/);
    });
  });

  test('a Production manifest is never applied under another environment', () => {
    const fake = productionFake(emptyState());
    const result = run('plan', decided(), fake, {}, ['--environment', 'staging']);
    assert.equal(result.code, 2);
    assert.deepEqual(fake.calls, []);
  });
});

// ---------------------------------------------------------------------------------------------
// The staff hosts behind Cloudflare Access (FIX-SEC-005 Part 3b, OD-W8-13)
// ---------------------------------------------------------------------------------------------

describe('the staff web services behind Cloudflare Access (FIX-SEC-005 Part 3b)', () => {
  const STAFF = ['operations-web', 'management-web'];
  const manifests = Object.fromEntries(
    ['development', 'staging'].map((environment) => [
      environment,
      JSON.parse(readFileSync(join(repoRoot, `deploy/railway/${environment}.json`), 'utf8')),
    ]),
  );
  const staffServices = (environment) => STAFF.map((name) => byName(manifests[environment], name));

  test('all four carry the same team domain and the same audience tag: one Access application (P3b-D2)', () => {
    const pairs = new Set(
      ['development', 'staging'].flatMap((environment) =>
        staffServices(environment).map(
          (service) =>
            `${service.variables.STAFF_EDGE_ACCESS_TEAM_DOMAIN} ${service.variables.STAFF_EDGE_ACCESS_AUDIENCE}`,
        ),
      ),
    );
    assert.equal(pairs.size, 1);
    const [team, audience] = [...pairs][0].split(' ');
    assert.match(team, /^[a-z0-9-]+\.cloudflareaccess\.com$/);
    assert.match(audience, /^[0-9a-f]{64}$/);
  });

  test('each answers on its own bound host, calls its own environment API through the server, and seals the three identity-provider names', () => {
    for (const environment of ['development', 'staging']) {
      const edge = JSON.parse(
        readFileSync(join(repoRoot, `deploy/cloudflare/${environment}.json`), 'utf8'),
      );
      const api = byName(manifests[environment], 'fixora-api');
      for (const service of staffServices(environment)) {
        const host = edge.hosts[service.name];
        assert.equal(typeof host, 'string', service.name);
        assert.deepEqual(service.customDomains, [{ hostname: host, targetPort: 8080 }]);
        assert.equal(service.variables.STAFF_APP_ORIGIN, `https://${host}`);
        assert.equal(service.variables.PUBLIC_API_BASE_URL, `https://${edge.hosts['fixora-api']}`);
        assert.equal(service.variables.PUBLIC_AUTH_PROVIDER, 'stytch');
        assert.deepEqual(service.sealedVariables, [
          'STYTCH_PROJECT_ID',
          'STYTCH_SECRET',
          'STYTCH_ENV',
        ]);
        // the same three names the API seals: the owner sets the same values on both (plan section 15.2)
        for (const name of service.sealedVariables) assert.ok(api.sealedVariables.includes(name));
        assert.equal(
          Object.hasOwn(service.variables, 'STAFF_PROVIDER_API_ORIGIN'),
          false,
          'never on a deployed service',
        );
      }
    }
  });

  test('no staff origin is a CORS origin of the API: their browsers call only their own origin', () => {
    for (const environment of ['development', 'staging']) {
      const cors = byName(manifests[environment], 'fixora-api').variables.API_CORS_ALLOWED_ORIGINS;
      assert.doesNotMatch(cors, /operations|management/);
    }
  });
});

describe('Production staff services without a host (FIX-SEC-005 Part 3b)', () => {
  const production = () =>
    JSON.parse(readFileSync(join(repoRoot, 'deploy/railway/production.json'), 'utf8'));
  const productionContext = loadContext(repoRoot, { environment: 'production' });
  const findings = (manifest) =>
    checkManifest(manifest, { ...productionContext }).map((item) => `${item.code} ${item.service}`);

  test('the committed Production manifest passes without the host-dependent staff keys', () => {
    const manifest = production();
    for (const name of ['operations-web', 'management-web']) {
      for (const key of [
        'STAFF_APP_ORIGIN',
        'STAFF_EDGE_ACCESS_TEAM_DOMAIN',
        'STAFF_EDGE_ACCESS_AUDIENCE',
        'PUBLIC_AUTH_PROVIDER',
      ]) {
        assert.equal(Object.hasOwn(byName(manifest, name).variables, key), false, `${name} ${key}`);
      }
    }
    assert.deepEqual(findings(manifest), []);
  });

  test('a Production staff service seals nothing until an adapter is switched on', () => {
    const manifest = production();
    byName(manifest, 'operations-web').sealedVariables = ['STYTCH_SECRET'];
    assert.ok(findings(manifest).includes('RAILWAY_PRODUCTION operations-web'));
  });

  test('once a Production staff role is bound its keys are required again', () => {
    const manifest = production();
    const bound = new Map([['operations-web', 'ops.example.com']]);
    const found = checkManifest(manifest, {
      ...productionContext,
      edge: { ...productionContext.edge, bound },
    }).map((item) => `${item.code} ${item.service} ${item.message}`);
    for (const key of [
      'PUBLIC_AUTH_PROVIDER',
      'STAFF_APP_ORIGIN',
      'STAFF_EDGE_ACCESS_TEAM_DOMAIN',
      'STAFF_EDGE_ACCESS_AUDIENCE',
      'STYTCH_PROJECT_ID',
      'STYTCH_SECRET',
      'STYTCH_ENV',
    ]) {
      assert.ok(
        found.some(
          (line) =>
            line.startsWith('RAILWAY_VARIABLE_MISSING operations-web') && line.includes(key),
        ),
        key,
      );
    }
  });
});

describe('staff sessions in Redis (FIX-SEC-005 Part 3c, ADR-0022)', () => {
  const STAFF = ['operations-web', 'management-web'];
  const manifests = () =>
    ['development', 'staging'].map((environment) =>
      JSON.parse(readFileSync(join(repoRoot, `deploy/railway/${environment}.json`), 'utf8')),
    );

  test('both staff services in both environments hold the private Redis reference, and no other web service does', () => {
    for (const manifest of manifests()) {
      for (const service of manifest.services) {
        if (service.type !== 'web') continue;
        assert.equal(
          service.variables.REDIS_URL,
          STAFF.includes(service.name) ? reference('redis.REDIS_URL') : undefined,
          service.name,
        );
      }
    }
  });

  test('a literal or a public reference on a staff service is refused, and any other web service may not carry the key', () => {
    const [development] = manifests();
    byName(development, 'operations-web').variables.REDIS_URL = reference('redis.REDIS_PUBLIC_URL');
    assert.ok(
      checkManifest(development, { ...context }).some(
        (item) => item.code === 'RAILWAY_VARIABLE_REFERENCE' && item.service === 'operations-web',
      ),
    );
    const [other] = manifests();
    byName(other, 'homeowner-web').variables.REDIS_URL = reference('redis.REDIS_URL');
    assert.ok(
      checkManifest(other, { ...context }).some(
        (item) => item.code === 'RAILWAY_VARIABLE_UNKNOWN' && item.service === 'homeowner-web',
      ),
    );
  });
});

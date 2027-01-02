/**
 * FIX-DEP-001, decision D13 - the one rule set for Fixora's Railway projects, one manifest per
 * environment (FIX-DEP-002 D3: Development and Staging, with the environment as a parameter).
 *
 * `deploy/railway/<environment>.json` (the manifest) and the live project read by
 * `scripts/railway/apply.mjs verify` are checked by the same per-service rules, so the repository
 * cannot describe one topology while Railway runs another. The rules take their references from the
 * repository, never from a copy:
 *
 *   - the ten resource names, their source paths and types from the Deployment Manifest YAML
 *     (`docs/06-build/railway-cloudflare-deployment-manifest.yaml`) and `APPROVED_DEPLOYABLES`;
 *   - each backend's configuration keys from the sections its bootstrap composes (`sections: [...]`
 *     in `apps/<dir>/src/bootstrap.ts`, plus the runtime section every server process loads), read
 *     from the section sources: a key without `.optional()` or `.withDefault(` is required, and an
 *     integer key's `min`/`max` bound its value; a web client's keys from its `.env.example`;
 *   - each health path from the application's own source (a Next.js `src/app/<path>/route.ts`, or
 *     a route declaration in a backend's non-test source: `path: '<path>'` in a route table, or
 *     `path === '<path>'` in a handler whose `path` is the request's).
 *     A path that is not already canonical (`posix.normalize` changes it, or a trailing slash other
 *     than `/` itself) is never served.
 *
 * FIX-DEP-004 (decisions D8 and D12) amends the ingress rule: a custom domain is allowed only on a
 * public service and only exactly the hostname `deploy/cloudflare/<environment>.json` binds to that
 * role, which the manifest repeats as the service's `customDomains`; and `fixora-api`'s
 * `API_CORS_ALLOWED_ORIGINS` is exactly the https origins of the bound web roles, or `none`. That
 * configuration is the one source of hostnames, and its own rules (`scripts/cloudflare/rules.mjs`)
 * must pass before anything here runs: no role is bound on a provider default without the owner's
 * decision or interim acceptance (D13), and no host is bound by another configuration on the same
 * zone (`CLOUDFLARE_ZONE_SHARED`, FIX-DEP-002 D8). With every host `null`, the rules are
 * FIX-DEP-001's.
 * Amended at provisioning (D8): Railway left a new custom domain's target port `null`, so a service
 * with a custom domain declares `PORT` as a literal port and each custom domain's `targetPort`
 * equals it (`RAILWAY_PORT`), the same pattern as the worker's `PORT` = `WORKER_HEALTH_PORT` (D9).
 *
 * FIX-DEP-002 (D4, D9) adds the rules over every manifest of `deploy/railway/` together: each file
 * names its own environment (`development`, `staging` or, since FIX-DEP-003, `production`) and the
 * requirement that owns it, no project ID, environment ID or project name appears in two files, and
 * no file holds a `shared.` Railway reference (`RAILWAY_ISOLATION`); the manifests of one shared
 * monitored budget carry the same budget (`RAILWAY_BUDGET`).
 *
 * FIX-DATA-006 (D7) adds the declared backup posture (`RAILWAY_RECOVERY`): each manifest carries
 * exactly `recovery: { providerBackups: "none", pitr: false, drill: "scripts/recovery/restore-drill.mjs" }`.
 * It is declared, not read live (`verify` reads no backup schedule or PITR state), and records that
 * no owner decision turns provider backups on (OD-DATA-006-02); the first approved posture amends
 * this rule under its own decision.
 *
 * FIX-DEP-003 (D-1 to D-6) adds Production: `production.json` with every ID, region, budget and backup
 * decision `null` until the owner's answers (`productionUnset`, which `apply.mjs` refuses on), a budget
 * of its own (`NON_PRODUCTION_ENVIRONMENTS` alone may share one), a recovery block that stays unset
 * until OD-W11-05, every adapter off and the migration login sealed (`RAILWAY_PRODUCTION`).
 *
 * FIX-HO-001 (D8) adds a code service's optional `sealedVariables`: the names, never the values, of
 * variables the owner creates as sealed Railway variables (the Stytch project keys). Each is a key the
 * service reads and none is also in `variables` (`RAILWAY_VARIABLE_SEALED`); a web client's sealed
 * names are exempt from "every template key is required". `apply.mjs` never writes them, does not
 * report one live as unknown, and reports one absent live while the service's provider key
 * (`SEALED_SELECTORS`) holds its sealing value as drift.
 *
 * A finding names a service, a setting, a variable key, a hostname or a manifest file; it never
 * carries a variable value or an ID. Dependency-free, like every script in this directory.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';

import {
  boundHosts,
  checkConfig,
  checkZoneShared,
  configPathOf,
  corsValue,
  isDomainName,
  loadZoneConfigs,
  publicRolesFrom,
  zoneSiblings,
} from '../cloudflare/rules.mjs';
import { parseYamlSubset } from '../manifest-yaml.mjs';
import { contentFindings, templateKeys } from '../secret-patterns.mjs';
import { readUnprovenCaseNames } from '../unproven-payment-cases.mjs';
import { APPROVED_DEPLOYABLES } from '../validate-workspace.mjs';

export const MANIFEST_DIR = 'deploy/railway';

/** This repository: the unproven payment cases are read from it, whatever tree is checked. */
const repositoryRoot = join(import.meta.dirname, '../..');

/** The manifest of one environment (FIX-DEP-002 D3). */
export const manifestPathOf = (environment) => `${MANIFEST_DIR}/${environment}.json`;

export const MANIFEST_PATH = manifestPathOf('development');

/**
 * The environments a manifest may describe (FIX-DEP-002 D4; FIX-DEP-003 D-1 adds `production`, held
 * to the Production rules below and refused by `apply.mjs` while anything the owner decides is unset).
 */
export const RAILWAY_ENVIRONMENTS = Object.freeze(['development', 'staging', 'production']);

/** The environment that holds real data (FIX-DEP-003); every other one is a test environment. */
export const PRODUCTION = 'production';

/** The test environments: the only ones a shared budget may name (FIX-DEP-003 D-3). */
export const NON_PRODUCTION_ENVIRONMENTS = Object.freeze(
  RAILWAY_ENVIRONMENTS.filter((environment) => environment !== PRODUCTION),
);

/** The requirement that owns each environment's manifest (FIX-DEP-002 D4). */
export const MANIFEST_OWNERS = Object.freeze({
  development: 'FIX-DEP-001',
  staging: 'FIX-DEP-002',
  production: 'FIX-DEP-003',
});
export const DEPLOYMENT_YAML_PATH = 'docs/06-build/railway-cloudflare-deployment-manifest.yaml';

/** US East (Virginia), the owner's region (D4); confirmed on the workspace before use. */
export const REGION = 'us-east4-eqdc4a';

/** Railway's deploy-time health check window, in seconds (D9). */
export const HEALTHCHECK_TIMEOUT_SECONDS = 300;

export const RESTART_POLICY = 'ON_FAILURE';

/**
 * What every start and pre-deploy command sets before it runs (D7): the commit as the service
 * version, and `NODE_ENV`. Railway gives `RAILWAY_GIT_COMMIT_SHA` to the running container only; a
 * `${{RAILWAY_GIT_COMMIT_SHA}}` variable reference resolves to empty text (observed 2026-11-01).
 */
export const COMMAND_ENV = 'SERVICE_VERSION=$RAILWAY_GIT_COMMIT_SHA NODE_ENV=production';

/**
 * The release pre-deploy step of `fixora-api` (D8): on Development and Staging, with the single
 * `DATABASE_URL`, kept as the release step by the owner's answer to OD-DEP-007-01 (FIX-DEP-007 D2)
 * and ordered before every worker by the workers' migration gate (FIX-DEP-007 D4, finding M13);
 * the single login stands there (Staging under the owner's OD-DEP-002-02, FIX-DEP-002 D5). Since
 * FIX-DEP-008 (D-2, finding M8) the same command migrates with `DATABASE_MIGRATION_URL` whenever it
 * is set, and with `APP_ENV=production` refuses to run without it. No `--` separator (pnpm 12).
 */
export const PRE_DEPLOY_COMMAND = `${COMMAND_ENV} pnpm --filter @fixora/platform-database db:migrate --plan && ${COMMAND_ENV} pnpm --filter @fixora/platform-database db:migrate`;

/** Keys the commands set (D7), never service variables. */
export const COMMAND_KEYS = Object.freeze(['NODE_ENV', 'SERVICE_VERSION']);

/** The trees every code service's build reads besides its own application directory (D6). */
export const SHARED_WATCH_PATTERNS = Object.freeze([
  '/platform/**',
  '/packages/**',
  '/domains/**',
  '/contracts/**',
  '/package.json',
  '/pnpm-lock.yaml',
  '/.npmrc',
  '/pnpm-workspace.yaml',
  '/turbo.json',
]);

/**
 * The images Railway's database templates deploy (D2), by template: the image name without a tag or
 * digest. `verify` takes a database service's template from its live image, so a service named
 * `postgres` that runs anything else is a finding.
 */
const TEMPLATE_IMAGES = Object.freeze({
  postgres:
    /^(?:ghcr\.io\/railwayapp-templates\/postgres-ssl|(?:docker\.io\/)?(?:library\/)?postgres)$/,
  redis:
    /^(?:ghcr\.io\/railwayapp-templates\/redis|(?:docker\.io\/)?(?:library\/|bitnami\/)?redis)$/,
});

/** The server each template's own start command runs, when Railway ships one (D2). */
const TEMPLATE_SERVERS = Object.freeze({ postgres: /\bpostgres\b/, redis: /\bredis-server\b/ });

/** The database template a live image is, or `undefined`. */
export function templateOfImage(image) {
  if (typeof image !== 'string') return undefined;
  const name = image.replace(/@sha256:[0-9a-f]+$/, '').replace(/:[\w.-]+$/, '');
  return Object.keys(TEMPLATE_IMAGES).find((template) => TEMPLATE_IMAGES[template].test(name));
}

/**
 * The web clients whose server may hold sessions in Redis (FIX-SEC-005 Part 3c, ADR-0022): the two
 * staff applications, by `apps/` directory. They may carry `REDIS_URL` (the private reference of
 * `ALLOWED_REFERENCES`, never a literal) although their `.env.example` lists it only as optional.
 */
export const REDIS_WEB_DIRS = Object.freeze(['operations', 'management']);

/**
 * Backends that may carry `REDIS_URL` although their bootstrap does not require it: `fixora-api` reads
 * it only while label reading names a provider (FIX-DIAG-013 step 3; `checkCrossField` then requires it).
 */
export const REDIS_OPTIONAL_BACKENDS = Object.freeze(['fixora-api']);

/** A Railway reference, `${{service.KEY}}` or `${{KEY}}`, assembled so no source line holds one. */
export const reference = (target) => `$${'{{'}${target}}}`;

/**
 * The only references a variable may hold, by key (D7): the private database and Redis URLs, never
 * their public twins.
 */
export const ALLOWED_REFERENCES = Object.freeze({
  DATABASE_URL: reference('postgres.DATABASE_URL'),
  REDIS_URL: reference('redis.REDIS_URL'),
});

/**
 * Keys Railway injects at runtime, satisfying a required key without a service variable. A service
 * with a custom domain declares `PORT` instead (FIX-DEP-004 D8, `checkPort`).
 */
export const RAILWAY_INJECTED_KEYS = Object.freeze(['PORT']);

/** The port key: injected by Railway, or declared as a literal where `checkPort` requires it. */
export const PORT_KEY = 'PORT';

/**
 * FIX-DIAG-009 (plan D-7): the Railpack variable that installs system packages into a service's
 * deploy image, and the one value the AI worker may give it. FFmpeg is a system binary, never an npm
 * dependency; no other service installs anything this way.
 */
export const RAILPACK_APT_KEY = 'RAILPACK_DEPLOY_APT_PACKAGES';
export const AI_WORKER_APT_PACKAGES = 'ffmpeg';

/**
 * Keys a service may carry although no configuration section of its own declares them: the worker's
 * `PORT`, the port Railway's health check calls, equal to `WORKER_HEALTH_PORT` (D9); Next.js's own
 * telemetry switch on the web clients (D7). `PORT` on a service with a custom domain (FIX-DEP-004 D8)
 * is judged by `checkPort`, never by this list.
 */
export const PLATFORM_KEYS = Object.freeze({
  web: Object.freeze(['NEXT_TELEMETRY_DISABLED']),
  'fixora-worker': Object.freeze(['PORT']),
  // FIX-DIAG-009 (plan D-7): Railpack's deploy-image apt list, read at build, never by the process;
  // the AI worker's image carries FFmpeg through it, and only that value is accepted (`checkImage`)
  'fixora-ai-worker': Object.freeze([RAILPACK_APT_KEY]),
});

/**
 * The configuration sections a bootstrap may compose, by the identifier it imports, and the file
 * that defines each. A bootstrap composing an identifier not listed here is a finding, so a new
 * section cannot reach a service without its keys being checked.
 */
export const SECTION_SOURCES = Object.freeze({
  runtimeSection: 'platform/config/src/sections/runtime.ts',
  databaseSection: 'platform/database/src/config.ts',
  redisSection: 'platform/queues/src/config.ts',
  outboxDispatchSection: 'platform/outbox/src/config.ts',
  storageSection: 'platform/storage/src/config.ts',
  optionalStorageSection: 'platform/storage/src/optional-config.ts',
  privacyExportSection: 'platform/storage/src/privacy-export-config.ts',
  privacyExportJobSection: 'apps/worker/src/privacy-export-config.ts',
  apiSection: 'apps/api/src/config.ts',
  workerHealthSection: 'apps/worker/src/config.ts',
  paymentReportsSection: 'apps/worker/src/payment-report-arrival.ts',
  retentionExpirySection: 'platform/retention/src/config.ts',
  policyEffectiveDateSection: 'apps/worker/src/policy-effective-date-config.ts',
  stytchSection: 'platform/auth-stytch/src/config.ts',
  diagnosisAiSection: 'apps/ai-worker/src/analysis/real-provider/config.ts',
  diagnosisMediaSection: 'apps/ai-worker/src/media/limits-config.ts',
  diagnosisProcessingSection: 'apps/ai-worker/src/media/processing-config.ts',
  diagnosisProcessingSwitchSection: 'apps/ai-worker/src/media/processing-config.ts',
  eventConsumerSection: 'apps/worker/src/event-consumer-config.ts',
  supplyExpirySection: 'apps/worker/src/supply-config.ts',
  accountDeletionSection: 'apps/worker/src/event-consumer-config.ts',
  organizationInvitationsSection: 'apps/worker/src/event-consumer-config.ts',
  fulfillmentMatchingSection: 'apps/worker/src/fulfillment-config.ts',
  // FIX-PROD-005: Trust & Risk's half of an account erasure, off in every manifest
  accountErasureSection: 'apps/worker/src/account-erasure-config.ts',
  // FIX-ENG-006 (plan D-14): composed by fixora-api (the webhook) and fixora-worker (sending)
  emailProviderSection: 'platform/notifications/src/resend/config.ts',
  // FIX-ENG-007 (plan D-12): the promotional delivery mode, off unless set; never in a manifest yet
  engagementPromotionalSection: 'apps/worker/src/engagement-promotional-config.ts',
  // FIX-PLAT-011: the worker's non-production fixture composition; off unless set, refused in
  // production at start; never in a manifest
  workerFixturesSection: 'apps/worker/src/fixture-config.ts',
  // FIX-ENG-007 (plan D-10): the unsubscribe link, composed by fixora-worker (signs) and fixora-api
  // (verifies); every key optional, the signing keys sealed by the owner; never in a manifest yet
  engagementUnsubscribeSection: 'platform/notifications/src/unsubscribe-config.ts',
  // FIX-COM-006 Part 2 (plan P2-D9): composed by fixora-api (the ports, the webhook and the
  // publishable key) and fixora-worker (the ports only)
  paymentsSection: 'platform/payments-stripe/src/config.ts',
  // FIX-DIAG-013 step 3 (ADR-0016, amendment of 2026-12-25): off unless a provider is named
  labelReadingSection: 'apps/api/src/label-reading/config.ts',
  // FIX-VS-012 Part 2b (plan B-1): the scripted partner of the Staging partner run, composed by
  // fixora-api (the test receiver) and fixora-worker (the deliveries); off in every manifest
  integrationScriptedPartnerSection: 'platform/integrations/src/stand-in.ts',
});

/**
 * What selects a provider whose credentials the owner seals, as `{ key, value }`: the API's
 * `AUTH_PROVIDER` and a web client's `PUBLIC_AUTH_PROVIDER` when `stytch` (FIX-HO-001 D5, D7), and the
 * AI worker's `DIAGNOSIS_AI_PROVIDER` when `anthropic` (FIX-DIAG-007 Part 2, ADR-0016). While a
 * service's selector holds its value, every sealed variable of that service must be set live
 * (`apply.mjs` drift, D8); while it holds anything else (`unselected`, `none`) the sealed names may
 * be absent, which is how a provider ships merged and off.
 */
export const SEALED_SELECTORS = Object.freeze([
  Object.freeze({ key: 'AUTH_PROVIDER', value: 'stytch' }),
  Object.freeze({ key: 'PUBLIC_AUTH_PROVIDER', value: 'stytch' }),
  // FIX-DIAG-009 review m-E: only the provider's key, never the storage credentials
  Object.freeze({
    key: 'DIAGNOSIS_AI_PROVIDER',
    value: 'anthropic',
    names: Object.freeze(['DIAGNOSIS_ANTHROPIC_API_KEY']),
  }),
  // FIX-ENG-006 (plan D-14): with EMAIL_PROVIDER=resend the API's webhook secret and the worker's
  // API key must be sealed live (each service seals only its own); with none they may be absent
  Object.freeze({
    key: 'EMAIL_PROVIDER',
    value: 'resend',
    names: Object.freeze(['EMAIL_PROVIDER_SECRET', 'EMAIL_PROVIDER_WEBHOOK_SECRET']),
  }),
  // FIX-COM-006 Part 2 (plan P2-D9): with PAYMENT_PROVIDER=stripe the API seals the server key, the
  // webhook secret and the publishable key, the worker the server key and the publishable key (set
  // there by the owner; the worker reads only the server key); with unselected they may be absent
  Object.freeze({
    key: 'PAYMENT_PROVIDER',
    value: 'stripe',
    names: Object.freeze([
      'PAYMENT_PROVIDER_SECRET',
      'PAYMENT_WEBHOOK_SECRET',
      'PAYMENT_PUBLISHABLE_KEY',
    ]),
  }),
  // FIX-DIAG-013 step 3: the API's own provider key, never the AI worker's, sealed by the owner before
  // label reading is switched on
  Object.freeze({
    key: 'LABEL_READING_PROVIDER',
    value: 'anthropic',
    names: Object.freeze(['LABEL_READING_PROVIDER_API_KEY']),
  }),
  // FIX-VS-012 Part 2b (plan B-3): both services share the test receiver's secret while the scripted
  // partner is on, in either mode; with off it may be absent
  ...['answering', 'down'].map((value) =>
    Object.freeze({
      key: 'INTEGRATION_SCRIPTED_PARTNER',
      value,
      names: Object.freeze(['INTEGRATION_SECRET_TEST_RECEIVER']),
    }),
  ),
  // FIX-DIAG-009 (plan D-15, security review M5): only with processing switched on does the AI
  // worker read storage, so only then are the two R2 credentials required live, and only those two
  Object.freeze({
    key: 'DIAGNOSIS_PROCESSING',
    value: 'on',
    names: Object.freeze(['R2_ACCESS_KEY', 'R2_SECRET_KEY']),
  }),
]);

/** The two R2 credentials a service with storage seals (FIX-VS-002 Part 2, FIX-DIAG-009 D-15). */
export const STORAGE_SEALED_NAMES = Object.freeze(['R2_ACCESS_KEY', 'R2_SECRET_KEY']);
/** The non-secret storage keys a manifest carries, set together or not at all. */
export const STORAGE_MANIFEST_KEYS = Object.freeze([
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'STORAGE_SIGNED_URL_TTL_SECONDS',
]);
/** What label reading needs in the manifest beside its sealed key (FIX-DIAG-013 step 3). */
export const LABEL_READING_REQUIRED_KEYS = Object.freeze([
  'REDIS_URL',
  'LABEL_READING_MONTHLY_SPEND_LIMIT_MICRO_USD',
  'LABEL_READING_RATE_LIMIT',
  'LABEL_READING_RATE_WINDOW_MS',
]);
/** The day's limits: a placeholder stands in for a missing one everywhere but in Production (D-47). */
export const LABEL_READING_DAY_LIMIT_KEYS = Object.freeze([
  'LABEL_READING_PERSON_DAILY_LIMIT',
  'LABEL_READING_HOME_DAILY_LIMIT',
  'LABEL_READING_DAILY_LIMIT',
  'LABEL_READING_DAILY_SPEND_LIMIT_MICRO_USD',
]);
/** One user id, as `isUuid` of the Engagement domain reads it. */
const DRILL_RECIPIENT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The AI worker's processing settings (FIX-DIAG-009 D-4), set together or not at all. */
export const PROCESSING_SETTING_KEYS = Object.freeze([
  'DIAGNOSIS_PROCESSING_CONCURRENCY',
  'DIAGNOSIS_PROCESSING_MAX_ATTEMPTS',
  'DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS',
  'DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS',
  'DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS',
  'DIAGNOSIS_PROCESSING_JOB_RETENTION_MS',
  'DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS',
  'DIAGNOSIS_PROCESSING_READ_LINK_SECONDS',
  'DIAGNOSIS_PROCESSING_FRAME_COUNT',
  'DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS',
  'DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE',
  'DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE',
  'DIAGNOSIS_PROCESSING_VIDEO_CODECS',
  'DIAGNOSIS_PROCESSING_AUDIO_CODECS',
  'DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS',
  'DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES',
]);
/** The media tool's run of steps a job bound must cover (MIRROR: `MEDIA_PIPELINE_MAX_STEPS`). */
const MEDIA_PIPELINE_MAX_STEPS = 5;

/** Whether `selector` holds in a variables object: its value, or any value for `*`. */
export function selectorHolds(selector, variables) {
  const value = variables?.[selector.key];
  return selector.value === '*'
    ? typeof value === 'string' && value !== ''
    : value === selector.value;
}

/** The deploy and build settings of D5, in the order `apply` writes them. */
export const SETTING_PATHS = Object.freeze([
  'build.buildCommand',
  'build.watchPatterns',
  'deploy.startCommand',
  'deploy.preDeployCommand',
  'deploy.healthcheckPath',
  'deploy.healthcheckTimeout',
  'deploy.restartPolicyType',
  'deploy.restartPolicyMaxRetries',
  'deploy.sleepApplication',
  'source.branch',
  'source.checkSuites',
]);

/**
 * The per-replica resource ceilings of D15: a service's `limits.<key>` in the manifest and the
 * Railway setting `apply` writes it to (in the service's `environment edit` stdin patch), on every service,
 * database templates included. A ceiling bounds a runaway; usage below it is billed the same.
 */
export const LIMIT_SETTINGS = Object.freeze({
  cpu: 'deploy.limitOverride.containers.cpu',
  memoryBytes: 'deploy.limitOverride.containers.memoryBytes',
});

/** The bounds a ceiling must lie in (D15): vCPU in (0, 2], memory 256 MiB to 2 GiB. */
export const LIMIT_BOUNDS = Object.freeze({
  cpuMax: 2,
  memoryBytesMin: 268_435_456,
  memoryBytesMax: 2_147_483_648,
});

/** The only enforcement the manifest's budget may name (D1, D15): monitored, never a hard stop. */
export const BUDGET_ENFORCEMENT = 'monitored';

/** Stable finding codes; a finding never quotes a variable value. */
export const RAILWAY_CODES = Object.freeze([
  'RAILWAY_IDS',
  'RAILWAY_FIELD_UNKNOWN',
  'RAILWAY_SERVICE_SET',
  'RAILWAY_SOURCE_PATH',
  'RAILWAY_INGRESS',
  'RAILWAY_VARIABLE_SECRET',
  'RAILWAY_VARIABLE_REFERENCE',
  'RAILWAY_VARIABLE_UNKNOWN',
  'RAILWAY_VARIABLE_MISSING',
  'RAILWAY_VARIABLE_INVALID',
  'RAILWAY_VARIABLE_SEALED',
  'RAILWAY_NODE_ENV',
  'RAILWAY_WORKER_PORT',
  'RAILWAY_PORT',
  'RAILWAY_HEALTH',
  'RAILWAY_PRE_DEPLOY',
  'RAILWAY_REGION',
  'RAILWAY_RESTART',
  'RAILWAY_BUILD',
  'RAILWAY_SLEEP',
  'RAILWAY_SOURCE',
  'RAILWAY_DRIFT',
  'RAILWAY_LIMITS',
  'RAILWAY_BUDGET',
  'RAILWAY_CORS',
  'RAILWAY_ISOLATION',
  'RAILWAY_RECOVERY',
  'RAILWAY_PRODUCTION',
]);

/** `a.b` of an object, or `undefined`. */
export function getPath(object, path) {
  let value = object;
  for (const part of path.split('.')) {
    if (value === null || typeof value !== 'object') return undefined;
    value = value[part];
  }
  return value;
}

function finding(code, service, message) {
  return { code, service, message };
}

// ---------------------------------------------------------------------------------------------
// Reading the references from the repository
// ---------------------------------------------------------------------------------------------

/** The text between the brace at `open` and its partner. */
function braceBody(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  throw new Error('unbalanced braces in a configuration section');
}

const toInteger = (raw) => (raw === undefined ? undefined : Number(raw.replaceAll('_', '')));

/** The mark of a secret field, however it is spaced. */
const SECRET_MARK = /\.\s*secret\s*\(/;

/** A TypeScript source without its comments; a `//` inside an address (`https://`) is no comment. */
const withoutComments = (text) =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/**
 * The fields of every `defineSection`/`definePublicSection` in a TypeScript source: key, kind
 * (`integer`, `string`, `enum` or `other` for a shared field constant), required, secret, and integer
 * bounds.
 */
export function parseSectionFields(text) {
  const fields = [];
  const start = /define(?:Public)?Section\(\s*'[\w-]+',\s*\{/g;
  for (const match of text.matchAll(start)) {
    const body = braceBody(text, match.index + match[0].length - 1);
    const keys = [...body.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm)];
    keys.forEach((key, index) => {
      const chunk = body.slice(key.index, keys[index + 1]?.index ?? body.length);
      const kind = /\bfield\s*\.\s*(integer|string|enum|url|boolean)\(/.exec(chunk)?.[1] ?? 'other';
      fields.push({
        key: key[1],
        kind,
        required: !/\.optional\(\)/.test(chunk) && !/\.withDefault\(/.test(chunk),
        secret: SECRET_MARK.test(chunk),
        min: toInteger(/\bmin:\s*([\d_]+)/.exec(chunk)?.[1]),
        max: toInteger(/\bmax:\s*([\d_]+)/.exec(chunk)?.[1]),
      });
    });
  }
  return fields;
}

/** The section identifiers of `sections: [...]` in a bootstrap source. */
export function composedSections(text) {
  // every `sections: [...]` of the bootstrap: a section loaded only in one state of a switch
  // (FIX-DIAG-009 M5) is still one whose keys the service may carry
  const matches = [...text.matchAll(/\bsections:\s*\[([^\]]*)\]/g)];
  if (matches.length === 0) return null;
  const names = matches.flatMap((match) =>
    match[1]
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
  return [...new Set(names)];
}

/**
 * The secret keys of one section source. Every secret mark of the file must stand in the entry of
 * its own key, or belong to an address built as a shared field (`ALLOWED_REFERENCES`); any other
 * mark names no key here, so the file is refused rather than read as holding no such secret.
 */
export function secretKeysOf(text, source) {
  const code = withoutComments(text);
  const fields = parseSectionFields(code);
  const secrets = fields.filter((field) => field.secret).map((field) => field.key);
  const addresses = fields.filter(
    (field) => !field.secret && Object.hasOwn(ALLOWED_REFERENCES, field.key),
  );
  const marks = [...code.matchAll(new RegExp(SECRET_MARK, 'g'))].length;
  if (marks !== secrets.length + addresses.length) {
    throw new Error(
      `${source} marks a secret outside the entry of its key; write the mark in that entry`,
    );
  }
  return secrets;
}

/**
 * Every key a configuration section declares secret. A web client that reads the same key (a staff
 * server's `STYTCH_SECRET`) has no section of its own, so the rule asks this one list. A field built
 * in another file is not seen here: `manifest.test.mjs` loads every real section of the repository
 * and compares.
 */
export function declaredSecretKeys(root) {
  const sources = new Set(Object.values(SECTION_SOURCES));
  return new Set([...sources].flatMap((source) => secretKeysOf(readRepo(root, source), source)));
}

function readRepo(root, rel) {
  return readFileSync(join(root, rel), 'utf8');
}

/** Non-test TypeScript sources under a directory, recursively. */
function sourceFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/**
 * The configuration keys of one code service: `required` (no default, not optional), `allowed`
 * (every key it may carry) and `fields` (kind and bounds by key). Backends: the runtime section plus
 * the sections their bootstrap composes. Web clients: the keys of their `.env.example`, all required.
 */
function serviceKeys(root, deployable) {
  if (deployable.kind === 'web') {
    const keys = templateKeys(readRepo(root, `apps/${deployable.dir}/.env.example`));
    return {
      required: new Set(keys),
      allowed: new Set([
        ...keys,
        ...PLATFORM_KEYS.web,
        ...(REDIS_WEB_DIRS.includes(deployable.dir) ? ['REDIS_URL'] : []),
      ]),
      fields: new Map(),
    };
  }
  const bootstrap = `apps/${deployable.dir}/src/bootstrap.ts`;
  const identifiers = composedSections(readRepo(root, bootstrap));
  if (identifiers === null) throw new Error(`${bootstrap} composes no sections: [...] list`);
  const fields = [];
  const read = new Set();
  for (const identifier of ['runtimeSection', ...identifiers]) {
    const source = SECTION_SOURCES[identifier];
    if (source === undefined) {
      throw new Error(`${bootstrap} composes ${identifier}, which SECTION_SOURCES does not list`);
    }
    if (read.has(source)) continue;
    read.add(source);
    const parsed = parseSectionFields(readRepo(root, source));
    if (parsed.length === 0) throw new Error(`${source} declares no configuration field`);
    fields.push(...parsed);
  }
  return {
    required: new Set(fields.filter((field) => field.required).map((field) => field.key)),
    allowed: new Set([
      ...fields.map((field) => field.key),
      ...(PLATFORM_KEYS[deployable.service] ?? []),
      ...(REDIS_OPTIONAL_BACKENDS.includes(deployable.service) ? ['REDIS_URL'] : []),
    ]),
    fields: new Map(fields.map((field) => [field.key, field])),
  };
}

/** A path as Railway's health check would request it: absolute, normalised, no trailing slash. */
export function isCanonicalPath(path) {
  return (
    typeof path === 'string' &&
    path.startsWith('/') &&
    path === posix.normalize(path) &&
    (path === '/' || !path.endsWith('/'))
  );
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * True when the application at `apps/<dir>` serves `path`: a Next.js route file, or a backend route
 * declaration: `path: '<path>'` in a route table, or `path === '<path>'` (`!==`) in a hand-written
 * handler whose `path` is the request's (`path = (request.url ...`). A quoted string elsewhere (a
 * prefix list, a helper comparing its own argument, a log line) is not a route.
 */
function servesPath(root, deployable, path) {
  if (!isCanonicalPath(path)) return false;
  const app = join(root, 'apps', deployable.dir);
  if (deployable.kind === 'web') return existsSync(join(app, 'src', 'app', path, 'route.ts'));
  const literal = `'${escapeRegExp(path)}'`;
  const table = new RegExp(`\\bpath:\\s*${literal}`);
  const handler = new RegExp(`\\bpath\\s*[!=]==\\s*${literal}`);
  const requestPath = /\bpath\s*=\s*\(?\s*request\.url\b/;
  return sourceFiles(join(app, 'src')).some((file) => {
    const text = readFileSync(file, 'utf8');
    return table.test(text) || (requestPath.test(text) && handler.test(text));
  });
}

/**
 * The edge of one environment (FIX-DEP-004): its Cloudflare configuration's bound hosts, the CORS
 * value they give `fixora-api`, and the configuration's own findings. Without a configuration file
 * nothing is bound (FIX-DEP-001's behaviour). The findings include the refusals of the other
 * configurations on its zone (`CLOUDFLARE_ZONE_SHARED`, FIX-DEP-002 D8): a host bound by another
 * environment is refused here too, before this script writes a custom domain or a CORS origin, not
 * only by the Cloudflare run that follows it. `siblings` (`[{ fileName, config }]`, every
 * `deploy/cloudflare/*.json` by default) holds this environment's own file too; it is replaced by
 * `config`.
 */
export function edgeContext(root, environment, declared, { config, baseline, siblings } = {}) {
  const path = configPathOf(environment);
  if (config === undefined && !existsSync(join(root, path))) {
    return { bound: new Map(), cors: 'none', findings: [] };
  }
  const edgeConfig = config ?? JSON.parse(readRepo(root, path));
  const publicRoles = publicRolesFrom([...declared.values()]);
  const edgeBaseline =
    baseline ?? JSON.parse(readRepo(root, 'platform/security/edge/baseline.json'));
  const rules = { baseline: edgeBaseline, publicRoles };
  const others = zoneSiblings(siblings ?? loadZoneConfigs(root), edgeConfig, `${environment}.json`);
  return {
    bound: boundHosts(edgeConfig),
    cors: corsValue(edgeConfig, publicRoles),
    findings: [...checkConfig(edgeConfig, rules), ...checkZoneShared(edgeConfig, others, rules)],
  };
}

/** A field or key name as a finding may show it: a name of an unusual shape is not repeated. */
const shownName = (name) => (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'an unusual name');

/** The names given twice in one object of a JSON text; `JSON.parse` would silently keep the last. */
export function duplicateNames(text) {
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/g) ?? [];
  const found = [];
  const open = [];
  tokens.forEach((token, index) => {
    if (token === '{') open.push(new Set());
    else if (token === '[') open.push(null);
    else if (token === '}' || token === ']') open.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ':') {
      const name = JSON.parse(token);
      const names = open.at(-1);
      if (names?.has(name)) found.push(name);
      names?.add(name);
    }
  });
  return found;
}

/** Reads a manifest text; throws on text that is not JSON and on a name given twice. */
export function parseManifest(text, fileName) {
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Error(`${fileName} cannot be read as JSON`);
  }
  const twice = duplicateNames(text);
  if (twice.length > 0) {
    throw new Error(`${fileName} gives ${[...new Set(twice)].map(shownName).join(', ')} twice`);
  }
  return manifest;
}

/**
 * Every manifest of `deploy/railway/` as `[{ fileName, manifest }]`, by file name. Throws when one
 * cannot be read as JSON or gives a name twice: the cross-file rules never pass a set they could not read.
 */
export function loadManifests(root) {
  const dir = join(root, MANIFEST_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((fileName) => {
      const path = `${MANIFEST_DIR}/${fileName}`;
      return { fileName, manifest: parseManifest(readRepo(root, path), path) };
    });
}

/**
 * Everything the rules compare against, read from the repository once. Throws when a reference
 * cannot be read: the rules never pass a manifest they could not check. `edge` overrides the
 * Cloudflare configuration or baseline read for `environment` (the tests inject them); `fileName`
 * is the manifest file being checked (`<environment>.json` unless given) and `manifests` overrides
 * the set of `deploy/railway/*.json` the cross-file rules read.
 */
export function loadContext(
  root,
  { environment = 'development', edge = {}, fileName, manifests } = {},
) {
  const yaml = parseYamlSubset(readRepo(root, DEPLOYMENT_YAML_PATH));
  const declared = new Map(yaml.services.map((service) => [service.name, service]));
  const deployables = new Map(APPROVED_DEPLOYABLES.map((app) => [app.service, app]));
  const keys = new Map();
  for (const deployable of deployables.values()) {
    keys.set(deployable.service, serviceKeys(root, deployable));
  }
  return {
    declared,
    deployables,
    keys,
    secretKeys: declaredSecretKeys(root),
    edge: edgeContext(root, environment, declared, edge),
    fileName: fileName ?? `${environment}.json`,
    manifests: manifests ?? loadManifests(root),
    // FIX-ENG-006 review M-2: the caps the cross-environment email budget is held to
    emailSendCaps: emailSendCapsOf(root),
    servesPath: (service, path) => {
      const deployable = deployables.get(service);
      return deployable !== undefined && servesPath(root, deployable, path);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------------------------

const ID_FIELDS = ['workspace', 'project', 'environment'];

/** The IDs the link guard compares; `null` until provisioning. */
export function manifestIds(manifest) {
  return Object.fromEntries(ID_FIELDS.map((field) => [field, manifest?.[field]?.id ?? null]));
}

/** IDs that are not yet set; the guard refuses while any is. */
export function missingIds(manifest) {
  return ID_FIELDS.filter((field) => {
    const id = manifestIds(manifest)[field];
    return typeof id !== 'string' || id.trim() === '';
  });
}

/** A configuration key name: upper-case letters, digits and underscores. */
const KEY_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * The names of a service's `sealedVariables` (FIX-HO-001 D8) that are well-formed key names; an
 * absent list is empty. Names only: the owner creates each as a sealed Railway variable.
 */
export function sealedNamesOf(service) {
  const value = service?.sealedVariables;
  if (!Array.isArray(value)) return [];
  return value.filter((name) => typeof name === 'string' && KEY_NAME.test(name));
}

/**
 * `RAILWAY_VARIABLE_SEALED` (FIX-HO-001 D8): `sealedVariables`, when present, is a list of distinct
 * key names, each a key the service reads and none also in `variables` (a sealed value never sits in
 * a manifest, and `apply` never writes it).
 */
function checkSealed(service, keys, variables) {
  const findings = [];
  const fail = (message) =>
    findings.push(finding('RAILWAY_VARIABLE_SEALED', service.name, message));
  if (!Object.hasOwn(service, 'sealedVariables')) return findings;
  const value = service.sealedVariables;
  if (
    !Array.isArray(value) ||
    value.some((name) => typeof name !== 'string' || !KEY_NAME.test(name))
  ) {
    fail('sealedVariables is not a list of variable names (FIX-HO-001 D8)');
    return findings;
  }
  if (new Set(value).size !== value.length) fail('sealedVariables lists a name twice');
  for (const name of value) {
    if (!keys.allowed.has(name)) fail(`sealed variable ${name} is not a key it reads`);
    if (Object.hasOwn(variables, name)) {
      fail(
        `${name} is a sealed variable the owner sets, never a manifest variable (FIX-HO-001 D8)`,
      );
    }
  }
  return findings;
}

function checkVariables(service, context, keys) {
  const findings = [];
  const fail = (code, message) => findings.push(finding(code, service.name, message));
  const variables = service.variables;
  if (variables === null || typeof variables !== 'object' || Array.isArray(variables)) {
    fail('RAILWAY_VARIABLE_MISSING', 'variables must be an object of key to string');
    return findings;
  }
  findings.push(...checkSealed(service, keys, variables));
  // A web client's sealed names are exempt from "every template key is required" (FIX-HO-001 D8).
  const sealed = new Set(service.type === 'web' ? sealedNamesOf(service) : []);
  for (const [key, value] of Object.entries(variables)) {
    if (COMMAND_KEYS.includes(key)) {
      fail('RAILWAY_NODE_ENV', `${key} is set in the commands, never as a variable (D7)`);
      continue;
    }
    // PORT is judged by checkPort: a literal port with a custom domain (FIX-DEP-004 D8), or the
    // worker's health port (D9), and nowhere else.
    if (key !== PORT_KEY && !keys.allowed.has(key)) {
      fail('RAILWAY_VARIABLE_UNKNOWN', `${key} is not a key it reads`);
    }
    if (typeof value !== 'string') {
      fail('RAILWAY_VARIABLE_INVALID', `${key} is not a string`);
      continue;
    }
    // a secret has no recognisable shape: its name decides, and moving it out of `sealedVariables`
    // changes nothing
    if (context.secretKeys.has(key) && !Object.hasOwn(ALLOWED_REFERENCES, key)) {
      fail('RAILWAY_VARIABLE_SECRET', `${key} is a secret the owner seals, never a plain variable`);
      continue;
    }
    if (contentFindings(value).length > 0 || contentFindings(`${key}=${value}`).length > 0) {
      fail('RAILWAY_VARIABLE_SECRET', `${key} holds a secret-shaped value`);
      continue;
    }
    const expectedReference = ALLOWED_REFERENCES[key];
    if (value.includes('${{') || expectedReference !== undefined) {
      if (value !== expectedReference) {
        fail('RAILWAY_VARIABLE_REFERENCE', `${key} is not its one allowed Railway reference`);
      }
      continue;
    }
    const field = keys.fields.get(key);
    if (field?.kind === 'integer') {
      const number = /^\d+$/.test(value) ? Number(value) : Number.NaN;
      if (
        !Number.isSafeInteger(number) ||
        (field.min !== undefined && number < field.min) ||
        (field.max !== undefined && number > field.max)
      ) {
        fail('RAILWAY_VARIABLE_INVALID', `${key} is outside its section's integer bounds`);
      }
    }
    // FIX-FUL-009 D-2: a boolean key holds exactly true or false, as its section reads it
    if (field?.kind === 'boolean' && value !== 'true' && value !== 'false') {
      fail('RAILWAY_VARIABLE_INVALID', `${key} is not true or false`);
    }
  }
  // FIX-DEP-003 D-6: a Production web client holds a host-derived key only once its role is bound,
  // and then exactly that host's https origin; it holds no storage origin until the owner's R2 exists
  const production = context.environment === PRODUCTION;
  if (production && service.type === 'web') {
    for (const [key, role] of Object.entries(PRODUCTION_HOST_KEYS)) {
      const host = context.edge?.bound?.get(role);
      if (host === undefined) {
        if (Object.hasOwn(variables, key)) {
          fail('RAILWAY_PRODUCTION', `${key} is set while ${role} has no Production host`);
        }
      } else if (Object.hasOwn(variables, key) && variables[key] !== `https://${host}`) {
        fail('RAILWAY_PRODUCTION', `${key} is not the https origin of ${role}'s Production host`);
      }
    }
  }
  for (const key of keys.required) {
    if (COMMAND_KEYS.includes(key) || RAILWAY_INJECTED_KEYS.includes(key)) continue;
    if (sealed.has(key)) continue;
    if (production && service.type === 'web' && PRODUCTION_NO_STORAGE.includes(key)) continue;
    if (
      production &&
      service.type === 'web' &&
      PRODUCTION_STAFF_KEYS.includes(key) &&
      context.edge?.bound?.get(service.name) === undefined
    ) {
      continue;
    }
    if (
      production &&
      service.type === 'web' &&
      Object.hasOwn(PRODUCTION_HOST_KEYS, key) &&
      context.edge?.bound?.get(PRODUCTION_HOST_KEYS[key]) === undefined
    ) {
      continue;
    }
    if (!Object.hasOwn(variables, key)) fail('RAILWAY_VARIABLE_MISSING', `${key} is required`);
  }
  if (variables.APP_ENV !== undefined && variables.APP_ENV !== context.environment) {
    fail('RAILWAY_VARIABLE_INVALID', `APP_ENV is not ${context.environment}`);
  }
  if (variables.PUBLIC_APP_ENV !== undefined && variables.PUBLIC_APP_ENV !== context.environment) {
    fail('RAILWAY_VARIABLE_INVALID', `PUBLIC_APP_ENV is not ${context.environment}`);
  }
  if (variables.SERVICE_NAME !== undefined && variables.SERVICE_NAME !== service.name) {
    fail('RAILWAY_VARIABLE_INVALID', 'SERVICE_NAME is not the service name');
  }
  if (
    service.name === 'fixora-api' &&
    !sameOrigins(variables.API_CORS_ALLOWED_ORIGINS, context.edge?.cors ?? 'none')
  ) {
    fail(
      'RAILWAY_CORS',
      context.edge?.cors === 'none' || context.edge === undefined
        ? 'API_CORS_ALLOWED_ORIGINS is not none while no web role is bound (FIX-DEP-004 D12)'
        : 'API_CORS_ALLOWED_ORIGINS is not exactly the https origins of the bound web roles (FIX-DEP-004 D12)',
    );
  }
  return [...findings, ...checkCrossField(service, variables)];
}

/**
 * Two `API_CORS_ALLOWED_ORIGINS` values allow the same origins: both `none`, or the same set of
 * comma-separated origins (space around a comma ignored, as the API's parser does), each once.
 */
export function sameOrigins(value, expected) {
  if (typeof value !== 'string') return false;
  const split = (text) => text.split(',').map((part) => part.trim());
  if (expected === 'none' || value.trim() === 'none') return value.trim() === expected;
  const have = split(value);
  const want = split(expected);
  return (
    new Set(have).size === have.length &&
    have.length === want.length &&
    want.every((origin) => have.includes(origin))
  );
}

/**
 * The cross-field rules the processes enforce at start-up (`apiSettingsFrom`,
 * `workerHealthSettingsFrom`, `createOutboxDispatcher`, `retentionExpirySettingsFrom`), checked
 * before Railway starts them.
 */
/** The four media-limit keys of OD-W2-02 (FIX-VS-002 F-1), carried by `fixora-api` and `fixora-ai-worker`. */
export const MEDIA_LIMIT_KEYS = Object.freeze([
  'DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES',
  'DIAGNOSIS_MEDIA_MAX_SIZE_BYTES',
  'DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE',
  'DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS',
]);
/** The largest photo that may be added (OD-W2-02): optional, only beside the four, and for `fixora-api` only. */
export const PHOTO_LIMIT_KEY = 'DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES';
/** The two credential-document keys of OD-SUP-002-01 (FIX-VS-003), carried by `fixora-api` only. */
export const EVIDENCE_LIMIT_KEYS = Object.freeze([
  'SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES',
  'SUPPLY_EVIDENCE_MAX_SIZE_BYTES',
]);
/** The two work-order evidence keys of OD-SVC-001-01 (FIX-SVC-002), carried by `fixora-api` only. */
export const WORK_ORDER_EVIDENCE_LIMIT_KEYS = Object.freeze([
  'SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES',
  'SERVICE_EVIDENCE_MAX_SIZE_BYTES',
]);
/** Mirror of `CONTENT_TYPE_VALUE` in settings.ts (the source of truth). */
const CONTENT_TYPE_VALUE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

function checkCrossField(service, variables) {
  const findings = [];
  const fail = (message) =>
    findings.push(finding('RAILWAY_VARIABLE_INVALID', service.name, message));
  const int = (key) => (/^\d+$/.test(variables[key] ?? '') ? Number(variables[key]) : undefined);
  const together = (names) => {
    const set = names.filter((name) => variables[name] !== undefined).length;
    if (set !== 0 && set !== names.length)
      fail(`${names.join(', ')} are set together or not at all`);
  };
  // FIX-VS-002 F-1 (OD-W2-02): the four media-limit keys are set together or not at all, and the
  // type list passes the rules `mediaLimitsFromValues` applies at start-up. MIRROR: the source of
  // truth is `CONTENT_TYPE_VALUE` and `mediaLimitsFromValues` in
  // domains/diagnosis-ai/src/domain/state-machines/settings.ts; keep the two in step.
  together(MEDIA_LIMIT_KEYS);
  // the field's own bounds refuse what is no number or below 1
  if (
    variables[PHOTO_LIMIT_KEY] !== undefined &&
    !(Number(variables[PHOTO_LIMIT_KEY]) <= (int('DIAGNOSIS_MEDIA_MAX_SIZE_BYTES') ?? -1))
  ) {
    fail(
      `${PHOTO_LIMIT_KEY} is set only beside the other media limits, and at most DIAGNOSIS_MEDIA_MAX_SIZE_BYTES`,
    );
  }
  const mediaTypes = variables.DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES;
  if (mediaTypes !== undefined) {
    const types = mediaTypes.split(',').map((type) => type.trim());
    if (!types.every((type) => CONTENT_TYPE_VALUE.test(type))) {
      fail(
        'DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES must be a comma-separated list of lower-case type/subtype values',
      );
    } else if (new Set(types).size !== types.length) {
      fail('DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES must not repeat a type');
    }
  }
  // FIX-VS-003 (OD-SUP-002-01): the two document-limit keys are set together or not at all, with the
  // same type-list rules. MIRROR: `evidenceLimitsFrom` in apps/api/src/config.ts.
  together(EVIDENCE_LIMIT_KEYS);
  const evidenceTypes = variables.SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES;
  if (evidenceTypes !== undefined) {
    const types = evidenceTypes.split(',').map((type) => type.trim());
    if (!types.every((type) => CONTENT_TYPE_VALUE.test(type))) {
      fail(
        'SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES must be a comma-separated list of lower-case type/subtype values',
      );
    } else if (new Set(types).size !== types.length) {
      fail('SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES must not repeat a type');
    }
  }
  // FIX-DIAG-009 (plan D-4, D-15): storage and the AI worker's processing settings, as the process
  // refuses them at start-up (MIRROR: `mediaProcessingFrom` and `optionalStorageSettingsFrom`)
  together(STORAGE_MANIFEST_KEYS);
  if (variables.R2_BUCKET !== undefined) {
    const sealed = sealedNamesOf(service);
    if (!STORAGE_SEALED_NAMES.every((name) => sealed.includes(name))) {
      fail('a service with R2_BUCKET seals R2_ACCESS_KEY and R2_SECRET_KEY (seal, then apply)');
    }
  }
  together(PROCESSING_SETTING_KEYS);
  const pBase = int('DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS');
  const pMax = int('DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS');
  if (pBase !== undefined && pMax !== undefined && pMax < pBase) {
    fail(
      'DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS must not be below DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS',
    );
  }
  const pStep = int('DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS');
  const pJob = int('DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS');
  if (pStep !== undefined && pJob !== undefined && pJob < pStep * MEDIA_PIPELINE_MAX_STEPS) {
    fail(
      'DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS must cover five DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS',
    );
  }
  const pLink = int('DIAGNOSIS_PROCESSING_READ_LINK_SECONDS');
  const ttl = int('STORAGE_SIGNED_URL_TTL_SECONDS');
  if (pLink !== undefined && ttl !== undefined && pLink > ttl) {
    fail('DIAGNOSIS_PROCESSING_READ_LINK_SECONDS must not be above STORAGE_SIGNED_URL_TTL_SECONDS');
  }
  for (const key of ['DIAGNOSIS_PROCESSING_VIDEO_CODECS', 'DIAGNOSIS_PROCESSING_AUDIO_CODECS']) {
    const codecs = variables[key];
    if (codecs === undefined) continue;
    const list = codecs.split(',').map((codec) => codec.trim());
    if (
      !list.every((codec) => /^[a-z0-9_]{1,32}$/.test(codec)) ||
      new Set(list).size !== list.length
    ) {
      fail(`${key} must be distinct lower-case FFmpeg codec names`);
    }
  }
  const longEdge = int('DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE');
  const shortEdge = int('DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE');
  if (longEdge !== undefined && shortEdge !== undefined && shortEdge > longEdge) {
    fail('DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE must not be above the long edge');
  }
  if (variables.DIAGNOSIS_PROCESSING_TOOL_DIR !== undefined) {
    fail('DIAGNOSIS_PROCESSING_TOOL_DIR is for local development only, never a deployed value');
  }
  const processingSwitch = variables.DIAGNOSIS_PROCESSING;
  if (processingSwitch !== undefined && processingSwitch !== 'off' && processingSwitch !== 'on') {
    fail('DIAGNOSIS_PROCESSING must be off or on');
  }
  if (processingSwitch === 'on') {
    const absent = [
      ...STORAGE_MANIFEST_KEYS,
      ...PROCESSING_SETTING_KEYS,
      ...MEDIA_LIMIT_KEYS,
    ].filter((key) => variables[key] === undefined);
    if (absent.length > 0) {
      fail(
        `DIAGNOSIS_PROCESSING is on without ${absent.join(', ')} (the process refuses to start)`,
      );
    }
    if ((variables.DIAGNOSIS_AI_PROVIDER ?? 'none') !== 'none') {
      fail('DIAGNOSIS_PROCESSING is on with an AI provider selected (FIX-DIAG-009 D-5)');
    }
  }
  // FIX-VS-012 Part 2b (plan B-1). MIRROR: the enum of `integrationScriptedPartnerSection`; the
  // process refuses an unknown value, so a manifest never carries one
  const scriptedPartner = variables.INTEGRATION_SCRIPTED_PARTNER;
  if (scriptedPartner !== undefined && !['off', 'answering', 'down'].includes(scriptedPartner)) {
    fail('INTEGRATION_SCRIPTED_PARTNER must be off, answering or down');
  }
  // OD-W4-09. MIRROR: the enum of `TECHNICIAN_CUSTOMER_DISCLOSURE` in apps/api/src/config.ts
  const disclosure = variables.TECHNICIAN_CUSTOMER_DISCLOSURE;
  if (disclosure !== undefined && !['off', 'test-data'].includes(disclosure)) {
    fail('TECHNICIAN_CUSTOMER_DISCLOSURE must be off or test-data');
  }
  // FIX-VS-010 plan section 12. MIRROR: `deliveryDrillFrom` in the Engagement domain
  const drill = variables.ENGAGEMENT_DELIVERY_DRILL_RECIPIENT;
  if (drill !== undefined && drill !== '' && !DRILL_RECIPIENT.test(drill)) {
    fail('ENGAGEMENT_DELIVERY_DRILL_RECIPIENT must be empty or one user id');
  }
  // FIX-DIAG-013 step 3. MIRROR: `labelReadingFrom` in apps/api/src/label-reading/index.ts
  if ((variables.LABEL_READING_PROVIDER ?? 'none') !== 'none') {
    const absent = [
      ...LABEL_READING_REQUIRED_KEYS,
      ...(variables.APP_ENV === 'production' ? LABEL_READING_DAY_LIMIT_KEYS : []),
    ].filter((key) => variables[key] === undefined);
    if (absent.length > 0) {
      fail(`LABEL_READING_PROVIDER is on without ${absent.join(', ')} (the API refuses to start)`);
    }
  } else if (REDIS_OPTIONAL_BACKENDS.includes(service.name) && variables.REDIS_URL !== undefined) {
    findings.push(
      finding(
        'RAILWAY_VARIABLE_UNKNOWN',
        service.name,
        'REDIS_URL is set while label reading, the only reader of it, is off',
      ),
    );
  }
  // FIX-SVC-002 (OD-SVC-001-01): the two work-order evidence keys are set together or not at all,
  // with the same type-list rules. MIRROR: `limitPairFrom` in apps/api/src/config.ts.
  together(WORK_ORDER_EVIDENCE_LIMIT_KEYS);
  const workOrderTypes = variables.SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES;
  if (workOrderTypes !== undefined) {
    const types = workOrderTypes.split(',').map((type) => type.trim());
    if (!types.every((type) => CONTENT_TYPE_VALUE.test(type))) {
      fail(
        'SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES must be a comma-separated list of lower-case type/subtype values',
      );
    } else if (new Set(types).size !== types.length) {
      fail('SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES must not repeat a type');
    }
  }
  const health = int('API_HEALTH_CHECK_TIMEOUT_MS');
  const request = int('API_REQUEST_TIMEOUT_MS');
  if (health !== undefined && request !== undefined && health >= request) {
    fail('API_HEALTH_CHECK_TIMEOUT_MS must be shorter than API_REQUEST_TIMEOUT_MS');
  }
  const base = int('OUTBOX_DISPATCH_BACKOFF_BASE_MS');
  const max = int('OUTBOX_DISPATCH_BACKOFF_MAX_MS');
  if (base !== undefined && max !== undefined && max < base) {
    fail('OUTBOX_DISPATCH_BACKOFF_MAX_MS must not be below OUTBOX_DISPATCH_BACKOFF_BASE_MS');
  }
  together(['WORKER_HEALTH_PORT', 'WORKER_HEALTH_CHECK_TIMEOUT_MS']);
  together(['API_SSE_HEARTBEAT_MS', 'API_SSE_MAX_LIFETIME_MS', 'API_SSE_MAX_STREAMS']);
  const heartbeat = int('API_SSE_HEARTBEAT_MS');
  const lifetime = int('API_SSE_MAX_LIFETIME_MS');
  if (heartbeat !== undefined && lifetime !== undefined && heartbeat >= lifetime) {
    fail('API_SSE_HEARTBEAT_MS must be shorter than API_SSE_MAX_LIFETIME_MS');
  }
  // FIX-DATA-007 D10: a run and its lease (twice the bound) end well before the next run
  const interval = int('RETENTION_EXPIRY_INTERVAL_MS');
  const runBound = int('RETENTION_EXPIRY_RUN_BOUND_MS');
  if (interval !== undefined && runBound !== undefined && runBound >= interval) {
    fail('RETENTION_EXPIRY_RUN_BOUND_MS must be shorter than RETENTION_EXPIRY_INTERVAL_MS');
  }
  // FIX-RISK-004 D9: the same rule for the Trust & Risk policy effective-date job
  const policyInterval = int('POLICY_EFFECTIVE_DATE_INTERVAL_MS');
  const policyRunBound = int('POLICY_EFFECTIVE_DATE_RUN_BOUND_MS');
  if (
    policyInterval !== undefined &&
    policyRunBound !== undefined &&
    policyRunBound >= policyInterval
  ) {
    fail(
      'POLICY_EFFECTIVE_DATE_RUN_BOUND_MS must be shorter than POLICY_EFFECTIVE_DATE_INTERVAL_MS',
    );
  }
  // FIX-ID-004 D16: the consumer runner's back-off and the account deletion workflow's bound
  const consumerBase = int('EVENT_CONSUMER_BACKOFF_BASE_MS');
  const consumerMax = int('EVENT_CONSUMER_BACKOFF_MAX_MS');
  if (consumerBase !== undefined && consumerMax !== undefined && consumerMax < consumerBase) {
    fail('EVENT_CONSUMER_BACKOFF_MAX_MS must not be below EVENT_CONSUMER_BACKOFF_BASE_MS');
  }
  const deletionInterval = int('ACCOUNT_DELETION_INTERVAL_MS');
  const deletionRunBound = int('ACCOUNT_DELETION_RUN_BOUND_MS');
  if (
    deletionInterval !== undefined &&
    deletionRunBound !== undefined &&
    deletionRunBound >= deletionInterval
  ) {
    fail('ACCOUNT_DELETION_RUN_BOUND_MS must be shorter than ACCOUNT_DELETION_INTERVAL_MS');
  }
  return findings;
}

const PRODUCTION_SOURCE_KEYS = Object.freeze(['repo', 'rootDirectory', 'branch', 'checkSuites']);

/**
 * What in a Production service's `source` makes Railway deploy by itself, or cannot be known not to
 * (G-DEP-008-3): a branch it follows (the empty text too), the wait for that branch's checks unless it
 * is off, and any key not known here, by name. `null` or an absent source is "not connected". `image`
 * says that the service runs an image, as a database does. Empty when it deploys only what a person
 * names.
 */
export function automaticDeploySettings(source, { image = false } = {}) {
  if (source === undefined || source === null) return [];
  if (typeof source !== 'object' || Array.isArray(source)) return ['source cannot be read'];
  const problems = [];
  if (source.branch !== undefined && source.branch !== null) problems.push('source.branch is set');
  if (![undefined, null, false].includes(source.checkSuites)) {
    problems.push('source.checkSuites is set');
  }
  for (const key of Object.keys(source)) {
    if (!PRODUCTION_SOURCE_KEYS.includes(key) && !(image && key === 'image')) {
      problems.push(`source.${key} is not known to be harmless`);
    }
  }
  return problems;
}

/** The words of a Production source finding, the same in the file and on the live project. */
export const followsNoBranch = (problem) =>
  `${problem}: Production follows no branch, a release deploys the approved commit by name (FIX-DEP-008 D-1, G-DEP-008-3)`;

/** The rules of one code service, in manifest shape (the live state is normalised to it). */
function checkCodeService(service, context) {
  const findings = [];
  const fail = (code, message) => findings.push(finding(code, service.name, message));
  const deployable = context.deployables.get(service.name);
  const declared = context.declared.get(service.name);
  const pkg = deployable.name;

  if (service.path !== declared.source || service.path !== `apps/${deployable.dir}`) {
    fail('RAILWAY_SOURCE_PATH', `path is not ${declared.source}`);
  }
  if (service.package !== pkg) fail('RAILWAY_SOURCE_PATH', `package is not ${pkg}`);
  if (service.type !== declared.type || service.type !== deployable.kind) {
    fail('RAILWAY_SOURCE_PATH', `type is not ${declared.type}`);
  }

  const source = service.source ?? {};
  if (typeof source.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(source.repo)) {
    fail('RAILWAY_SOURCE', 'source.repo is not an owner/repository name');
  }
  if (context.environment === PRODUCTION) {
    for (const problem of automaticDeploySettings(source)) {
      fail('RAILWAY_SOURCE', followsNoBranch(problem));
    }
  } else {
    if (typeof source.branch !== 'string' || source.branch === '') {
      fail('RAILWAY_SOURCE', 'source.branch is not set');
    }
    if (source.checkSuites !== true) fail('RAILWAY_SOURCE', 'source.checkSuites is not true');
  }
  if (source.rootDirectory !== undefined && source.rootDirectory !== null) {
    if (source.rootDirectory !== '/' && source.rootDirectory !== '') {
      fail('RAILWAY_SOURCE', 'source.rootDirectory is not the repository root (D6)');
    }
  }

  const build = service.build ?? {};
  if (build.buildCommand !== `pnpm turbo run build --filter=${pkg}...`) {
    fail('RAILWAY_BUILD', 'build.buildCommand is not the Turborepo build of its package');
  }
  const watch = build.watchPatterns;
  const expectedWatch = [`/apps/${deployable.dir}/**`, ...SHARED_WATCH_PATTERNS];
  if (
    !Array.isArray(watch) ||
    watch.length !== expectedWatch.length ||
    expectedWatch.some((pattern) => !watch.includes(pattern))
  ) {
    fail('RAILWAY_BUILD', 'build.watchPatterns are not its application and the shared trees');
  }

  const deploy = service.deploy ?? {};
  if (deploy.startCommand !== `${COMMAND_ENV} pnpm --filter ${pkg} start`) {
    fail('RAILWAY_NODE_ENV', `deploy.startCommand is not ${COMMAND_ENV} and its start script`);
  }
  const isApi = service.name === 'fixora-api';
  if (isApi && deploy.preDeployCommand !== PRE_DEPLOY_COMMAND) {
    fail('RAILWAY_PRE_DEPLOY', 'deploy.preDeployCommand is not the D8 migration command');
  }
  if (!isApi && deploy.preDeployCommand !== null && deploy.preDeployCommand !== undefined) {
    fail('RAILWAY_PRE_DEPLOY', 'only fixora-api carries a pre-deploy command');
  }

  if (service.name === 'fixora-ai-worker') {
    const set = (value) => value !== null && value !== undefined;
    if (set(deploy.healthcheckPath) || set(deploy.healthcheckTimeout)) {
      fail('RAILWAY_HEALTH', 'the AI worker placeholder has no HTTP health check (D10)');
    }
    // FIX-DIAG-009 D-7: the image carries FFmpeg, a system package, through Railpack's apt list
    if (service.variables?.[RAILPACK_APT_KEY] !== AI_WORKER_APT_PACKAGES) {
      fail(
        'RAILWAY_BUILD',
        `${RAILPACK_APT_KEY} is not ${AI_WORKER_APT_PACKAGES}: the AI worker image carries FFmpeg (FIX-DIAG-009 D-7)`,
      );
    }
  } else {
    if (!context.servesPath(service.name, deploy.healthcheckPath)) {
      fail('RAILWAY_HEALTH', 'deploy.healthcheckPath is not a path the application serves');
    }
    if (deploy.healthcheckTimeout !== HEALTHCHECK_TIMEOUT_SECONDS) {
      fail('RAILWAY_HEALTH', `deploy.healthcheckTimeout is not ${HEALTHCHECK_TIMEOUT_SECONDS}`);
    }
  }
  if (deploy.restartPolicyType !== RESTART_POLICY) {
    fail('RAILWAY_RESTART', `deploy.restartPolicyType is not ${RESTART_POLICY}`);
  }
  if (!Number.isSafeInteger(deploy.restartPolicyMaxRetries) || deploy.restartPolicyMaxRetries < 1) {
    fail('RAILWAY_RESTART', 'deploy.restartPolicyMaxRetries is not a positive integer');
  }
  const sleeps = deploy.sleepApplication === true;
  if (sleeps !== (service.type === 'web')) {
    fail('RAILWAY_SLEEP', sleeps ? 'only web clients sleep' : 'a web client sleeps when idle');
  }

  const keys = context.keys.get(service.name);
  findings.push(...checkVariables(service, context, keys), ...checkPort(service));
  if (service.name === 'fixora-worker') {
    const variables = service.variables ?? {};
    if (variables.PORT === undefined || variables.PORT !== variables.WORKER_HEALTH_PORT) {
      fail('RAILWAY_WORKER_PORT', 'PORT must equal WORKER_HEALTH_PORT (D9)');
    }
  }
  return findings;
}

/**
 * The rules of one database template. On the live project `template` is read from the running image
 * (`templateOfImage`), and `source`, `build` and `deploy.startCommand` are present only when Railway
 * holds a repository, a build command or a start command; the template's own variables are not
 * judged (they carry its generated credential).
 */
function checkDatabaseService(service, context) {
  const findings = [];
  const fail = (code, message) => findings.push(finding(code, service.name, message));
  const declared = context.declared.get(service.name);
  if (service.type !== declared.type || service.template !== declared.type) {
    fail('RAILWAY_SOURCE_PATH', `type is not the ${declared.type} template`);
  }
  for (const key of ['path', 'package', 'source', 'build', 'variables', 'sealedVariables']) {
    if (service[key] !== undefined) {
      fail('RAILWAY_SOURCE_PATH', `${key} is not set on a database template (D2)`);
    }
  }
  const start = service.deploy?.startCommand;
  if (start !== undefined && start !== null) {
    const server = TEMPLATE_SERVERS[declared.type];
    if (typeof start !== 'string' || server === undefined || !server.test(start)) {
      fail('RAILWAY_SOURCE_PATH', `deploy.startCommand is not the ${declared.type} template's own`);
    }
  }
  if (service.deploy?.sleepApplication === true) {
    fail('RAILWAY_SLEEP', 'a database never sleeps (D11)');
  }
  return findings;
}

/**
 * The resource ceilings of one service, manifest or live (D15): `limits.cpu` a vCPU count in
 * (0, 2], `limits.memoryBytes` a whole number of bytes from 256 MiB to 2 GiB.
 */
function checkLimits(service) {
  const findings = [];
  const fail = (message) => findings.push(finding('RAILWAY_LIMITS', service.name, message));
  const limits = service.limits;
  if (limits === null || typeof limits !== 'object' || Array.isArray(limits)) {
    fail('limits (cpu, memoryBytes) are not set (D15)');
    return findings;
  }
  const { cpu, memoryBytes } = limits;
  if (!Number.isFinite(cpu) || cpu <= 0 || cpu > LIMIT_BOUNDS.cpuMax) {
    fail(`limits.cpu is not a vCPU count above 0 and at most ${String(LIMIT_BOUNDS.cpuMax)} (D15)`);
  }
  if (
    !Number.isSafeInteger(memoryBytes) ||
    memoryBytes < LIMIT_BOUNDS.memoryBytesMin ||
    memoryBytes > LIMIT_BOUNDS.memoryBytesMax
  ) {
    fail('limits.memoryBytes is not a whole number of bytes from 256 MiB to 2 GiB (D15)');
  }
  return findings;
}

/** A hostname as printed: itself when it is a DNS name, otherwise a placeholder (never a value). */
const shownHost = (host) => (isDomainName(host) ? host : '(a domain that is not a hostname)');

/**
 * A service's custom domains as `{ hostname, targetPort }` entries (manifest and live alike); an
 * entry that is not an object, or whose hostname is not a string, is returned as `undefined`.
 */
export function customDomainsOf(service) {
  const value = service?.customDomains;
  if (!Array.isArray(value)) return [];
  return value.map((entry) =>
    entry !== null &&
    typeof entry === 'object' &&
    !Array.isArray(entry) &&
    typeof entry.hostname === 'string'
      ? entry
      : undefined,
  );
}

/** A port a service listens on and a domain targets: a whole number from 1 to 65535. */
export const isPort = (port) => Number.isSafeInteger(port) && port >= 1 && port <= 65535;

/**
 * The ingress of one service (FIX-DEP-001 D3, amended by FIX-DEP-004 D8): no Railway-generated
 * domain (`serviceDomains`) and no TCP proxy anywhere; `customDomains` (`{ hostname, targetPort }`
 * entries) exactly the hostname the environment's Cloudflare configuration binds to this role, and
 * only on a public service. The target port is `checkPort`'s.
 */
function checkIngress(service, context, declared) {
  const findings = [];
  const fail = (message) => findings.push(finding('RAILWAY_INGRESS', service.name, message));
  const listed = (key) => {
    const value = service[key];
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      fail(`${key} is not a list`);
      return [];
    }
    return value;
  };
  if (listed('domains').length > 0) fail('has a public domain (D3)');
  if (listed('serviceDomains').length > 0) {
    fail('has a Railway-generated domain, which would bypass the edge (D3, FIX-DEP-004 D8)');
  }
  if (listed('tcpProxies').length > 0) fail('has a TCP proxy (D3)');
  const bound = context.edge?.bound?.get(service.name);
  const isPublic = declared.public === true;
  const entries = listed('customDomains').length === 0 ? [] : customDomainsOf(service);
  if (entries.includes(undefined)) {
    fail('a custom domain entry is not { hostname, targetPort } (FIX-DEP-004 D8)');
  }
  const custom = entries.filter(Boolean).map((entry) => entry.hostname);
  if (new Set(custom).size !== custom.length) fail('lists a custom domain twice');
  for (const host of custom) {
    if (!isPublic) {
      fail(`a private service gets no custom domain: ${shownHost(host)} (FIX-DEP-004 D8)`);
    } else if (host !== bound) {
      fail(
        `custom domain ${shownHost(host)} is not the hostname bound to this role (FIX-DEP-004 D8)`,
      );
    }
  }
  if (bound !== undefined && isPublic && !custom.includes(bound)) {
    fail(`has no custom domain ${bound}, the hostname bound to this role (FIX-DEP-004 D8)`);
  }
  return findings;
}

/**
 * The port of one code service (FIX-DEP-004 D8, amended at provisioning): Railway left a new
 * custom domain's target port `null`, so a service with a custom domain declares `PORT` as a literal
 * port (never 0, never a reference) and every custom domain's `targetPort` equals it; a missing,
 * `null` or other target port is a finding. Without a custom domain `PORT` stays Railway's injected
 * one and is no variable, except on `fixora-worker`, whose `PORT` is its health port (D9,
 * `RAILWAY_WORKER_PORT`). A finding names the hostname, never the port value.
 */
function checkPort(service) {
  const findings = [];
  const fail = (message) => findings.push(finding('RAILWAY_PORT', service.name, message));
  const variables =
    service.variables !== null && typeof service.variables === 'object' ? service.variables : {};
  const declared = Object.hasOwn(variables, PORT_KEY);
  const domains = customDomainsOf(service).filter(Boolean);
  if (domains.length === 0) {
    if (declared && service.name !== 'fixora-worker') {
      fail('PORT is set without a custom domain; Railway injects it there (FIX-DEP-004 D8)');
    }
    return findings;
  }
  const raw = variables[PORT_KEY];
  const port = typeof raw === 'string' && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : undefined;
  if (!isPort(port)) {
    fail(
      declared
        ? 'PORT is not a literal port from 1 to 65535; a service with a custom domain declares the port it listens on (FIX-DEP-004 D8)'
        : 'PORT is not set; a service with a custom domain declares the port it listens on (FIX-DEP-004 D8)',
    );
  }
  for (const { hostname, targetPort } of domains) {
    if (!isPort(targetPort)) {
      fail(
        `custom domain ${shownHost(hostname)} has no target port (missing, null or not a port) (FIX-DEP-004 D8)`,
      );
    } else if (isPort(port) && targetPort !== port) {
      fail(`custom domain ${shownHost(hostname)} targets a port other than PORT (FIX-DEP-004 D8)`);
    }
  }
  return findings;
}

/**
 * The rules of one service, manifest or live (normalised to the manifest's shape): its ingress
 * (`checkIngress`), region, ceilings and, for a code service, everything else.
 */
export function checkService(service, context) {
  const findings = [];
  const declared = context.declared.get(service.name);
  if (declared === undefined) {
    return [finding('RAILWAY_SERVICE_SET', service.name, 'is not a resource of the manifest YAML')];
  }
  findings.push(...checkIngress(service, context, declared));
  // FIX-DEP-003 D-2: a Production service's region is null until the owner decides it (OD-W11-03);
  // `apply.mjs` refuses Production while it is (`productionUnset`)
  const unsetInProduction = context.environment === PRODUCTION && service.region === null;
  if (service.region !== REGION && !unsetInProduction) {
    findings.push(finding('RAILWAY_REGION', service.name, `region is not ${REGION}`));
  }
  findings.push(...checkLimits(service));
  if (context.deployables.has(service.name)) {
    findings.push(...checkCodeService(service, context));
  } else {
    findings.push(...checkDatabaseService(service, context));
  }
  return findings;
}

/** The service set: exactly the ten names of the manifest YAML, each once. */
export function checkServiceSet(names, context) {
  const findings = [];
  const seen = new Set();
  for (const name of names) {
    if (seen.has(name)) findings.push(finding('RAILWAY_SERVICE_SET', name, 'appears twice'));
    seen.add(name);
  }
  for (const name of context.declared.keys()) {
    if (!seen.has(name)) findings.push(finding('RAILWAY_SERVICE_SET', name, 'is missing'));
  }
  return findings;
}

/**
 * The budget (D1, D15): a monitored monthly amount, never a Railway usage limit. Railway sets limits
 * per workspace, and Fixora's projects share their workspace with other clients' projects, so a
 * limit reached would stop every one of them. A budget shared by several projects (FIX-DEP-002 D9)
 * lists their environments in `shared`, its own among them, each once.
 */
export function checkBudget(manifest) {
  const findings = [];
  if (manifest !== null && typeof manifest === 'object' && Object.hasOwn(manifest, 'usageLimit')) {
    findings.push(
      finding(
        'RAILWAY_BUDGET',
        'budget',
        'usageLimit must not be set: Railway limits are per workspace, and a limit on the shared workspace would stop every project in it (D1)',
      ),
    );
  }
  const budget = manifest?.budget;
  const production = manifest?.environment?.name === PRODUCTION;
  // FIX-DEP-003 D-3: Production's budget is null until the owner sets it (OD-W11-03), and never shared
  if (production && budget === null) return findings;
  if (
    production &&
    budget !== null &&
    typeof budget === 'object' &&
    Object.hasOwn(budget, 'shared')
  ) {
    findings.push(
      finding(
        'RAILWAY_BUDGET',
        'budget',
        'a Production budget is its own: no budget.shared with a test environment (FIX-DEP-003 D-3)',
      ),
    );
  }
  if (
    !Number.isFinite(budget?.monthlyDollars) ||
    budget.monthlyDollars <= 0 ||
    // whole cents, so the budget compared is the budget the report prints
    Math.round(budget.monthlyDollars * 100) / 100 !== budget.monthlyDollars ||
    budget.enforcement !== BUDGET_ENFORCEMENT
  ) {
    findings.push(
      finding(
        'RAILWAY_BUDGET',
        'budget',
        `budget is not a positive monthlyDollars in whole cents with enforcement "${BUDGET_ENFORCEMENT}" (D15)`,
      ),
    );
  }
  if (budget !== null && typeof budget === 'object' && Object.hasOwn(budget, 'shared')) {
    const shared = budget.shared;
    const own = manifest?.environment?.name;
    if (
      !Array.isArray(shared) ||
      new Set(shared).size !== shared.length ||
      shared.some((environment) => !NON_PRODUCTION_ENVIRONMENTS.includes(environment)) ||
      !shared.includes(own)
    ) {
      findings.push(
        finding(
          'RAILWAY_BUDGET',
          'budget',
          `budget.shared is not a list of distinct environments (${NON_PRODUCTION_ENVIRONMENTS.join(', ')}) naming this manifest's own (FIX-DEP-002 D9, FIX-DEP-003 D-3)`,
        ),
      );
    }
  }
  return findings;
}

/**
 * The declared backup posture of a non-production manifest (FIX-DATA-006 D7): no provider backups,
 * no point-in-time recovery, and the restore drill that rehearses a restore. Declared only: `verify`
 * does not read it live. A schedule would also choose Railway's fixed retention, an owner decision.
 */
export const RECOVERY_POSTURE = Object.freeze({
  providerBackups: 'none',
  pitr: false,
  drill: 'scripts/recovery/restore-drill.mjs',
});

/**
 * The declared backup posture of Production until the owner decides it (FIX-DEP-003 D-4, OD-W11-05):
 * provider backups and point-in-time recovery unset (`null`), so `apply.mjs` refuses Production. The
 * answer to OD-W11-05 amends this rule under that decision; no other value passes until then.
 */
export const PRODUCTION_RECOVERY_UNSET = Object.freeze({
  providerBackups: null,
  pitr: null,
  drill: 'scripts/recovery/restore-drill.mjs',
});

/**
 * `RAILWAY_RECOVERY`: the manifest's `recovery` block is exactly `RECOVERY_POSTURE`, or for
 * Production exactly `PRODUCTION_RECOVERY_UNSET`.
 */
export function checkRecovery(manifest) {
  const recovery = manifest?.recovery;
  const production = manifest?.environment?.name === PRODUCTION;
  const posture = production ? PRODUCTION_RECOVERY_UNSET : RECOVERY_POSTURE;
  const block = recovery !== null && typeof recovery === 'object' && !Array.isArray(recovery);
  const keys = block ? Object.keys(recovery) : [];
  const expected = Object.keys(posture);
  const exact =
    block &&
    keys.length === expected.length &&
    keys.every((key) => expected.includes(key)) &&
    expected.every((key) => recovery[key] === posture[key]);
  if (production) {
    return exact
      ? []
      : [
          finding(
            'RAILWAY_RECOVERY',
            'recovery',
            `a Production recovery must be exactly { providerBackups: null, pitr: null, drill: "${posture.drill}" } until the owner decides backups (OD-W11-05; FIX-DEP-003 D-4)`,
          ),
        ];
  }
  return exact
    ? []
    : [
        finding(
          'RAILWAY_RECOVERY',
          'recovery',
          `recovery must be exactly { providerBackups: "none", pitr: false, drill: "${RECOVERY_POSTURE.drill}" }: no backup schedule or point-in-time recovery without an owner decision (FIX-DATA-006 D7, OD-DATA-006-02)`,
        ),
      ];
}

/**
 * The adapter settings a Production manifest may hold until the owner switches each on (FIX-DEP-003
 * D-5; switching on is FIX-PROD-008's): each key absent, or exactly its "off" value. A key not listed
 * here is judged by the other rules only.
 */
export const PRODUCTION_ADAPTERS_OFF = Object.freeze({
  AUTH_PROVIDER: 'unselected',
  PUBLIC_AUTH_PROVIDER: 'none',
  EMAIL_PROVIDER: 'none',
  DIAGNOSIS_AI_PROVIDER: 'none',
  DIAGNOSIS_PROCESSING: 'off',
  FULFILLMENT_MATCHING_ENABLED: 'false',
  // FIX-PROD-005: no erasure decision in Production while no erasure pass is scheduled
  ACCOUNT_ERASURE_DECISIONS_ENABLED: 'false',
  // FIX-COM-006 Part 2: no payment provider in Production (OD-W6-09: no live key until Wave 11)
  PAYMENT_PROVIDER: 'unselected',
  // FIX-DIAG-013: no customer photo reaches the provider before its signed terms (OD-W2-09)
  LABEL_READING_PROVIDER: 'none',
  PUBLIC_LABEL_PHOTO: 'off',
  // FIX-VS-012 Part 2b: the scripted partner is never composed in Production (OD-W10-03 A)
  INTEGRATION_SCRIPTED_PARTNER: 'off',
  // OD-W4-09: no real address is told to a technician before the answer of counsel is recorded
  TECHNICIAN_CUSTOMER_DISCLOSURE: 'off',
  // FIX-VS-010 plan section 12: no message to a real customer is ever made to fail
  ENGAGEMENT_DELIVERY_DRILL_RECIPIENT: '',
});

/**
 * The web keys that name another role's host (FIX-DEP-003 D-6), with that role: in Production each is
 * absent while the role has no host, and exactly `https://<host>` once it has one.
 */
export const PRODUCTION_HOST_KEYS = Object.freeze({
  PUBLIC_API_BASE_URL: 'fixora-api',
  PUBLIC_TECHNICIAN_APP_ORIGIN: 'technician-web',
  PUBLIC_CONTRACTOR_APP_ORIGIN: 'contractor-web',
});

/**
 * The keys of a staff web application that only mean something once it has a host and a sign-in
 * (FIX-SEC-005 Part 3b): the origin it answers on, the Cloudflare Access team and audience, and the
 * identity provider project. In Production, while the role has no host, none is required; the
 * service answers nobody without the edge keys (the closed default of Part 3a), and a sealed name
 * stays unlisted until the owner binds a Production host.
 */
export const PRODUCTION_STAFF_KEYS = Object.freeze([
  'PUBLIC_AUTH_PROVIDER',
  'STAFF_APP_ORIGIN',
  'STAFF_EDGE_ACCESS_TEAM_DOMAIN',
  'STAFF_EDGE_ACCESS_AUDIENCE',
  'STYTCH_PROJECT_ID',
  'STYTCH_SECRET',
  'STYTCH_ENV',
]);

/** The storage keys a Production manifest holds none of until the owner's R2 exists (D-5). */
const PRODUCTION_NO_STORAGE = Object.freeze([
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'PUBLIC_STORAGE_ORIGIN',
  'PUBLIC_EVIDENCE_ORIGIN',
]);

/** A payment key: every payment setting but the selector itself. */
const PAYMENT_KEY = /^PAYMENT_(?!PROVIDER$)/;

/** The sealed migration login `db:migrate` requires in Production (FIX-DEP-008 D-2). */
export const PRODUCTION_MIGRATION_SEALED = 'DATABASE_MIGRATION_URL';

/**
 * The only sealed names a Production service may list while every adapter is off (FIX-DEP-003 D-5,
 * review M-1): the API's migration login, and the web clients' public sign-in token name (exempt from
 * the template rule, inert while `PUBLIC_AUTH_PROVIDER` is `none`). Every other service seals nothing.
 */
export const PRODUCTION_SEALED_ALLOWED = Object.freeze({
  'fixora-api': Object.freeze([PRODUCTION_MIGRATION_SEALED]),
  'homeowner-web': Object.freeze(['PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN']),
  'technician-web': Object.freeze(['PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN']),
  'contractor-web': Object.freeze(['PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN']),
});

/**
 * `RAILWAY_PRODUCTION` (FIX-DEP-003 D-5): the rules a Production manifest meets beyond every other
 * rule. Every adapter starts off (`PRODUCTION_ADAPTERS_OFF`), no service holds a storage key, and
 * `fixora-api` seals the migration login (FIX-DEP-008 D-2). While a payment case is unproven
 * (FIX-COM-006 box 4), a payment provider and every payment key, sealed or as a plain value, are
 * refused for that reason also, so that neither list above opens live payments when it is widened. Empty for any other environment.
 */
export function checkProduction(manifest, unproven = undefined) {
  if (manifest?.environment?.name !== PRODUCTION) return [];
  const findings = [];
  const unprovenCount = (unproven ?? readUnprovenCaseNames(repositoryRoot)).length;
  const services = Array.isArray(manifest?.services) ? manifest.services : [];
  for (const service of services) {
    const value = service?.variables;
    const variables =
      value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const fail = (message) =>
      findings.push(finding('RAILWAY_PRODUCTION', String(service?.name), message));
    for (const [key, off] of Object.entries(PRODUCTION_ADAPTERS_OFF)) {
      if (Object.hasOwn(variables, key) && variables[key] !== off) {
        fail(
          `${key} is not ${off === '' ? 'empty' : off}: no adapter is switched on in Production by this manifest (FIX-PROD-008)`,
        );
      }
    }
    for (const key of PRODUCTION_NO_STORAGE) {
      if (Object.hasOwn(variables, key)) {
        fail(
          `${key} is set: Production has no object store until the owner's R2 exists (OD-W11-03)`,
        );
      }
    }
    if (unprovenCount > 0) {
      const held = [
        ...(![undefined, 'unselected'].includes(variables.PAYMENT_PROVIDER)
          ? ['PAYMENT_PROVIDER']
          : []),
        ...Object.keys(variables).filter((key) => PAYMENT_KEY.test(key)),
        ...sealedNamesOf(service).filter((key) => /^PAYMENT_/.test(key)),
      ];
      for (const key of held) {
        fail(
          `holds ${key}: no payment provider and no live key in Production while ${String(unprovenCount)} payment case(s) are unproven (FIX-COM-006, unproven-cases.json)`,
        );
      }
    }
    // review M-1: a sealed name is set by the owner in the dashboard and read by `verify` by presence
    // only, so an adapter or storage key moved into `sealedVariables` would escape every rule above.
    // Production seals only the names it needs while every adapter is off (FIX-PROD-008 widens it).
    const allowedSealed = PRODUCTION_SEALED_ALLOWED[service?.name] ?? [];
    for (const name of sealedNamesOf(service)) {
      if (!allowedSealed.includes(name)) {
        fail(
          `seals ${name}: Production seals only ${allowedSealed.length > 0 ? allowedSealed.join(', ') : 'nothing'} on this service until an adapter is switched on (FIX-PROD-008)`,
        );
      }
    }
    if (
      service?.name === 'fixora-api' &&
      !sealedNamesOf(service).includes(PRODUCTION_MIGRATION_SEALED)
    ) {
      fail(
        `does not seal ${PRODUCTION_MIGRATION_SEALED}: db:migrate refuses Production without the migration login (FIX-DEP-008 D-2)`,
      );
    }
  }
  return findings;
}

/**
 * What the owner has not yet decided in a Production manifest (FIX-DEP-003 D-2 to D-4): the region
 * of any service, the budget, and the backup posture. `apply.mjs` refuses Production while this is
 * not empty, after the IDs (D1) and before any rule or call. Empty for any other environment.
 */
export function productionUnset(manifest) {
  if (manifest?.environment?.name !== PRODUCTION) return [];
  const unset = [];
  const services = Array.isArray(manifest?.services) ? manifest.services : [];
  if (services.length === 0 || services.some((service) => (service?.region ?? null) === null)) {
    unset.push('region');
  }
  if ((manifest?.budget ?? null) === null) unset.push('budget');
  if ((manifest?.recovery?.providerBackups ?? null) === null)
    unset.push('recovery.providerBackups');
  if ((manifest?.recovery?.pitr ?? null) === null) unset.push('recovery.pitr');
  return unset;
}

/** The environments one manifest's budget covers: its `shared` list, or its own environment. */
export function budgetEnvironments(manifest) {
  const shared = manifest?.budget?.shared;
  return Array.isArray(shared) ? [...shared] : [manifest?.environment?.name];
}

/** Two budgets are the same budget: amount, enforcement and the same shared environments. */
export function sameBudget(a, b) {
  const key = (budget) =>
    JSON.stringify([
      budget?.monthlyDollars,
      budget?.enforcement,
      Array.isArray(budget?.shared) ? [...budget.shared].sort() : null,
    ]);
  return key(a) === key(b);
}

/** A Railway reference to shared (project-wide) variables, `${{shared.KEY}}`, spaces allowed. */
const SHARED_REFERENCE = /\$\{\{\s*shared\./;

const STAFF_AUDIENCE_KEY = 'STAFF_EDGE_ACCESS_AUDIENCE';

/** Every staff-access audience tag a manifest names, on any service; case and outer space do not make another tag. */
function staffAudiencesOf(manifest) {
  const services = Array.isArray(manifest?.services) ? manifest.services : [];
  return new Set(
    services
      .map((service) => service?.variables?.[STAFF_AUDIENCE_KEY])
      .filter((tag) => typeof tag === 'string' && tag.trim() !== '')
      .map((tag) => tag.trim().toLowerCase()),
  );
}

/**
 * The rules over every manifest of `deploy/railway/` together (FIX-DEP-002 D4, D9); `entries` is
 * `[{ fileName, manifest }]`. `RAILWAY_ISOLATION`: each file's `environment.name` is its file name
 * and one of `RAILWAY_ENVIRONMENTS`, its `requirement` is the one that owns that environment's
 * manifest, no file holds a `shared.` reference, and no project ID, environment ID or project name
 * appears in two files; and Production's staff-access audience tag is in no other manifest, so a
 * sign-in to a test environment never opens a Production staff application (Development and Staging
 * share theirs by decision P3b-D2 of FIX-SEC-005). `RAILWAY_BUDGET`: every environment a shared budget names has a manifest,
 * and each carries the same budget. Findings name the files, never an ID.
 */
export function checkManifestSet(entries) {
  const findings = [];
  const byFile = new Map(entries.map((entry) => [entry.fileName, entry.manifest]));
  const seen = { 'project ID': new Map(), 'environment ID': new Map(), 'project name': new Map() };
  for (const { fileName, manifest } of entries) {
    const fail = (message) => findings.push(finding('RAILWAY_ISOLATION', fileName, message));
    const environment = manifest?.environment?.name;
    if (!RAILWAY_ENVIRONMENTS.includes(environment)) {
      fail(`environment.name is not one of ${RAILWAY_ENVIRONMENTS.join(', ')}`);
    } else {
      if (fileName !== `${environment}.json`) {
        fail(`environment.name ${environment} is not its file name`);
      }
      if (manifest?.requirement !== MANIFEST_OWNERS[environment]) {
        fail(
          `requirement is not ${MANIFEST_OWNERS[environment]}, which owns the ${environment} manifest`,
        );
      }
    }
    if (SHARED_REFERENCE.test(JSON.stringify(manifest ?? null))) {
      fail('holds a shared-variable Railway reference, which no environment may share');
    }
    for (const [label, value] of [
      ['project ID', manifest?.project?.id],
      ['environment ID', manifest?.environment?.id],
      ['project name', manifest?.project?.name],
    ]) {
      if (typeof value !== 'string' || value.trim() === '') continue;
      seen[label].set(value, [...(seen[label].get(value) ?? []), fileName]);
    }
  }
  for (const [label, values] of Object.entries(seen)) {
    for (const files of values.values()) {
      if (files.length > 1) {
        findings.push(
          finding(
            'RAILWAY_ISOLATION',
            [...files].sort().join(', '),
            `name the same ${label}; one per environment`,
          ),
        );
      }
    }
  }
  const isProduction = ({ fileName, manifest }) =>
    fileName === `${PRODUCTION}.json` || manifest?.environment?.name === PRODUCTION;
  for (const own of entries.filter(isProduction)) {
    const tags = staffAudiencesOf(own.manifest);
    for (const other of entries.filter((entry) => !isProduction(entry))) {
      if (![...staffAudiencesOf(other.manifest)].some((tag) => tags.has(tag))) continue;
      findings.push(
        finding(
          'RAILWAY_ISOLATION',
          [own.fileName, other.fileName].sort().join(', '),
          `name the same ${STAFF_AUDIENCE_KEY}: a test environment's staff sign-in would pass the Production check`,
        ),
      );
    }
  }
  const compared = new Set();
  for (const { fileName, manifest } of entries) {
    const shared = manifest?.budget?.shared;
    if (!Array.isArray(shared)) continue;
    for (const environment of shared) {
      const other = `${environment}.json`;
      if (other === fileName || typeof environment !== 'string') continue;
      if (!byFile.has(other)) {
        findings.push(
          finding(
            'RAILWAY_BUDGET',
            fileName,
            `budget.shared names ${environment}, which has no manifest (FIX-DEP-002 D9)`,
          ),
        );
        continue;
      }
      const pair = [fileName, other].sort().join(', ');
      if (compared.has(pair)) continue;
      compared.add(pair);
      if (!sameBudget(manifest.budget, byFile.get(other)?.budget)) {
        findings.push(
          finding(
            'RAILWAY_BUDGET',
            pair,
            'are in one shared budget but carry different budgets (FIX-DEP-002 D9)',
          ),
        );
      }
    }
  }
  return findings;
}

/** The email limits one account budget is shared by (FIX-ENG-006 review M-2). */
export const EMAIL_SEND_LIMIT_KEYS = Object.freeze({
  daily: 'EMAIL_PROVIDER_DAILY_SEND_LIMIT',
  monthly: 'EMAIL_PROVIDER_MONTHLY_SEND_LIMIT',
});

/**
 * The caps of the email limits, read from the section's own `max` literals (the vendor's free-tier
 * limits, `platform/notifications/src/resend/config.ts`), so the source is the one place they live.
 */
export function emailSendCapsOf(root) {
  const fields = parseSectionFields(readRepo(root, SECTION_SOURCES.emailProviderSection));
  const max = (key) => fields.find((field) => field.key === key)?.max;
  const caps = {
    daily: max(EMAIL_SEND_LIMIT_KEYS.daily),
    monthly: max(EMAIL_SEND_LIMIT_KEYS.monthly),
  };
  if (!Number.isSafeInteger(caps.daily) || !Number.isSafeInteger(caps.monthly)) {
    throw new Error('the email provider section declares no daily and monthly send-limit caps');
  }
  return caps;
}

/**
 * `RAILWAY_EMAIL_BUDGET` (FIX-ENG-006 review M-2; ADR-0020): every environment sends through ONE
 * provider account, so each environment's limits are its share of one budget. The sum of the daily,
 * and of the monthly, limits of every service of every manifest stays at or below the caps; a limit
 * that is not a whole number counts as over. Findings name the files and the key, never a value.
 */
export function checkEmailSendBudget(entries, caps) {
  const findings = [];
  for (const [period, key] of Object.entries(EMAIL_SEND_LIMIT_KEYS)) {
    let sum = 0;
    const files = [];
    for (const { fileName, manifest } of entries) {
      for (const service of Array.isArray(manifest?.services) ? manifest.services : []) {
        const raw = service?.variables?.[key];
        if (raw === undefined) continue;
        files.push(fileName);
        const value = /^\d+$/.test(String(raw)) ? Number(raw) : Number.POSITIVE_INFINITY;
        sum += value;
      }
    }
    if (sum > caps[period]) {
      findings.push(
        finding(
          'RAILWAY_EMAIL_BUDGET',
          [...new Set(files)].sort().join(', '),
          `${key} summed over every environment exceeds the ${period} cap of the one provider account (ADR-0020)`,
        ),
      );
    }
  }
  return findings;
}

/**
 * FIX-HO-023 D-1, FIX-TECH-023 D-1: an app offers the photo of a label only where the API reads one. The
 * apps cannot know it by themselves, so the switches are held together here. The technician app also
 * answers every page with an error while it is on outside development, because the server reads no
 * technician's photo there.
 */
export function checkLabelPhoto(manifest) {
  const services = Array.isArray(manifest?.services) ? manifest.services : [];
  const variablesOf = (name) => services.find((service) => service?.name === name)?.variables ?? {};
  const reads = (variablesOf('fixora-api').LABEL_READING_PROVIDER ?? 'none') !== 'none';
  return ['homeowner-web', 'technician-web'].flatMap((name) => {
    if ((variablesOf(name).PUBLIC_LABEL_PHOTO ?? 'off') === 'off') return [];
    const findings = [];
    if (!reads) {
      findings.push(
        finding(
          'RAILWAY_VARIABLE_INVALID',
          name,
          'PUBLIC_LABEL_PHOTO is on while LABEL_READING_PROVIDER of fixora-api is none: the app would offer what the API refuses',
        ),
      );
    }
    if (name === 'technician-web' && manifest?.environment?.name !== 'development') {
      findings.push(
        finding(
          'RAILWAY_VARIABLE_INVALID',
          name,
          'PUBLIC_LABEL_PHOTO is on outside development: the app answers every page with an error and the API reads no photo of a technician (OD-W12-04)',
        ),
      );
    }
    return findings;
  });
}

/**
 * Every field a manifest may hold, by the object that holds it; `[]` is each item of a list.
 */
const MANIFEST_FIELDS = Object.freeze({
  '': [
    'requirement',
    'description',
    'workspace',
    'project',
    'environment',
    'budget',
    'recovery',
    'services',
    'usageLimit', // refused by `checkBudget`, which says why
  ],
  workspace: ['name', 'id'],
  project: ['name', 'id'],
  environment: ['name', 'id'],
  budget: ['monthlyDollars', 'enforcement', 'shared'],
  recovery: ['providerBackups', 'pitr', 'drill'],
  'services[]': [
    'name',
    'type',
    'path',
    'package',
    'template',
    'region',
    'customDomains',
    'limits',
    'source',
    'build',
    'deploy',
    'variables',
    'sealedVariables',
  ],
  'services[].customDomains[]': ['hostname', 'targetPort'],
  'services[].limits': ['cpu', 'memoryBytes'],
  'services[].source': ['repo', 'branch', 'checkSuites'],
  'services[].build': ['buildCommand', 'watchPatterns'],
  'services[].deploy': [
    'startCommand',
    'preDeployCommand',
    'healthcheckPath',
    'healthcheckTimeout',
    'restartPolicyType',
    'restartPolicyMaxRetries',
    'sleepApplication',
  ],
});

/** What `checkVariables` and `checkBudget` judge whole. */
const JUDGED_ELSEWHERE = Object.freeze(['services[].variables', 'usageLimit']);

/** A field no rule knows is refused, so nothing in a manifest goes unread (`RAILWAY_FIELD_UNKNOWN`). */
function checkFields(value, path = '', subject = 'manifest') {
  if (Array.isArray(value)) {
    return value.flatMap((item) =>
      checkFields(item, `${path}[]`, path === 'services' ? String(item?.name) : subject),
    );
  }
  if (value === null || typeof value !== 'object' || JUDGED_ELSEWHERE.includes(path)) return [];
  const known = MANIFEST_FIELDS[path] ?? [];
  return Object.entries(value).flatMap(([name, item]) =>
    known.includes(name)
      ? checkFields(item, path === '' ? name : `${path}.${name}`, subject)
      : [
          finding(
            'RAILWAY_FIELD_UNKNOWN',
            subject,
            `${shownName(name)} is not a field of ${path === '' ? 'a manifest' : path}`,
          ),
        ],
  );
}

/**
 * Every rule against the manifest itself (D13), the edge configuration's own (FIX-DEP-004), and the
 * cross-file rules over `context.manifests` with this manifest as `context.fileName` (FIX-DEP-002).
 */
export function checkManifest(manifest, context) {
  const findings = (context.edge?.findings ?? []).map((item) =>
    finding(item.code, item.subject, item.message),
  );
  for (const field of ID_FIELDS) {
    const id = manifest?.[field]?.id;
    if (id !== null && (typeof id !== 'string' || id.trim() === '')) {
      findings.push(finding('RAILWAY_IDS', field, 'id is neither null nor a non-empty string'));
    }
  }
  findings.push(...checkFields(manifest));
  findings.push(...checkBudget(manifest));
  findings.push(...checkRecovery(manifest));
  findings.push(...checkProduction(manifest));
  findings.push(...checkLabelPhoto(manifest));
  if (Array.isArray(context.manifests)) {
    // The cross-file rules, with this manifest in the place of its file.
    const fileName = context.fileName ?? `${String(manifest?.environment?.name)}.json`;
    const others = context.manifests.filter((entry) => entry.fileName !== fileName);
    findings.push(...checkManifestSet([...others, { fileName, manifest }]));
    if (context.emailSendCaps !== undefined) {
      findings.push(
        ...checkEmailSendBudget([...others, { fileName, manifest }], context.emailSendCaps),
      );
    }
  }
  const services = Array.isArray(manifest?.services) ? manifest.services : [];
  const scoped = { ...context, environment: manifest?.environment?.name };
  findings.push(
    ...checkServiceSet(
      services.map((service) => service.name),
      scoped,
    ),
  );
  for (const service of services) findings.push(...checkService(service, scoped));
  return findings;
}

/** One finding as a line: code, service and message; never a value. */
export function formatFinding({ code, service, message }) {
  return `${code} ${service}: ${message}`;
}

import { type MediaLimits, mediaLimitsFromValues } from '@fixora/domain-diagnosis-ai/application';
import {
  type AppEnvironment,
  type ConfigCode,
  ConfigError,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';
import { MAX_LEASE_MS } from '@fixora/platform-idempotency';
import { LOG_LEVELS, type LogLevel } from '@fixora/platform-observability';

import { CORS_OWNER, type CorsPolicy, parseCorsOrigins } from './http/cors.js';
import { EXCLUSIVE_LEASE_DEADLINES } from './http/lease.js';
import type { StreamSettings } from './http/stream.js';

const OWNER = 'FIX-API-001';

/**
 * The `api` configuration category (FIX-API-001, decision D6): the three operational settings of
 * the HTTP process, each required with no default, the browser origins of `/api/v1` (FIX-SEC-002),
 * required with no default (`none` is the explicit deny), and the minimum log level, which defaults to
 * `info` so the debug diagnostics of the pipeline can be switched on per environment (the FIX-PLAT-002
 * hand-off to the bootstrap owner). Composed by `fixora-api` only. None is a founder, legal or
 * commercial threshold; each environment states its own values.
 */
export const apiSection = defineSection('api', {
  PORT: field.integer({
    min: 0,
    max: 65535,
    description:
      'TCP port the API listens on; Railway injects it; 0 asks the operating system for an ephemeral port',
    owner: OWNER,
  }),
  API_BODY_LIMIT_BYTES: field.integer({
    min: 1024,
    description: 'Upper bound on one JSON request body, in bytes; a larger body is refused',
    owner: OWNER,
  }),
  API_REQUEST_TIMEOUT_MS: field.integer({
    min: 100,
    max: MAX_LEASE_MS / EXCLUSIVE_LEASE_DEADLINES,
    description:
      'Upper bound on authenticating, reading the body and handling one request, in milliseconds; a slower request is answered with a timeout',
    owner: OWNER,
  }),
  API_HEALTH_CHECK_TIMEOUT_MS: field.integer({
    min: 10,
    description:
      'Upper bound on the readiness checks of /health/ready, in milliseconds; shorter than API_REQUEST_TIMEOUT_MS so a stalled dependency is reported not ready before the request deadline (FIX-OBS-001)',
    owner: 'FIX-OBS-001',
  }),
  API_SSE_HEARTBEAT_MS: field
    .integer({
      min: 1000,
      description:
        'Interval of the comment line that keeps an idle status stream open, in milliseconds; below the edge idle timeout (FIX-API-006). Optional: required with the other two once a stream route is mounted',
      owner: 'FIX-API-006',
    })
    .optional(),
  API_SSE_MAX_LIFETIME_MS: field
    .integer({
      min: 10_000,
      description:
        'Longest a status stream stays open before the client reconnects, re-authenticates and is re-authorised, in milliseconds (FIX-API-006). Optional: required with the other two once a stream route is mounted',
      owner: 'FIX-API-006',
    })
    .optional(),
  API_SSE_MAX_STREAMS: field
    .integer({
      min: 1,
      description:
        'Most status streams one API process holds open at once; another is refused as API_STREAM_CAPACITY (FIX-API-006). Optional: required with the other two once a stream route is mounted',
      owner: 'FIX-API-006',
    })
    .optional(),
  API_CORS_ALLOWED_ORIGINS: field.string({
    description:
      'The browser origins that may call /api/v1 (FIX-SEC-002): the literal none, or a comma-separated list of exact origins (scheme://host[:port]); https only, except a loopback http origin when APP_ENV is development; never * or null. Required with no default',
    owner: CORS_OWNER,
  }),
  ORGANIZATION_INVITATION_LIFETIME_MS: field
    .integer({
      min: 1,
      description:
        'How long an organization invitation stays valid, in milliseconds (OD-W3-08, FIX-ID-007). No default and no value in code: while it is unset, creating an invitation fails closed with IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE and writes nothing. The founder sets it',
      owner: 'FIX-ID-007',
    })
    .optional(),
  DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES: field
    .string({
      description:
        'The media types a case may carry, comma-separated lower-case type/subtype values (OD-W2-02, decided 2026-11-08, FIX-VS-002 Part 2). Set together with the other three DIAGNOSIS_MEDIA_* keys or not at all; while unset, RequestMediaUpload refuses with DIAGNOSIS_MEDIA_LIMITS_NOT_SET',
      owner: 'FIX-VS-002',
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_SIZE_BYTES: field
    .integer({
      min: 1,
      description:
        'The largest single media object, in bytes (OD-W2-02). Set together with the other three DIAGNOSIS_MEDIA_* keys or not at all',
      owner: 'FIX-VS-002',
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES: field
    .integer({
      min: 1,
      description:
        'The largest photo, in bytes (OD-W2-02). Optional beside the other DIAGNOSIS_MEDIA_* keys; while unset, a photo has the general limit only',
      owner: 'FIX-VS-002',
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE: field
    .integer({
      min: 1,
      description:
        'The most uploads one case may hold (OD-W2-02). Set together with the other three DIAGNOSIS_MEDIA_* keys or not at all',
      owner: 'FIX-VS-002',
    })
    .optional(),
  DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS: field
    .integer({
      min: 1,
      description:
        'The longest video or audio, in seconds (OD-W2-02). Set together with the other three DIAGNOSIS_MEDIA_* keys or not at all',
      owner: 'FIX-VS-002',
    })
    .optional(),
  SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES: field
    .string({
      description:
        'The file types a credential document may have, comma-separated lower-case type/subtype values (OD-SUP-002-01, decided 2026-11-08). Set together with SUPPLY_EVIDENCE_MAX_SIZE_BYTES or not at all; while unset, RequestCredentialEvidenceUpload refuses with SUPPLY_EVIDENCE_LIMITS_NOT_SET',
      owner: 'FIX-VS-003',
    })
    .optional(),
  SUPPLY_EVIDENCE_MAX_SIZE_BYTES: field
    .integer({
      min: 1,
      description:
        'The largest single credential document, in bytes (OD-SUP-002-01). Set together with SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES or not at all',
      owner: 'FIX-VS-003',
    })
    .optional(),
  SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES: field
    .string({
      description:
        'The file types a work-order evidence photo may have, comma-separated lower-case type/subtype values (OD-SVC-001-01, decided 2026-11-23). Set together with SERVICE_EVIDENCE_MAX_SIZE_BYTES or not at all; while unset, RequestCompletionEvidenceUpload refuses with SERVICE_EVIDENCE_LIMITS_NOT_SET',
      owner: 'FIX-SVC-002',
    })
    .optional(),
  SERVICE_EVIDENCE_MAX_SIZE_BYTES: field
    .integer({
      min: 1,
      description:
        'The largest single work-order evidence photo, in bytes (OD-SVC-001-01). Set together with SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES or not at all',
      owner: 'FIX-SVC-002',
    })
    .optional(),
  TECHNICIAN_CUSTOMER_DISCLOSURE: field
    .enum(['off', 'test-data'], {
      description:
        'Whether the assigned technician is told the address of the job (OD-W4-09, with counsel). Optional; defaults to off. test-data is accepted only when APP_ENV is development or staging, where every home is made up',
      owner: 'FIX-TECH-004',
    })
    .withDefault('off'),
  ENGAGEMENT_DELIVERY_DRILL_RECIPIENT: field
    .string({
      description:
        'The user id of the one made-up customer whose waiting in-app message an administrator may make fail (FIX-VS-010). Optional; unset, the drill is off and its route answers not found. Accepted only when APP_ENV is development or staging',
      owner: 'FIX-VS-010',
    })
    .optional(),
  API_LOG_LEVEL: field
    .enum(LOG_LEVELS, {
      description: 'Minimum level the API process logs; debug shows the identifier replacements',
      owner: OWNER,
    })
    .withDefault('info'),
});

export type ApiConfig = SectionValues<typeof apiSection.fields>;

/**
 * Refuses a setting of this section that its own field cannot judge: a rule between settings, or the
 * inside of a value. A start that fails with it prints each finding with the setting's name and the
 * owner its field names, as for any other configuration error. `message` says the rule, names only,
 * and never a value.
 */
export function refuseSettings(
  keys: readonly (keyof typeof apiSection.fields)[],
  message: string,
  code: ConfigCode = 'CONFIG_INVALID',
): never {
  throw new ConfigError(
    keys.map((key) => ({
      code,
      section: apiSection.name,
      key,
      message,
      owner: apiSection.fields[key].spec.owner,
    })),
  );
}

/**
 * The credential document limits as the API reads them (OD-SUP-002-01). The shape is the Supply
 * application's `EvidenceLimits`, declared here so this module reaches one domain only
 * (ARCH_ROUTE_SINGLE_APPLICATION); the composition hands it over structurally.
 */
export interface EvidenceLimitsSettings {
  readonly allowedContentTypes: readonly string[];
  readonly maxSizeBytes: number;
}

/** The settings the server needs, in the vocabulary of the code rather than of the environment. */
export interface ApiSettings {
  readonly port: number;
  readonly bodyLimitBytes: number;
  readonly requestTimeoutMs: number;
  readonly logLevel: LogLevel;
  /** The bound on the readiness checks (FIX-OBS-001), shorter than the request deadline. */
  readonly healthCheckTimeoutMs: number;
  /** The status-stream settings (FIX-API-006), when all three are set; absent when none is. */
  readonly stream: StreamSettings | undefined;
  /** The browser origins `/api/v1` answers cross-origin (FIX-SEC-002, decision D8); none for `none`. */
  readonly cors: CorsPolicy;
  /**
   * FIX-ID-007 (OD-W3-08): the organization invitation lifetime, or `undefined` while the founder has
   * not set it; there is no default, and with `undefined` no invitation can be created.
   */
  readonly organizationInvitationLifetimeMs: number | undefined;
  /**
   * FIX-VS-002 F-1 (OD-W2-02, decided 2026-11-08): the governed media limits, or `null` while the
   * four DIAGNOSIS_MEDIA_* keys are unset, in which case uploads keep refusing (fail closed).
   */
  readonly mediaLimits: MediaLimits | null;
  /**
   * FIX-VS-003 (OD-SUP-002-01, decided 2026-11-08): the credential document limits, or `null` while
   * the two SUPPLY_EVIDENCE_* keys are unset, in which case document uploads keep refusing.
   */
  readonly evidenceLimits: EvidenceLimitsSettings | null;
  /**
   * FIX-SVC-002 (OD-SVC-001-01, decided 2026-11-23): the work-order evidence limits, or `null` while
   * the two SERVICE_EVIDENCE_* keys are unset, in which case no evidence upload link is issued.
   */
  readonly workOrderEvidenceLimits: EvidenceLimitsSettings | null;
  /**
   * OD-W4-09 (recommendation A, open with counsel): the assigned technician is told the address of the
   * job. True only in Development and Staging, on test data; the start is refused anywhere else.
   */
  readonly technicianCustomerDisclosure: boolean;
}

/**
 * The status-stream settings: all three set, or none. A partial set is a configuration error of the
 * environment, refused at startup rather than discovered when the first stream opens.
 */
function streamSettingsFrom(config: ApiConfig): StreamSettings | undefined {
  if (
    config.API_SSE_HEARTBEAT_MS === undefined &&
    config.API_SSE_MAX_LIFETIME_MS === undefined &&
    config.API_SSE_MAX_STREAMS === undefined
  ) {
    return undefined;
  }
  if (
    config.API_SSE_HEARTBEAT_MS === undefined ||
    config.API_SSE_MAX_LIFETIME_MS === undefined ||
    config.API_SSE_MAX_STREAMS === undefined
  ) {
    const keys = [
      'API_SSE_HEARTBEAT_MS',
      'API_SSE_MAX_LIFETIME_MS',
      'API_SSE_MAX_STREAMS',
    ] as const;
    refuseSettings(
      keys.filter((key) => config[key] === undefined),
      `is missing: ${keys.join(', ')} are set together or not at all`,
      'CONFIG_MISSING',
    );
  }
  if (config.API_SSE_HEARTBEAT_MS >= config.API_SSE_MAX_LIFETIME_MS) {
    refuseSettings(['API_SSE_HEARTBEAT_MS'], 'must be shorter than API_SSE_MAX_LIFETIME_MS');
  }
  return Object.freeze({
    heartbeatMs: config.API_SSE_HEARTBEAT_MS,
    maxLifetimeMs: config.API_SSE_MAX_LIFETIME_MS,
    maxStreams: config.API_SSE_MAX_STREAMS,
  });
}

/**
 * Two limit keys set together or not at all, the types a list of distinct lower-case type/subtype
 * values; a refusal names the keys, never a value. Shared by the credential document limits
 * (OD-SUP-002-01) and the work-order evidence limits (OD-SVC-001-01). MIRROR: `checkCrossField` in
 * scripts/railway/rules.mjs.
 */
function limitPairFrom(
  types: string | undefined,
  size: number | undefined,
  typesKey: keyof typeof apiSection.fields,
  sizeKey: keyof typeof apiSection.fields,
): EvidenceLimitsSettings | null {
  if (types === undefined && size === undefined) return null;
  if (types === undefined || size === undefined) {
    refuseSettings(
      [types === undefined ? typesKey : sizeKey],
      `is missing: ${typesKey} and ${sizeKey} are set together or not at all`,
      'CONFIG_MISSING',
    );
  }
  const list = types.split(',').map((type) => type.trim());
  if (
    !list.every((type) => EVIDENCE_CONTENT_TYPE.test(type)) ||
    new Set(list).size !== list.length
  ) {
    refuseSettings(
      [typesKey],
      'must be a comma-separated list of distinct lower-case type/subtype values',
    );
  }
  return Object.freeze({ allowedContentTypes: Object.freeze(list), maxSizeBytes: size });
}

/** The credential document limits: both SUPPLY_EVIDENCE_* keys or none; a refusal names the keys. */
const evidenceLimitsFrom = (config: ApiConfig): EvidenceLimitsSettings | null =>
  limitPairFrom(
    config.SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES,
    config.SUPPLY_EVIDENCE_MAX_SIZE_BYTES,
    'SUPPLY_EVIDENCE_ALLOWED_CONTENT_TYPES',
    'SUPPLY_EVIDENCE_MAX_SIZE_BYTES',
  );

/** The work-order evidence limits: both SERVICE_EVIDENCE_* keys or none (OD-SVC-001-01). */
const workOrderEvidenceLimitsFrom = (config: ApiConfig): EvidenceLimitsSettings | null =>
  limitPairFrom(
    config.SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES,
    config.SERVICE_EVIDENCE_MAX_SIZE_BYTES,
    'SERVICE_EVIDENCE_ALLOWED_CONTENT_TYPES',
    'SERVICE_EVIDENCE_MAX_SIZE_BYTES',
  );

/** Mirror of `CONTENT_TYPE_VALUE` in the media settings and in scripts/railway/rules.mjs. */
const EVIDENCE_CONTENT_TYPE =
  /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

const MEDIA_KEYS = [
  'DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES',
  'DIAGNOSIS_MEDIA_MAX_SIZE_BYTES',
  'DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE',
  'DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS',
] as const;

/** The media limits: all four DIAGNOSIS_MEDIA_* keys or none; a refusal names the key. */
function mediaLimitsFrom(config: ApiConfig): MediaLimits | null {
  const missing = MEDIA_KEYS.filter((key) => config[key] === undefined);
  if (missing.length > 0 && missing.length < MEDIA_KEYS.length) {
    refuseSettings(
      missing,
      `is missing: ${MEDIA_KEYS.join(', ')} are set together or not at all`,
      'CONFIG_MISSING',
    );
  }
  const photo = config.DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES;
  const general = config.DIAGNOSIS_MEDIA_MAX_SIZE_BYTES;
  if (photo !== undefined && general === undefined) {
    refuseSettings(
      ['DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES'],
      `is set alone: it stands only beside ${MEDIA_KEYS.join(', ')}`,
    );
  }
  if (photo !== undefined && general !== undefined && photo > general) {
    refuseSettings(
      ['DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES'],
      'must be at most DIAGNOSIS_MEDIA_MAX_SIZE_BYTES',
    );
  }
  try {
    return mediaLimitsFromValues({
      allowedContentTypes: config.DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES,
      maxSizeBytes: config.DIAGNOSIS_MEDIA_MAX_SIZE_BYTES,
      maxAssetsPerCase: config.DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE,
      maxDurationSeconds: config.DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS,
      maxPhotoSizeBytes: config.DIAGNOSIS_MEDIA_MAX_PHOTO_SIZE_BYTES,
    });
  } catch {
    // the numbers are judged by their own fields and above, so only the list can be refused here
    return refuseSettings(
      ['DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES'],
      'must be a comma-separated list of distinct lower-case type/subtype values',
    );
  }
}

/** The environments that hold made-up homes only: a list of what is allowed, so a new one is refused. */
const TEST_DATA_ENVIRONMENTS: readonly AppEnvironment[] = Object.freeze(['development', 'staging']);

/** Whether the address of a job is told (OD-W4-09); a refusal names the key, never a value. */
function customerDisclosureFrom(config: ApiConfig, environment: AppEnvironment): boolean {
  if (config.TECHNICIAN_CUSTOMER_DISCLOSURE === 'off') return false;
  if (!TEST_DATA_ENVIRONMENTS.includes(environment)) {
    refuseSettings(
      ['TECHNICIAN_CUSTOMER_DISCLOSURE'],
      'must be off in this environment until the answer of counsel is recorded (OD-W4-09)',
    );
  }
  return true;
}

/**
 * The server's settings from the loaded section; the section's bounds are the one validation, beside
 * the cross-field rules and the origin list, whose `http` loopback exception depends on the runtime
 * `APP_ENV` (FIX-SEC-002, decision D8). A refusal is a `ConfigError` that names the key, never a value.
 */
export function apiSettingsFrom(config: ApiConfig, environment: AppEnvironment): ApiSettings {
  if (config.API_HEALTH_CHECK_TIMEOUT_MS >= config.API_REQUEST_TIMEOUT_MS) {
    refuseSettings(['API_HEALTH_CHECK_TIMEOUT_MS'], 'must be shorter than API_REQUEST_TIMEOUT_MS');
  }
  const settings: ApiSettings = {
    port: config.PORT,
    bodyLimitBytes: config.API_BODY_LIMIT_BYTES,
    requestTimeoutMs: config.API_REQUEST_TIMEOUT_MS,
    logLevel: config.API_LOG_LEVEL,
    healthCheckTimeoutMs: config.API_HEALTH_CHECK_TIMEOUT_MS,
    stream: streamSettingsFrom(config),
    cors: parseCorsOrigins(config.API_CORS_ALLOWED_ORIGINS, environment),
    organizationInvitationLifetimeMs: config.ORGANIZATION_INVITATION_LIFETIME_MS,
    mediaLimits: mediaLimitsFrom(config),
    evidenceLimits: evidenceLimitsFrom(config),
    workOrderEvidenceLimits: workOrderEvidenceLimitsFrom(config),
    technicianCustomerDisclosure: customerDisclosureFrom(config, environment),
  };
  return Object.freeze(settings);
}

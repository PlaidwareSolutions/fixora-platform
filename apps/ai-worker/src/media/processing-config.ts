import type { MediaLimits } from '@fixora/domain-diagnosis-ai/application';
import {
  ConfigError,
  type ConfigFinding,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';
import type { EventJobWorkerSettings } from '@fixora/platform-queues';
import {
  type OptionalStorageConfig,
  type StorageSettings,
  optionalStorageSettingsFrom,
} from '@fixora/platform-storage';

import { MEDIA_PIPELINE_MAX_STEPS, type MediaPipelineSettings } from './pipeline.js';

const OWNER = 'FIX-DIAG-009';
const SECTION = 'diagnosisProcessing';

/** The values of the processing switch; unset is off. */
export const PROCESSING_SWITCH = Object.freeze(['off', 'on'] as const);

/**
 * The `diagnosisProcessing` configuration category (FIX-DIAG-009 plan D-4, D-14): the switch that
 * turns the media jobs and the route-only orchestration on, and every operating value they run with.
 * All optional, none defaulted in code: unset or `off` keeps today's placeholder; the thirteen
 * settings are set together or not at all; `on` needs them, the five `storage` keys, the four
 * `DIAGNOSIS_MEDIA_*` limits and `DIAGNOSIS_AI_PROVIDER=none`. Engineering values, except the video
 * codecs and the pixel bound, which carry the decided OD-W2-02 values (H.264 or HEVC, up to 1080p).
 */
export const diagnosisProcessingSection = defineSection('diagnosisProcessing', {
  DIAGNOSIS_PROCESSING: field
    .enum(PROCESSING_SWITCH, {
      description:
        'Turns diagnosis case processing on (media checked and prepared, every case routed to a person; no AI provider): off or on. Unset is off',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_CONCURRENCY: field
    .integer({
      min: 1,
      max: 8,
      description: 'How many ai-media jobs run at once (one media tool at a time per job)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_MAX_ATTEMPTS: field
    .integer({
      min: 1,
      max: 100,
      description:
        'Attempts of one ai-media job (a media job, or a case job waiting for its media) before it is recorded in platform.job_failures',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS: field
    .integer({
      min: 100,
      max: 3_600_000,
      description: 'Delay before the second attempt, in milliseconds; doubles per attempt',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS: field
    .integer({
      min: 100,
      max: 3_600_000,
      description: 'Upper bound of the retry delay, in milliseconds; not below the base',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS: field
    .integer({
      min: 1_000,
      max: 3_600_000,
      description:
        'Upper bound on one attempt, in milliseconds; at least five step timeouts (the longest run of media steps)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_JOB_RETENTION_MS: field
    .integer({
      min: 60_000,
      max: 2_592_000_000,
      description: 'How long BullMQ keeps completed and failed ai-media jobs, in milliseconds',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS: field
    .integer({
      min: 1_000,
      max: 1_800_000,
      description:
        'Longest one media step (download and one media tool run) may take before the tool is killed, in milliseconds',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_READ_LINK_SECONDS: field
    .integer({
      min: 1,
      max: 604_800,
      description:
        'Lifetime of the signed read link a media step downloads through, in seconds; at most STORAGE_SIGNED_URL_TTL_SECONDS',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_FRAME_COUNT: field
    .integer({
      min: 1,
      max: 60,
      description: 'The most key frames kept from one video',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS: field
    .integer({
      min: 64,
      max: 4_096,
      description: 'The longer edge of a kept frame, in pixels (a frame is scaled down to fit)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_MAX_VIDEO_PIXELS: field
    .integer({
      min: 1,
      max: 100_000_000,
      description:
        'The most pixels one video frame may have; a larger video is rejected before it is decoded (OD-W2-02: up to 1080p)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_VIDEO_CODECS: field
    .string({
      description:
        'The video codecs accepted, comma-separated FFmpeg codec names (OD-W2-02: h264,hevc)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES: field
    .integer({
      min: 1,
      max: 104_857_600,
      description: 'The largest single derived object (a frame or the audio track), in bytes',
      owner: OWNER,
    })
    .optional(),
});

export type DiagnosisProcessingConfig = SectionValues<typeof diagnosisProcessingSection.fields>;

/** The settings keys: set together or not at all (the switch is not one of them). */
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
  'DIAGNOSIS_PROCESSING_MAX_VIDEO_PIXELS',
  'DIAGNOSIS_PROCESSING_VIDEO_CODECS',
  'DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES',
] as const);

const STORAGE_KEYS = Object.freeze([
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'R2_ACCESS_KEY',
  'R2_SECRET_KEY',
  'STORAGE_SIGNED_URL_TTL_SECONDS',
] as const);

const LIMIT_KEYS = Object.freeze([
  'DIAGNOSIS_MEDIA_ALLOWED_CONTENT_TYPES',
  'DIAGNOSIS_MEDIA_MAX_SIZE_BYTES',
  'DIAGNOSIS_MEDIA_MAX_ASSETS_PER_CASE',
  'DIAGNOSIS_MEDIA_MAX_DURATION_SECONDS',
] as const);

/** The toolkit's own values (plan D-10, D-11). */
export interface ToolkitSettings {
  readonly videoCodecs: readonly string[];
  readonly maxVideoPixels: number;
  readonly frameCount: number;
  readonly frameMaxEdgePixels: number;
  readonly maxDerivedBytes: number;
}

/** Everything a switched-on composition needs, validated together. */
export interface MediaProcessingConfiguration {
  readonly worker: EventJobWorkerSettings;
  readonly pipeline: MediaPipelineSettings;
  readonly toolkit: ToolkitSettings;
  readonly storage: StorageSettings;
  readonly limits: MediaLimits;
}

const CODEC = /^[a-z0-9_]{1,32}$/;

function codecsOf(raw: string): readonly string[] | undefined {
  const codecs = raw.split(',').map((part) => part.trim());
  if (codecs.some((codec) => !CODEC.test(codec)) || new Set(codecs).size !== codecs.length) {
    return undefined;
  }
  return Object.freeze(codecs);
}

const missing = (section: string, key: string, message: string): ConfigFinding => ({
  code: 'CONFIG_MISSING',
  section,
  key,
  message,
  owner: OWNER,
});
const invalid = (section: string, key: string, message: string): ConfigFinding => ({
  code: 'CONFIG_INVALID',
  section,
  key,
  message,
  owner: OWNER,
});

/**
 * The processing configuration of a start-up, or `undefined` while the switch is unset or `off`
 * (plan section 4). Throws one `ConfigError` with every finding, by key and never by value: a
 * partial storage set or a partial settings set in any state of the switch; with the switch `on`,
 * any absent storage key, setting or media limit, a selected AI provider, and the cross-field rules
 * (the back-off maximum not below the base, the job bound covering five steps, the read link within
 * the store's link lifetime, a well-formed codec list).
 */
export function mediaProcessingFrom(input: {
  readonly processing: DiagnosisProcessingConfig;
  readonly storage: OptionalStorageConfig;
  readonly limits: MediaLimits | null;
  readonly aiProvider: string;
}): MediaProcessingConfiguration | undefined {
  // a partial storage set refuses here, whatever the switch says (optionalStorageSettingsFrom)
  const storage = optionalStorageSettingsFrom(input.storage);
  const p = input.processing;
  const findings: ConfigFinding[] = [];
  const present = PROCESSING_SETTING_KEYS.filter((key) => p[key] !== undefined);
  const complete = present.length === PROCESSING_SETTING_KEYS.length;
  if (present.length > 0 && !complete) {
    for (const key of PROCESSING_SETTING_KEYS) {
      if (p[key] === undefined) {
        findings.push(
          missing(SECTION, key, 'is required when any other DIAGNOSIS_PROCESSING_* setting is set'),
        );
      }
    }
  }
  let codecs: readonly string[] | undefined;
  if (p.DIAGNOSIS_PROCESSING_VIDEO_CODECS !== undefined) {
    codecs = codecsOf(p.DIAGNOSIS_PROCESSING_VIDEO_CODECS);
    if (codecs === undefined) {
      findings.push(
        invalid(
          SECTION,
          'DIAGNOSIS_PROCESSING_VIDEO_CODECS',
          'must be distinct comma-separated lower-case FFmpeg codec names',
        ),
      );
    }
  }
  const base = p.DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS;
  const max = p.DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS;
  if (base !== undefined && max !== undefined && max < base) {
    findings.push(
      invalid(
        SECTION,
        'DIAGNOSIS_PROCESSING_BACKOFF_MAX_MS',
        'must not be below DIAGNOSIS_PROCESSING_BACKOFF_BASE_MS',
      ),
    );
  }
  const step = p.DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS;
  const job = p.DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS;
  if (step !== undefined && job !== undefined && job < step * MEDIA_PIPELINE_MAX_STEPS) {
    findings.push(
      invalid(
        SECTION,
        'DIAGNOSIS_PROCESSING_JOB_TIMEOUT_MS',
        `must be at least ${String(MEDIA_PIPELINE_MAX_STEPS)} times DIAGNOSIS_PROCESSING_STEP_TIMEOUT_MS`,
      ),
    );
  }
  const link = p.DIAGNOSIS_PROCESSING_READ_LINK_SECONDS;
  if (storage !== undefined && link !== undefined && link > storage.signedUrlTtlSeconds) {
    findings.push(
      invalid(
        SECTION,
        'DIAGNOSIS_PROCESSING_READ_LINK_SECONDS',
        'must not be above STORAGE_SIGNED_URL_TTL_SECONDS',
      ),
    );
  }

  const on = p.DIAGNOSIS_PROCESSING === 'on';
  if (on) {
    if (storage === undefined) {
      for (const key of STORAGE_KEYS) {
        findings.push(missing('storage', key, 'is required when DIAGNOSIS_PROCESSING is on'));
      }
    }
    if (present.length === 0) {
      for (const key of PROCESSING_SETTING_KEYS) {
        findings.push(missing(SECTION, key, 'is required when DIAGNOSIS_PROCESSING is on'));
      }
    }
    // FIX-DIAG-006 m3, layer (a): a switched-on composition never meets LIMITS_NOT_SET
    if (input.limits === null) {
      for (const key of LIMIT_KEYS) {
        findings.push(
          missing('diagnosisMedia', key, 'is required when DIAGNOSIS_PROCESSING is on'),
        );
      }
    }
    if (input.aiProvider !== 'none') {
      findings.push(
        invalid(
          'diagnosisAi',
          'DIAGNOSIS_AI_PROVIDER',
          'must be none while DIAGNOSIS_PROCESSING is on: processing composes no AI provider (FIX-DIAG-009; the provider flip is OD-W2-09)',
        ),
      );
    }
  }
  if (findings.length > 0) throw new ConfigError(findings);
  if (!on) return undefined;
  // every check above passed with the switch on: each value is present
  const need = <T>(value: T | undefined): T => {
    if (value === undefined) throw new TypeError('mediaProcessingFrom: a checked value is absent');
    return value;
  };
  return Object.freeze({
    worker: Object.freeze({
      concurrency: need(p.DIAGNOSIS_PROCESSING_CONCURRENCY),
      maxAttempts: need(p.DIAGNOSIS_PROCESSING_MAX_ATTEMPTS),
      backoffBaseMs: need(base),
      backoffMaxMs: need(max),
      jobTimeoutMs: need(job),
      jobRetentionMs: need(p.DIAGNOSIS_PROCESSING_JOB_RETENTION_MS),
    }),
    pipeline: Object.freeze({ stepTimeoutMs: need(step), readLinkSeconds: need(link) }),
    toolkit: Object.freeze({
      videoCodecs: need(codecs),
      maxVideoPixels: need(p.DIAGNOSIS_PROCESSING_MAX_VIDEO_PIXELS),
      frameCount: need(p.DIAGNOSIS_PROCESSING_FRAME_COUNT),
      frameMaxEdgePixels: need(p.DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS),
      maxDerivedBytes: need(p.DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES),
    }),
    storage: need(storage),
    limits: need(input.limits ?? undefined),
  });
}

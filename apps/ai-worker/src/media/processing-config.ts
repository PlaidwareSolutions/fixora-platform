import { isAbsolute, sep } from 'node:path';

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
 * The switch alone (FIX-DIAG-009 plan D-4, security review M5). It is the only processing key a
 * start-up reads while it is unset or `off`: then the process is today's placeholder and every
 * storage and processing key is ignored, present or not, well-formed or not. The other keys are
 * loaded and validated only once the switch is `on` (`diagnosisProcessingSection`).
 */
export const diagnosisProcessingSwitchSection = defineSection('diagnosisProcessingSwitch', {
  DIAGNOSIS_PROCESSING: field
    .enum(PROCESSING_SWITCH, {
      description:
        'Turns diagnosis case processing on (media checked and prepared, every case routed to a person; no AI provider): off or on. Unset is off; while off every other DIAGNOSIS_PROCESSING_* and storage key is ignored',
      owner: OWNER,
    })
    .optional(),
});

/**
 * The `diagnosisProcessing` configuration category (FIX-DIAG-009 plan D-14), read only when the switch
 * is `on`. None is defaulted in code; with the switch on each is required (`mediaProcessingFrom`).
 * Engineering values chosen here, labelled as such, except where a field names the decided OD-W2-02
 * value it carries (plan section 2, D-10 and the m12 ruling: which are decided, which are bounds).
 */
export const diagnosisProcessingSection = defineSection('diagnosisProcessing', {
  DIAGNOSIS_PROCESSING_CONCURRENCY: field
    .integer({
      min: 1,
      max: 1,
      description:
        'How many ai-media jobs run at once: 1 (one media tool at a time within the 512 MiB service; security review m14)',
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
      description: 'The most key frames kept from one video (engineering value)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS: field
    .integer({
      min: 64,
      max: 4_096,
      description: 'The longer edge of a kept frame, in pixels (engineering value)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE: field
    .integer({
      min: 1,
      max: 16_384,
      description:
        'The longer edge of a video frame, in pixels, either orientation (OD-W2-02 "up to 1080p": 1920); also the decode-time pixel cap with the short edge',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE: field
    .integer({
      min: 1,
      max: 16_384,
      description:
        'The shorter edge of a video frame, in pixels, either orientation (OD-W2-02 "up to 1080p": 1080)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_VIDEO_CODECS: field
    .string({
      description:
        'The video decoders allowed, comma-separated FFmpeg names (OD-W2-02: h264,hevc); also the decoder whitelist',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_AUDIO_CODECS: field
    .string({
      description:
        'The audio decoders allowed for the track of a video, comma-separated FFmpeg names (engineering value: aac,opus, the tracks phones and browsers record)',
      owner: OWNER,
    })
    .optional(),
  DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS: field
    .integer({
      min: 1,
      max: 1_000_000_000,
      description:
        'The most pixels a photo may declare in its header; a photo is never decoded by the worker (engineering value, pending the founder)',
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
  DIAGNOSIS_PROCESSING_TOOL_DIR: field
    .string({
      description:
        'Local development only: the absolute directory holding ffmpeg and ffprobe when they are not in /usr/bin or /usr/local/bin; never a node_modules directory',
      owner: OWNER,
    })
    .optional(),
});

export type DiagnosisProcessingConfig = SectionValues<typeof diagnosisProcessingSection.fields>;

/** The settings keys: all required once the switch is on (the tool directory is not one of them). */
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

/** The toolkit's own values (plan D-10, D-11; security review M1, M4, m12). */
export interface ToolkitSettings {
  readonly videoCodecs: readonly string[];
  readonly audioCodecs: readonly string[];
  readonly maxVideoLongEdge: number;
  readonly maxVideoShortEdge: number;
  readonly maxImagePixels: number;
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
  /** An explicit tool directory (local development), or `undefined`: the fixed system directories. */
  readonly toolDir: string | undefined;
}

const CODEC = /^[a-z0-9_]{1,32}$/;

function codecsOf(raw: string): readonly string[] | undefined {
  const codecs = raw.split(',').map((part) => part.trim());
  if (codecs.some((codec) => !CODEC.test(codec)) || new Set(codecs).size !== codecs.length) {
    return undefined;
  }
  return Object.freeze(codecs);
}

/** An absolute directory outside any `node_modules`, normalised to no trailing separator. */
export function isAcceptableToolDir(value: string): boolean {
  return (
    isAbsolute(value) &&
    !value.split(sep).includes('node_modules') &&
    !value.split(sep).includes('..') &&
    !/[\0\n]/.test(value)
  );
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
 * The configuration of a start-up whose switch is `on` (plan section 4). Throws one `ConfigError`
 * with every finding, by key and never by value: production (founder round 20 D-3, review m7); any
 * absent storage key (a partial set is named key by key), setting or media limit; a selected AI
 * provider; and the cross-field rules (the back-off maximum not below the base, the job bound
 * covering five steps, the read link within the store's link lifetime, the edges in order,
 * well-formed codec lists, an acceptable tool directory). Never called while the switch is off.
 */
export function mediaProcessingFrom(input: {
  readonly environment: string;
  readonly processing: DiagnosisProcessingConfig;
  readonly storage: OptionalStorageConfig;
  readonly limits: MediaLimits | null;
  readonly aiProvider: string;
}): MediaProcessingConfiguration {
  const findings: ConfigFinding[] = [];
  if (input.environment === 'production') {
    findings.push(
      invalid(
        'diagnosisProcessingSwitch',
        'DIAGNOSIS_PROCESSING',
        'must not be on in production: Production is unchanged (founder round 20 D-3); a Production activation is a later, reviewed change',
      ),
    );
  }
  let storage: StorageSettings | undefined;
  try {
    storage = optionalStorageSettingsFrom(input.storage);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    findings.push(...error.findings);
  }
  const present = Object.values(input.storage).some((value) => value !== undefined);
  if (storage === undefined && !present) {
    for (const key of STORAGE_KEYS) {
      findings.push(missing('storage', key, 'is required when DIAGNOSIS_PROCESSING is on'));
    }
  }
  const p = input.processing;
  for (const key of PROCESSING_SETTING_KEYS) {
    if (p[key] === undefined) {
      findings.push(missing(SECTION, key, 'is required when DIAGNOSIS_PROCESSING is on'));
    }
  }
  const codecList = (
    key: 'DIAGNOSIS_PROCESSING_VIDEO_CODECS' | 'DIAGNOSIS_PROCESSING_AUDIO_CODECS',
  ) => {
    const raw = p[key];
    if (raw === undefined) return undefined;
    const list = codecsOf(raw);
    if (list === undefined) {
      findings.push(
        invalid(SECTION, key, 'must be distinct comma-separated lower-case FFmpeg names'),
      );
    }
    return list;
  };
  const videoCodecs = codecList('DIAGNOSIS_PROCESSING_VIDEO_CODECS');
  const audioCodecs = codecList('DIAGNOSIS_PROCESSING_AUDIO_CODECS');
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
  const long = p.DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE;
  const short = p.DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE;
  if (long !== undefined && short !== undefined && short > long) {
    findings.push(
      invalid(
        SECTION,
        'DIAGNOSIS_PROCESSING_MAX_VIDEO_SHORT_EDGE',
        'must not be above DIAGNOSIS_PROCESSING_MAX_VIDEO_LONG_EDGE',
      ),
    );
  }
  const toolDir = p.DIAGNOSIS_PROCESSING_TOOL_DIR;
  if (toolDir !== undefined && !isAcceptableToolDir(toolDir)) {
    findings.push(
      invalid(
        SECTION,
        'DIAGNOSIS_PROCESSING_TOOL_DIR',
        'must be an absolute directory outside node_modules',
      ),
    );
  }
  // FIX-DIAG-006 m3, layer (a): a switched-on composition never meets LIMITS_NOT_SET
  if (input.limits === null) {
    for (const key of LIMIT_KEYS) {
      findings.push(missing('diagnosisMedia', key, 'is required when DIAGNOSIS_PROCESSING is on'));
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
  if (findings.length > 0) throw new ConfigError(findings);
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
      videoCodecs: need(videoCodecs),
      audioCodecs: need(audioCodecs),
      maxVideoLongEdge: need(long),
      maxVideoShortEdge: need(short),
      maxImagePixels: need(p.DIAGNOSIS_PROCESSING_MAX_IMAGE_PIXELS),
      frameCount: need(p.DIAGNOSIS_PROCESSING_FRAME_COUNT),
      frameMaxEdgePixels: need(p.DIAGNOSIS_PROCESSING_FRAME_MAX_EDGE_PIXELS),
      maxDerivedBytes: need(p.DIAGNOSIS_PROCESSING_MAX_DERIVED_BYTES),
    }),
    storage: need(storage),
    limits: need(input.limits ?? undefined),
    toolDir,
  });
}

import { tmpdir } from 'node:os';

import { ConfigError, type ConfigFinding } from '@fixora/platform-config';
import type { Logger } from '@fixora/platform-observability';
import {
  type ObjectStore,
  type StorageSettings,
  createR2ObjectStore,
  r2EndpointOrigin,
  withObjectBytes,
} from '@fixora/platform-storage';

import type { MediaJobsOptions } from './bootstrap.js';
import { createStoreDerivedObjectWriter } from './media/derived-writer.js';
import type { MediaProcessingConfiguration } from './media/processing-config.js';
import { checkToolkit, removeStaleWorkDirs } from './media/toolkit/binaries.js';
import { createFfmpegMediaToolkit } from './media/toolkit/ffmpeg-toolkit.js';
import { AI_MEDIA_QUEUE } from './media/worker.js';

/** The oldest FFmpeg the command lines are written for (Debian bookworm's `ffmpeg` package). */
export const MINIMUM_FFMPEG = '5.1';

export interface ComposeMediaOptions {
  readonly logger: Logger;
  /** Test-only: the S3 endpoint of a local object store (the R2 endpoint of the account otherwise). */
  readonly endpoint?: string;
  /** Test-only: the HTTP client of the store and the toolkit's download; the global `fetch` otherwise. */
  readonly fetch?: typeof fetch;
  /** Test-only: where the toolkit's temp directories are made; the system temp directory otherwise. */
  readonly workRoot?: string;
  /** Test-only: a queue prefix replacing `fixora:{environment}:queue`. */
  readonly queuePrefix?: string;
}

const refusal = (message: string): ConfigError => {
  const finding: ConfigFinding = {
    code: 'CONFIG_INVALID',
    section: 'diagnosisProcessingSwitch',
    key: 'DIAGNOSIS_PROCESSING',
    message,
    owner: 'FIX-DIAG-009',
  };
  return new ConfigError([finding]);
};

/**
 * The switched-on composition (FIX-DIAG-009 plan D-4, D-7, D-9; security review m3, m6): the private
 * R2 store of the `storage` keys, the FFmpeg toolkit over it, the create-only derived-object writer,
 * the media jobs' settings, and the **route-only** orchestration. It composes no AI provider, by
 * construction: the analysis option it returns has no provider field. Stale temp directories of a
 * crashed run are removed first; FFmpeg is found in the fixed system directories (or the explicit
 * local-development directory), checked for the components it needs and then run once on the
 * embedded clip with the real command lines. Any failure refuses the start as a `ConfigError` naming
 * what is missing, never a path. The log line carries closed values only.
 */
export async function composeMediaFromConfiguration(
  processing: MediaProcessingConfiguration,
  options: ComposeMediaOptions,
): Promise<MediaJobsOptions> {
  const workRoot = options.workRoot ?? tmpdir();
  await removeStaleWorkDirs(workRoot);
  const check = await checkToolkit({
    toolDir: processing.toolDir,
    decoders: [...processing.toolkit.videoCodecs, ...processing.toolkit.audioCodecs],
    timeoutMs: processing.pipeline.stepTimeoutMs,
  });
  if (!check.ok) {
    throw refusal(
      `is on, but the media tool of the image cannot run it: missing ${check.missing.join(', ')} (FFmpeg ${MINIMUM_FFMPEG} or later must be in the image: RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg)`,
    );
  }
  const settings: StorageSettings = processing.storage;
  const store: ObjectStore = createR2ObjectStore({
    settings,
    ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const bytes = withObjectBytes(store, options.fetch === undefined ? {} : { fetch: options.fetch });
  const toolkit = createFfmpegMediaToolkit({
    binaries: check.binaries,
    sourceOrigin:
      options.endpoint === undefined
        ? r2EndpointOrigin(settings.accountId)
        : new URL(options.endpoint).origin,
    fetch: options.fetch ?? fetch,
    limits: processing.limits,
    settings: processing.toolkit,
    workRoot,
  });
  try {
    await toolkit.selfTest(AbortSignal.timeout(processing.pipeline.stepTimeoutMs));
  } catch (error) {
    // the self-test's own closed words: the step and the clip, never a path or the tool's text
    const step = error instanceof Error ? /at (\w+) \(([\w-]+)\)$/.exec(error.message) : null;
    const where = step === null ? 'setup' : `${step[1] ?? 'setup'} (${step[2] ?? 'clip'})`;
    throw refusal(
      `is on, but the media tool of the image failed its self-test at ${where}; FFmpeg ${MINIMUM_FFMPEG} or later is required`,
    );
  }
  options.logger.info('fixora-ai-worker media toolkit', {
    ffmpeg_version: check.version,
    queue: AI_MEDIA_QUEUE,
  });
  return {
    store,
    toolkit,
    writer: createStoreDerivedObjectWriter(bytes),
    pipeline: processing.pipeline,
    analysis: { mode: 'route-only' },
    worker: processing.worker,
    queue: AI_MEDIA_QUEUE,
    ...(options.queuePrefix === undefined ? {} : { queuePrefix: options.queuePrefix }),
  };
}

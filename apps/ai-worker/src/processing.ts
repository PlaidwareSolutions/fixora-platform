import { tmpdir } from 'node:os';

import { ConfigError } from '@fixora/platform-config';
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
import { demuxersFor } from './media/toolkit/probe-rules.js';
import { AI_MEDIA_QUEUE } from './media/worker.js';

export interface ComposeMediaOptions {
  readonly logger: Logger;
  /** The `PATH` FFmpeg is looked up on, once; `process.env.PATH` in a deployment. */
  readonly pathValue: string | undefined;
  /** Test-only: the S3 endpoint of a local object store (the R2 endpoint of the account otherwise). */
  readonly endpoint?: string;
  /** Test-only: the HTTP client of the store and the toolkit's download; the global `fetch` otherwise. */
  readonly fetch?: typeof fetch;
  /** Test-only: where the toolkit's temp directories are made; the system temp directory otherwise. */
  readonly workRoot?: string;
  /** Test-only: a queue prefix replacing `fixora:{environment}:queue`. */
  readonly queuePrefix?: string;
}

/**
 * The switched-on composition (FIX-DIAG-009 plan D-4, D-7, D-9): the private R2 store of the
 * `storage` keys, the FFmpeg toolkit over it, the create-only derived-object writer, the media jobs'
 * settings, and the **route-only** orchestration. It composes no AI provider, by construction: the
 * analysis option it returns has no provider field. Stale temp directories of a crashed run are
 * removed first; FFmpeg is found and checked before anything opens, and its absence (or a missing
 * demuxer, decoder or encoder) refuses the start as a `ConfigError` naming what is missing, never a
 * path. The log line carries closed values only: the FFmpeg version and the queue.
 */
export async function composeMediaFromConfiguration(
  processing: MediaProcessingConfiguration,
  options: ComposeMediaOptions,
): Promise<MediaJobsOptions> {
  const workRoot = options.workRoot ?? tmpdir();
  await removeStaleWorkDirs(workRoot);
  const demuxers = demuxersFor(processing.limits.allowedContentTypes);
  const check = await checkToolkit({
    pathValue: options.pathValue,
    demuxers,
    videoCodecs: processing.toolkit.videoCodecs,
    timeoutMs: processing.pipeline.stepTimeoutMs,
  });
  if (!check.ok || demuxers.length === 0) {
    const missing = check.ok ? ['a demuxer for any allowed content type'] : check.missing;
    throw new ConfigError([
      {
        code: 'CONFIG_INVALID',
        section: 'diagnosisProcessing',
        key: 'DIAGNOSIS_PROCESSING',
        message: `is on, but the media tool of the image cannot run it: missing ${missing.join(', ')} (FFmpeg must be in the image: RAILPACK_DEPLOY_APT_PACKAGES=ffmpeg)`,
        owner: 'FIX-DIAG-009',
      },
    ]);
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

import {
  AI_WORKER_KEY,
  type DiagnosisApplication,
  type MediaJobStep,
  type MediaRejectionCode,
  derivedAssetId,
  mediaJobOperationId,
  mediaObjectKey,
} from '@fixora/domain-diagnosis-ai/application';
import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { systemActorId } from '@fixora/platform-events';
import {
  type Logger,
  type Telemetry,
  defineCounter,
  defineHistogram,
} from '@fixora/platform-observability';
import type { ObjectStore } from '@fixora/platform-storage';

import { AI_MEDIA_NOT_ADMITTED, AI_MEDIA_STEP_FAILED, AI_MEDIA_STEP_TIMEOUT } from './errors.js';
import type {
  DerivedObjectWriter,
  ExtractedObject,
  MediaSource,
  MediaToolkit,
  PortCall,
  TranscriptionProvider,
} from './ports.js';

export const MEDIA_JOBS_COUNTER = defineCounter({
  name: 'diagnosis.media_jobs',
  unit: '1',
  description: 'Media job steps by outcome (FIX-DIAG-006 D-16)',
  labels: ['step', 'outcome'],
});
export const MEDIA_JOB_DURATION = defineHistogram({
  name: 'diagnosis.media_job_duration',
  unit: 'ms',
  description: 'Duration of one media job step (FIX-DIAG-006 D-16)',
  labels: ['step'],
});

/** The engineering settings of the pipeline; no default, the composition states each (plan D-10). */
export interface MediaPipelineSettings {
  /** The longest one step may take before its port call is aborted, in milliseconds. */
  readonly stepTimeoutMs: number;
  /** The lifetime of a signed read link, in seconds (the store may shorten it). */
  readonly readLinkSeconds: number;
}

export interface MediaPipelineOptions {
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly diagnosis: DiagnosisApplication;
  readonly store: Pick<ObjectStore, 'signRead'>;
  readonly toolkit: MediaToolkit;
  readonly writer: DerivedObjectWriter;
  /** Absent until a vendor is chosen (OD-W2-01): `TranscribeMedia` is then skipped (plan D-8). */
  readonly transcription?: TranscriptionProvider;
  readonly settings: MediaPipelineSettings;
  readonly logger: Logger;
  readonly telemetry: Telemetry;
}

export type PipelineOutcome = 'processed' | 'rejected' | 'final';

export interface MediaPipeline {
  /**
   * Runs the jobs of one admitted asset to its end, or resumes them: every step first looks at what
   * is already recorded, so a repeat, a retry and a redelivery after a crash produce the one result.
   */
  run(input: { readonly caseId: string; readonly assetId: string }): Promise<PipelineOutcome>;
}

/**
 * A failed step: which job, and the stable code `platform.job_failures` stores. The message is
 * fixed; the cause (a port's error, a refusal) is kept for the chain but never printed.
 */
export class MediaStepError extends Error {
  override readonly name = 'MediaStepError';
  constructor(
    readonly step: MediaJobStep,
    readonly code: string,
    cause: unknown,
  ) {
    super('A media processing step failed.', { cause });
  }
}

export const isMediaStepError = (value: unknown): value is MediaStepError =>
  value instanceof MediaStepError;

const FAMILIES = ['video', 'audio', 'image'] as const;
const familyOf = (contentType: string): string => contentType.split('/')[0] ?? '';

function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = (): void => {
      reject(new AppError(AI_MEDIA_STEP_TIMEOUT));
    };
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

export function createMediaPipeline(options: MediaPipelineOptions): MediaPipeline {
  const { database, diagnosis, store, toolkit, writer, transcription, settings } = options;
  for (const name of ['stepTimeoutMs', 'readLinkSeconds'] as const) {
    const value: unknown = settings[name];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      throw new TypeError(`createMediaPipeline: settings.${name} must be a positive integer`);
    }
  }
  const logger = options.logger.child({ component: 'media-pipeline' });
  const jobs = options.telemetry.counter(MEDIA_JOBS_COUNTER);
  const durations = options.telemetry.histogram(MEDIA_JOB_DURATION);
  const actor = { type: 'system', id: systemActorId(AI_WORKER_KEY) } as const;

  const outcome = (step: MediaJobStep, result: string, ms?: number): void => {
    try {
      jobs.add(1, { step, outcome: result });
      if (ms !== undefined) durations.record(ms, { step });
      logger.info('media job', { step, outcome: result });
    } catch {
      // telemetry never fails the work it observes
    }
  };

  /** One job: bounded by the step timeout (a port that ignores the signal is still abandoned). */
  async function step<T>(name: MediaJobStep, work: (call: PortCall) => Promise<T>): Promise<T> {
    const started = Date.now();
    const signal = AbortSignal.timeout(settings.stepTimeoutMs);
    try {
      const result = await Promise.race([work({ signal }), aborted(signal)]);
      return result;
    } catch (error) {
      const code = isAppError(error) ? error.code : AI_MEDIA_STEP_FAILED.code;
      outcome(name, 'failed', Date.now() - started);
      throw new MediaStepError(name, code, error);
    }
  }
  const commit = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    database.transaction(work);
  const sourceOf = (key: string): MediaSource => ({
    key,
    readUrl: store.signRead({ key, expiresInSeconds: settings.readLinkSeconds }).url,
  });
  const base = (caseId: string, assetId: string, name: MediaJobStep) => ({
    actor,
    operationId: mediaJobOperationId(assetId, name),
    caseId,
    assetId,
  });

  /** Writes each object under its derived key (the key is a function of the source, step and index). */
  async function store_(
    caseId: string,
    assetId: string,
    kind: 'frames' | 'audio',
    objects: readonly ExtractedObject[],
    call: PortCall,
  ): Promise<void> {
    for (const [index, object] of objects.entries()) {
      const key = mediaObjectKey(caseId, kind, derivedAssetId(assetId, kind, index));
      await writer.write({
        key,
        contentType: object.contentType,
        bytes: object.bytes,
        signal: call.signal,
      });
    }
  }

  const pipeline: MediaPipeline = {
    async run({ caseId, assetId }): Promise<PipelineOutcome> {
      const plan = await diagnosis.queries.getMediaProcessingPlan({ actor, caseId, assetId });
      if (plan.status === 'PROCESSED' || plan.status === 'REJECTED' || plan.status === 'FAILED') {
        return 'final';
      }
      // the admission ran in the consumer; an asset not yet admitted is retried, never guessed
      if (plan.status !== 'PROCESSING') throw new AppError(AI_MEDIA_NOT_ADMITTED);
      const family = familyOf(plan.content_type);

      // ValidateMedia, stage 2 (stage 1 was the admission): the object itself
      const rejection = await (async (): Promise<MediaRejectionCode | undefined> => {
        const started = Date.now();
        const verdict = await step('ValidateMedia', (call) =>
          toolkit.probe(sourceOf(plan.object_key), call),
        );
        let code: MediaRejectionCode | undefined;
        if (!verdict.ok) code = verdict.reason;
        else if (verdict.kind !== family || !(FAMILIES as readonly string[]).includes(family)) {
          code = 'MEDIA_UNSUPPORTED';
        } else if (
          plan.max_duration_seconds !== null &&
          verdict.durationSeconds !== null &&
          verdict.durationSeconds > plan.max_duration_seconds
        ) {
          code = 'MEDIA_TOO_LONG';
        }
        if (code !== undefined) {
          const reason = code;
          await step('ValidateMedia', () =>
            commit((tx) =>
              diagnosis.commands.completeMediaProcessing(tx, {
                ...base(caseId, assetId, 'ValidateMedia'),
                result: { kind: 'rejected', code: reason },
              }),
            ),
          );
        }
        outcome('ValidateMedia', code === undefined ? 'ok' : 'rejected', Date.now() - started);
        return code;
      })();
      if (rejection !== undefined) return 'rejected';

      let audio: { readonly id: string; readonly key: string } | undefined =
        family === 'audio' ? { id: assetId, key: plan.object_key } : undefined;

      if (family === 'video') {
        const recorded = (kind: 'frames' | 'audio') => plan.derived.find((d) => d.step === kind);

        // ExtractFrames
        if (recorded('frames') !== undefined) outcome('ExtractFrames', 'skipped');
        else {
          const started = Date.now();
          await step('ExtractFrames', async (call) => {
            const frames = await toolkit.extractFrames(sourceOf(plan.object_key), call);
            if (frames.length === 0) throw new AppError(AI_MEDIA_STEP_FAILED);
            await store_(caseId, assetId, 'frames', frames, call);
            await commit((tx) =>
              diagnosis.commands.recordMediaDerivatives(tx, {
                ...base(caseId, assetId, 'ExtractFrames'),
                step: 'frames',
                outputs: frames.map((f, index) => ({
                  index,
                  contentType: f.contentType,
                  sizeBytes: f.bytes.byteLength,
                })),
              }),
            );
          });
          outcome('ExtractFrames', 'ok', Date.now() - started);
        }

        // ExtractAudio
        const existing = recorded('audio');
        if (existing !== undefined) {
          audio = { id: existing.asset_id, key: existing.object_key };
          outcome('ExtractAudio', 'skipped');
        } else {
          const started = Date.now();
          const made = await step('ExtractAudio', async (call) => {
            const track = await toolkit.extractAudio(sourceOf(plan.object_key), call);
            if (track === null) return undefined;
            await store_(caseId, assetId, 'audio', [track], call);
            await commit((tx) =>
              diagnosis.commands.recordMediaDerivatives(tx, {
                ...base(caseId, assetId, 'ExtractAudio'),
                step: 'audio',
                outputs: [
                  { index: 0, contentType: track.contentType, sizeBytes: track.bytes.byteLength },
                ],
              }),
            );
            const id = derivedAssetId(assetId, 'audio', 0);
            return { id, key: mediaObjectKey(caseId, 'audio', id) };
          });
          audio = made;
          // a video with no audio track has nothing to extract: not a failure, not a transcript
          outcome('ExtractAudio', made === undefined ? 'skipped' : 'ok', Date.now() - started);
        }
      } else {
        outcome('ExtractFrames', 'skipped');
        outcome('ExtractAudio', 'skipped');
      }

      // TranscribeMedia
      if (audio === undefined || transcription === undefined) {
        outcome('TranscribeMedia', 'skipped');
      } else if (plan.transcribed_asset_ids.includes(audio.id)) {
        outcome('TranscribeMedia', 'skipped');
      } else {
        const target = audio;
        const started = Date.now();
        const recordedTranscript = await step('TranscribeMedia', async (call) => {
          const heard = await transcription.transcribe(sourceOf(target.key), call);
          // silence is not a transcript: nothing is stored and nothing is invented
          if (heard.text.trim() === '') return false;
          await commit((tx) =>
            diagnosis.commands.recordTranscript(tx, {
              ...base(caseId, assetId, 'TranscribeMedia'),
              audioAssetId: target.id,
              modelVersionId: transcription.modelVersionId,
              text: heard.text,
              confidence: heard.confidence,
            }),
          );
          return true;
        });
        outcome('TranscribeMedia', recordedTranscript ? 'ok' : 'skipped', Date.now() - started);
      }

      await step('ValidateMedia', () =>
        commit((tx) =>
          diagnosis.commands.completeMediaProcessing(tx, {
            ...base(caseId, assetId, 'ValidateMedia'),
            result: { kind: 'processed' },
          }),
        ),
      );
      return 'processed';
    },
  };
  return Object.freeze(pipeline);
}

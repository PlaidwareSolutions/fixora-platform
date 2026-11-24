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

/**
 * `skipped`: the case is cancelled or closed, so nothing was run (or nothing more is run) and no
 * media went to a provider. The asset keeps the status it had.
 */
export type PipelineOutcome = 'processed' | 'rejected' | 'final' | 'skipped';

/**
 * The most steps one run holds one after another, each bounded by `stepTimeoutMs`: the probe, the
 * frames, the audio, the transcription and the closing commit (the rejection commit replaces the
 * later ones, never adds to them). The job bound must cover them (`assertJobTimeoutCoversSteps`).
 */
export const MEDIA_PIPELINE_MAX_STEPS = 5;

/**
 * Refuses a job bound shorter than the steps it must hold: a job timeout inside the step timeouts
 * would abandon healthy runs. There is no default for either value (plan D-10); a misconfiguration
 * is a `TypeError` at construction.
 */
export function assertJobTimeoutCoversSteps(stepTimeoutMs: unknown, jobTimeoutMs: unknown): void {
  const whole = (v: unknown): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
  if (!whole(stepTimeoutMs) || !whole(jobTimeoutMs)) {
    throw new TypeError(
      'media jobs: stepTimeoutMs and jobTimeoutMs must be positive integers; there is no default',
    );
  }
  if (jobTimeoutMs < stepTimeoutMs * MEDIA_PIPELINE_MAX_STEPS) {
    throw new TypeError(
      `media jobs: jobTimeoutMs must cover ${String(MEDIA_PIPELINE_MAX_STEPS)} steps of stepTimeoutMs`,
    );
  }
}

export interface MediaPipeline {
  /**
   * Runs the jobs of one admitted asset to its end, or resumes them: every step first looks at what
   * is already recorded, so a repeat, a retry and a redelivery after a crash produce the one result.
   */
  run(input: {
    readonly caseId: string;
    readonly assetId: string;
    /** Called as each job begins, so a caller that abandons the run knows which step it was in. */
    readonly onStep?: (step: MediaJobStep) => void;
  }): Promise<PipelineOutcome>;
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

const isWithdrawn = (caseStatus: string): boolean =>
  caseStatus === 'CANCELLED' || caseStatus === 'CLOSED';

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
  const stepper =
    (onStep: ((step: MediaJobStep) => void) | undefined) =>
    async <T>(name: MediaJobStep, work: (call: PortCall) => Promise<T>): Promise<T> => {
      onStep?.(name);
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
    };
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

  /**
   * Writes each object under its derived key (a function of the source, step and index) and returns
   * the size the writer reports for the object that is at the key. An object already there is the
   * result (a crash between the write and the record, then a re-run whose encoder produced other
   * bytes, must not fail): the size recorded is that of the stored object, never of the re-run's
   * bytes. If a re-run yields fewer objects than the first, the extra stored ones stay unrecorded
   * and private under the case prefix (see the plan, review record M3).
   */
  async function store_(
    caseId: string,
    assetId: string,
    kind: 'frames' | 'audio',
    objects: readonly ExtractedObject[],
    call: PortCall,
  ): Promise<readonly number[]> {
    const sizes: number[] = [];
    for (const [index, object] of objects.entries()) {
      const key = mediaObjectKey(caseId, kind, derivedAssetId(assetId, kind, index));
      const stored = await writer.write({
        key,
        contentType: object.contentType,
        bytes: object.bytes,
        signal: call.signal,
      });
      sizes.push(stored.sizeBytes);
    }
    return sizes;
  }

  const pipeline: MediaPipeline = {
    async run({ caseId, assetId, onStep }): Promise<PipelineOutcome> {
      const step = stepper(onStep);
      const readPlan = () => diagnosis.queries.getMediaProcessingPlan({ actor, caseId, assetId });
      const plan = await readPlan();
      if (plan.status === 'PROCESSED' || plan.status === 'REJECTED' || plan.status === 'FAILED') {
        return 'final';
      }
      // nobody wants the media of a cancelled or closed case: nothing is read, written or sent
      if (isWithdrawn(plan.case_status)) {
        outcome('ValidateMedia', 'skipped');
        return 'skipped';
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
        } else if (verdict.keptAsUploaded === true && plan.content_type !== 'image/heic') {
          // review m-G: a file kept as uploaded without decoding (a HEIF signature) must be what was
          // declared; a JPEG or PNG declaration over a HEIF body is refused, not kept
          code = 'MEDIA_UNSUPPORTED';
        } else if (plan.max_duration_seconds !== null) {
          // with a limit set, a video or audio whose length cannot be told is not admitted: only an
          // image has no duration (a limit that fails open on an unreadable length is no limit)
          if (verdict.durationSeconds === null) {
            if (verdict.kind !== 'image') code = 'MEDIA_UNSUPPORTED';
          } else if (verdict.durationSeconds > plan.max_duration_seconds) {
            code = 'MEDIA_TOO_LONG';
          }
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
        // the closed outcome names a photo kept as uploaded (no decode, no derived object), so the
        // record of what the worker did is in the step metrics and the log, never a guess
        const kept = verdict.ok && verdict.keptAsUploaded === true;
        outcome(
          'ValidateMedia',
          code === undefined ? (kept ? 'kept_as_uploaded' : 'ok') : 'rejected',
          Date.now() - started,
        );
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
            const sizes = await store_(caseId, assetId, 'frames', frames, call);
            await commit((tx) =>
              diagnosis.commands.recordMediaDerivatives(tx, {
                ...base(caseId, assetId, 'ExtractFrames'),
                step: 'frames',
                outputs: frames.map((f, index) => ({
                  index,
                  contentType: f.contentType,
                  sizeBytes: sizes[index] ?? f.bytes.byteLength,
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
            const [size] = await store_(caseId, assetId, 'audio', [track], call);
            await commit((tx) =>
              diagnosis.commands.recordMediaDerivatives(tx, {
                ...base(caseId, assetId, 'ExtractAudio'),
                step: 'audio',
                outputs: [
                  {
                    index: 0,
                    contentType: track.contentType,
                    sizeBytes: size ?? track.bytes.byteLength,
                  },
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

      // TranscribeMedia. The case may have been cancelled while the earlier jobs ran: look again
      // before anything is sent to a provider.
      if (audio !== undefined && transcription !== undefined) {
        const latest = await readPlan();
        if (isWithdrawn(latest.case_status)) {
          outcome('TranscribeMedia', 'skipped');
          return 'skipped';
        }
      }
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

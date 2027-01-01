import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import type {
  DiagnosticCaseAggregate,
  MediaAsset,
  MediaAssetChange,
  NewMediaAsset,
} from '../../domain/aggregates/model.js';
import {
  DIAGNOSIS_CASE_NOT_FOUND,
  DIAGNOSIS_MEDIA_LIMITS_NOT_SET,
  DIAGNOSIS_MEDIA_NOT_FOUND,
  DIAGNOSIS_MEDIA_NOT_PROCESSING,
  DIAGNOSIS_MEDIA_OUTPUT_MISMATCH,
  DIAGNOSIS_MEDIA_UNVERIFIED,
  DIAGNOSIS_MODEL_VERSION_NOT_FOUND,
} from '../../domain/errors/diagnosis-errors.js';
import { maxSizeOf } from '../../domain/state-machines/settings.js';
import {
  isRecord,
  isConfidence,
  isContentType,
  isSizeBytes,
  isText,
  isUuid,
} from '../../domain/value-objects/checks.js';
import {
  type DerivedStep,
  derivedAssetId,
  transcriptId,
} from '../../domain/value-objects/derived-media.js';
import {
  type MediaJobStep,
  type MediaProcessingStatus,
  type MediaRejectionCode,
  MEDIA_FAILURE_CODES,
  isMediaJobStep,
  isMediaRejectionCode,
} from '../../domain/value-objects/vocabulary.js';
import { mediaProcessingCompletedEvent } from './diagnosis-events.js';
import {
  type DiagnosisRuntime,
  type SystemActor,
  assertAiWorker,
  assertMediaConsumer,
  auditActor,
  eventContext,
  observed,
  publish,
  readId,
  requestInvalid,
} from './runtime.js';
import type { CommandResult, WorkerCommandBase } from './command-types.js';

/**
 * The commands of the media processing jobs (FIX-DIAG-006 plan D-3). Every one runs in the caller's
 * transaction, as a registered system actor, and changes only `media_assets` and `transcripts`
 * through the case repository: the saved case version moves with each, which is the compare-and-set
 * of FIX-DIAG-002 D-19. Nothing here reads or writes an R2 object, calls a provider or logs a key,
 * a link, a byte or a transcript; every response and error carries ids and closed codes only.
 */

/**
 * A transcript is non-empty, well-formed text without a NUL. There is no length cap: a maximum would
 * be a threshold nobody has decided (the column is unbounded `text`), and a provider's own limit is
 * its adapter's business, not this command's.
 */
const isTranscriptText = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  value.isWellFormed() &&
  !value.includes('\u0000');

const FINAL: readonly MediaProcessingStatus[] = ['PROCESSED', 'REJECTED', 'FAILED'];
const isFinal = (status: MediaProcessingStatus): boolean => FINAL.includes(status);

/** `image/*` originals are photos: kept with the home record, not as raw media (requirement, "Diagnosis photos"). */
const isPhoto = (asset: MediaAsset): boolean => asset.contentType.startsWith('image/');

export type MediaAdmission = 'process' | 'rejected' | 'final' | 'skipped';

export interface MediaAdmissionResponse {
  readonly diagnostic_case_id: string;
  readonly asset_id: string;
  readonly decision: MediaAdmission;
  readonly status: MediaProcessingStatus;
  readonly code: string | null;
}

export interface MediaCommandBase extends WorkerCommandBase {
  readonly caseId: string;
  readonly assetId: string;
}

async function loadAggregate(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  caseId: string,
): Promise<DiagnosticCaseAggregate> {
  const aggregate = await runtime.cases.loadCase(tx, readId(caseId, 'diagnostic_case_id'));
  if (aggregate === undefined) throw new AppError(DIAGNOSIS_CASE_NOT_FOUND);
  return aggregate;
}

/** An uploaded asset of this case: a derived object is never processed (it is a result, not an input). */
function uploadedAsset(aggregate: DiagnosticCaseAggregate, assetId: string): MediaAsset {
  const asset = aggregate.mediaAssets.find((a) => a.id === readId(assetId, 'asset_id'));
  if (asset?.sourceAssetId !== null) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
  return asset;
}

const caseRef = (aggregate: DiagnosticCaseAggregate) => ({
  id: aggregate.case.id,
  status: aggregate.case.status,
  version: aggregate.case.version,
});

/**
 * Saves a final status for an uploaded asset, with the audit row and `MEDIA_PROCESSING_COMPLETED`
 * in the same transaction (Constitution section 6). The event announces the source asset only.
 */
async function finish(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  actor: SystemActor,
  aggregate: DiagnosticCaseAggregate,
  asset: MediaAsset,
  status: 'PROCESSED' | 'REJECTED' | 'FAILED',
  code: string | null,
): Promise<MediaAsset> {
  const changes: Extract<MediaAssetChange, { kind: 'update' }>['changes'] = {
    processingStatus: status,
    processingFailureCode: code,
    // a photo is kept with the home record once it is processed, never as raw media (plan D-6)
    ...(status === 'PROCESSED' && isPhoto(asset) ? { retentionPolicy: 'DIAGNOSTIC_DERIVED' } : {}),
  };
  const saved = await runtime.cases.saveCase(tx, {
    case: caseRef(aggregate),
    mediaAssets: [{ kind: 'update', id: asset.id, changes }],
  });
  const updated = saved.mediaAssets.find((a) => a.id === asset.id);
  if (updated === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
  await runtime.audit(tx, {
    actor: auditActor(actor),
    action: 'media-asset.complete-processing',
    resource: { type: 'media_asset', id: asset.id },
    after: { status, ...(code === null ? {} : { code }) },
  });
  await publish(runtime, tx, [
    mediaProcessingCompletedEvent(
      eventContext(actor, saved.case.updatedAt),
      saved.case,
      updated,
      code,
    ),
  ]);
  return updated;
}

const response = (
  aggregate: DiagnosticCaseAggregate,
  asset: MediaAsset,
  decision: MediaAdmission,
): MediaAdmissionResponse =>
  Object.freeze({
    diagnostic_case_id: aggregate.case.id,
    asset_id: asset.id,
    decision,
    status: asset.processingStatus,
    code: asset.processingFailureCode,
  });

/**
 * `BeginMediaProcessing`: the admission of an uploaded asset, run by the `MEDIA_UPLOADED` consumer.
 * Stage 1 of `ValidateMedia`, from the stored row and the governed limits only, so a rejected asset
 * costs no read of R2 and no provider call (AC-03):
 *
 * - the asset must be an upload of the case the event names (else `DIAGNOSIS_MEDIA_NOT_FOUND`,
 *   nothing changes: another owner's asset is never touched) and verified;
 * - with no governed limits (OD-W2-02 placeholder) the answer is `DIAGNOSIS_MEDIA_LIMITS_NOT_SET`
 *   and nothing changes: a limit is never guessed;
 * - a type outside the allowed list or a size over the limit is `REJECTED` with its closed code,
 *   and `MEDIA_PROCESSING_COMPLETED` is appended;
 * - otherwise `UPLOADED` moves to `PROCESSING`. An asset already `PROCESSING` is the same run
 *   resumed (`process`); a final asset is `final` and nothing is written; a cancelled or closed
 *   case is `skipped`.
 */
export async function beginMediaProcessing(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: MediaCommandBase,
): Promise<CommandResult<MediaAdmissionResponse>> {
  const actor = assertMediaConsumer(runtime, 'BeginMediaProcessing', input.actor);
  return observed(runtime, 'BeginMediaProcessing', input.caseId, async () => {
    const aggregate = await loadAggregate(runtime, tx, input.caseId);
    const asset = uploadedAsset(aggregate, input.assetId);
    const out = (
      decision: MediaAdmission,
      current: MediaAsset,
      outcome: 'changed' | 'unchanged',
    ) => ({
      outcome,
      aggregateId: aggregate.case.id,
      data: response(aggregate, current, decision),
    });
    if (isFinal(asset.processingStatus)) return out('final', asset, 'unchanged');
    if (aggregate.case.status === 'CANCELLED' || aggregate.case.status === 'CLOSED') {
      return out('skipped', asset, 'unchanged');
    }
    if (asset.verifiedAt === null) throw new AppError(DIAGNOSIS_MEDIA_UNVERIFIED);
    if (asset.processingStatus === 'PROCESSING') return out('process', asset, 'unchanged');
    if (asset.processingStatus !== 'UPLOADED') throw new AppError(DIAGNOSIS_MEDIA_NOT_PROCESSING);
    const limits = runtime.mediaLimits;
    if (limits === null) throw new AppError(DIAGNOSIS_MEDIA_LIMITS_NOT_SET);
    const rejection: MediaRejectionCode | undefined = !limits.allowedContentTypes.includes(
      asset.contentType,
    )
      ? 'MEDIA_TYPE_NOT_ALLOWED'
      : asset.sizeBytes > maxSizeOf(limits, asset.contentType)
        ? 'MEDIA_TOO_LARGE'
        : undefined;
    if (rejection !== undefined) {
      const rejected = await finish(runtime, tx, actor, aggregate, asset, 'REJECTED', rejection);
      return out('rejected', rejected, 'changed');
    }
    const saved = await runtime.cases.saveCase(tx, {
      case: caseRef(aggregate),
      mediaAssets: [{ kind: 'update', id: asset.id, changes: { processingStatus: 'PROCESSING' } }],
    });
    const processing = saved.mediaAssets.find((a) => a.id === asset.id);
    if (processing === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    return out('process', processing, 'changed');
  });
}

export interface DerivedOutput {
  /** The position of the object among the step's outputs, from 0. */
  readonly index: number;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksum?: string | null;
}

/** The outputs of one step, or a `DIAGNOSIS_REQUEST_INVALID`: distinct indexes, the step's type family, a size. */
function readOutputs(step: DerivedStep, value: unknown): readonly DerivedOutput[] {
  if (!Array.isArray(value) || value.length < 1 || (step === 'audio' && value.length !== 1)) {
    throw requestInvalid(['outputs']);
  }
  const prefix = step === 'frames' ? 'image/' : 'audio/';
  const indexes = new Set<number>();
  const outputs: DerivedOutput[] = [];
  for (const raw of value as unknown[]) {
    const o = isRecord(raw) ? raw : {};
    const { index, contentType, sizeBytes, checksum } = o;
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      indexes.has(index) ||
      !isContentType(contentType) ||
      !contentType.startsWith(prefix) ||
      !isSizeBytes(sizeBytes) ||
      (checksum !== undefined && checksum !== null && !isText(checksum, 256))
    ) {
      throw requestInvalid(['outputs']);
    }
    indexes.add(index);
    outputs.push({ index, contentType, sizeBytes, checksum: checksum ?? null });
  }
  return outputs;
}

export interface RecordMediaDerivativesInput extends MediaCommandBase {
  readonly step: DerivedStep;
  readonly outputs: readonly DerivedOutput[];
}

export interface MediaDerivativesResponse {
  readonly diagnostic_case_id: string;
  readonly asset_id: string;
  /** The ids of the derived assets of this step, in index order (new and already recorded). */
  readonly derived_asset_ids: readonly string[];
}

/**
 * `RecordMediaDerivatives` (jobs `ExtractFrames` and `ExtractAudio`): records the objects the job
 * has already written under their private keys, one asset row each, stored `PROCESSED`, verified and
 * naming their source. The ids are a function of (source, step, index) (plan D-7), so a retry names
 * the same rows: one already recorded with the same content is left as it is, and one recorded with
 * different content is `DIAGNOSIS_MEDIA_OUTPUT_MISMATCH`. Frames are kept with the home record
 * (`DIAGNOSTIC_DERIVED`); the extracted audio is raw media by the default reading of OD-DIAG-001-02
 * (`DIAGNOSTIC_RAW_MEDIA`). Only a video is a source, and only while it is `PROCESSING`.
 */
export async function recordMediaDerivatives(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordMediaDerivativesInput,
): Promise<CommandResult<MediaDerivativesResponse>> {
  assertAiWorker(runtime, 'RecordMediaDerivatives', input.actor);
  return observed(runtime, 'RecordMediaDerivatives', input.caseId, async () => {
    const step: unknown = input.step;
    if (step !== 'frames' && step !== 'audio') throw requestInvalid(['step']);
    const outputs = readOutputs(step, input.outputs);
    const aggregate = await loadAggregate(runtime, tx, input.caseId);
    const source = uploadedAsset(aggregate, input.assetId);
    if (source.processingStatus !== 'PROCESSING' || !source.contentType.startsWith('video/')) {
      throw new AppError(DIAGNOSIS_MEDIA_NOT_PROCESSING);
    }
    const objectClass = step;
    const fresh: MediaAssetChange[] = [];
    const ids: string[] = [];
    for (const output of [...outputs].sort((a, b) => a.index - b.index)) {
      const id = derivedAssetId(source.id, step, output.index);
      ids.push(id);
      const stored = aggregate.mediaAssets.find((a) => a.id === id);
      if (stored !== undefined) {
        if (
          stored.sourceAssetId !== source.id ||
          stored.contentType !== output.contentType ||
          stored.sizeBytes !== output.sizeBytes
        ) {
          throw new AppError(DIAGNOSIS_MEDIA_OUTPUT_MISMATCH);
        }
        continue;
      }
      const asset: NewMediaAsset = {
        id,
        objectClass,
        bucket: source.bucket,
        contentType: output.contentType,
        sizeBytes: output.sizeBytes,
        checksum: output.checksum ?? null,
        retentionPolicy: objectClass === 'frames' ? 'DIAGNOSTIC_DERIVED' : 'DIAGNOSTIC_RAW_MEDIA',
        uploadedBy: source.uploadedBy,
        derivedFrom: source.id,
      };
      fresh.push({ kind: 'new', asset });
    }
    if (fresh.length > 0) {
      await runtime.cases.saveCase(tx, { case: caseRef(aggregate), mediaAssets: fresh });
    }
    return {
      outcome: fresh.length > 0 ? 'changed' : 'unchanged',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        diagnostic_case_id: aggregate.case.id,
        asset_id: source.id,
        derived_asset_ids: Object.freeze(ids),
      }),
    };
  });
}

export interface RecordTranscriptInput extends MediaCommandBase {
  /** The audio asset whose track was transcribed: the uploaded one, or one derived from `assetId`. */
  readonly audioAssetId: string;
  readonly modelVersionId: string;
  readonly text: string;
  readonly confidence: number | null;
}

export interface TranscriptRecordedResponse {
  readonly diagnostic_case_id: string;
  readonly audio_asset_id: string;
  readonly transcript_id: string;
}

/**
 * `RecordTranscript` (job `TranscribeMedia`): stores revision 1 of the transcript of an audio asset
 * as `AI_INFERRED`, with the registered model version the provider ran as (invariant 2). The asset
 * being processed (`assetId`) must still be `PROCESSING` and `audioAssetId` must be it or a track
 * derived from it. A stored transcript is never replaced: a repeat is `unchanged`. The text is
 * personal data: it is stored and returned nowhere else, and no log, audit row or event carries it.
 */
export async function recordTranscript(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RecordTranscriptInput,
): Promise<CommandResult<TranscriptRecordedResponse>> {
  assertAiWorker(runtime, 'RecordTranscript', input.actor);
  return observed(runtime, 'RecordTranscript', input.caseId, async () => {
    if (
      !isUuid(input.modelVersionId) ||
      !isUuid(input.audioAssetId) ||
      !isTranscriptText(input.text) ||
      (input.confidence !== null && !isConfidence(input.confidence))
    ) {
      throw requestInvalid(['transcript']);
    }
    const aggregate = await loadAggregate(runtime, tx, input.caseId);
    const source = uploadedAsset(aggregate, input.assetId);
    if (source.processingStatus !== 'PROCESSING')
      throw new AppError(DIAGNOSIS_MEDIA_NOT_PROCESSING);
    const audio = aggregate.mediaAssets.find((a) => a.id === input.audioAssetId);
    if (
      audio === undefined ||
      (audio.id !== source.id && audio.sourceAssetId !== source.id) ||
      audio.verifiedAt === null ||
      !audio.objectKey.includes('/audio/')
    ) {
      throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    }
    const id = transcriptId(audio.id);
    if (aggregate.transcripts.some((t) => t.id === id)) {
      return {
        outcome: 'unchanged',
        aggregateId: aggregate.case.id,
        data: Object.freeze({
          diagnostic_case_id: aggregate.case.id,
          audio_asset_id: audio.id,
          transcript_id: id,
        }),
      };
    }
    const model = await runtime.versions.getModelVersion(tx, input.modelVersionId);
    if (model === undefined) throw new AppError(DIAGNOSIS_MODEL_VERSION_NOT_FOUND);
    await runtime.cases.saveCase(tx, {
      case: caseRef(aggregate),
      transcripts: [
        {
          id,
          mediaAssetId: audio.id,
          revision: 1,
          text: input.text,
          sourceType: 'AI_INFERRED',
          modelVersionId: model.id,
          confidence: input.confidence,
          recordedAt: runtime.clock(),
        },
      ],
    });
    return {
      outcome: 'created',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        diagnostic_case_id: aggregate.case.id,
        audio_asset_id: audio.id,
        transcript_id: id,
      }),
    };
  });
}

export type MediaCompletion =
  | { readonly kind: 'processed' }
  | { readonly kind: 'rejected'; readonly code: MediaRejectionCode }
  | { readonly kind: 'failed'; readonly step: MediaJobStep };

export interface CompleteMediaProcessingInput extends MediaCommandBase {
  readonly result: MediaCompletion;
}

/**
 * `CompleteMediaProcessing`: the final status of an uploaded asset and `MEDIA_PROCESSING_COMPLETED`,
 * in one transaction. `processed` ends a run whose steps are all recorded; `rejected` is stage 2 of
 * `ValidateMedia` (corrupt, unsupported, too long); `failed` is the terminal failure of a step whose
 * retries ran out, with the closed code of that step. An asset that is already final is `unchanged`
 * and nothing is appended: a repeat produces the one result, and a final asset is never moved to
 * another final status (AC-04).
 */
export async function completeMediaProcessing(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: CompleteMediaProcessingInput,
): Promise<CommandResult<MediaAdmissionResponse>> {
  const worker = assertAiWorker(runtime, 'CompleteMediaProcessing', input.actor);
  return observed(runtime, 'CompleteMediaProcessing', input.caseId, async () => {
    const result = input.result;
    const valid =
      result.kind === 'processed' ||
      (result.kind === 'rejected' && isMediaRejectionCode(result.code)) ||
      (result.kind === 'failed' && isMediaJobStep(result.step));
    if (!valid) throw requestInvalid(['result']);
    const aggregate = await loadAggregate(runtime, tx, input.caseId);
    const asset = uploadedAsset(aggregate, input.assetId);
    if (isFinal(asset.processingStatus)) {
      return {
        outcome: 'unchanged',
        aggregateId: aggregate.case.id,
        data: response(aggregate, asset, 'final'),
      };
    }
    // a terminal failure may land before the admission ran (its own retries ran out); a success or a
    // rejection by the object needs the asset to have been admitted
    if (
      asset.processingStatus !== 'PROCESSING' &&
      !(result.kind === 'failed' && asset.processingStatus === 'UPLOADED')
    ) {
      throw new AppError(DIAGNOSIS_MEDIA_NOT_PROCESSING);
    }
    const [status, code] =
      result.kind === 'processed'
        ? (['PROCESSED', null] as const)
        : result.kind === 'rejected'
          ? (['REJECTED', result.code] as const)
          : (['FAILED', MEDIA_FAILURE_CODES[result.step]] as const);
    const done = await finish(runtime, tx, worker, aggregate, asset, status, code);
    return {
      outcome: 'changed',
      aggregateId: aggregate.case.id,
      data: response(aggregate, done, 'final'),
    };
  });
}

export interface MediaProcessingPlan {
  readonly diagnostic_case_id: string;
  readonly asset_id: string;
  readonly status: MediaProcessingStatus;
  /** The case's status, so a job can stop for a case nobody wants (cancelled or closed). */
  readonly case_status: DiagnosticCaseAggregate['case']['status'];
  readonly content_type: string;
  readonly size_bytes: number;
  /** The governed duration limit, or null when none is set (OD-W2-02 placeholder). */
  readonly max_duration_seconds: number | null;
  /** The private object key of the asset: for the worker's signed read, never for a log or a client. */
  readonly object_key: string;
  readonly derived: readonly {
    readonly asset_id: string;
    readonly step: DerivedStep;
    readonly content_type: string;
    readonly size_bytes: number;
    readonly object_key: string;
  }[];
  /** The audio assets that already have a transcript (revision 1). */
  readonly transcribed_asset_ids: readonly string[];
}

export interface MediaProcessingPlanInput {
  readonly actor: SystemActor;
  readonly caseId: string;
  readonly assetId: string;
}

/**
 * `GetMediaProcessingPlan`: what the jobs need to run, or to resume after a crash or a retry: the
 * asset, the derived objects already recorded, the transcripts already stored and the governed
 * duration limit. Read on its own transaction by the AI worker's system actor; the object keys it
 * returns are private and are never logged.
 */
export async function getMediaProcessingPlan(
  runtime: DiagnosisRuntime,
  database: Database,
  input: MediaProcessingPlanInput,
): Promise<MediaProcessingPlan> {
  assertAiWorker(runtime, 'GetMediaProcessingPlan', input.actor);
  return database.transaction(async (tx) => {
    const aggregate = await loadAggregate(runtime, tx, input.caseId);
    const asset = uploadedAsset(aggregate, input.assetId);
    const derived = aggregate.mediaAssets
      .filter((a) => a.sourceAssetId === asset.id)
      .map((a) => {
        const step: DerivedStep = a.objectKey.includes('/frames/') ? 'frames' : 'audio';
        return {
          asset_id: a.id,
          step,
          content_type: a.contentType,
          size_bytes: a.sizeBytes,
          object_key: a.objectKey,
        };
      });
    return Object.freeze({
      diagnostic_case_id: aggregate.case.id,
      asset_id: asset.id,
      status: asset.processingStatus,
      case_status: aggregate.case.status,
      content_type: asset.contentType,
      size_bytes: asset.sizeBytes,
      max_duration_seconds: runtime.mediaLimits?.maxDurationSeconds ?? null,
      object_key: asset.objectKey,
      derived: Object.freeze(derived),
      transcribed_asset_ids: Object.freeze(
        aggregate.transcripts.filter((t) => t.revision === 1).map((t) => t.mediaAssetId),
      ),
    });
  });
}

import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { verifyUpload } from '@fixora/platform-storage';

import {
  DIAGNOSIS_CASE_NOT_EDITABLE,
  DIAGNOSIS_CONSENT_UNAVAILABLE,
  DIAGNOSIS_MEDIA_CONSENT_REQUIRED,
  DIAGNOSIS_MEDIA_LIMITS_NOT_SET,
  DIAGNOSIS_MEDIA_LIMIT_EXCEEDED,
  DIAGNOSIS_MEDIA_NOT_FOUND,
  DIAGNOSIS_MEDIA_NOT_UPLOADED,
  DIAGNOSIS_MEDIA_VERIFIED,
  DIAGNOSIS_SAFETY_CHECK_DENIED,
  DIAGNOSIS_STORAGE_UNAVAILABLE,
} from '../../domain/errors/diagnosis-errors.js';
import { hasRoomForVideo, maxSizeOf } from '../../domain/state-machines/settings.js';
import { isChecksum, isSizeBytes } from '../../domain/value-objects/checks.js';
import { mediaObjectKey } from '../../domain/value-objects/media-key.js';
import type { MediaObjectClass } from '../../domain/value-objects/vocabulary.js';
import {
  type MediaAssetResponse,
  type UploadRequestResponse,
  toMediaResponse,
} from '../queries/dto.js';
import { mediaUploadAuthorizedEvent, mediaUploadedEvent } from './diagnosis-events.js';
import {
  type DiagnosisRuntime,
  UPLOAD_LINK_SECONDS,
  assertUserActor,
  eventContext,
  observed,
  publish,
  readBody,
  readId,
  requestInvalid,
  withLifetime,
} from './runtime.js';
import { evaluateSafety, loadCaseOrNotFound } from './case-commands.js';
import type { CommandResult, PropertyContext, UserCommandBase } from './command-types.js';

/** Purposes of the media contract (API section 19) and the private prefix each lands in (D-18). */
export const MEDIA_PURPOSES: Readonly<Record<string, MediaObjectClass>> = Object.freeze({
  diagnostic_original: 'original',
  diagnostic_audio: 'audio',
});

/** The refusal of one of the limits, and which one it was, so that the person is told what would help (B-17). */
const beyond = (limit: 'TYPE' | 'SIZE' | 'COUNT' | 'VIDEO_TOTAL'): AppError =>
  new AppError(DIAGNOSIS_MEDIA_LIMIT_EXCEEDED, { details: { limit } });

export interface RequestMediaUploadInput extends UserCommandBase {
  readonly caseId: string;
  readonly body: unknown;
  /** For the server safety check that runs before a link is issued (amendment A-18). */
  readonly propertyContext: PropertyContext;
}

/**
 * `RequestMediaUpload` (requirement step 5): store, limits and consent are checked before anything
 * is written or signed; the asset row is inserted unverified; the link is signed for the exact type
 * and size. The only response that carries a link is this one.
 */
export async function requestMediaUpload(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: RequestMediaUploadInput,
): Promise<CommandResult<UploadRequestResponse>> {
  const actor = assertUserActor(input.actor, 'RequestMediaUpload');
  return observed(runtime, 'RequestMediaUpload', input.caseId, async () => {
    const body = readBody(input.body, ['content_type', 'size_bytes', 'purpose', 'checksum']);
    const purpose = typeof body.purpose === 'string' ? MEDIA_PURPOSES[body.purpose] : undefined;
    if (
      purpose === undefined ||
      typeof body.content_type !== 'string' ||
      !isSizeBytes(body.size_bytes) ||
      (body.checksum !== undefined && !isChecksum(body.checksum))
    ) {
      throw requestInvalid(['content_type', 'size_bytes', 'purpose', 'checksum']);
    }
    // F5: the audio family is the audio purpose, and only it: audio sent as `diagnostic_original`
    // would skip the audio narration consent
    if ((purpose === 'audio') !== body.content_type.startsWith('audio/')) {
      throw requestInvalid(['content_type', 'purpose']);
    }
    const store = runtime.store;
    if (store === undefined) throw new AppError(DIAGNOSIS_STORAGE_UNAVAILABLE);
    const limits = runtime.mediaLimits;
    if (limits === null) throw new AppError(DIAGNOSIS_MEDIA_LIMITS_NOT_SET);
    if (!limits.allowedContentTypes.includes(body.content_type)) throw beyond('TYPE');
    if (body.size_bytes > maxSizeOf(limits, body.content_type)) throw beyond('SIZE');
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    if (aggregate.case.status !== 'DRAFT') throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    // A-18: a stop is the server's. The same deterministic check as the submit runs before any link
    // is issued; a `deny` refuses with a stable code and no Diagnosis row is written (the transaction rolls
    // back), `review` and "no active policy" do not refuse, and a port failure fails closed
    // (DIAGNOSIS_SAFETY_POLICY_UNAVAILABLE, retryable). No safety row is stored here.
    const opening = (await runtime.app.findOpeningVersion(tx, aggregate.case.id)) ?? 1;
    const safety = await evaluateSafety(runtime, aggregate, opening, input);
    if (safety.outcome === 'deny') throw new AppError(DIAGNOSIS_SAFETY_CHECK_DENIED);
    // both are read under the version of the case that the asset is saved with, so two requests at the same
    // time never share one place
    const held = aggregate.mediaAssets.filter(
      (a) => a.sourceAssetId === null && a.processingStatus !== 'REJECTED',
    );
    if (held.length >= limits.maxAssetsPerCase) throw beyond('COUNT');
    if (body.content_type.startsWith('video/') && !hasRoomForVideo(limits, held, body.size_bytes)) {
      throw beyond('VIDEO_TOTAL');
    }
    // consent last of the reads, first of the writes: any failure refuses and nothing is written
    if (runtime.consent === undefined) throw new AppError(DIAGNOSIS_CONSENT_UNAVAILABLE);
    let consent;
    try {
      consent = await runtime.consent.readMediaConsent(actor.userId);
    } catch (error) {
      throw new AppError(DIAGNOSIS_CONSENT_UNAVAILABLE, { cause: error });
    }
    const missing =
      consent.mediaCapture !== 'GRANTED'
        ? 'media_capture'
        : purpose === 'audio' && consent.audioNarration !== 'GRANTED'
          ? 'audio_narration'
          : undefined;
    if (missing !== undefined) {
      try {
        runtime.counters.consent.add(1, { reason: missing });
      } catch {
        // never fails the work
      }
      throw new AppError(DIAGNOSIS_MEDIA_CONSENT_REQUIRED, { details: { consent: missing } });
    }
    const assetId = runtime.newId();
    const key = mediaObjectKey(aggregate.case.id, purpose, assetId);
    const contentType = body.content_type;
    const contentLength = body.size_bytes;
    // M2: an explicit short lifetime (the store may shorten it). A replay of this request through
    // the HTTP idempotency record returns this same link; it does not mint a new one.
    const signed = withLifetime(
      (expiresInSeconds) =>
        store.signUpload({
          key,
          contentType,
          contentLength,
          ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
        }),
      UPLOAD_LINK_SECONDS,
    );
    const saved = await runtime.cases.saveCase(tx, {
      case: {
        id: aggregate.case.id,
        status: aggregate.case.status,
        version: aggregate.case.version,
      },
      mediaAssets: [
        {
          kind: 'new',
          asset: {
            id: assetId,
            objectClass: purpose,
            bucket: store.bucket,
            contentType: body.content_type,
            sizeBytes: body.size_bytes,
            checksum: typeof body.checksum === 'string' ? body.checksum : null,
            retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA',
            uploadedBy: actor.userId,
          },
        },
      ],
    });
    const created = saved.mediaAssets.find((a) => a.id === assetId);
    if (created === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    await publish(runtime, tx, [
      mediaUploadAuthorizedEvent(
        eventContext(actor, saved.case.updatedAt),
        saved.case,
        created,
        signed.expiresAt,
      ),
    ]);
    return {
      outcome: 'created',
      aggregateId: aggregate.case.id,
      data: Object.freeze({
        asset_id: assetId,
        upload_url: signed.url.reveal(),
        method: signed.method,
        expires_at: signed.expiresAt.toISOString(),
        required_headers: { ...signed.headers },
      }),
    };
  });
}

export interface ConfirmMediaUploadInput extends UserCommandBase {
  readonly caseId: string;
  readonly assetId: string;
  /**
   * The store is asked while the request's transaction is open, so the question ends with the
   * caller's cancellation (the route passes the request's deadline signal): a store that never
   * answers must not keep the transaction and its connection. Never cancelled when absent (a test).
   */
  readonly cancellation?: { readonly aborted: boolean };
}

/**
 * `ConfirmMediaUpload` (step 6): only `verified` moves the asset on. A missing or mismatching object
 * keeps it unverified by refusing (the unit of work rolls back, so nothing changes).
 */
export async function confirmMediaUpload(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: ConfirmMediaUploadInput,
): Promise<CommandResult<MediaAssetResponse>> {
  const actor = assertUserActor(input.actor, 'ConfirmMediaUpload');
  return observed(runtime, 'ConfirmMediaUpload', input.caseId, async () => {
    const assetId = readId(input.assetId, 'asset_id');
    const store = runtime.store;
    if (store === undefined) throw new AppError(DIAGNOSIS_STORAGE_UNAVAILABLE);
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    // F1: a confirmation changes the evidence of the case, which is fixed once it is submitted
    if (aggregate.case.status !== 'DRAFT') throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    const asset = aggregate.mediaAssets.find((a) => a.id === assetId);
    if (asset === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    if (asset.processingStatus === 'REJECTED') throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    if (asset.verifiedAt !== null) {
      return { outcome: 'unchanged', aggregateId: aggregate.case.id, data: toMediaResponse(asset) };
    }
    const count = (result: string): void => {
      try {
        runtime.counters.media.add(1, { result });
      } catch {
        // never fails the work
      }
    };
    let verification;
    try {
      verification = await verifyUpload(
        store,
        { key: asset.objectKey, contentType: asset.contentType, sizeBytes: asset.sizeBytes },
        {
          correlationId: input.operationId,
          cancellation: input.cancellation ?? { aborted: false },
        },
      );
    } catch (error) {
      count('provider_error');
      throw error;
    }
    count(verification.outcome);
    if (verification.outcome === 'missing') throw new AppError(DIAGNOSIS_MEDIA_NOT_UPLOADED);
    if (verification.outcome === 'mismatch') {
      // F10: the link refuses to overwrite (`if-none-match`), so a mismatching object can never
      // become the right one. The asset is rejected and frees its slot; the refusal is the answer,
      // returned after the rejection committed (a thrown error would roll it back).
      await runtime.cases.saveCase(tx, {
        case: {
          id: aggregate.case.id,
          status: aggregate.case.status,
          version: aggregate.case.version,
        },
        mediaAssets: [{ kind: 'update', id: asset.id, changes: { processingStatus: 'REJECTED' } }],
      });
      return {
        outcome: 'changed',
        aggregateId: aggregate.case.id,
        data: Object.freeze({
          ...toMediaResponse({ ...asset, processingStatus: 'REJECTED' }),
          rejection: 'DIAGNOSIS_MEDIA_MISMATCH' as const,
          mismatch_fields: [...verification.fields],
        }),
      };
    }
    const now = runtime.clock();
    const saved = await runtime.cases.saveCase(tx, {
      case: {
        id: aggregate.case.id,
        status: aggregate.case.status,
        version: aggregate.case.version,
      },
      mediaAssets: [
        {
          kind: 'update',
          id: asset.id,
          changes: { uploadedAt: now, verifiedAt: now, processingStatus: 'UPLOADED' },
        },
      ],
    });
    const updated = saved.mediaAssets.find((a) => a.id === assetId);
    if (updated === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    await publish(runtime, tx, [
      mediaUploadedEvent(eventContext(actor, saved.case.updatedAt), saved.case, updated),
    ]);
    return { outcome: 'changed', aggregateId: aggregate.case.id, data: toMediaResponse(updated) };
  });
}

export interface AbandonMediaUploadInput extends UserCommandBase {
  readonly caseId: string;
  readonly assetId: string;
}

/**
 * `AbandonMediaUpload` (F10; proposed amendment A-8): the way out of an upload that was requested
 * and never completed. An unverified asset blocks the submit and holds a slot of the case's limit;
 * abandoning it rejects the asset, which frees both. A verified asset is evidence and is refused.
 */
export async function abandonMediaUpload(
  runtime: DiagnosisRuntime,
  tx: Transaction,
  input: AbandonMediaUploadInput,
): Promise<CommandResult<MediaAssetResponse>> {
  assertUserActor(input.actor, 'AbandonMediaUpload');
  return observed(runtime, 'AbandonMediaUpload', input.caseId, async () => {
    const assetId = readId(input.assetId, 'asset_id');
    const aggregate = await loadCaseOrNotFound(runtime, tx, input.caseId);
    if (aggregate.case.status !== 'DRAFT') throw new AppError(DIAGNOSIS_CASE_NOT_EDITABLE);
    const asset = aggregate.mediaAssets.find((a) => a.id === assetId);
    if (asset === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    if (asset.verifiedAt !== null) throw new AppError(DIAGNOSIS_MEDIA_VERIFIED);
    if (asset.processingStatus === 'REJECTED') {
      return { outcome: 'unchanged', aggregateId: aggregate.case.id, data: toMediaResponse(asset) };
    }
    const saved = await runtime.cases.saveCase(tx, {
      case: {
        id: aggregate.case.id,
        status: aggregate.case.status,
        version: aggregate.case.version,
      },
      mediaAssets: [{ kind: 'update', id: asset.id, changes: { processingStatus: 'REJECTED' } }],
    });
    const updated = saved.mediaAssets.find((a) => a.id === assetId);
    if (updated === undefined) throw new AppError(DIAGNOSIS_MEDIA_NOT_FOUND);
    return { outcome: 'changed', aggregateId: aggregate.case.id, data: toMediaResponse(updated) };
  });
}

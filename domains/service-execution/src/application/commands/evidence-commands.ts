import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { objectKey, verifyUpload } from '@fixora/platform-storage';

import { toCompletionEvidenceDto } from '../../domain/aggregates/dto.js';
import type { CompletionEvidence, WorkOrder } from '../../domain/aggregates/model.js';
import {
  SERVICE_EVIDENCE_LIMIT_EXCEEDED,
  SERVICE_EVIDENCE_LIMITS_NOT_SET,
  SERVICE_EVIDENCE_MISMATCH,
  SERVICE_EVIDENCE_NOT_PENDING,
  SERVICE_EVIDENCE_NOT_UPLOADED,
  SERVICE_IDEMPOTENCY_MISMATCH,
  SERVICE_STORAGE_UNAVAILABLE,
} from '../../domain/errors/service-application-errors.js';
import { SERVICE_COMPLETION_EVIDENCE_NOT_FOUND } from '../../domain/errors/service-errors.js';
import { prepareEvidence } from '../../domain/state-machines/child-writes.js';
import {
  type TransitionRecord,
  requireChildWriteState,
} from '../../domain/state-machines/common.js';
import {
  confirmEvidenceUpload,
  rejectEvidenceUpload,
} from '../../domain/state-machines/evidence-operations.js';
import { isContentType, isPositiveInteger } from '../../domain/value-objects/checks.js';
import { type EvidenceKind, isEvidenceKind } from '../../domain/value-objects/vocabulary.js';
import type { EvidenceLimits, EvidenceStore } from '../ports/evidence-store.js';
import {
  type CommandResult,
  type ServiceRuntime,
  type UserActor,
  type WorkOrderCommandData,
  auditWorkOrder,
  handOver,
  notParticipant,
  observed,
  requireLiveAssignment,
  readId,
  requestInvalid,
  result,
  technicianActorFor,
  userActor,
} from './runtime.js';

/**
 * `AttachCompletionEvidence` through the storage contract (FIX-SVC-002 plan D-17; FIX-DATA-004;
 * requirement step 4): request a slot and a short signed link, the client uploads directly, then the
 * server verifies the stored object before attaching it. The limits are OD-SVC-001-01's (JPEG, PNG,
 * HEIC, 20 MB each), set per environment as configuration, never in code: unset, no link is issued.
 */

/** The links this domain hands out are short (the Supply precedent); the store may shorten them. */
export const EVIDENCE_UPLOAD_LINK_SECONDS = 900;

/** `work-orders/{work order}/{kind}` (Data Architecture section 16), the FIX-SVC-001 key shape. */
export const evidencePrefix = (workOrderId: string, kind: EvidenceKind): string =>
  `work-orders/${workOrderId}/${kind.toLowerCase().replaceAll('_', '-')}`;

function withLifetime<T>(sign: (expiresInSeconds: number | undefined) => T): T {
  try {
    return sign(EVIDENCE_UPLOAD_LINK_SECONDS);
  } catch (error) {
    // a store configured for shorter links refuses the longer lifetime: use its own
    if (error instanceof TypeError) return sign(undefined);
    throw error;
  }
}

interface EvidenceContext {
  readonly actor: UserActor;
  readonly workOrder: WorkOrder;
  readonly technician: Awaited<ReturnType<typeof technicianActorFor>>;
}

async function asTechnicianOf(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: { readonly actor: unknown; readonly workOrderId: unknown },
  name: string,
): Promise<EvidenceContext> {
  const actor = userActor(input.actor, name);
  const id = readId(input.workOrderId, 'work_order_id');
  const workOrder = await runtime.workOrders.loadWorkOrder(tx, id);
  if (workOrder === undefined) throw notParticipant();
  const technician = await technicianActorFor(runtime, actor.userId, workOrder);
  // review M1: no link and no attachment once Fulfillment ended the assignment
  await requireLiveAssignment(runtime, workOrder);
  return { actor, workOrder, technician };
}

/**
 * FIX-TECH-010 review m1: the limits an upload request would check, as its own first two
 * configuration steps decide them, in their order: none while the limits are unset
 * (`SERVICE_EVIDENCE_LIMITS_NOT_SET`) or while no object store is composed
 * (`SERVICE_STORAGE_UNAVAILABLE`). The evidence read states exactly this, so it never offers an
 * upload the command would always refuse.
 */
export function issuableEvidenceLimits(runtime: ServiceRuntime): EvidenceLimits | null {
  const limits = runtime.evidenceLimits;
  if (limits === null) return null;
  if (runtime.store === undefined) return null;
  return limits;
}

function storeOf(runtime: ServiceRuntime): EvidenceStore {
  if (runtime.store === undefined) throw new AppError(SERVICE_STORAGE_UNAVAILABLE);
  return runtime.store;
}

export interface EvidenceUploadInput {
  readonly actor: unknown;
  /** The evidence row's id: a retry with the same id re-signs the same slot (D-6). */
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly evidenceKind: unknown;
  readonly contentType: unknown;
  readonly sizeBytes: unknown;
}

const signed = (
  store: EvidenceStore,
  evidence: CompletionEvidence,
): Readonly<Record<string, unknown>> => {
  let link;
  try {
    link = withLifetime((expiresInSeconds) =>
      store.signUpload({
        key: evidence.objectKey,
        contentType: evidence.contentType,
        contentLength: evidence.sizeBytes,
        ...(expiresInSeconds === undefined ? {} : { expiresInSeconds }),
      }),
    );
  } catch (cause) {
    // FIX-SVC-005 review m1: a store that cannot sign is the typed retryable 503, never a 500
    throw new AppError(SERVICE_STORAGE_UNAVAILABLE, { cause });
  }
  return Object.freeze({
    method: link.method,
    upload_url: link.url.reveal(),
    expires_at: link.expiresAt.toISOString(),
    required_headers: { ...link.headers },
  });
};

/**
 * Review m3 (d), (e): the content type is the client's declaration, bound into the signature (the
 * store refuses a PUT with another type or size) and compared again on attach; no content sniffing
 * exists (hand-off, as Supply's). No signed READ link is issued by this requirement: who may view
 * work-order evidence is undecided (OD-W5-10 keeps the homeowner's view a separate privacy decision).
 * Review m3 (a): an abandoned slot keeps its row (`REJECTED`, key and bucket kept), so a later
 * cleanup can find an object uploaded to it; nothing is deleted (OD-W5-11).
 *
 * The first step: a private slot and a link. Only while the technician is on site and the work is
 * not complete (FIX-SVC-003 D-10). OD-SVC-002-01 (how many files) is open, so no total is applied;
 * the one structural guard is one unconfirmed upload per work order: a new request abandons the
 * earlier unconfirmed one (`rejectEvidenceUpload`, the FIX-SVC-003 row for an abandoned upload).
 */
export async function requestCompletionEvidenceUpload(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: EvidenceUploadInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = 'RequestCompletionEvidenceUpload';
  return observed(runtime, name, undefined, async () => {
    // review m1: who the caller is comes first, so a non-participant learns nothing about the
    // input rules or the configuration of the environment
    const c = await asTechnicianOf(runtime, tx, input, name);
    const kind = input.evidenceKind;
    if (!isEvidenceKind(kind)) throw requestInvalid(['evidence_kind']);
    const contentType = input.contentType;
    const sizeBytes = input.sizeBytes;
    if (!isContentType(contentType)) throw requestInvalid(['content_type']);
    if (!isPositiveInteger(sizeBytes)) throw requestInvalid(['size_bytes']);
    const evidenceId = readId(input.operationId, 'operation_id');
    // review m3 (c): the stable configuration refusal before the retryable storage one
    const limits = runtime.evidenceLimits;
    if (limits === null) throw new AppError(SERVICE_EVIDENCE_LIMITS_NOT_SET);
    const store = storeOf(runtime);
    if (!limits.allowedContentTypes.includes(contentType) || sizeBytes > limits.maxSizeBytes) {
      throw new AppError(SERVICE_EVIDENCE_LIMIT_EXCEEDED);
    }
    const existing = await runtime.evidence.loadEvidence(tx, evidenceId);
    if (existing !== undefined) {
      // a domain-level retry of the same slot: sign a new link for it, nothing else changes
      if (
        existing.workOrderId !== c.workOrder.id ||
        existing.processingStatus !== 'PENDING_UPLOAD' ||
        existing.evidenceKind !== kind ||
        existing.contentType !== contentType ||
        existing.sizeBytes !== sizeBytes
      ) {
        throw new AppError(SERVICE_IDEMPOTENCY_MISMATCH);
      }
      return result('unchanged', c.workOrder, {
        evidence: toCompletionEvidenceDto(existing),
        upload: signed(store, existing),
      });
    }
    const metadata = prepareEvidence(c.workOrder, {
      actor: c.technician,
      id: evidenceId,
      evidenceKind: kind,
      bucket: store.bucket,
      objectKey: objectKey(evidencePrefix(c.workOrder.id, kind), evidenceId),
      contentType,
      sizeBytes,
    });
    const records: TransitionRecord[] = [];
    for (const open of await runtime.evidence.listEvidence(tx, c.workOrder.id)) {
      if (open.processingStatus !== 'PENDING_UPLOAD' || open.deletionStatus !== 'ACTIVE') continue;
      const abandoned = rejectEvidenceUpload(open);
      await runtime.evidence.saveEvidence(tx, abandoned.change);
      records.push(abandoned.transition);
    }
    const evidence = await runtime.evidence.createEvidence(tx, metadata);
    records.push(
      Object.freeze({
        aggregate: 'CompletionEvidence',
        operation: 'requestCompletionEvidenceUpload',
        aggregateId: evidence.id,
        versionRead: 0,
        from: 'NONE',
        to: evidence.processingStatus,
      }),
    );
    await handOver(runtime, tx, name, records, c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.evidence.request',
      before: c.workOrder,
      after: c.workOrder,
      extra: {
        evidence_id: evidence.id,
        evidence_kind: evidence.evidenceKind,
        abandoned: records.length - 1,
      },
    });
    return result('created', c.workOrder, {
      evidence: toCompletionEvidenceDto(evidence),
      upload: signed(store, evidence),
    });
  });
}

export interface EvidenceAttachInput {
  readonly actor: unknown;
  readonly operationId: unknown;
  readonly workOrderId: unknown;
  readonly evidenceId: unknown;
  /**
   * Review m4: the store is inspected while the request transaction is open, so the call is bounded
   * by the caller's cancellation (the route passes the request's deadline signal). Never cancelled
   * when absent (a job or a test).
   */
  readonly cancellation?: { readonly aborted: boolean };
}

/**
 * The second step, `AttachCompletionEvidence` proper: `verified_at` comes from a real check of the
 * stored object (Constitution section 23). A missing or different object refuses and changes
 * nothing; a store that cannot answer is its own `PROVIDER_*` failure and is never read as verified.
 */
export async function attachCompletionEvidence(
  runtime: ServiceRuntime,
  tx: Transaction,
  input: EvidenceAttachInput,
): Promise<CommandResult<WorkOrderCommandData>> {
  const name = 'AttachCompletionEvidence';
  return observed(runtime, name, undefined, async () => {
    const evidenceId = readId(input.evidenceId, 'evidence_id');
    const correlationId = readId(input.operationId, 'operation_id');
    const c = await asTechnicianOf(runtime, tx, input, name);
    const evidence = await runtime.evidence.loadEvidence(tx, evidenceId);
    if (evidence?.workOrderId !== c.workOrder.id) {
      throw new AppError(SERVICE_COMPLETION_EVIDENCE_NOT_FOUND);
    }
    if (evidence.processingStatus === 'UPLOADED') {
      return result('unchanged', c.workOrder, { evidence: toCompletionEvidenceDto(evidence) });
    }
    if (evidence.processingStatus !== 'PENDING_UPLOAD' || evidence.deletionStatus !== 'ACTIVE') {
      throw new AppError(SERVICE_EVIDENCE_NOT_PENDING);
    }
    // evidence counts toward completion: only while the work order may still take it (D-10)
    requireChildWriteState(c.workOrder, 'evidence');
    const store = storeOf(runtime);
    let verification;
    try {
      verification = await verifyUpload(
        store,
        {
          key: evidence.objectKey,
          contentType: evidence.contentType,
          sizeBytes: evidence.sizeBytes,
        },
        { correlationId, cancellation: input.cancellation ?? { aborted: false } },
      );
    } catch (cause) {
      // FIX-SVC-005 review m1: the store could not say (a PROVIDER_* failure or anything else): the
      // typed retryable 503 the route publishes, never read as verified and never a 500
      throw new AppError(SERVICE_STORAGE_UNAVAILABLE, { cause });
    }
    if (verification.outcome === 'missing') throw new AppError(SERVICE_EVIDENCE_NOT_UPLOADED);
    if (verification.outcome === 'mismatch') {
      throw new AppError(SERVICE_EVIDENCE_MISMATCH, {
        details: { fields: [...verification.fields] },
      });
    }
    const confirm = confirmEvidenceUpload(evidence, { verifiedAt: runtime.clock() });
    const attached = await runtime.evidence.saveEvidence(tx, confirm.change);
    await handOver(runtime, tx, name, [confirm.transition], c.actor);
    await auditWorkOrder(runtime, tx, {
      actor: c.actor,
      action: 'work-order.evidence.attach',
      before: c.workOrder,
      after: c.workOrder,
      extra: { evidence_id: attached.id, evidence_kind: attached.evidenceKind },
    });
    return result('changed', c.workOrder, { evidence: toCompletionEvidenceDto(attached) });
  });
}

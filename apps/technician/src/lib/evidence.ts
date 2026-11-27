import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type WorkOrderCommandResponse,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import type { UploadLink } from './uploader';

/**
 * "Photos of this job" (FIX-TECH-010): the evidence of a job as Service Execution holds it and the
 * two steps that attach a photo (request a slot and a short signed link; after the direct upload,
 * attach, which the server confirms by checking the stored object). This module reads the server's
 * answers through an allowlist and decides nothing: whether a photo may be added now is the server's
 * `can_add_evidence` (D-3, computed by the commands' own rule), what files Fixora takes is the
 * server's `evidence_limits`, and every refusal is read by its code (plan section 3). The upload link
 * is a credential: it is parsed here into an in-memory value and never stored, logged or reported.
 */
export const EVIDENCE_OPERATIONS = Object.freeze([
  'getCompletionEvidence',
  'requestCompletionEvidenceUpload',
  'attachCompletionEvidence',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = Pick<SessionController, 'withRenewal'>;

/**
 * The contract's evidence kinds, in the order the screen offers them (`evidence.test.ts` checks the
 * list EQUALS the published enum of `EvidenceUploadRequest`), each with its plain words.
 */
export const EVIDENCE_KINDS = Object.freeze([
  'BEFORE',
  'AFTER',
  'SCOPE_CHANGE',
  'COMPLETION',
] as const);
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export const KIND_WORDS: Readonly<Record<EvidenceKind, string>> = Object.freeze({
  BEFORE: 'Before work',
  AFTER: 'After work',
  SCOPE_CHANGE: 'Scope change',
  COMPLETION: 'Completion',
});
const isKind = (value: unknown): value is EvidenceKind =>
  typeof value === 'string' && (EVIDENCE_KINDS as readonly string[]).includes(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
/** A media type as the contract bounds it (3 to 255 characters, `type/subtype`, no parameters). */
const isMediaType = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(value) &&
  value.length >= 3 &&
  value.length <= 255;

/** The three server words of `processing_status`, read once here, for display. */
const STATUS_OF: Readonly<Partial<Record<string, EvidenceStatus>>> = Object.freeze({
  UPLOADED: 'attached',
  PENDING_UPLOAD: 'open',
  REJECTED: 'not_attached',
});
export type EvidenceStatus = 'attached' | 'open' | 'not_attached';

/** One evidence row as the screen shows it. Nothing else of the row is copied (never a key or a link). */
export interface EvidenceItem {
  readonly id: string;
  readonly kind: EvidenceKind;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly status: EvidenceStatus;
  /** When Fixora confirmed the stored object; null until then. */
  readonly attachedAt: string | null;
}

export interface EvidenceLimits {
  readonly allowedContentTypes: readonly string[];
  readonly maxSizeBytes: number;
}

export interface EvidenceView {
  readonly workOrderId: string;
  /** In the server's order. */
  readonly items: readonly EvidenceItem[];
  /** The server's answer: a photo may be added now. Only the exact boolean true opens the controls. */
  readonly canAdd: boolean;
  /** What Fixora takes, as the environment configures it; null while none is set (no upload then). */
  readonly limits: EvidenceLimits | null;
}

export type EvidenceAnswer =
  | { readonly kind: 'evidence'; readonly view: EvidenceView }
  /** Any 403 or 404: not this caller's (not theirs, ended, a refused record, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

function itemOf(value: unknown, workOrderId: string): EvidenceItem | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const kind = own(value, 'evidence_kind');
  const contentType = own(value, 'content_type');
  const sizeBytes = own(value, 'size_bytes');
  const status = own(value, 'processing_status');
  const attachedAt = own(value, 'uploaded_at');
  if (!isId(id) || !isKind(kind) || !isMediaType(contentType) || !isCount(sizeBytes)) {
    return undefined;
  }
  const shown = typeof status === 'string' ? STATUS_OF[status] : undefined;
  if (shown === undefined || !Object.hasOwn(STATUS_OF, status as string)) return undefined;
  if (!sameId(own(value, 'work_order_id'), workOrderId)) return undefined;
  if (attachedAt !== null && !isInstant(attachedAt)) return undefined;
  // an attached row always carries its time; any other row carries none it could be read by
  if (shown === 'attached' && attachedAt === null) return undefined;
  return Object.freeze({
    id,
    kind,
    contentType,
    sizeBytes,
    status: shown,
    attachedAt: shown === 'attached' ? attachedAt : null,
  });
}

function limitsOf(value: unknown): EvidenceLimits | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const types = own(value, 'allowed_content_types');
  const max = own(value, 'max_size_bytes');
  if (!Array.isArray(types) || !isCount(max)) return undefined;
  if (types.length === 0 || !(types as unknown[]).every(isMediaType)) return undefined;
  return Object.freeze({
    allowedContentTypes: Object.freeze([...new Set(types as string[])]),
    maxSizeBytes: max,
  });
}

/**
 * The read as an allowlist. A body naming another work order, or holding a row or limits this app
 * cannot read whole, is unreadable as a whole: a row is never dropped silently.
 */
export function parseEvidence(raw: unknown, workOrderId: string): EvidenceAnswer {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const id = own(raw, 'work_order_id');
  if (typeof id !== 'string' || !sameId(id, workOrderId)) return { kind: 'unreadable' };
  const rows = own(raw, 'evidence');
  if (!Array.isArray(rows)) return { kind: 'unreadable' };
  const items: EvidenceItem[] = [];
  for (const row of rows as unknown[]) {
    const item = itemOf(row, workOrderId);
    if (item === undefined) return { kind: 'unreadable' };
    items.push(item);
  }
  const limits = limitsOf(own(raw, 'evidence_limits'));
  if (limits === undefined) return { kind: 'unreadable' };
  return {
    kind: 'evidence',
    view: Object.freeze({
      workOrderId: id,
      items: Object.freeze(items),
      // read as untrusted: only the exact boolean true opens the controls
      canAdd: own(raw, 'can_add_evidence') === true,
      limits,
    }),
  };
}

/** One read of the evidence. Any 403 or 404 is the neutral refusal; every other failure stays a failure. */
export async function loadEvidence(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<EvidenceAnswer>> {
  const answer = await api.call('getCompletionEvidence', {
    params: { workOrderId },
    correlationId,
  });
  if (answer.ok) return { ...answer, data: parseEvidence(answer.data, workOrderId) };
  const state = classifyFailure(answer.failure);
  if (state === 'forbidden' || state === 'not_found') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return answer;
}

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

/** The photo as declared to Fixora: the device's own type and exact size, never changed here. */
export interface PhotoFacts {
  readonly kind: EvidenceKind;
  readonly contentType: string;
  readonly sizeBytes: number;
}

/** Step 1: a slot and a short signed link. A new key on every tap; the server abandons an older slot. */
export function requestSlot(
  api: Caller,
  session: Renewal,
  workOrderId: string,
  photo: PhotoFacts,
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  return runCommand<WorkOrderCommandResponse>((intent) =>
    session.withRenewal(
      () =>
        api.call('requestCompletionEvidenceUpload', {
          params: { workOrderId },
          body: {
            evidence_kind: photo.kind,
            content_type: photo.contentType,
            size_bytes: photo.sizeBytes,
          },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      sessionExpired,
    ),
  );
}

/** Step 2: attach, which the server confirms by checking the stored object (idempotent in the domain). */
export function attachPhoto(
  api: Caller,
  session: Renewal,
  workOrderId: string,
  evidenceId: string,
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  return runCommand<WorkOrderCommandResponse>((intent) =>
    session.withRenewal(
      () =>
        api.call('attachCompletionEvidence', {
          params: { workOrderId, evidenceId },
          body: {},
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
      sessionExpired,
    ),
  );
}

/** What a slot answer gives the screen: the slot's id and the link (in memory only), or nothing usable. */
export interface Slot {
  readonly evidenceId: string;
  readonly link: UploadLink;
}

/**
 * The slot of a 201 answer, read as untrusted: the slot must be this photo's (kind, type, size) and
 * pending, and the link a PUT with a time. Anything else is unreadable (the screen treats it as an
 * unknown outcome and sends nothing to storage).
 */
export function slotOf(data: unknown, workOrderId: string, photo: PhotoFacts): Slot | undefined {
  if (!isRecord(data)) return undefined;
  const evidence = own(data, 'evidence');
  const upload = own(data, 'upload');
  if (!isRecord(evidence) || !isRecord(upload)) return undefined;
  const item = itemOf(evidence, workOrderId);
  if (item?.status !== 'open') return undefined;
  if (
    item.kind !== photo.kind ||
    item.contentType !== photo.contentType ||
    item.sizeBytes !== photo.sizeBytes
  ) {
    return undefined;
  }
  const url = own(upload, 'upload_url');
  const expires = own(upload, 'expires_at');
  const headers = own(upload, 'required_headers');
  if (own(upload, 'method') !== 'PUT' || typeof url !== 'string' || url === '') return undefined;
  if (!isInstant(expires) || !isRecord(headers)) return undefined;
  return Object.freeze({
    evidenceId: item.id,
    link: Object.freeze({
      url,
      method: 'PUT' as const,
      headers: Object.freeze({ ...headers }),
      expiresAt: new Date(expires),
    }),
  });
}

/** Whether an attach answer is the server's confirmation of THIS photo (attached, with its time). */
export function isAttached(data: unknown, workOrderId: string, evidenceId: string): boolean {
  if (!isRecord(data)) return false;
  const item = itemOf(own(data, 'evidence'), workOrderId);
  return item !== undefined && sameId(item.id, evidenceId) && item.status === 'attached';
}

/** Why a step did not finish. Plan section 3. */
export type Problem =
  /** 400: Fixora did not accept the file's declaration (the fields named, when it named any). */
  | 'not_accepted'
  /** `SERVICE_EVIDENCE_LIMITS_NOT_SET`: no upload is configured. */
  | 'not_set_up'
  /** `SERVICE_EVIDENCE_LIMIT_EXCEEDED`: this file's type or size is outside what Fixora takes. */
  | 'file_refused'
  /** `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`: no photo may be added on the job now. */
  | 'not_now'
  /** 403 or 404 of the job: not this caller's (one answer, no reason claimed). */
  | 'forbidden'
  /** Refused before any route ran (`API_ACTOR_NOT_REGISTERED`). */
  | 'refused'
  /** `SERVICE_EVIDENCE_NOT_UPLOADED`: the stored object is missing. */
  | 'not_stored'
  /** The slot cannot be finished (mismatch, no longer pending, unknown, a reused key): a new slot. */
  | 'start_over'
  /** Fixora said it could not take the step now; it is not attached. */
  | 'not_taken'
  /** No answer could be had; the step may or may not have happened. */
  | 'unknown'
  /** The direct upload to storage did not complete. */
  | 'upload_failed'
  /** The device said it was offline at the tap: nothing was sent. */
  | 'offline'
  /** An answer this table does not know (with the support reference). */
  | 'failed';

/** A problem after which no "Try again" can help with this photo (the server's answer is final). */
export const FINAL: ReadonlySet<Problem> = new Set([
  'not_accepted',
  'not_set_up',
  'file_refused',
  'not_now',
  'forbidden',
  'refused',
]);

export interface Failed {
  readonly problem: Problem;
  /** The fields a 400 named, in the contract's names; empty when none this app knows. */
  readonly fields: readonly NamedField[];
  /** The support reference, only for `failed`. */
  readonly reference?: string;
  /** Refused on this device by the server's stated limits, before any request (review m2). */
  readonly local?: boolean;
}

export type NamedField = 'evidence_kind' | 'content_type' | 'size_bytes';
const NAMED: readonly string[] = ['evidence_kind', 'content_type', 'size_bytes'];

function namedFields(failure: ApiFailure): readonly NamedField[] {
  if (failure.kind !== 'api' || !Object.hasOwn(failure.details, 'fields')) return [];
  const listed = failure.details.fields;
  if (!Array.isArray(listed)) return [];
  return Object.freeze(
    [...new Set(listed as unknown[])].filter(
      (f): f is NamedField => typeof f === 'string' && NAMED.includes(f),
    ),
  );
}

const BY_CODE: Readonly<Record<string, Problem>> = Object.freeze({
  SERVICE_EVIDENCE_LIMITS_NOT_SET: 'not_set_up',
  SERVICE_EVIDENCE_LIMIT_EXCEEDED: 'file_refused',
  SERVICE_WRITE_NOT_ALLOWED_IN_STATE: 'not_now',
  SERVICE_EVIDENCE_NOT_UPLOADED: 'not_stored',
  SERVICE_EVIDENCE_MISMATCH: 'start_over',
  SERVICE_EVIDENCE_NOT_PENDING: 'start_over',
  SERVICE_COMPLETION_EVIDENCE_NOT_FOUND: 'start_over',
  SERVICE_IDEMPOTENCY_MISMATCH: 'start_over',
  SERVICE_STORAGE_UNAVAILABLE: 'not_taken',
  DATABASE_COMMIT_UNKNOWN: 'unknown',
});
/** Only these leave the outcome unknown (the step may have been taken). */
const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  'unexpected',
  'aborted',
]);
/** The server answered that it did not take the step. */
const NOT_TAKEN: ReadonlySet<string> = new Set([
  'unavailable',
  'rate_limited',
  'session_expired',
  'provider_unavailable',
]);

/** The failure of a step, by its code first, then by its state. */
export function problemOf(outcome: CommandOutcome<WorkOrderCommandResponse>): Failed | undefined {
  if (outcome.ok) return undefined;
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  const known = BY_CODE[code];
  if (known !== undefined) return { problem: known, fields: [] };
  if (UNKNOWN.has(state)) return { problem: 'unknown', fields: [] };
  if (state === 'forbidden' || state === 'not_found') return { problem: 'forbidden', fields: [] };
  if (state === 'validation') return { problem: 'not_accepted', fields: namedFields(failure) };
  if (state === 'key_reused' || state === 'conflict') return { problem: 'start_over', fields: [] };
  if (NOT_TAKEN.has(state)) return { problem: 'not_taken', fields: [] };
  if (state === 'not_registered') return { problem: 'refused', fields: [] };
  return { problem: 'failed', fields: [], reference: failure.correlationId };
}

/**
 * One photo being added, in memory only (Client Experience Standard section 16, with
 * `CAPTURED_LOCAL`). The file, its kind and the server's slot id stay here through every failure;
 * the link is NOT here (the screen holds it in a ref of the running attempt).
 */
export interface Attempt {
  /**
   * The work order the photo is for, from the read it was started on (review m4): a run refuses
   * when the job's current work order is another, and a read naming another drops the attempt.
   */
  readonly workOrderId: string;
  /** The photo as the device made it; null for a slot found on the server with no photo on this page. */
  readonly file: Blob | null;
  readonly kind: EvidenceKind;
  readonly contentType: string;
  readonly sizeBytes: number;
  /** The server's slot, once one was issued. */
  readonly evidenceId: string | null;
  /** The storage took the photo (2xx, or 412: an earlier send of this slot landed). */
  readonly stored: boolean;
  /** Failed sends on the link held now (a second failure drops it). */
  readonly linkFailures: number;
  readonly failed?: Failed;
}

/** The engineering bound of D-5: a link that failed twice is dropped (it may have expired unseen). */
export const LINK_FAILURES_BEFORE_NEW_SLOT = 2;

export type Step = 'request' | 'upload' | 'attach' | 'none';

/**
 * The one step "Try again" (or the first tap) runs (D-5). Attach when the photo reached storage;
 * send again on a held link that has not expired by the device clock and failed less than twice;
 * otherwise ask for a new slot. Nothing for a final answer, or with no photo on this page to send.
 */
export function nextStep(
  attempt: Attempt,
  link: { readonly expiresAt: Date } | undefined,
  now: number,
): Step {
  const problem = attempt.failed?.problem;
  if (problem !== undefined && FINAL.has(problem)) return 'none';
  if (problem !== 'start_over' && attempt.evidenceId !== null && attempt.stored) return 'attach';
  if (attempt.file === null) {
    // a slot found on the server: only attaching it can help; resending needs the photo
    return attempt.evidenceId !== null && problem !== 'not_stored' && problem !== 'start_over'
      ? 'attach'
      : 'none';
  }
  if (
    problem !== 'start_over' &&
    attempt.evidenceId !== null &&
    link !== undefined &&
    now < link.expiresAt.getTime() &&
    attempt.linkFailures < LINK_FAILURES_BEFORE_NEW_SLOT
  ) {
    return 'upload';
  }
  return 'request';
}

/** The attempt after a new slot: the old slot is forgotten here (the server abandons it). */
export const withSlot = (attempt: Attempt, evidenceId: string): Attempt =>
  Object.freeze({
    workOrderId: attempt.workOrderId,
    file: attempt.file,
    kind: attempt.kind,
    contentType: attempt.contentType,
    sizeBytes: attempt.sizeBytes,
    evidenceId,
    stored: false,
    linkFailures: 0,
  });

/** The attempt as a step begins: the earlier problem is dropped, everything about the photo is kept. */
export function cleared(attempt: Attempt): Attempt {
  return Object.freeze({
    workOrderId: attempt.workOrderId,
    file: attempt.file,
    kind: attempt.kind,
    contentType: attempt.contentType,
    sizeBytes: attempt.sizeBytes,
    evidenceId: attempt.evidenceId,
    stored: attempt.stored,
    linkFailures: attempt.linkFailures,
  });
}

/** The attempt after a failure: everything about the photo is kept; only the problem is added. */
export const withFailure = (
  attempt: Attempt,
  failed: Failed,
  patch: Partial<Attempt> = {},
): Attempt => Object.freeze({ ...attempt, ...patch, failed });

/** A size in the words of the screen (MB as OD-SVC-001-01 states it: 20 MB is 20,971,520 bytes). */
export function sizeWords(bytes: number): string {
  if (bytes >= 1_048_576) {
    return `${String(Math.round((bytes / 1_048_576) * 10) / 10)} MB`;
  }
  if (bytes >= 1024) return `${String(Math.round((bytes / 1024) * 10) / 10)} KB`;
  return `${String(bytes)} bytes`;
}

const TYPE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/heic': 'HEIC',
});
/** A media type in the words of the screen (a type this table does not name is shown as the server sent it). */
export const typeWords = (contentType: string): string =>
  TYPE_WORDS[contentType.toLowerCase()] ?? contentType;

/**
 * Review m2 (Client Experience Standard section 15: local validation before the upload request):
 * whether the photo is outside what the server STATED it takes, by the server's own list and size.
 * The server's answer stays final; this only spares a request the server would refuse.
 */
export function localRefusal(
  photo: { readonly contentType: string; readonly sizeBytes: number },
  limits: EvidenceLimits,
): 'type' | 'size' | undefined {
  if (!limits.allowedContentTypes.includes(photo.contentType)) return 'type';
  if (photo.sizeBytes > limits.maxSizeBytes) return 'size';
  return undefined;
}

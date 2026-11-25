import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  type WorkOrderCommandResponse,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { loadTechnicianContext } from './context';
import type { FindingBody, FindingIntent } from './finding-intents';

/**
 * "Findings" (FIX-TECH-007): the technician's own findings of a job and the one write that records
 * one. This module reads the server's answers through an allowlist and decides nothing: which work
 * order is the job's is the caller's own list in the server's order (D-2), whether a finding may be
 * recorded now and which findings may be corrected are the server's `can_record_finding` and
 * `correctable_finding_ids` (D-3, computed by the command's own rules), and every refusal is read by
 * its code (section 3 of the plan). No work-order state is named here: the client restates no rule.
 */
export const FINDINGS_OPERATIONS = Object.freeze([
  'listMyWorkOrders',
  'getTechnicianFindings',
  'recordTechnicianFinding',
  // the lead ruling on G-TECH-007-1: accepting the work order (which begins the technician's review)
  'acceptWorkOrder',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = Pick<SessionController, 'withRenewal'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The contract's bound of a finding's text (`TechnicianFindingRequest.description`, `maxLength`):
 * the text area's limit. The read uses the same value as its defensive bound (the response schema
 * states none; a finding is only ever written through that request).
 * The generated client types carry no length bounds and the contract document is not shipped to the
 * browser, so the value is held here once and `findings.test.ts` checks it EQUALS the published
 * contract (`contracts/generated/api/openapi.json`): it cannot drift (review m3).
 */
export const MAX_DESCRIPTION = 4000;

/** Control and format characters (bidirectional overrides, zero-width marks), except a line break or a tab. */
const UNSAFE_CHARS = /(?![\n\t])[\p{Cc}\p{Cf}]/gu;

/**
 * A finding's text as safe text: the person's own line breaks kept (it is shown as written), every
 * other control or format character removed; undefined if it is not a usable string.
 */
export function findingText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_DESCRIPTION * 2) return undefined;
  const text = value.replace(UNSAFE_CHARS, '');
  return text.trim() === '' || text.length > MAX_DESCRIPTION ? undefined : text;
}

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** One finding as the screen shows it. Nothing else of the row is copied. */
export interface FindingView {
  readonly id: string;
  readonly text: string;
  readonly observedAt: string;
  readonly recordedAt: string;
  /** The finding this one corrects, as the server links it; null for a first record. */
  readonly corrects: string | null;
}

export interface FindingsView {
  readonly workOrderId: string;
  /** In the server's order. */
  readonly findings: readonly FindingView[];
  /** The work-order version the command compares (its `expected_version`). */
  readonly version: number;
  /** The server's answer: a finding may be recorded now. Only the exact boolean true opens the form. */
  readonly canRecord: boolean;
  /** The findings the server says a correction may name (empty when none may be recorded). */
  readonly correctable: readonly string[];
  /** The server's answer: the work order may be accepted now (which begins the review). Exact true only. */
  readonly canAccept: boolean;
}

export type FindingsAnswer =
  | { readonly kind: 'findings'; readonly view: FindingsView }
  /** Any 403 or 404: not this caller's (not theirs, ended, a refused record, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

function findingOf(value: unknown, workOrderId: string): FindingView | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const text = findingText(own(value, 'description'));
  const observedAt = own(value, 'observed_at');
  const recordedAt = own(value, 'recorded_at');
  const corrects = own(value, 'supersedes_finding_id');
  const order = own(value, 'work_order_id');
  if (!isId(id) || text === undefined || !isInstant(observedAt) || !isInstant(recordedAt))
    return undefined;
  if (typeof order !== 'string' || order.toLowerCase() !== workOrderId.toLowerCase())
    return undefined;
  // invariant 1: only the technician's own record is ever shown as a finding
  if (own(value, 'source_type') !== 'TECHNICIAN_CONFIRMED') return undefined;
  if (corrects !== null && !isId(corrects)) return undefined;
  return Object.freeze({ id, text, observedAt, recordedAt, corrects });
}

/**
 * The read as an allowlist. A body that names another work order, or holds any finding this app
 * cannot read whole (a missing field, another source), is unreadable as a whole: a finding is never
 * dropped silently, and nothing that is not the technician's own record is shown as one.
 */
export function parseFindings(raw: unknown, workOrderId: string): FindingsAnswer {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const id = own(raw, 'work_order_id');
  if (typeof id !== 'string' || id.toLowerCase() !== workOrderId.toLowerCase())
    return { kind: 'unreadable' };
  const rows = own(raw, 'findings');
  if (!Array.isArray(rows)) return { kind: 'unreadable' };
  const findings: FindingView[] = [];
  for (const row of rows as unknown[]) {
    const finding = findingOf(row, workOrderId);
    if (finding === undefined) return { kind: 'unreadable' };
    findings.push(finding);
  }
  const version = own(raw, 'work_order_version');
  const usableVersion =
    typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;
  // read as untrusted: only the exact boolean true (and a usable version) opens the form
  const canRecord = usableVersion && own(raw, 'can_record_finding') === true;
  const listed = own(raw, 'correctable_finding_ids');
  const known = new Set(findings.map((f) => f.id));
  const correctable =
    canRecord && Array.isArray(listed)
      ? (listed as unknown[]).filter((v): v is string => isId(v) && known.has(v))
      : [];
  return {
    kind: 'findings',
    view: Object.freeze({
      workOrderId: id,
      findings: Object.freeze(findings),
      version: usableVersion ? version : 0,
      canRecord,
      correctable: Object.freeze(correctable),
      canAccept: usableVersion && own(raw, 'can_accept_work_order') === true,
    }),
  };
}

/** The findings that a later finding corrects, as the server links them (a display of its history). */
export function correctedIds(findings: readonly FindingView[]): ReadonlySet<string> {
  return new Set(findings.flatMap((f) => (f.corrects === null ? [] : [f.corrects])));
}

export type WorkOrderFound =
  | {
      readonly kind: 'found';
      readonly workOrderId: string;
      /** The signed-in person as the server names them: the owner of this device's sends (review M1). */
      readonly userId: string | undefined;
    }
  /** The person's own lists name no work order of this job (not theirs, none yet, a refused record, ended: one answer). */
  | { readonly kind: 'absent'; readonly userId: string | undefined };

/**
 * The job's work order (D-2): the technician context, then the caller's own work-order list in each
 * company they hold a record in, and the FIRST work order of the request in the server's order. A
 * refused list (403) is "none there"; any other failure is the answer (never a partial conclusion).
 * Calls: the context's reads plus one list per company.
 */
export async function findWorkOrder(
  api: Caller,
  requestId: string,
  correlationId: string,
): Promise<ApiResult<WorkOrderFound>> {
  const base = { ok: true as const, status: 200, replayed: false, correlationId };
  const context = await loadTechnicianContext(api, correlationId);
  if (!context.ok) return context;
  const { userId } = context.data;
  if (context.data.kind === 'none') return { ...base, data: { kind: 'absent', userId } };
  const companies = [...new Set(context.data.profiles.map((p) => p.technician.contractor_id))];
  for (const contractorId of companies) {
    const listed = await api.call('listMyWorkOrders', { params: { contractorId }, correlationId });
    if (!listed.ok) {
      if (classifyFailure(listed.failure) === 'forbidden') continue;
      return listed;
    }
    const first = listed.data.work_orders.find(
      (w) => w.service_request_id.toLowerCase() === requestId.toLowerCase() && isId(w.id),
    );
    if (first !== undefined) {
      return { ...base, data: { kind: 'found', workOrderId: first.id, userId } };
    }
  }
  return { ...base, data: { kind: 'absent', userId } };
}

/** One read of the findings. Any 403 or 404 is the neutral refusal; every other failure stays a failure. */
export async function loadFindings(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<FindingsAnswer>> {
  const answer = await api.call('getTechnicianFindings', {
    params: { workOrderId },
    correlationId,
  });
  if (answer.ok) return { ...answer, data: parseFindings(answer.data, workOrderId) };
  const state = classifyFailure(answer.failure);
  if (state === 'forbidden' || state === 'not_found') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return answer;
}

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

/** The send of one stored intent: the stored body goes out unchanged, with the stored key, on every retry. */
export function sendFinding(
  api: Caller,
  session: Renewal,
  intent: FindingIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const body = intent.body as FindingBody;
  return runCommand<WorkOrderCommandResponse>(
    (next) =>
      session.withRenewal(
        () =>
          api.call('recordTechnicianFinding', {
            params: { workOrderId: intent.workOrderId },
            body: {
              expected_version: body.expected_version,
              description: body.description,
              observed_at: body.observed_at,
              supersedes_finding_id: body.supersedes_finding_id,
            },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        sessionExpired,
      ),
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered (or could not be reached). Section 3 of the plan. */
export type FindingSettled =
  | { readonly kind: 'saved' }
  /** 403 or 404: not this caller's to write (one answer, no reason claimed). Nothing was saved. */
  | { readonly kind: 'forbidden' }
  /** `SERVICE_WRITE_NOT_ALLOWED_IN_STATE`: no finding may be recorded on the job now. Nothing was saved. */
  | { readonly kind: 'not_now' }
  /** The corrected finding is already corrected or no longer listed. Nothing was saved. */
  | { readonly kind: 'correction_stale' }
  /** A version or other conflict: the job changed. Nothing was saved. */
  | { readonly kind: 'changed' }
  /** A 400: the fields the server named, when it named any this app can put in words (review m3). */
  | { readonly kind: 'invalid'; readonly fields: readonly NamedField[] }
  /** The key was already used for another body (review m4): this request saved nothing. */
  | { readonly kind: 'key_reused' }
  /** Fixora answered that it could not take the request now (503, rate limited, signed out): NOT saved, the key is kept. */
  | { readonly kind: 'not_delivered' }
  /** No answer could be had: it may or may not have been saved, the key is kept. */
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'failed'; readonly state: string; readonly reference: string };

/** The request fields a person can act on, in plain words (review m3); any other name is not shown. */
export type NamedField = 'description' | 'observed_at' | 'supersedes_finding_id';
const NAMED: readonly string[] = ['description', 'observed_at', 'supersedes_finding_id'];

/** The fields a 400 named (`details.fields`, read as untrusted, own field only). */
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

/** Only these leave the outcome unknown (the request may have been taken). */
const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  // an outcome this app cannot read (malformed 2xx, ambiguous 5xx, abort) is UNKNOWN: the key stays
  'unexpected',
  'aborted',
]);
/** The server answered that it did not take the request (nothing was written). */
const NOT_TAKEN: ReadonlySet<string> = new Set(['unavailable', 'rate_limited', 'session_expired']);
/** The two reasons the corrected row is refused (`details.precondition`). */
const STALE_CORRECTION: ReadonlySet<string> = new Set([
  'SUPERSEDED_ROW_UNKNOWN',
  'ROW_ALREADY_SUPERSEDED',
]);

export function settleFinding(outcome: CommandOutcome<WorkOrderCommandResponse>): FindingSettled {
  if (outcome.ok) return { kind: 'saved' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  // a commit whose outcome the database could not report is UNKNOWN, whatever its status says
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) return { kind: 'unconfirmed' };
  if (code === 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE') return { kind: 'not_now' };
  if (code === 'SERVICE_PRECONDITION_NOT_MET' && failure.kind === 'api') {
    const reason = Object.hasOwn(failure.details, 'precondition')
      ? failure.details.precondition
      : undefined;
    if (typeof reason === 'string' && STALE_CORRECTION.has(reason)) {
      return { kind: 'correction_stale' };
    }
    return { kind: 'changed' };
  }
  if (state === 'forbidden' || state === 'not_found') return { kind: 'forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH')
    return { kind: 'key_reused' };
  if (state === 'conflict') return { kind: 'changed' };
  if (state === 'validation') return { kind: 'invalid', fields: namedFields(failure) };
  if (NOT_TAKEN.has(state)) return { kind: 'not_delivered' };
  return { kind: 'failed', state, reference: failure.correlationId };
}

/** Only a definitive answer resolves the intent; "no answer" and "not taken" keep the key for another try. */
export const resolvesFinding = (settled: FindingSettled): boolean =>
  settled.kind !== 'unconfirmed' && settled.kind !== 'not_delivered';

/** Every definitive refusal: nothing was saved and the text is kept for the person. */
export const isRefusal = (settled: FindingSettled): boolean =>
  settled.kind !== 'saved' && resolvesFinding(settled);

/**
 * The send of a stored accept intent (the lead ruling on G-TECH-007-1): `acceptWorkOrder` with the
 * stored `expected_version` and key on every retry. Accepting also begins the technician's review
 * (FIX-SVC-002 D-5: the review begins in the same transaction).
 */
export function sendAccept(
  api: Caller,
  session: Renewal,
  intent: FindingIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const body = intent.body;
  return runCommand<WorkOrderCommandResponse>(
    (next) =>
      session.withRenewal(
        () =>
          api.call('acceptWorkOrder', {
            params: { workOrderId: intent.workOrderId },
            body: { expected_version: body.expected_version },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
          }),
        sessionExpired,
      ),
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered an accept (or could not be reached). */
export type AcceptSettled =
  | { readonly kind: 'accept_started' }
  /** 403 or 404: not this caller's (one answer, no reason claimed). Not accepted. */
  | { readonly kind: 'accept_forbidden' }
  /** A state or version conflict: the job changed. Not accepted. */
  | { readonly kind: 'accept_changed' }
  | { readonly kind: 'accept_invalid' }
  /** The key was already used for another body (review m4): this request changed nothing. */
  | { readonly kind: 'accept_key_reused' }
  /** Fixora answered that it could not take the request now: NOT accepted, the key is kept. */
  | { readonly kind: 'accept_not_delivered' }
  /** No answer could be had: it may or may not have been accepted, the key is kept. */
  | { readonly kind: 'accept_unconfirmed' }
  | { readonly kind: 'accept_failed'; readonly state: string; readonly reference: string };

export function settleAccept(outcome: CommandOutcome<WorkOrderCommandResponse>): AcceptSettled {
  if (outcome.ok) return { kind: 'accept_started' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state))
    return { kind: 'accept_unconfirmed' };
  if (state === 'forbidden' || state === 'not_found') return { kind: 'accept_forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'accept_key_reused' };
  }
  if (state === 'conflict') return { kind: 'accept_changed' };
  if (state === 'validation') return { kind: 'accept_invalid' };
  if (NOT_TAKEN.has(state)) return { kind: 'accept_not_delivered' };
  return { kind: 'accept_failed', state, reference: failure.correlationId };
}

/** Only a definitive answer resolves the accept intent. */
export const resolvesAccept = (settled: AcceptSettled): boolean =>
  settled.kind !== 'accept_unconfirmed' && settled.kind !== 'accept_not_delivered';

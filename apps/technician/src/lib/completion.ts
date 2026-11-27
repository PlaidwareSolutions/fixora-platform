import {
  type ApiClient,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  type WorkOrderCommandResponse,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { EVIDENCE_KINDS, type EvidenceKind } from './evidence';

/**
 * "Complete the work" (FIX-TECH-012): what completion needs as Service Execution states it, and the
 * one write the screen offers (`completeWork`). This module reads the server's answers through an
 * allowlist and decides nothing: whether the work may be completed now is the server's
 * `can_complete_work`, what is still missing is the server's `completion_check` (D-3, computed by the
 * command's own steps), and every refusal is read by its code (plan section 3). The screen never
 * counts photos and never compares a count with a minimum. No price, payment or time is read.
 */
export const COMPLETION_OPERATIONS = Object.freeze([
  'getCompletionEvidence',
  'completeWork',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = Pick<SessionController, 'withRenewal'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && UUID.test(a) && a.toLowerCase() === b.toLowerCase();
const isKind = (value: unknown): value is EvidenceKind =>
  typeof value === 'string' && (EVIDENCE_KINDS as readonly string[]).includes(value);
const isCount = (value: unknown, least: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= least;

/** The server's statuses of `completion_check` (`completion.test.ts` holds them EQUAL to the contract). */
export const COMPLETION_STATUSES = Object.freeze([
  'READY',
  'NOT_NOW',
  'CONDITIONS_UNCONFIGURED',
  'CONDITIONS_NOT_MET',
  'UNAVAILABLE',
] as const);
export type CompletionStatus = (typeof COMPLETION_STATUSES)[number];
const isStatus = (value: unknown): value is CompletionStatus =>
  typeof value === 'string' && (COMPLETION_STATUSES as readonly string[]).includes(value);

/** One governed minimum, as the server states it (the screen never compares the two numbers). */
export interface Requirement {
  readonly kind: EvidenceKind;
  readonly minimum: number;
  readonly held: number;
  /** The server named this kind as still short (`missing_kinds`). */
  readonly missing: boolean;
}

export interface CompletionView {
  readonly workOrderId: string;
  /** The work-order version the command compares (its `expected_version`): the latest work order read. */
  readonly version: number;
  readonly status: CompletionStatus;
  /** The server's answer: only the exact boolean true with `READY` offers the completion. */
  readonly canComplete: boolean;
  /** In the server's order. */
  readonly requirements: readonly Requirement[];
  /** The kinds the server named short, in its order. */
  readonly missing: readonly EvidenceKind[];
}

export type CompletionAnswer =
  | { readonly kind: 'completion'; readonly view: CompletionView }
  /** Any 403 or 404: not this caller's (not theirs, ended, completed and closed, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

/**
 * The completion statement as an allowlist. A body naming another work order, or a statement this
 * app cannot read whole, is unreadable as a whole: a requirement is never dropped silently. The
 * version is the read's own `work_order_version` (the statement was computed for it).
 */
export function parseCompletion(raw: unknown, workOrderId: string): CompletionAnswer {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) {
    return { kind: 'unreadable' };
  }
  const check = own(raw, 'completion_check');
  if (!isRecord(check)) return { kind: 'unreadable' };
  const status = own(check, 'status');
  const missingRaw = own(check, 'missing_kinds');
  const requiredRaw = own(check, 'required_evidence');
  if (!isStatus(status) || !Array.isArray(missingRaw) || !Array.isArray(requiredRaw)) {
    return { kind: 'unreadable' };
  }
  const missing: EvidenceKind[] = [];
  for (const kind of missingRaw as unknown[]) {
    if (!isKind(kind) || missing.includes(kind)) return { kind: 'unreadable' };
    missing.push(kind);
  }
  const requirements: Requirement[] = [];
  for (const row of requiredRaw as unknown[]) {
    if (!isRecord(row)) return { kind: 'unreadable' };
    const kind = own(row, 'evidence_kind');
    const minimum = own(row, 'minimum');
    const held = own(row, 'verified_count');
    if (!isKind(kind) || !isCount(minimum, 1) || !isCount(held, 0)) return { kind: 'unreadable' };
    if (requirements.some((r) => r.kind === kind)) return { kind: 'unreadable' };
    requirements.push(Object.freeze({ kind, minimum, held, missing: missing.includes(kind) }));
  }
  const version = own(raw, 'work_order_version');
  const usableVersion = isCount(version, 1);
  return {
    kind: 'completion',
    view: Object.freeze({
      workOrderId: own(raw, 'work_order_id') as string,
      version: usableVersion ? version : 0,
      status,
      // read as untrusted: only the exact boolean true, with READY and a usable version, offers it
      canComplete: usableVersion && status === 'READY' && own(raw, 'can_complete_work') === true,
      requirements: Object.freeze(requirements),
      missing: Object.freeze(missing),
    }),
  };
}

/**
 * One read of the completion statement (`GetCompletionEvidence`). Any 403 or 404 is the neutral
 * refusal; every other failure stays a failure. One call.
 */
export async function loadCompletion(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<CompletionAnswer>> {
  const read = await api.call('getCompletionEvidence', {
    params: { workOrderId },
    correlationId,
  });
  if (read.ok) return { ...read, data: parseCompletion(read.data, workOrderId) };
  const state = classifyFailure(read.failure);
  if (state === 'forbidden' || state === 'not_found') {
    return { ok: true, status: 200, replayed: false, correlationId, data: { kind: 'refused' } };
  }
  return read;
}

const sessionExpired = (answer: ApiResult<unknown>): boolean =>
  !answer.ok && classifyFailure(answer.failure) === 'session_expired';

/** One confirmed completion: the work order it was confirmed on, the version it named, its key. */
export interface CompletionAttempt {
  readonly workOrderId: string;
  readonly expectedVersion: number;
  readonly intent: Intent;
}

/** The send of one attempt: the same key and the same body `{expected_version}` on every try. */
export function sendCompletion(
  api: Caller,
  session: Renewal,
  attempt: CompletionAttempt,
  signal?: AbortSignal,
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  return runCommand<WorkOrderCommandResponse>(
    (next) =>
      session.withRenewal(
        () =>
          api.call('completeWork', {
            params: { workOrderId: attempt.workOrderId },
            body: { expected_version: attempt.expectedVersion },
            idempotencyKey: next.idempotencyKey,
            correlationId: next.correlationId,
            ...(signal === undefined ? {} : { signal }),
          }),
        sessionExpired,
      ),
    { intent: attempt.intent },
  );
}

/** What the screen shows once the server has answered. Plan section 3. */
export type CompletionSettled =
  | { readonly kind: 'completed' }
  /** The command's own refusal: the evidence is short of the server's minimums, by kind. */
  | { readonly kind: 'not_met'; readonly missing: readonly EvidenceKind[] }
  /** No usable completion conditions (OD-W5-08): the fail-closed refusal. */
  | { readonly kind: 'unconfigured' }
  /** The job changed since the screen read it (version or state): nothing was completed. */
  | { readonly kind: 'changed' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'key_reused' }
  | { readonly kind: 'invalid' }
  /** Fixora answered that it could not take it now: NOT completed, the key is kept. */
  | { readonly kind: 'not_taken' }
  /** No answer could be had, or an answer that does not confirm it: it may or may not be completed. */
  | { readonly kind: 'unconfirmed' }
  /** Refused by the request pipeline before any route ran: nothing was completed. */
  | { readonly kind: 'refused' }
  /** An answer this table does not know: unknown, the key is kept. */
  | { readonly kind: 'failed'; readonly reference: string };

const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  'unexpected',
  'aborted',
]);
const NOT_TAKEN: ReadonlySet<string> = new Set([
  'unavailable',
  'rate_limited',
  'session_expired',
  'provider_unavailable',
]);

/**
 * A 200 confirms the completion only when it names this attempt's work order and the server's word
 * for its state is `COMPLETED` (the only place the screen reads a state word, and only to confirm).
 */
export function confirmsCompletion(data: unknown, workOrderId: string): boolean {
  if (!isRecord(data)) return false;
  const order = own(data, 'work_order');
  return (
    isRecord(order) && sameId(own(order, 'id'), workOrderId) && own(order, 'state') === 'COMPLETED'
  );
}

function missingOf(details: unknown): EvidenceKind[] {
  if (!isRecord(details)) return [];
  const listed = own(details, 'missing_kinds');
  return Array.isArray(listed)
    ? EVIDENCE_KINDS.filter((k) => (listed as unknown[]).includes(k))
    : [];
}

export function settleCompletion(
  outcome: CommandOutcome<WorkOrderCommandResponse>,
  workOrderId: string,
): CompletionSettled {
  if (outcome.ok) {
    return confirmsCompletion(outcome.data, workOrderId)
      ? { kind: 'completed' }
      : { kind: 'unconfirmed' };
  }
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) return { kind: 'unconfirmed' };
  if (code === 'SERVICE_COMPLETION_CONDITIONS_NOT_MET') {
    return {
      kind: 'not_met',
      missing: failure.kind === 'api' ? missingOf(failure.details) : [],
    };
  }
  if (code === 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED') return { kind: 'unconfigured' };
  if (state === 'forbidden' || state === 'not_found') return { kind: 'forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'key_reused' };
  }
  if (state === 'conflict') return { kind: 'changed' };
  if (state === 'validation') return { kind: 'invalid' };
  if (NOT_TAKEN.has(state)) return { kind: 'not_taken' };
  if (state === 'not_registered') return { kind: 'refused' };
  return { kind: 'failed', reference: failure.correlationId };
}

/** Only these keep the key: Try again re-sends the same key and body (a replay answers the stored outcome). */
export const retriesSameKey = (settled: CompletionSettled): boolean =>
  settled.kind === 'not_taken' || settled.kind === 'unconfirmed' || settled.kind === 'failed';

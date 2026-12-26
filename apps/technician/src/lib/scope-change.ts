import type {
  ApiClient,
  ApiFailure,
  ApiResult,
  CommandOutcome,
  Intent,
  RunCommandOptions,
  WorkOrderCommandResponse,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import { POLL_INTERVAL_MS } from './offers';
import { type MinimumPriceRefusal, readMinimumRefusal } from './price-entry';
import {
  type NamedField,
  type ScopeVersionView,
  type ScopeView,
  loadScopeBodies,
  namedFieldsOf,
  parseScope,
} from './scope';
import {
  type PathBody,
  type PathChoice,
  type RequestBody,
  type ScopeChangeIntent,
  isPathChoice,
} from './scope-change-intents';

/**
 * "Changes to the scope" (FIX-TECH-009): the changes of the job's scope as Service Execution holds
 * them, the homeowner's decision on each (the server's word, shown, never a gate: D-4), the path the
 * technician recorded after a rejection and whether a person confirmed it, and the two writes the
 * screen offers. Whether a change may be requested and whether a path may be recorded are the
 * server's `can_request_scope_change` and `can_record_rejection_path` (D-3, computed by the commands'
 * own steps); every refusal is read by its code (section 3 of the plan). FIX-TECH-021: a change
 * carries its price (`requestScopeChangeV2`, D-2), offered only on
 * `can_request_scope_change_with_price` (D-4); prices are read only through `lib/price-entry.ts`.
 */
export const SCOPE_CHANGE_OPERATIONS = Object.freeze([
  // FIX-TECH-021 D-2, D-8: the priced successor; the retired requestScopeChange is never called
  'requestScopeChangeV2',
  'recordRejectionPathChoice',
] as const);

/** D-6 (OD-W5-07 option A): the interval of reading again while a change waits, the inbox's. */
export const CHANGE_POLL_INTERVAL_MS = POLL_INTERVAL_MS;

type Caller = Pick<ApiClient, 'call'>;
type Renewal = SendSession;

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

/** The homeowner's decision on one change, as the server's word says it (D-4: display only). */
export type ChangeStatus = 'waiting' | 'approved' | 'rejected';

/** D-4: the server's three words, and nothing else, are read; any other word is unreadable. */
const STATUS_WORDS: Readonly<Record<string, ChangeStatus>> = Object.freeze({
  PENDING: 'waiting',
  APPROVED: 'approved',
  REJECTED: 'rejected',
});

/** One change as the screen shows it. Nothing else of the row is copied. */
export interface ChangeView {
  readonly id: string;
  readonly status: ChangeStatus;
  /** The version the change proposes, as the history holds it. */
  readonly proposed: ScopeVersionView;
  /** The number of the version it was based on. */
  readonly baseNumber: number;
  readonly requestedAt: string;
  readonly decidedAt: string | null;
}

/** The path recorded after the latest rejection, and whether a person confirmed it (OD-W5-06 A). */
export interface RecordedPathView {
  readonly changeId: string;
  readonly choice: PathChoice;
  readonly chosenAt: string;
  readonly confirmedAt: string | null;
}

export interface ScopeChangeView {
  /** The scope as the FIX-TECH-008 allowlist reads it (current, versions, version, in progress). */
  readonly scope: ScopeView;
  /**
   * The server's answer: a change WITH a price may be requested now
   * (`can_request_scope_change_with_price`, FIX-TECH-021 D-4). Only the exact boolean true opens the form.
   */
  readonly canRequest: boolean;
  /** The server's answer: the path after the rejection may be recorded now. */
  readonly canRecordPath: boolean;
  /** Every change, in the server's order (oldest first). */
  readonly changes: readonly ChangeView[];
  readonly recordedPath: RecordedPathView | null;
}

export type ScopeChangeAnswer =
  | { readonly kind: 'changes'; readonly view: ScopeChangeView }
  /** Any 403 or 404: not this caller's (not theirs, ended, a refused record, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

function changeOf(value: unknown, scope: ScopeView): ChangeView | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const word = own(value, 'status');
  const status =
    typeof word === 'string' && Object.hasOwn(STATUS_WORDS, word) ? STATUS_WORDS[word] : undefined;
  const requestedAt = own(value, 'requested_at');
  const decidedAt = own(value, 'decided_at');
  if (!isId(id) || status === undefined || !isInstant(requestedAt)) return undefined;
  if (decidedAt !== null && !isInstant(decidedAt)) return undefined;
  if (!sameId(own(value, 'work_order_id'), scope.workOrderId)) return undefined;
  const proposed = scope.history.find((v) => sameId(own(value, 'proposed_scope_version_id'), v.id));
  const base = scope.history.find((v) => sameId(own(value, 'base_scope_version_id'), v.id));
  if (proposed === undefined || base === undefined) return undefined;
  return Object.freeze({
    id,
    status,
    proposed,
    baseNumber: base.number,
    requestedAt,
    decidedAt,
  });
}

function recordedPathOf(
  value: unknown,
  workOrderId: string,
  changes: readonly ChangeView[],
): RecordedPathView | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const changeId = own(value, 'scope_change_id');
  const choice = own(value, 'choice');
  const chosenAt = own(value, 'chosen_at');
  const confirmedAt = own(value, 'confirmed_at');
  if (!isId(changeId) || !changes.some((c) => sameId(changeId, c.id))) return undefined;
  if (!isPathChoice(choice) || !isInstant(chosenAt)) return undefined;
  if (confirmedAt !== null && !isInstant(confirmedAt)) return undefined;
  if (!sameId(own(value, 'work_order_id'), workOrderId)) return undefined;
  return Object.freeze({ changeId, choice, chosenAt, confirmedAt });
}

/**
 * The two reads as one allowlist, on top of the FIX-TECH-008 one. A change naming a version the
 * history does not hold, a status word other than the server's three, or a recorded path naming a
 * change that is not listed makes the read unreadable as a whole: nothing is dropped silently.
 */
export function parseScopeChange(
  current: unknown,
  history: unknown,
  workOrderId: string,
): ScopeChangeAnswer {
  const base = parseScope(current, history, workOrderId);
  if (base.kind !== 'scope' || !isRecord(current) || !isRecord(history)) {
    return base.kind === 'refused' ? base : { kind: 'unreadable' };
  }
  const { view: scope } = base;
  const rows = own(history, 'changes');
  if (!Array.isArray(rows)) return { kind: 'unreadable' };
  const changes: ChangeView[] = [];
  for (const row of rows as unknown[]) {
    const parsed = changeOf(row, scope);
    if (parsed === undefined) return { kind: 'unreadable' };
    changes.push(parsed);
  }
  const recordedPath = recordedPathOf(own(current, 'rejection_path'), workOrderId, changes);
  if (recordedPath === undefined) return { kind: 'unreadable' };
  // read as untrusted: only the exact boolean true (and a usable version) offers a command
  const usable = scope.version >= 1;
  return {
    kind: 'changes',
    view: Object.freeze({
      scope,
      // FIX-TECH-021 D-4: the priced statement; `can_request_scope_change` (no price) is never a gate
      canRequest: usable && own(current, 'can_request_scope_change_with_price') === true,
      canRecordPath: usable && own(current, 'can_record_rejection_path') === true,
      changes: Object.freeze(changes),
      recordedPath,
    }),
  };
}

/** The changes of one work order: the two scope reads (exactly two calls), then the allowlist. */
export async function loadScopeChange(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<ScopeChangeAnswer>> {
  const read = await loadScopeBodies(api, workOrderId, correlationId);
  if (!read.ok) return read;
  if (read.data.kind === 'refused') return { ...read, data: { kind: 'refused' } };
  return {
    ...read,
    data: parseScopeChange(read.data.current, read.data.history, workOrderId),
  };
}

/**
 * D-6: the screen reads again on the interval only while the server reports a change waiting for
 * the homeowner and nothing of this person is being sent or is unresolved.
 */
export const pollsNow = (view: ScopeChangeView | undefined, busy: boolean): boolean =>
  (view?.scope.proposedId ?? null) !== null && !busy;

/**
 * Review m2: what the live region says when a read shows a decision the previous read did not (a
 * change that was waiting is now approved or rejected, by the server's word). Display only.
 */
export function decisionNews(
  previous: ScopeChangeView | undefined,
  next: ScopeChangeView,
): string | undefined {
  if (previous === undefined) return undefined;
  for (const change of next.changes) {
    const before = previous.changes.find((c) => c.id === change.id);
    if (before?.status !== 'waiting' || change.status === 'waiting') continue;
    return change.status === 'approved'
      ? `The homeowner approved the change to version ${String(change.proposed.number)}.`
      : `The homeowner rejected the change to version ${String(change.proposed.number)}.`;
  }
  return undefined;
}

/** Review m8: the poll as plain code, so its timing is testable without a DOM. */
export interface ChangePollOptions {
  readonly intervalMs: number;
  /** Whether the page is visible; a hidden page does not read again. */
  readonly isVisible: () => boolean;
  /** Re-asked at every tick: a change still waits and nothing of this person is being sent. */
  readonly shouldPoll: () => boolean;
  readonly load: () => Promise<ApiResult<ScopeChangeAnswer>>;
  readonly apply: (answer: ApiResult<ScopeChangeAnswer>) => void;
}

/**
 * D-6: one read every `intervalMs` while visible and while `shouldPoll` says so, one at a time; no
 * answer is applied after the returned stop. It never reads at start (the screen has just read).
 */
export function startChangePoll(options: ChangePollOptions): () => void {
  let live = true;
  let inFlight = false;
  const timer = setInterval(() => {
    if (!live || inFlight || !options.isVisible() || !options.shouldPoll()) return;
    inFlight = true;
    void options
      .load()
      .then((answer) => {
        if (live) options.apply(answer);
      })
      .finally(() => {
        inFlight = false;
      });
  }, options.intervalMs);
  return () => {
    live = false;
    clearInterval(timer);
  };
}

/**
 * The send of one stored intent: the stored body goes out unchanged, with the stored key, on every
 * retry. `requestScopeChangeV2` carries the words and the stored price, always (FIX-TECH-021 D-8);
 * the path its choice.
 */
export function sendScopeChangeIntent(
  api: Caller,
  session: Renewal,
  intent: ScopeChangeIntent,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<WorkOrderCommandResponse>> {
  const key: Intent = {
    idempotencyKey: intent.idempotencyKey,
    correlationId: intent.correlationId,
  };
  const params = { workOrderId: intent.workOrderId };
  return runBound<WorkOrderCommandResponse>(
    session,
    (next) => {
      if (intent.action === 'path') {
        const body = intent.body as PathBody;
        return api.call('recordRejectionPathChoice', {
          params,
          body: { expected_version: body.expected_version, choice: body.choice },
          idempotencyKey: next.idempotencyKey,
          correlationId: next.correlationId,
        });
      }
      const body = intent.body as RequestBody;
      return api.call('requestScopeChangeV2', {
        params,
        body: {
          expected_version: body.expected_version,
          work_description: body.work_description,
          price: body.price,
        },
        idempotencyKey: next.idempotencyKey,
        correlationId: next.correlationId,
      });
    },
    { ...options, intent: key },
  );
}

/** What the screen shows once the server has answered a change request. Section 3 of the plan. */
export type RequestSettled =
  | { readonly kind: 'requested' }
  /** 403 or 404: not this caller's (one answer, no reason claimed). Nothing was saved. */
  | { readonly kind: 'request_forbidden' }
  /** OD-W5-06: another change already waits for a decision; only one may. Nothing was saved. */
  | { readonly kind: 'request_pending' }
  /** The job changed since the screen read it: nothing was saved; the conflict view (D-9). */
  | { readonly kind: 'request_conflict' }
  | { readonly kind: 'request_invalid'; readonly fields: readonly NamedField[] }
  | { readonly kind: 'request_key_reused' }
  /** G-SVC-006-1: the total is below the lowest price for a job. Nothing was saved. */
  | ({ readonly kind: 'request_below_minimum' } & MinimumPriceRefusal)
  /** G-SVC-006-1: the lowest price in force cannot be used, so Fixora takes no price now. Nothing was saved. */
  | { readonly kind: 'request_minimum_unusable' }
  /** Fixora answered that it could not take the request now: NOT saved, the key is kept. */
  | { readonly kind: 'request_not_delivered' }
  /** No answer could be had: it may or may not have been saved, the key is kept. */
  | { readonly kind: 'request_unconfirmed' }
  /** Refused by the pipeline before any route ran (`API_ACTOR_NOT_REGISTERED`): nothing was saved. */
  | { readonly kind: 'request_refused' }
  /** An answer this table does not know: unknown, the key is KEPT, with the support reference. */
  | { readonly kind: 'request_failed'; readonly state: string; readonly reference: string };

/** What the screen shows once the server has answered the path after a rejection. */
export type PathSettled =
  | { readonly kind: 'path_recorded' }
  | { readonly kind: 'path_forbidden' }
  /** Any conflict (a version, a state, a path already recorded): this request recorded nothing. */
  | { readonly kind: 'path_changed' }
  | { readonly kind: 'path_invalid' }
  | { readonly kind: 'path_key_reused' }
  | { readonly kind: 'path_not_delivered' }
  | { readonly kind: 'path_unconfirmed' }
  | { readonly kind: 'path_refused' }
  | { readonly kind: 'path_failed'; readonly state: string; readonly reference: string };

/** The request fields a person can act on (FIX-TECH-021 D-10: the scope screen's list). */
export type { NamedField };

/** Only these leave the outcome unknown (the request may have been taken). */
const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  'unexpected',
  'aborted',
]);
/** The server answered that it did not take the request (FIX-TECH-008 review m1). */
const NOT_TAKEN: ReadonlySet<string> = new Set([
  'unavailable',
  'rate_limited',
  'session_expired',
  'provider_unavailable',
]);
const REFUSED_BEFORE_ROUTE: ReadonlySet<string> = new Set(['not_registered']);

const preconditionOf = (failure: ApiFailure): unknown =>
  failure.kind === 'api' && Object.hasOwn(failure.details, 'precondition')
    ? failure.details.precondition
    : undefined;

export function settleRequest(outcome: CommandOutcome<WorkOrderCommandResponse>): RequestSettled {
  if (outcome.ok) return { kind: 'requested' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) {
    return { kind: 'request_unconfirmed' };
  }
  if (code === 'SERVICE_SCOPE_CHANGE_PENDING') return { kind: 'request_pending' };
  // FIX-TECH-021 D-10: a price is always sent, so PRICE_REQUIRED can only mean the price was not taken
  if (code === 'SERVICE_PRECONDITION_NOT_MET' && preconditionOf(failure) === 'PRICE_REQUIRED') {
    return { kind: 'request_invalid', fields: ['price'] };
  }
  // G-SVC-006-1: refused by the minimum job price before anything was written
  if (code === 'SERVICE_PRICE_BELOW_MINIMUM' && failure.kind === 'api') {
    return { kind: 'request_below_minimum', ...readMinimumRefusal(failure.details) };
  }
  if (code === 'SERVICE_MINIMUM_PRICE_NOT_USABLE') return { kind: 'request_minimum_unusable' };
  if (state === 'forbidden' || state === 'not_found') return { kind: 'request_forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'request_key_reused' };
  }
  if (state === 'conflict') return { kind: 'request_conflict' };
  if (state === 'validation') return { kind: 'request_invalid', fields: namedFieldsOf(failure) };
  if (NOT_TAKEN.has(state)) return { kind: 'request_not_delivered' };
  if (REFUSED_BEFORE_ROUTE.has(state)) return { kind: 'request_refused' };
  return { kind: 'request_failed', state, reference: failure.correlationId };
}

export function settlePath(outcome: CommandOutcome<WorkOrderCommandResponse>): PathSettled {
  if (outcome.ok) return { kind: 'path_recorded' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) {
    return { kind: 'path_unconfirmed' };
  }
  if (state === 'forbidden' || state === 'not_found') return { kind: 'path_forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'path_key_reused' };
  }
  if (state === 'conflict') return { kind: 'path_changed' };
  if (state === 'validation') return { kind: 'path_invalid' };
  if (NOT_TAKEN.has(state)) return { kind: 'path_not_delivered' };
  if (REFUSED_BEFORE_ROUTE.has(state)) return { kind: 'path_refused' };
  return { kind: 'path_failed', state, reference: failure.correlationId };
}

export type ScopeChangeSettled = RequestSettled | PathSettled;

/**
 * Only a definitive answer resolves the intent; "no answer", "not taken" and an answer this table
 * does not know keep the key for another try.
 */
export const resolvesChange = (settled: ScopeChangeSettled): boolean =>
  settled.kind !== 'request_unconfirmed' &&
  settled.kind !== 'request_not_delivered' &&
  settled.kind !== 'request_failed' &&
  settled.kind !== 'path_unconfirmed' &&
  settled.kind !== 'path_not_delivered' &&
  settled.kind !== 'path_failed';

/** A definitive refusal of a request: nothing was saved and the words are kept for the person. */
export const isRequestRefusal = (settled: ScopeChangeSettled): boolean =>
  settled.kind.startsWith('request_') && resolvesChange(settled);

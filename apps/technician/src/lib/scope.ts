import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  type WorkOrderCommandResponse,
  classifyFailure,
} from '@fixora/api-client';

import { type SendSession, runBound } from './owner';
import {
  type MinimumPriceRefusal,
  type PriceView,
  readMinimumRefusal,
  readPrice,
} from './price-entry';
import type { ConfirmBody, ScopeIntent } from './scope-intents';
import { serverHeldText } from './text-bound';

/**
 * "Scope" (FIX-TECH-008): the job's current scope as Service Execution holds it, its version
 * history, and the two writes the screen offers (confirm the scope, start work). This module reads
 * the server's answers through an allowlist and decides nothing: whether the scope may be confirmed
 * and whether work may start are the server's `can_confirm_scope` and `can_start_work` (D-3, computed
 * by the commands' own steps), and every refusal is read by its code (section 3 of the plan). No
 * work-order state is named or read here. FIX-TECH-021: the confirmation carries the technician's
 * price (`confirmScopeV2`, D-2) and is offered only on `can_confirm_scope_with_price` (D-4); each
 * version's price is read only through `readPrice` (`lib/price-entry.ts`, D-9).
 */
export const SCOPE_OPERATIONS = Object.freeze([
  'getCurrentScopeAsTechnician',
  'getScopeHistoryAsTechnician',
  // FIX-TECH-021 D-2, D-8: the priced successor; the retired confirmScope is never called
  'confirmScopeV2',
  'startWork',
] as const);

type Caller = Pick<ApiClient, 'call'>;
type Renewal = SendSession;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The contract's bound of the scope words (`ScopeDescriptionRequest.work_description`, `maxLength`):
 * the text area's limit and the read's defensive bound. `scope.test.ts` holds it EQUAL to the
 * published contract (`contracts/generated/api/openapi.json`), so it cannot drift (FIX-TECH-007 m3).
 */
export const MAX_WORK_DESCRIPTION = 4000;

/** Scope words as the server holds them (review m2: by the server's own count), shown without control or format characters. */
export function scopeText(value: unknown): string | undefined {
  return serverHeldText(value, MAX_WORK_DESCRIPTION);
}

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** One immutable scope version as the screen shows it. Nothing else of the row is copied. */
export interface ScopeVersionView {
  readonly id: string;
  /** The server's version number. */
  readonly number: number;
  readonly text: string;
  readonly recordedAt: string;
  /** FIX-TECH-021 D-9: the version's price as Fixora holds it; null for a version recorded without one. */
  readonly price: PriceView | null;
}

export interface ScopeView {
  readonly workOrderId: string;
  /** The work-order version both commands compare (their `expected_version`). */
  readonly version: number;
  /**
   * The server's answer: the scope may be confirmed now WITH a price (`can_confirm_scope_with_price`,
   * FIX-TECH-021 D-4; an unpriced confirmation is never accepted). Only the exact boolean true opens
   * the form.
   */
  readonly canConfirm: boolean;
  /** The server's answer: work may be started now. Only the exact boolean true offers the start. */
  readonly canStart: boolean;
  /** The current authorised version, or null while none is (the server's `current`). */
  readonly current: ScopeVersionView | null;
  /** The version a pending change proposes, as the server links it; null when none is pending. */
  readonly proposedId: string | null;
  /**
   * Review m5: DISPLAY ONLY, never a condition of any control. The server's own word says the work
   * on this job is in progress (`work_order_state`, an existing field of the read, compared with
   * exactly one word). No action is derived from it: what may be done is `canConfirm` and `canStart`.
   */
  readonly workInProgress: boolean;
  /** Every version, in the server's order (oldest first). */
  readonly history: readonly ScopeVersionView[];
}

export type ScopeAnswer =
  | { readonly kind: 'scope'; readonly view: ScopeView }
  /** Any 403 or 404: not this caller's (not theirs, ended, a refused record, unknown: one answer). */
  | { readonly kind: 'refused' }
  /** The server answered 200 with a body this app cannot trust: nothing is shown. */
  | { readonly kind: 'unreadable' };

/** A version through the allowlist: id, number, words, instant and price only. */
function versionOf(value: unknown, workOrderId: string): ScopeVersionView | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const number = own(value, 'version_number');
  const text = scopeText(own(value, 'work_description'));
  const recordedAt = own(value, 'created_at');
  if (!isId(id) || text === undefined || !isInstant(recordedAt)) return undefined;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return undefined;
  if (!sameId(own(value, 'work_order_id'), workOrderId)) return undefined;
  // FIX-TECH-021 D-9: the price is required in the answer: null, or a price read whole
  if (!Object.hasOwn(value, 'price')) return undefined;
  const rawPrice = own(value, 'price');
  const price = rawPrice === null ? null : readPrice(rawPrice);
  if (price === undefined) return undefined;
  return Object.freeze({ id, number, text, recordedAt, price });
}

/**
 * The two reads as one allowlist. A body that names another work order, or holds any version this
 * app cannot read whole, is unreadable as a whole: a version is never dropped silently.
 */
export function parseScope(current: unknown, history: unknown, workOrderId: string): ScopeAnswer {
  if (!isRecord(current) || !isRecord(history)) return { kind: 'unreadable' };
  if (!sameId(own(current, 'work_order_id'), workOrderId)) return { kind: 'unreadable' };
  if (!sameId(own(history, 'work_order_id'), workOrderId)) return { kind: 'unreadable' };
  const rawCurrent = own(current, 'current');
  let currentView: ScopeVersionView | null = null;
  if (rawCurrent !== null) {
    const parsed = versionOf(rawCurrent, workOrderId);
    if (parsed === undefined) return { kind: 'unreadable' };
    currentView = parsed;
  }
  const rawPending = own(current, 'pending_change');
  let proposedId: string | null = null;
  if (rawPending !== null) {
    if (!isRecord(rawPending)) return { kind: 'unreadable' };
    const proposed = own(rawPending, 'proposed_scope_version_id');
    if (!isId(proposed) || !sameId(own(rawPending, 'work_order_id'), workOrderId))
      return { kind: 'unreadable' };
    proposedId = proposed;
  }
  const rows = own(history, 'versions');
  if (!Array.isArray(rows)) return { kind: 'unreadable' };
  const versions: ScopeVersionView[] = [];
  for (const row of rows as unknown[]) {
    const parsed = versionOf(row, workOrderId);
    if (parsed === undefined) return { kind: 'unreadable' };
    versions.push(parsed);
  }
  const version = own(current, 'work_order_version');
  const usableVersion =
    typeof version === 'number' && Number.isSafeInteger(version) && version >= 1;
  return {
    kind: 'scope',
    view: Object.freeze({
      workOrderId: own(current, 'work_order_id') as string,
      version: usableVersion ? version : 0,
      // read as untrusted: only the exact boolean true (and a usable version) offers a command
      // FIX-TECH-021 D-4: the priced statement; `can_confirm_scope` (no price) is never a gate
      canConfirm: usableVersion && own(current, 'can_confirm_scope_with_price') === true,
      canStart: usableVersion && own(current, 'can_start_work') === true,
      current: currentView,
      proposedId,
      workInProgress: own(current, 'work_order_state') === 'IN_PROGRESS',
      history: Object.freeze(versions),
    }),
  };
}

const ok = <T>(correlationId: string, data: T): ApiResult<T> => ({
  ok: true,
  status: 200,
  replayed: false,
  correlationId,
  data,
});

/**
 * The scope of one work order: the current scope, then its history. Any 403 or 404 of either is the
 * neutral refusal; every other failure stays a failure. Not polled: the scope changes only by this
 * person's own sends (or a homeowner decision, read again by hand). Calls: two.
 */
export async function loadScope(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<ScopeAnswer>> {
  const read = await loadScopeBodies(api, workOrderId, correlationId);
  if (!read.ok) return read;
  if (read.data.kind === 'refused') return { ...read, data: { kind: 'refused' } };
  return { ...read, data: parseScope(read.data.current, read.data.history, workOrderId) };
}

/** The two scope reads as the server answered them, before any allowlist (FIX-TECH-009 D-2). */
export type ScopeBodies =
  | { readonly kind: 'bodies'; readonly current: unknown; readonly history: unknown }
  | { readonly kind: 'refused' };

/**
 * The two reads both scope screens make, in order: the current scope, then its history. Any 403 or
 * 404 of either is the neutral refusal; every other failure stays a failure. Exactly two calls.
 */
export async function loadScopeBodies(
  api: Caller,
  workOrderId: string,
  correlationId: string,
): Promise<ApiResult<ScopeBodies>> {
  const params = { workOrderId };
  const current = await api.call('getCurrentScopeAsTechnician', { params, correlationId });
  if (!current.ok) {
    const state = classifyFailure(current.failure);
    return state === 'forbidden' || state === 'not_found'
      ? ok(correlationId, { kind: 'refused' })
      : current;
  }
  const history = await api.call('getScopeHistoryAsTechnician', { params, correlationId });
  if (!history.ok) {
    const state = classifyFailure(history.failure);
    return state === 'forbidden' || state === 'not_found'
      ? ok(correlationId, { kind: 'refused' })
      : history;
  }
  return { ...current, data: { kind: 'bodies', current: current.data, history: history.data } };
}

/**
 * The send of one stored intent: the stored body goes out unchanged, with the stored key, on every
 * retry. `confirmScopeV2` carries the words and the stored price, always (FIX-TECH-021 D-8);
 * `startWork` the version.
 */
export function sendScopeIntent(
  api: Caller,
  session: Renewal,
  intent: ScopeIntent,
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
      if (intent.action === 'start') {
        return api.call('startWork', {
          params,
          body: { expected_version: intent.body.expected_version },
          idempotencyKey: next.idempotencyKey,
          correlationId: next.correlationId,
        });
      }
      const body = intent.body as ConfirmBody;
      return api.call('confirmScopeV2', {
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

/** What the screen shows once the server has answered a confirmation. Section 3 of the plan. */
export type ConfirmSettled =
  | { readonly kind: 'confirmed' }
  /** 403 or 404: not this caller's (one answer, no reason claimed). Nothing was saved. */
  | { readonly kind: 'confirm_forbidden' }
  /**
   * The job changed since the screen read it (a version or state conflict, a stale base): nothing was
   * saved; the screen reads again and shows what Fixora holds now beside the unsent words (D-9).
   */
  | { readonly kind: 'confirm_conflict' }
  /** A 400: the fields the server named, when it named one this app can put in words. */
  | { readonly kind: 'confirm_invalid'; readonly fields: readonly NamedField[] }
  /** The key was already used for another body: this request saved nothing. */
  | { readonly kind: 'confirm_key_reused' }
  /** G-SVC-006-1: the total is below the lowest price for a job. Nothing was saved. */
  | ({ readonly kind: 'confirm_below_minimum' } & MinimumPriceRefusal)
  /** G-SVC-006-1: the lowest price in force cannot be used, so Fixora takes no price now. Nothing was saved. */
  | { readonly kind: 'confirm_minimum_unusable' }
  /** Fixora answered that it could not take the request now (503, rate limited, signed out): NOT saved, the key is kept. */
  | { readonly kind: 'confirm_not_delivered' }
  /** No answer could be had: it may or may not have been confirmed, the key is kept. */
  | { readonly kind: 'confirm_unconfirmed' }
  /**
   * Review m1: the request pipeline refused it before any route ran (`API_ACTOR_NOT_REGISTERED`
   * is thrown after authentication and before the operation claim and the handler): nothing was
   * saved, the key is resolved. No reason is claimed.
   */
  | { readonly kind: 'confirm_refused' }
  /**
   * Review m1: an answer this table does not know (for example `IDENTITY_ACCOUNT_RESTRICTED`, which
   * no scope route lists). Not proved to be before any write, so it is treated as unknown: the key
   * is KEPT and the screen says it may or may not have been confirmed, with the support reference.
   */
  | { readonly kind: 'confirm_failed'; readonly state: string; readonly reference: string };

/** What the screen shows once the server has answered a start of work. */
export type StartSettled =
  | { readonly kind: 'started' }
  | { readonly kind: 'start_forbidden' }
  /** A state or version conflict: this request changed nothing. */
  | { readonly kind: 'start_changed' }
  | { readonly kind: 'start_invalid' }
  | { readonly kind: 'start_key_reused' }
  | { readonly kind: 'start_not_delivered' }
  | { readonly kind: 'start_unconfirmed' }
  /** Review m1: refused by the pipeline before any route ran; nothing changed, the key is resolved. */
  | { readonly kind: 'start_refused' }
  /** Review m1: an answer this table does not know: unknown, the key is kept. */
  | { readonly kind: 'start_failed'; readonly state: string; readonly reference: string };

/**
 * The request fields a person can act on, in plain words; any other name is not shown.
 * FIX-TECH-021 D-10: `price.total` is the total, a `price.lines...` path a line, any other `price`
 * path the price as a whole.
 */
export type NamedField = 'work_description' | 'price' | 'price_total' | 'price_line';

/** The server's field paths in the order the screen names them (shared with the scope-change screen). */
export function namedFieldsOf(failure: ApiFailure): readonly NamedField[] {
  if (failure.kind !== 'api' || !Object.hasOwn(failure.details, 'fields')) return [];
  const listed = failure.details.fields;
  if (!Array.isArray(listed)) return [];
  const named = new Set<NamedField>();
  for (const field of listed as unknown[]) {
    if (typeof field !== 'string') continue;
    if (field === 'work_description') named.add('work_description');
    else if (field === 'price.total') named.add('price_total');
    else if (field.startsWith('price.lines')) named.add('price_line');
    else if (field === 'price' || field.startsWith('price.')) named.add('price');
  }
  return (['work_description', 'price', 'price_total', 'price_line'] as const).filter((f) =>
    named.has(f),
  );
}

/** Only these leave the outcome unknown (the request may have been taken). */
const UNKNOWN: ReadonlySet<string> = new Set([
  'timeout',
  'offline',
  'in_progress',
  'unexpected',
  'aborted',
]);
/**
 * The server answered that it did not take the request (nothing was written). Review m1:
 * `provider_unavailable` (`AUTH_PROVIDER_UNAVAILABLE`, 503) is thrown by the authentication step,
 * before the actor, the operation claim and the handler (`apps/api/src/http/pipeline.ts`).
 */
const NOT_TAKEN: ReadonlySet<string> = new Set([
  'unavailable',
  'rate_limited',
  'session_expired',
  'provider_unavailable',
]);
/** Review m1: refused by the pipeline before any route ran (`API_ACTOR_NOT_REGISTERED`). */
const REFUSED_BEFORE_ROUTE: ReadonlySet<string> = new Set(['not_registered']);

const preconditionOf = (failure: ApiFailure): unknown =>
  failure.kind === 'api' && Object.hasOwn(failure.details, 'precondition')
    ? failure.details.precondition
    : undefined;

export function settleConfirm(outcome: CommandOutcome<WorkOrderCommandResponse>): ConfirmSettled {
  if (outcome.ok) return { kind: 'confirmed' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  // a commit whose outcome the database could not report is UNKNOWN, whatever its status says
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) {
    return { kind: 'confirm_unconfirmed' };
  }
  // FIX-TECH-021 D-10: a price is always sent, so PRICE_REQUIRED can only mean the price was not taken
  if (code === 'SERVICE_PRECONDITION_NOT_MET' && preconditionOf(failure) === 'PRICE_REQUIRED') {
    return { kind: 'confirm_invalid', fields: ['price'] };
  }
  // G-SVC-006-1: refused by the minimum job price before anything was written
  if (code === 'SERVICE_PRICE_BELOW_MINIMUM' && failure.kind === 'api') {
    return { kind: 'confirm_below_minimum', ...readMinimumRefusal(failure.details) };
  }
  if (code === 'SERVICE_MINIMUM_PRICE_NOT_USABLE') return { kind: 'confirm_minimum_unusable' };
  if (state === 'forbidden' || state === 'not_found') return { kind: 'confirm_forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'confirm_key_reused' };
  }
  if (state === 'conflict') return { kind: 'confirm_conflict' };
  if (state === 'validation') return { kind: 'confirm_invalid', fields: namedFieldsOf(failure) };
  if (NOT_TAKEN.has(state)) return { kind: 'confirm_not_delivered' };
  if (REFUSED_BEFORE_ROUTE.has(state)) return { kind: 'confirm_refused' };
  return { kind: 'confirm_failed', state, reference: failure.correlationId };
}

export function settleStart(outcome: CommandOutcome<WorkOrderCommandResponse>): StartSettled {
  if (outcome.ok) return { kind: 'started' };
  const { failure, state } = outcome;
  const code = failure.kind === 'api' ? failure.code : '';
  if (code === 'DATABASE_COMMIT_UNKNOWN' || UNKNOWN.has(state)) {
    return { kind: 'start_unconfirmed' };
  }
  if (state === 'forbidden' || state === 'not_found') return { kind: 'start_forbidden' };
  if (state === 'key_reused' || code === 'SERVICE_IDEMPOTENCY_MISMATCH') {
    return { kind: 'start_key_reused' };
  }
  if (state === 'conflict') return { kind: 'start_changed' };
  if (state === 'validation') return { kind: 'start_invalid' };
  if (NOT_TAKEN.has(state)) return { kind: 'start_not_delivered' };
  if (REFUSED_BEFORE_ROUTE.has(state)) return { kind: 'start_refused' };
  return { kind: 'start_failed', state, reference: failure.correlationId };
}

export type ScopeSettled = ConfirmSettled | StartSettled;

/**
 * Only a definitive answer resolves the intent; "no answer", "not taken" and an answer this table
 * does not know (review m1) keep the key for another try.
 */
export const resolvesScope = (settled: ScopeSettled): boolean =>
  settled.kind !== 'confirm_unconfirmed' &&
  settled.kind !== 'confirm_not_delivered' &&
  settled.kind !== 'confirm_failed' &&
  settled.kind !== 'start_unconfirmed' &&
  settled.kind !== 'start_not_delivered' &&
  settled.kind !== 'start_failed';

/** A definitive refusal of a confirmation: nothing was saved and the words are kept for the person. */
export const isConfirmRefusal = (settled: ScopeSettled): boolean =>
  settled.kind.startsWith('confirm_') && resolvesScope(settled);

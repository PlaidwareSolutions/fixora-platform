import { serverHeldText } from '../text-bound';
import { type WorkOutcome, beforeStart, workOutcomeOf, workStarted } from './work-status';

/**
 * What the homeowner's service screens read of Service Execution (FIX-HO-011 D-1, D-5, D-6): field
 * allowlists over `HomeownerWorkOrderListResponse`, `CurrentScopeResponse` and `ScopeHistoryResponse`. Only
 * ids, the state word, version numbers, the scope words and their instants leave this module: no
 * money field (OD-W5-04), no change status word, no technician or assignment. A body naming another
 * request or work order, or any part this app cannot read whole, makes the whole read unreadable;
 * nothing is dropped silently.
 */

/**
 * The server's page bound of `listWorkOrdersForServiceRequest` (`LIST_LIMIT`, oldest first, cut at
 * 50): a full page may have cut the newest work order, so it is not read (fail closed).
 */
export const MAX_WORK_ORDERS = 50;

/**
 * The contract's bound of the scope words (`ScopeDescriptionRequest.work_description`, `maxLength`);
 * `read.test.ts` holds it EQUAL to the published contract.
 */
export const MAX_WORK_DESCRIPTION = 4000;

type Raw = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (from: Raw, key: string): unknown => (Object.hasOwn(from, key) ? from[key] : undefined);
const isId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const sameId = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));

/**
 * Whether work on the request was ever started, over every work order the server lists: one that began
 * settles it, and `never` needs the word of each of them (`startOf`).
 */
export type WorkStart = 'never' | 'begun' | 'not_known';

export type CurrentWorkOrder =
  /** The server lists no work order for the request. */
  | { readonly kind: 'none' }
  /** The answer could not be read whole (or a full page may have cut the newest). */
  | { readonly kind: 'unreadable' }
  | {
      readonly kind: 'work';
      readonly id: string;
      readonly outcome: WorkOutcome;
      /** The request's work orders before this one, oldest first: each was ended before it was replaced. */
      readonly earlierIds: readonly string[];
      readonly start: WorkStart;
    };

/**
 * D-1: the request's current work order is the NEWEST one the server lists (oldest first). A
 * superseded work order is cancelled in the transaction that creates its successor, so it is never
 * the newest once superseded.
 */
export function readCurrentWorkOrder(raw: unknown, requestId: string): CurrentWorkOrder {
  if (!isRecord(raw)) return { kind: 'unreadable' };
  const list = own(raw, 'work_orders');
  if (!Array.isArray(list) || list.length >= MAX_WORK_ORDERS) return { kind: 'unreadable' };
  let newest: { id: string; state: string } | undefined;
  const earlierIds: string[] = [];
  let start: WorkStart = 'never';
  for (const item of list as unknown[]) {
    if (!isRecord(item)) return { kind: 'unreadable' };
    const id = own(item, 'id');
    const state = own(item, 'state');
    if (!isId(id) || typeof state !== 'string') return { kind: 'unreadable' };
    if (!sameId(own(item, 'service_request_id'), requestId)) return { kind: 'unreadable' };
    if (newest !== undefined) earlierIds.push(newest.id);
    newest = { id, state };
    const its = startOf(item, workOutcomeOf(state));
    if (its === 'begun' || (its === 'not_known' && start === 'never')) start = its;
  }
  if (newest === undefined) return { kind: 'none' };
  return Object.freeze({
    kind: 'work',
    id: newest.id,
    outcome: workOutcomeOf(newest.state),
    earlierIds: Object.freeze(earlierIds),
    start,
  });
}

/**
 * Whether work on this work order was ever started. `work_start` says it, also of a cancelled one; a
 * "never" that does not fit the state is not believed. An older server sends none: then only the state says
 * it, and a cancelled one may have been started.
 */
function startOf(item: Record<string, unknown>, outcome: WorkOutcome): WorkStart {
  const cancelled = outcome === 'cancelled';
  if (item.work_start === 'STARTED' || (workStarted(outcome) && !cancelled)) return 'begun';
  const never = Object.hasOwn(item, 'work_start')
    ? item.work_start === 'NOT_STARTED' && (beforeStart(outcome) || cancelled)
    : beforeStart(outcome);
  return never ? 'never' : 'not_known';
}

/** Without a work order no work can have started; an answer that cannot be read whole tells nothing. */
export const workStartOf = (work: CurrentWorkOrder): WorkStart =>
  work.kind === 'work' ? work.start : work.kind === 'none' ? 'never' : 'not_known';

/** One immutable scope version as the screen shows it. Nothing else of the row is copied. */
export interface ScopeVersionView {
  readonly id: string;
  readonly number: number;
  readonly text: string;
  readonly recordedAt: string;
}

export interface ScopeView {
  /** The work status, from the scope read's own `work_order_state` (read in the scope's transaction). */
  readonly outcome: WorkOutcome;
  /** The current authorised version, or null while none is. */
  readonly current: ScopeVersionView | null;
  /** The version a pending change proposes, as the server links it; null when none is pending. */
  readonly proposedId: string | null;
  /** Every version, in the server's order (oldest first). */
  readonly versions: readonly ScopeVersionView[];
}

export type ScopeAnswer =
  { readonly kind: 'scope'; readonly view: ScopeView } | { readonly kind: 'unreadable' };

/** A version through the allowlist: id, number, words and instant only (never its price). */
function versionOf(value: unknown, workOrderId: string): ScopeVersionView | undefined {
  if (!isRecord(value)) return undefined;
  const id = own(value, 'id');
  const number = own(value, 'version_number');
  const text = serverHeldText(own(value, 'work_description'), MAX_WORK_DESCRIPTION);
  const recordedAt = own(value, 'created_at');
  if (!isId(id) || text === undefined || !isInstant(recordedAt)) return undefined;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return undefined;
  if (!sameId(own(value, 'work_order_id'), workOrderId)) return undefined;
  return Object.freeze({ id, number, text, recordedAt });
}

/** The two scope reads of one work order as one allowlist. */
export function parseServiceScope(
  current: unknown,
  history: unknown,
  workOrderId: string,
): ScopeAnswer {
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
  return {
    kind: 'scope',
    view: Object.freeze({
      outcome: workOutcomeOf(own(current, 'work_order_state')),
      current: currentView,
      proposedId,
      versions: Object.freeze(versions),
    }),
  };
}

/** The label of one version in the history (D-5): no change status word is read for it. */
export type VersionLabel = 'current' | 'proposed' | 'other';

export function versionLabel(version: ScopeVersionView, view: ScopeView): VersionLabel {
  if (view.current !== null && version.id === view.current.id) return 'current';
  if (view.proposedId !== null && version.id === view.proposedId) return 'proposed';
  return 'other';
}

/**
 * FIX-HO-012 D-3: the pending change as the decision page shows it. Only the ids and the version the
 * decision sends back (invariant 4), the instant and the two texts leave the allowlist: no price
 * field (OD-W5-04), no decision word.
 */
export interface PendingChangeView {
  readonly id: string;
  /** The change's version, sent back as `expected_version`. */
  readonly version: number;
  readonly requestedAt: string;
  /** The words of the scope approved now (the change's base version). */
  readonly baseText: string;
  /** The proposed version, sent back as `proposed_scope_version_id`. */
  readonly proposedId: string;
  readonly proposedText: string;
}

export interface ChangeView {
  /** The work status, from the approval read's own `work_order_state`. */
  readonly outcome: WorkOutcome;
  readonly pending: PendingChangeView | null;
  /** The server's statement (D-2): `ApproveScopeChange` would accept this reader's answer now. */
  readonly canApprove: boolean;
  /** The server's statement (D-2): `RejectScopeChange` would accept this reader's answer now. */
  readonly canReject: boolean;
}

export type ChangeAnswer =
  { readonly kind: 'change'; readonly view: ChangeView } | { readonly kind: 'unreadable' };

/** `CustomerApprovalStatusResponse` through the allowlist; any part it cannot read whole is unreadable. */
export function parseApprovalStatus(raw: unknown, workOrderId: string): ChangeAnswer {
  if (!isRecord(raw) || !sameId(own(raw, 'work_order_id'), workOrderId)) {
    return { kind: 'unreadable' };
  }
  const canApprove = own(raw, 'can_approve_scope_change');
  const canReject = own(raw, 'can_reject_scope_change');
  if (typeof canApprove !== 'boolean' || typeof canReject !== 'boolean') {
    return { kind: 'unreadable' };
  }
  const rawPending = own(raw, 'pending');
  let pending: PendingChangeView | null = null;
  if (rawPending !== null) {
    if (!isRecord(rawPending)) return { kind: 'unreadable' };
    const id = own(rawPending, 'scope_change_id');
    const version = own(rawPending, 'version');
    const requestedAt = own(rawPending, 'requested_at');
    const baseId = own(rawPending, 'base_scope_version_id');
    const proposedId = own(rawPending, 'proposed_scope_version_id');
    const baseText = serverHeldText(own(rawPending, 'base_work_description'), MAX_WORK_DESCRIPTION);
    const proposedText = serverHeldText(
      own(rawPending, 'proposed_work_description'),
      MAX_WORK_DESCRIPTION,
    );
    if (!isId(id) || !isId(baseId) || !isId(proposedId) || !isInstant(requestedAt)) {
      return { kind: 'unreadable' };
    }
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
      return { kind: 'unreadable' };
    }
    if (baseText === undefined || proposedText === undefined) return { kind: 'unreadable' };
    pending = Object.freeze({ id, version, requestedAt, baseText, proposedId, proposedText });
  } else if (canApprove || canReject) {
    // a decision on no change is not a statement this app can read
    return { kind: 'unreadable' };
  }
  return {
    kind: 'change',
    view: Object.freeze({
      outcome: workOutcomeOf(own(raw, 'work_order_state')),
      pending,
      canApprove,
      canReject,
    }),
  };
}

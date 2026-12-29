import type { OperationTypes } from '@fixora/api-client';

/**
 * The queue page's filters (FIX-OPSW-002 D-1, D-4): only the values the server accepts, read from and
 * written to the page's query string so a reload or a shared link reads the same. A value the server
 * does not accept is dropped here, never sent. There is no client-side filter or sort: the server
 * answers the page for these values.
 */

export type QueueCaseQuery = NonNullable<OperationTypes['listOpsQueueCases']['query']>;
export type CaseStateFilter = NonNullable<QueueCaseQuery['state']>;
export type AssigneeFilter = NonNullable<QueueCaseQuery['assignee']>;
export type OrderFilter = NonNullable<QueueCaseQuery['order']>;

/** The states a queue page can be narrowed to: every state but CLOSED (the page never lists it). */
export const STATE_FILTERS: readonly CaseStateFilter[] = Object.freeze([
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'RESOLVED',
  'ESCALATED',
]);
export const ASSIGNEE_FILTERS: readonly AssigneeFilter[] = Object.freeze(['me', 'unassigned']);
export const ORDER_FILTERS: readonly OrderFilter[] = Object.freeze(['oldest', 'newest']);

export interface QueueFilters {
  readonly state?: CaseStateFilter;
  readonly assignee?: AssigneeFilter;
  readonly order?: OrderFilter;
}

const pick = <V extends string>(allowed: readonly V[], value: string | null): V | undefined =>
  value !== null && (allowed as readonly string[]).includes(value) ? (value as V) : undefined;

/** The filters of a query string; anything else in it is ignored. */
export function filtersFrom(search: { get(name: string): string | null }): QueueFilters {
  const state = pick(STATE_FILTERS, search.get('state'));
  const assignee = pick(ASSIGNEE_FILTERS, search.get('assignee'));
  const order = pick(ORDER_FILTERS, search.get('order'));
  return {
    ...(state === undefined ? {} : { state }),
    ...(assignee === undefined ? {} : { assignee }),
    ...(order === undefined ? {} : { order }),
  };
}

/** The query string of the filters, in a fixed order, with no empty value; `''` when none. */
export function searchOf(filters: QueueFilters): string {
  const params = new URLSearchParams();
  if (filters.state !== undefined) params.set('state', filters.state);
  if (filters.assignee !== undefined) params.set('assignee', filters.assignee);
  if (filters.order !== undefined) params.set('order', filters.order);
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** The page size the screens ask for: the server's largest (G-OPSW-002-1: no cursor). */
export const QUEUE_PAGE_SIZE = 100;

const QUEUE_LABEL: Readonly<Record<string, string>> = Object.freeze({
  DISPATCH: 'Dispatch',
  CREDENTIAL: 'Credentials',
  SERVICE_RECOVERY: 'Service recovery',
  NOTIFICATION_FAILURE: 'Notification failures',
  SAFETY: 'Safety',
  COMPLAINT_CLAIM: 'Complaints and claims',
  // FIX-OPS-004 Part B (D-22): failed captures and payouts
  PAYMENT: 'Payments',
  // FIX-GROW-006: campaign runs a job paused on a failure
  CAMPAIGN: 'Campaigns',
});

/** A queue's name in this app's own words, if it has any for the key. */
export const ownQueueLabel = (key: string): string | undefined =>
  Object.hasOwn(QUEUE_LABEL, key) ? QUEUE_LABEL[key] : undefined;

/** A queue's name from a closed map; a key not listed (a later addition) is shown as sent. */
export const queueLabel = (key: string): string => ownQueueLabel(key) ?? key;

const STATE_LABEL: Readonly<Record<string, string>> = Object.freeze({
  OPEN: 'Open',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In progress',
  WAITING_EXTERNAL: 'Waiting on a third party',
  WAITING_CUSTOMER: 'Waiting on the customer',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
  ESCALATED: 'Escalated',
});

export const caseStateLabel = (state: string): string =>
  Object.hasOwn(STATE_LABEL, state) ? (STATE_LABEL[state] ?? state) : state;

export const ASSIGNEE_LABEL: Readonly<Record<AssigneeFilter, string>> = Object.freeze({
  me: 'Assigned to me',
  unassigned: 'Not assigned',
});

export const ORDER_LABEL: Readonly<Record<OrderFilter, string>> = Object.freeze({
  oldest: 'Oldest first',
  newest: 'Newest first',
});

/**
 * How long ago `iso` was, from `now`, in whole hours under two days and whole days after (D-3). Age
 * only: no band, colour or target (OD-W8-05 stays open).
 */
export function ageOf(iso: string, now: Date): string {
  const opened = new Date(iso).getTime();
  if (Number.isNaN(opened)) return 'Unknown';
  const hours = Math.max(0, Math.floor((now.getTime() - opened) / 3_600_000));
  if (hours < 48) return hours === 1 ? '1 hour' : `${String(hours)} hours`;
  return `${String(Math.floor(hours / 24))} days`;
}

/** Whether a case can be offered to "Take" (D-5): the server decides; RESOLVED is never offered. */
export const takeable = (state: string): boolean => state !== 'RESOLVED' && state !== 'CLOSED';

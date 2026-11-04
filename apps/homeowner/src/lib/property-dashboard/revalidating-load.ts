import type { ApiFailure, ClientState } from '@fixora/api-client';

/**
 * The state machine of a screen's server data (FIX-HO-003 D6): data lives only in component
 * state, is refetched on navigation, return and retry, is DROPPED on 403, 404, an ended session and
 * sign-out, and is KEPT (labelled "may be out of date") only through a retryable failure.
 */

export type DataState<T> =
  | { readonly phase: 'loading' }
  /** A just-created property whose access grant has not arrived within the bound (D7). */
  | { readonly phase: 'pending' }
  | { readonly phase: 'success'; readonly data: T; readonly stale: false }
  | {
      readonly phase: 'success';
      readonly data: T;
      readonly stale: true;
      readonly state: ClientState;
    }
  | { readonly phase: 'error'; readonly state: ClientState; readonly failure: ApiFailure };

const KEEP_THROUGH: ReadonlySet<ClientState> = new Set([
  'unavailable',
  'timeout',
  'offline',
  'unexpected',
]);

export type DataEvent<T> =
  | { readonly type: 'start' }
  | { readonly type: 'loaded'; readonly data: T }
  | { readonly type: 'failed'; readonly state: ClientState; readonly failure: ApiFailure }
  | { readonly type: 'pending' }
  | { readonly type: 'signed_out' };

export const INITIAL: DataState<never> = Object.freeze({ phase: 'loading' });

export function reduceData<T>(state: DataState<T>, event: DataEvent<T>): DataState<T> {
  switch (event.type) {
    case 'start':
      // a first load shows loading; a revalidation keeps what is shown until its own answer
      return state;
    case 'loaded':
      return { phase: 'success', data: event.data, stale: false };
    case 'pending':
      return { phase: 'pending' };
    case 'signed_out':
      return { phase: 'loading' };
    case 'failed':
      if (state.phase === 'success' && KEEP_THROUGH.has(event.state)) {
        return { phase: 'success', data: state.data, stale: true, state: event.state };
      }
      // 403, 404, session ended or anything not retryable: the previous data is released
      return { phase: 'error', state: event.state, failure: event.failure };
  }
}

/** Whether the given failure state is one that drops the data of the property at once. */
export function dropsData(state: ClientState): boolean {
  return !KEEP_THROUGH.has(state);
}

/** The data of a screen held WITH the key it belongs to, and how many loads succeeded under it. */
export interface Keyed<T> {
  readonly key: string;
  readonly value: DataState<T>;
  readonly loads: number;
}

export function initialKeyed<T>(key: string): Keyed<T> {
  return { key, value: INITIAL, loads: 0 };
}

/** An event for `key`: data held under another key is never the base of the new state. */
export function reduceKeyed<T>(
  current: Keyed<T>,
  action: { readonly key: string; readonly event: DataEvent<T> },
): Keyed<T> {
  const base = current.key === action.key ? current : initialKeyed<T>(action.key);
  return {
    key: action.key,
    value: reduceData(base.value, action.event),
    loads: base.loads + (action.event.type === 'loaded' ? 1 : 0),
  };
}

/** What a render under `key` may show: another key's data is loading, never one frame of the old data. */
export function viewKeyed<T>(keyed: Keyed<T>, key: string): { state: DataState<T>; loads: number } {
  return keyed.key === key
    ? { state: keyed.value, loads: keyed.loads }
    : { state: INITIAL, loads: 0 };
}

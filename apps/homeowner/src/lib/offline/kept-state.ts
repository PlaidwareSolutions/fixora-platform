import type { ClientState } from '@fixora/api-client';

import { type DataState, dropsData } from '../property-dashboard/revalidating-load';

/**
 * When a screen shows its kept read (FIX-HO-019 plan D-6, stale-while-revalidate), from the
 * screen's own load state only:
 *
 * - `checking`: the first load is in flight and nothing is held in memory yet;
 * - `offline`: the load failed in a way that may pass (offline, timeout, unavailable, unexpected)
 *   and nothing is held in memory;
 * - nothing otherwise: the server's answer is shown (fresh, or held in memory and already labelled
 *   "may be out of date"), or the failure drops the data (403, 404, an ended session).
 */
export type KeptMode = 'checking' | 'offline';

export function keptMode(state: DataState<unknown>): KeptMode | undefined {
  if (state.phase === 'loading') return 'checking';
  if (state.phase === 'error' && !dropsData(state.state)) return 'offline';
  return undefined;
}

/** A 403 or 404 on the home's read: its kept copy is forgotten on the device (D-4). */
export function forgetsKept(state: ClientState): boolean {
  return state === 'forbidden' || state === 'not_found';
}

/** Whether a load state is a fresh server answer, the only source a kept read is written from (D-5). */
export function freshAnswer<T>(
  state: DataState<T>,
): state is Extract<DataState<T>, { readonly phase: 'success'; readonly stale: false }> {
  return state.phase === 'success' && !state.stale;
}

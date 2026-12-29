import { allReads } from '../lib/property-dashboard/read-started';
import type { DataState } from '../lib/property-dashboard/revalidating-load';
import { StaleNotice } from './property/property-views';

/** One read of a page made of several; `stale` while a newer read of it failed and the old is kept. */
export interface Part {
  readonly stale: boolean;
  readonly retry: () => unknown;
}

export const isStale = (state: DataState<unknown>): boolean =>
  state.phase === 'success' && state.stale;

/** One notice for the whole page while any part of it is kept from before a failed read. */
export function StaleParts({ parts }: { readonly parts: readonly Part[] }) {
  const kept = parts.filter(({ stale }) => stale);
  if (kept.length === 0) return null;
  return <StaleNotice onRetry={() => allReads(kept.map(({ retry }) => retry()))} />;
}

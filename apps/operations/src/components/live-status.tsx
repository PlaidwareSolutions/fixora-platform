import type { LiveState } from '../lib/use-live-refresh';

/**
 * Whether the screen refreshes by itself (FIX-OPSW-014 D-8). Nothing is shown where live refresh is
 * not available: the screen then works exactly as before, by Refresh, focus and reconnection.
 */
export function LiveStatus({ state }: { readonly state: LiveState }) {
  if (state === 'off') return null;
  return (
    <p role="status" className="live" data-testid="live-status" data-live={state}>
      {state === 'on'
        ? 'Live: this screen is read again when something changes.'
        : 'Live refresh is not connected. Use Refresh to read again.'}
    </p>
  );
}

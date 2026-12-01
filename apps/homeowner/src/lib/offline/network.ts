import type { ClientReporter } from '../reporting';

/**
 * Network and offline transitions are telemetry (FIX-HO-019 plan D-13; Client Experience Standard
 * section 29): one funnel report per transition the browser announces, with the route only (no id,
 * no time, no person). Returns the cleanup of its listeners.
 */
export function startNetworkReports(
  reporter: ClientReporter,
  target: Pick<Window, 'addEventListener' | 'removeEventListener' | 'location'> = window,
): () => void {
  const report = (name: 'network_offline' | 'network_online') => (): void => {
    reporter.report({ kind: 'funnel', name, route: target.location.pathname });
  };
  const offline = report('network_offline');
  const online = report('network_online');
  target.addEventListener('offline', offline);
  target.addEventListener('online', online);
  return () => {
    target.removeEventListener('offline', offline);
    target.removeEventListener('online', online);
  };
}

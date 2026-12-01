import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from '../reporting';
import { startNetworkReports } from './network';

/** FIX-HO-019 plan D-13 (T-NW-*): network transitions are reported, with the route only. */
describe('network transition reports', () => {
  it('T-NW-1 one funnel report per transition, the route only; none after the cleanup', () => {
    const reports: ClientReport[] = [];
    const target = new EventTarget() as EventTarget & { location: { pathname: string } };
    target.location = { pathname: '/history' };
    const stop = startNetworkReports(
      createReporter((report) => reports.push(report)),
      target as unknown as Window,
    );
    target.dispatchEvent(new Event('offline'));
    target.dispatchEvent(new Event('online'));
    expect(reports).toEqual([
      { kind: 'funnel', name: 'network_offline', route: '/history' },
      { kind: 'funnel', name: 'network_online', route: '/history' },
    ]);
    stop();
    target.dispatchEvent(new Event('offline'));
    expect(reports).toHaveLength(2);
  });
});

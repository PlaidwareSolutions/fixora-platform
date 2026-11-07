import { describe, expect, it } from 'vitest';

import { POLL } from '../status/polling';
import { resultRefreshMs } from './refresh';

/** FIX-HO-007 M3: one revalidation per interval for a shown result; none before, none after a stop. */
describe('the result refresh rule', () => {
  it('asks again at the engineering ceiling while a result or a not-ready page is shown', () => {
    expect(resultRefreshMs({ phase: 'success', stopped: false })).toBe(POLL.ceilingMs);
    expect(resultRefreshMs({ phase: 'success' })).toBe(POLL.ceilingMs);
    expect(POLL.ceilingMs).toBe(60_000);
  });

  it('has no timer before data, after a failure, or once a stop is shown', () => {
    for (const phase of ['loading', 'pending', 'error']) {
      expect(resultRefreshMs({ phase }), phase).toBeUndefined();
    }
    expect(resultRefreshMs({ phase: 'success', stopped: true })).toBeUndefined();
  });
});

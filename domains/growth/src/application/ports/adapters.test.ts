import { describe, expect, test } from 'vitest';

import { createServiceRequestPropertyAdapter } from './adapters.js';

/** FIX-VS-011 plan F-3 and F-8: what Growth takes from Marketplace Fulfillment about a request. */
describe('the service request adapter', () => {
  test('passes the home and the requester on, and nothing else of the request', async () => {
    const asked: string[] = [];
    const adapter = createServiceRequestPropertyAdapter({
      requestFacts: (id) => {
        asked.push(id);
        const row = {
          id,
          propertyId: 'home',
          requesterUserId: 'person',
          diagnosticCaseId: 'case',
          postalCode: '00000',
        };
        return Promise.resolve(row);
      },
    });
    expect(await adapter.readRequestFacts('request')).toStrictEqual({
      propertyId: 'home',
      requesterUserId: 'person',
    });
    expect(asked).toEqual(['request']);
  });

  test('an unknown request is undefined; a failed read rejects', async () => {
    const unknown = createServiceRequestPropertyAdapter({
      requestFacts: () => Promise.resolve(undefined),
    });
    expect(await unknown.readRequestFacts('request')).toBeUndefined();
    const down = createServiceRequestPropertyAdapter({
      requestFacts: () => Promise.reject(new Error('down')),
    });
    await expect(down.readRequestFacts('request')).rejects.toThrow('down');
  });
});

import { describe, expect, test } from 'vitest';

import { stubApiDomains } from '../test-support/domains.js';
import { apiRoutes } from './index.js';

/**
 * FIX-CON-009 review m2: the route table's declaration of the job report, without a database. The
 * key and the organization resolver are what keep staff and other companies out (plan D-5, D-6); a
 * swap to another key (for example `technician.read`, which staff hold) must fail here.
 */
const ROUTES = apiRoutes(
  { service_name: 'fixora-api', service_version: 'job-report', environment: 'development' },
  { checks: [], checkTimeoutMs: 100, draining: () => false },
  stubApiDomains(),
);

describe('FIX-CON-009: getContractorJobReport in the route table', () => {
  test('one GET route under the contractor path, keyed contractor.job-report.read, organization-resolved', () => {
    const found = ROUTES.filter((route) => route.operationId === 'getContractorJobReport');
    expect(found).toHaveLength(1);
    const [route] = found;
    expect(route?.method).toBe('GET');
    expect(route?.path).toBe('/api/v1/contractors/:contractorId/job-report');
    expect(route?.access?.permission.key).toBe('contractor.job-report.read');
    expect(typeof route?.access?.organization).toBe('function');
    // a contractor route, not a staff one: no staff session rules are declared
    expect(route?.access?.requiredFactors).toBeUndefined();
  });

  test('no other route uses the key', () => {
    expect(
      ROUTES.filter((route) => route.access?.permission.key === 'contractor.job-report.read').map(
        (route) => route.operationId,
      ),
    ).toEqual(['getContractorJobReport']);
  });
});

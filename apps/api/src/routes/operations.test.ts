import { describe, expect, test } from 'vitest';

import { stubOperationsRoutes } from '../test-support/domains.js';
import { operationsRoutes } from './operations.js';

/**
 * FIX-OPS-002 plan section 3, D-6, D-7, D-10, D-14: which key each Operations route authorises, that
 * none is a power action, and which commands are idempotent and versioned. A route moved onto
 * another key fails here by name.
 */
const routes = operationsRoutes(stubOperationsRoutes());

const EXPECTED: Record<string, { key: string; versioned: boolean }> = {
  listOpsQueues: { key: 'ops-queue.read', versioned: false },
  listOpsQueueCases: { key: 'ops-queue.read', versioned: false },
  createOpsCase: { key: 'ops-case.create', versioned: false },
  getOpsCase: { key: 'ops-case.read', versioned: false },
  getOpsCaseSlaStatus: { key: 'ops-case.read', versioned: false },
  getOpsCaseManualActions: { key: 'ops-case.read', versioned: false },
  assignOpsCase: { key: 'ops-case.assign', versioned: true },
  escalateOpsCase: { key: 'ops-case.escalate', versioned: true },
  addOpsCaseNote: { key: 'ops-case.note.add', versioned: true },
  resolveOpsCase: { key: 'ops-case.resolve', versioned: true },
  closeOpsCase: { key: 'ops-case.close', versioned: true },
};

describe('FIX-OPS-002: the Operations route table', () => {
  test('the eleven routes, each on its own key, under /api/v1/manage/ops', () => {
    expect(routes.map((r) => r.operationId).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const route of routes) {
      const expected = EXPECTED[route.operationId];
      expect(route.access?.permission.key, route.operationId).toBe(expected?.key);
      expect(route.access?.permission.owner, route.operationId).toBe('operations');
      expect(route.path.startsWith('/api/v1/manage/ops/'), route.operationId).toBe(true);
    }
  });

  test('no route is a power action; every POST is idempotent, and every command on a case versioned', () => {
    for (const route of routes) {
      const expected = EXPECTED[route.operationId];
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(false);
      expect(route.idempotency, route.operationId).toBe(
        route.method === 'POST' ? 'required' : 'none',
      );
      expect(route.concurrency === 'expected-version', route.operationId).toBe(expected?.versioned);
    }
  });
});

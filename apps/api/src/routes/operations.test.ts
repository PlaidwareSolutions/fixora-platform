import { MANUAL_ACTION_KINDS } from '@fixora/domain-operations/application';
import { describe, expect, test } from 'vitest';

import { stubOperationsRoutes } from '../test-support/domains.js';
import { MANUAL_ACTION_OWNING_PERMISSIONS } from './index.js';
import { operationsRoutes } from './operations.js';

/**
 * FIX-OPS-002 plan section 3, D-6, D-7, D-10, D-14 and Part 2 D-25 to D-28: which key each Operations
 * route authorises, which is a power action, and which commands are idempotent and versioned. A
 * route moved onto another key fails here by name.
 */
const routes = operationsRoutes(stubOperationsRoutes(), MANUAL_ACTION_OWNING_PERMISSIONS, () => ({
  byIdentifier: () => Promise.resolve([]),
  byEmail: () => Promise.resolve(null),
}));

const EXPECTED: Record<string, { key: string; versioned: boolean; power?: boolean }> = {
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
  // Part 2: the case version for a proposal (D-20), the action version after it
  proposeOpsManualAction: { key: 'ops-manual-action.propose', versioned: true },
  authorizeOpsManualAction: { key: 'ops-manual-action.authorize', versioned: true },
  executeOpsManualAction: { key: 'ops-manual-action.execute', versioned: true, power: true },
  // FIX-OPS-004 Part A2 (D-17): the case subject's timeline
  getOpsCaseTimeline: { key: 'ops-case.read', versioned: false },
  // FIX-OPSW-003 D-1: a read sent as POST so the text stays out of URLs; not idempotent-keyed
  searchOperationalEntities: { key: 'ops-case.read', versioned: false },
};
/** POST routes that are reads: no stored answer (it would keep what it read for 30 days). */
const POST_READS = new Set(['searchOperationalEntities']);

describe('FIX-OPS-002: the Operations route table', () => {
  test('the sixteen routes, each on its own key, under /api/v1/manage/ops', () => {
    expect(routes.map((r) => r.operationId).sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const route of routes) {
      const expected = EXPECTED[route.operationId];
      expect(route.access?.permission.key, route.operationId).toBe(expected?.key);
      expect(route.access?.permission.owner, route.operationId).toBe('operations');
      expect(route.path.startsWith('/api/v1/manage/ops/'), route.operationId).toBe(true);
    }
  });

  test('only the manual-action execute is a power action; every POST is idempotent, and every command on a record versioned', () => {
    for (const route of routes) {
      const expected = EXPECTED[route.operationId];
      expect(route.access?.recentAuthentication ?? false, route.operationId).toBe(
        expected?.power === true,
      );
      expect(route.idempotency, route.operationId).toBe(
        route.method === 'POST' && !POST_READS.has(route.operationId) ? 'required' : 'none',
      );
      expect(route.concurrency === 'expected-version', route.operationId).toBe(expected?.versioned);
    }
  });

  test('D-26: every declared manual-action kind has its owning route permission, and nothing else has one', () => {
    expect(Object.keys(MANUAL_ACTION_OWNING_PERMISSIONS).sort()).toEqual(
      MANUAL_ACTION_KINDS.map((k) => k.kind).sort(),
    );
    expect(
      Object.fromEntries(
        Object.entries(MANUAL_ACTION_OWNING_PERMISSIONS).map(([kind, p]) => [kind, p.key]),
      ),
    ).toEqual({
      DISPATCH_TAKEOVER: 'dispatch.assign',
      REJECTION_PATH_CONFIRM: 'work-order.rejection-path.confirm',
      WORK_ORDER_STAFF_CLOSE: 'work-order.ended-assignment.close',
      // FIX-OPS-006 D-3, D-4: each new kind under its owning staff route's key
      DISPATCH_ASSIGN: 'dispatch.assign',
      CREDENTIAL_VERIFY: 'credential.verify',
      CREDENTIAL_REJECT: 'credential.reject',
    });
    // the execute route checks it before any transaction: it declares a resource step
    const execute = routes.find((r) => r.operationId === 'executeOpsManualAction');
    expect(typeof execute?.access?.resource).toBe('function');
  });
});

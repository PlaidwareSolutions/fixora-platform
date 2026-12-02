import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import type {
  ScopeChange,
  ScopeConfirmation,
  ScopeVersion,
} from '../../domain/aggregates/model.js';
import { assertScopeHistory } from '../../domain/state-machines/scope.js';
import { scopeHistoryOf } from './context.js';
import type { ServiceRuntime } from './runtime.js';

/**
 * The FIX-VS-005 test 2c flake (2026-12-02): two `ConfirmScope` calls raced on one work order and the
 * loser answered 500 instead of `VERSION_CONFLICT`. `scopeHistoryOf` reads three statements under
 * READ COMMITTED; the winner committed its version and its confirmation between the loser's reads,
 * so the loser's history held a confirmation naming a version it had not loaded and
 * `assertScopeHistory` threw a TypeError. This suite lands that commit after each read in turn and
 * requires a whole history every time.
 */
const workOrderId = randomUUID();
const at = new Date('2026-12-02T08:00:00.000Z');

function winnerRows(): {
  readonly version: ScopeVersion;
  readonly confirmation: ScopeConfirmation;
} {
  const version: ScopeVersion = {
    id: randomUUID(),
    workOrderId,
    versionNumber: 1,
    basedOnScopeVersionId: null,
    workDescription: 'Clear the line.',
    authoredByTechnicianId: randomUUID(),
    createdAt: at,
    price: null,
  };
  const confirmation: ScopeConfirmation = {
    id: randomUUID(),
    workOrderId,
    scopeVersionId: version.id,
    confirmedByTechnicianId: version.authoredByTechnicianId,
    confirmedAt: at,
    createdAt: at,
  };
  return { version, confirmation };
}

/** A runtime whose stored scope gains the winner's committed rows after the `commitAfter`-th read. */
function racedRuntime(commitAfter: number): ServiceRuntime {
  const stored = {
    versions: [] as ScopeVersion[],
    confirmations: [] as ScopeConfirmation[],
    changes: [] as ScopeChange[],
  };
  let reads = 0;
  const read = <T>(rows: () => readonly T[]): Promise<readonly T[]> => {
    const answer = [...rows()];
    reads += 1;
    if (reads === commitAfter) {
      // the winner's transaction commits its version and confirmation together
      const { version, confirmation } = winnerRows();
      stored.versions.push(version);
      stored.confirmations.push(confirmation);
    }
    return Promise.resolve(answer);
  };
  return {
    workOrders: {
      listScopeVersions: () => read(() => stored.versions),
      listScopeConfirmations: () => read(() => stored.confirmations),
    },
    scopeChanges: { listScopeChanges: () => read(() => stored.changes) },
  } as unknown as ServiceRuntime;
}

describe('scopeHistoryOf under a racing commit (FIX-VS-005 2c flake)', () => {
  test.each([1, 2, 3])(
    'a commit landing after read %i still yields a whole history',
    async (commitAfter) => {
      const history = await scopeHistoryOf(
        racedRuntime(commitAfter),
        {} as Transaction,
        workOrderId,
      );
      expect(() => {
        assertScopeHistory(history, workOrderId, 'test');
      }).not.toThrow();
    },
  );
});

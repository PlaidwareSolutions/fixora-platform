import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  INTEGRATION_STATES,
  WEBHOOK_DELIVERY_STATES,
  type IntegrationState,
  type WebhookDeliveryState,
} from '../value-objects/vocabulary.js';
import {
  abandonDelivery,
  acknowledgeDelivery,
  dispatchDelivery,
  failDelivery,
  refuseDeliveryBeforeSend,
  resendDelivery,
  scheduleDeliveryRetry,
} from './delivery-operations.js';
import {
  ANSWERS,
  FAILED_TEST,
  PASSED_TEST,
  RETRY,
  STAFF,
  deliverableFacts,
  delivery,
  integration,
} from './fixtures.test-support.js';
import {
  activateIntegration,
  configureIntegration,
  degradeIntegration,
  disableIntegration,
  failIntegrationTest,
  recoverIntegration,
  startIntegrationTest,
} from './integration-operations.js';
import {
  amendedSpecificationEdges,
  amendmentEdges,
  edgesOf,
  specificationDrawing,
} from './spec-states.test-support.js';
import {
  DELIVERY_MACHINE,
  DELIVERY_OPERATIONS,
  type DeliveryOperation,
  INTEGRATION_MACHINE,
  INTEGRATION_OPERATIONS,
  type IntegrationOperation,
  MACHINES,
  type MachineDefinition,
  isLegalMove,
} from './transitions.js';

/**
 * The mechanical guards of FIX-ECO-003 (plan section 6; AC-1). Derived from specification section 5
 * and its dated amendment, not from a list in this file:
 *  - each table's (from, to) pairs EQUAL section 5's unambiguous arrows plus the amendment's, and the
 *    amendment resolves the one ambiguous branch of the drawing (A-1) to one of its candidates;
 *  - every (state, operation) pair is driven through the REAL operation with context that satisfies
 *    every other rule, so a refusal can only be the table's: it moves exactly where the table has a
 *    row and refuses with `ECOSYSTEM_INVALID_STATE_TRANSITION` everywhere else;
 *  - every (from, to) state pair is asserted legal or refused.
 */

const INTEGRATION_RUN: Record<
  IntegrationOperation,
  (state: IntegrationState) => { change: { state: string }; transition: { to: string } }
> = {
  configureIntegration: (s) => configureIntegration(integration(s)),
  startIntegrationTest: (s) => startIntegrationTest(integration(s)),
  activateIntegration: (s) => activateIntegration(integration(s), PASSED_TEST),
  failIntegrationTest: (s) => failIntegrationTest(integration(s), FAILED_TEST),
  degradeIntegration: (s) => degradeIntegration(integration(s), STAFF),
  recoverIntegration: (s) => recoverIntegration(integration(s), STAFF),
  disableIntegration: (s) => disableIntegration(integration(s), STAFF),
};

const DELIVERY_RUN: Record<
  DeliveryOperation,
  (state: WebhookDeliveryState) => { change: { state: string }; transition: { to: string } }
> = {
  dispatchDelivery: (s) => dispatchDelivery(delivery(s), deliverableFacts()),
  acknowledgeDelivery: (s) => acknowledgeDelivery(delivery(s), ANSWERS.acknowledged),
  scheduleDeliveryRetry: (s) => scheduleDeliveryRetry(delivery(s), ANSWERS.timeout, 1, RETRY),
  failDelivery: (s) => failDelivery(delivery(s), ANSWERS.rejected, 1, RETRY),
  resendDelivery: (s) => resendDelivery(delivery(s), deliverableFacts()),
  abandonDelivery: (s) => abandonDelivery(delivery(s), 'DESTINATION_REFUSED'),
  refuseDeliveryBeforeSend: (s) => refuseDeliveryBeforeSend(delivery(s), 'SECRET_UNAVAILABLE'),
};

function invalidTransition(run: () => unknown): Record<string, unknown> {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('ECOSYSTEM_INVALID_STATE_TRANSITION');
    return (error as AppError).details as Record<string, unknown>;
  }
  throw new Error('expected ECOSYSTEM_INVALID_STATE_TRANSITION');
}

describe('section 5 as drawn, and the amendment of 2026-12-01 (A-1, A-2)', () => {
  test('the integration drawing: six sure arrows and one branch under no single state (A-1)', () => {
    const drawn = specificationDrawing('Integration');
    expect([...drawn.edges].sort()).toEqual(
      [
        'DRAFT>CONFIGURED',
        'CONFIGURED>TESTING',
        'TESTING>ACTIVE',
        'ACTIVE>DEGRADED',
        'DEGRADED>ACTIVE',
        'ACTIVE>DISABLED',
      ].sort(),
    );
    expect(drawn.ambiguous).toEqual([{ candidates: ['CONFIGURED', 'TESTING'], to: 'FAILED' }]);
  });

  test('the delivery drawing: four arrows; the branch starts at SENT', () => {
    const drawn = specificationDrawing('WebhookDelivery');
    expect([...drawn.edges].sort()).toEqual(
      ['PENDING>SENT', 'SENT>ACKNOWLEDGED', 'SENT>RETRYING', 'RETRYING>FAILED_FINAL'].sort(),
    );
    expect(drawn.ambiguous).toEqual([]);
  });

  test('the amendment adds exactly the arrows of decisions D-3 and D-4', () => {
    expect([...amendmentEdges('Integration')].sort()).toEqual(
      [
        'TESTING>FAILED',
        'FAILED>CONFIGURED',
        'FAILED>TESTING',
        'DEGRADED>DISABLED',
        'DISABLED>CONFIGURED',
      ].sort(),
    );
    expect([...amendmentEdges('WebhookDelivery')].sort()).toEqual(
      ['RETRYING>SENT', 'SENT>FAILED_FINAL', 'PENDING>FAILED_FINAL'].sort(),
    );
  });

  test('the amendment resolves the ambiguous branch to exactly one of its candidates', () => {
    const amended = amendmentEdges('Integration');
    for (const branch of specificationDrawing('Integration').ambiguous) {
      const chosen = branch.candidates.filter((c) => amended.includes(`${c}>${branch.to}`));
      expect(chosen).toEqual(['TESTING']);
    }
  });

  test('the parser: a branch after, under or before a state is sure; between two states it is ambiguous', () => {
    expect(edgesOf('AA -> BB\n      \\-> CC').edges).toContain('BB>CC');
    expect(edgesOf('AA -> BB\n     \\-> CC').edges).toContain('BB>CC');
    expect(edgesOf('AA -> BB -> DD\n        \\-> CC')).toEqual({
      edges: ['AA>BB', 'BB>DD', 'BB>CC'],
      ambiguous: [],
    });
    expect(edgesOf('AAA -> BBB -> DD\n          \\-> CC').ambiguous).toEqual([]);
    expect(edgesOf('AAAA -> BBBB -> DD\n      \\-> CC').ambiguous).toEqual([
      { candidates: ['AAAA', 'BBBB'], to: 'CC' },
    ]);
  });
});

describe.each([
  ['Integration', INTEGRATION_MACHINE],
  ['WebhookDelivery', DELIVERY_MACHINE],
] as const)('the %s machine is exactly section 5 as amended', (name, machine) => {
  const edges = amendedSpecificationEdges(name);

  test('the table moves along exactly the amended arrows, one row per (from, operation)', () => {
    const table = (machine as MachineDefinition<string, string>).transitions;
    const pairs = table.map((t) => `${t.from}>${t.to}`);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect([...pairs].sort()).toEqual([...edges].sort());
    const keys = table.map((t) => `${t.from}|${t.operation}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('the states are the specification states and the vocabulary', () => {
    const states = new Set(edges.flatMap((e) => e.split('>')));
    expect([...machine.states].sort()).toEqual([...states].sort());
  });

  test('nothing leaves a terminal state; nothing enters the initial state', () => {
    for (const terminal of machine.terminal as readonly string[]) {
      expect(edges.filter((e) => e.startsWith(`${terminal}>`))).toEqual([]);
    }
    expect(edges.filter((e) => e.endsWith(`>${machine.initial}`))).toEqual([]);
  });

  test('every state is reachable from the initial state', () => {
    const reached = new Set<string>([machine.initial]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const e of edges) {
        const [from, to] = e.split('>') as [string, string];
        if (reached.has(from) && !reached.has(to)) {
          reached.add(to);
          grew = true;
        }
      }
    }
    expect([...reached].sort()).toEqual([...machine.states].sort());
  });
});

describe('the delivery machine: ACKNOWLEDGED and FAILED_FINAL', () => {
  test('ACKNOWLEDGED is entered only from SENT, and both are terminal (OD-W10-14 A)', () => {
    const edges = amendedSpecificationEdges('WebhookDelivery');
    expect(edges.filter((e) => e.endsWith('>ACKNOWLEDGED'))).toEqual(['SENT>ACKNOWLEDGED']);
    expect([...DELIVERY_MACHINE.terminal].sort()).toEqual(['ACKNOWLEDGED', 'FAILED_FINAL']);
    expect(INTEGRATION_MACHINE.terminal).toEqual([]);
  });

  test('a disabled integration comes back only through CONFIGURED, never straight to ACTIVE', () => {
    const edges = amendedSpecificationEdges('Integration');
    expect(edges.filter((e) => e.startsWith('DISABLED>'))).toEqual(['DISABLED>CONFIGURED']);
    expect(edges.filter((e) => e.endsWith('>ACTIVE')).sort()).toEqual(
      ['DEGRADED>ACTIVE', 'TESTING>ACTIVE'].sort(),
    );
  });
});

describe('every (state, operation) pair through the real operation', () => {
  const integrationCases = INTEGRATION_STATES.flatMap((s) =>
    INTEGRATION_OPERATIONS.map((o) => [s, o] as const),
  );
  test.each(integrationCases)('Integration %s . %s', (state, operation) => {
    const row = INTEGRATION_MACHINE.transitions.find(
      (t) => t.from === state && t.operation === operation,
    );
    const run = () => INTEGRATION_RUN[operation](state);
    if (row === undefined) {
      expect(invalidTransition(run)).toEqual({ aggregate: 'Integration', from: state, operation });
    } else {
      const result = run();
      expect(result.change.state).toBe(row.to);
      expect(result.transition.to).toBe(row.to);
    }
  });

  const deliveryCases = WEBHOOK_DELIVERY_STATES.flatMap((s) =>
    DELIVERY_OPERATIONS.map((o) => [s, o] as const),
  );
  test.each(deliveryCases)('WebhookDelivery %s . %s', (state, operation) => {
    const row = DELIVERY_MACHINE.transitions.find(
      (t) => t.from === state && t.operation === operation,
    );
    const run = () => DELIVERY_RUN[operation](state);
    if (row === undefined) {
      expect(invalidTransition(run)).toEqual({
        aggregate: 'WebhookDelivery',
        from: state,
        operation,
      });
    } else {
      const result = run();
      expect(result.change.state).toBe(row.to);
      expect(result.transition.to).toBe(row.to);
    }
  });

  test('the case lists are complete (non-vacuity)', () => {
    expect(integrationCases).toHaveLength(7 * 7);
    expect(deliveryCases).toHaveLength(5 * 7);
  });
});

describe('every (from, to) state pair is legal exactly when a row moves it', () => {
  test.each(MACHINES.map((m) => [m.aggregate, m] as const))('%s', (_name, machine) => {
    const m = machine as MachineDefinition<string, string>;
    for (const from of m.states) {
      for (const to of m.states) {
        const listed = m.transitions.some((t) => t.from === from && t.to === to);
        expect(isLegalMove(m, from, to), `${from}>${to}`).toBe(listed);
      }
    }
  });
});

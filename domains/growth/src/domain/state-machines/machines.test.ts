import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import {
  CAMPAIGN_STATES,
  RECIPIENT_STATES,
  type CampaignState,
  type RecipientState,
} from '../value-objects/vocabulary.js';
import {
  approveCampaign,
  cancelCampaign,
  completeCampaign,
  pauseCampaign,
  resumeCampaign,
  startCampaignRun,
  validateCampaign,
} from './campaign-operations.js';
import {
  ATTRIBUTION,
  OUTCOMES,
  SEGMENTS,
  VERSION,
  approval,
  at,
  audienceRead,
  campaign,
  contents,
  evaluationFacts,
  observedEvent,
  recipient,
  run,
  sendFacts,
} from './fixtures.test-support.js';
import {
  markEligible,
  markIneligible,
  recordConversion,
  recordSendFailure,
  recordSent,
  requestSend,
  suppressRecipient,
} from './recipient-operations.js';
import {
  amendedSpecificationEdges,
  amendmentEdges,
  edgesOf,
  specificationDrawing,
} from './spec-states.test-support.js';
import {
  CAMPAIGN_MACHINE,
  CAMPAIGN_OPERATIONS,
  type CampaignOperation,
  MACHINES,
  type MachineDefinition,
  RECIPIENT_MACHINE,
  RECIPIENT_OPERATIONS,
  type RecipientOperation,
  isLegalMove,
} from './transitions.js';

/**
 * The mechanical guards of FIX-GROW-003 (plan section 6; AC-1). Derived from specification section 5
 * and its dated amendment, not from a list in this file:
 *  - each table's (from, to) pairs EQUAL section 5's unambiguous arrows plus the amendment's, and the
 *    amendment resolves the ambiguous recipient branch explicitly;
 *  - every (state, operation) pair is driven through the REAL operation with facts that satisfy
 *    every other rule, so a refusal can only be the table's: it moves exactly where the table has a
 *    row and refuses with `GROWTH_INVALID_STATE_TRANSITION` everywhere else;
 *  - every (from, to) state pair is asserted legal or refused.
 */

interface Moved {
  change: { state: string };
  transition: { to: string };
}

const CAMPAIGN_RUN: Record<CampaignOperation, (state: CampaignState) => Moved> = {
  validateCampaign: (s) => validateCampaign(campaign(s), contents(), SEGMENTS),
  approveCampaign: (s) => approveCampaign(campaign(s), approval()),
  cancelCampaign: (s) => cancelCampaign(campaign(s)),
  startCampaignRun: (s) => startCampaignRun(campaign(s), run('fresh'), VERSION),
  pauseCampaign: (s) => pauseCampaign(campaign(s), 'STAFF'),
  resumeCampaign: (s) => resumeCampaign(campaign(s), run('open')),
  completeCampaign: (s) => completeCampaign(campaign(s), run('open')),
};

const RECIPIENT_RUN: Record<RecipientOperation, (state: RecipientState) => Moved> = {
  markEligible: (s) => markEligible(recipient(s), evaluationFacts()),
  markIneligible: (s) =>
    markIneligible(
      recipient(s),
      evaluationFacts({ audience: audienceRead({ matchesAudience: false }) }),
    ),
  suppressRecipient: (s) =>
    suppressRecipient(
      recipient(s),
      { ...evaluationFacts(), ...sendFacts(), frequency: undefined },
      at,
    ),
  requestSend: (s) =>
    requestSend(recipient(s), { campaign: campaign('RUNNING'), run: run('open') }, sendFacts(), at),
  recordSent: (s) => recordSent(recipient(s), OUTCOMES.accepted),
  recordSendFailure: (s) => recordSendFailure(recipient(s), OUTCOMES.refused),
  recordConversion: (s) => recordConversion(recipient(s), observedEvent(), ATTRIBUTION),
};

function invalidTransition(run: () => unknown): Record<string, unknown> {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('GROWTH_INVALID_STATE_TRANSITION');
    return (error as AppError).details as Record<string, unknown>;
  }
  throw new Error('expected GROWTH_INVALID_STATE_TRANSITION');
}

describe('section 5 as drawn, and the amendment of 2026-12-01', () => {
  test('the campaign drawing: six sure arrows, CANCELLED branching under SCHEDULED', () => {
    const drawn = specificationDrawing('Campaign');
    expect([...drawn.edges].sort()).toEqual(
      [
        'DRAFT>VALIDATED',
        'VALIDATED>SCHEDULED',
        'SCHEDULED>RUNNING',
        'RUNNING>PAUSED',
        'PAUSED>COMPLETED',
        'SCHEDULED>CANCELLED',
      ].sort(),
    );
    expect(drawn.ambiguous).toEqual([]);
  });

  test('the recipient drawing: the chain is sure; the branch line is read two ways (column, syntax)', () => {
    const drawn = specificationDrawing('Recipient');
    expect([...drawn.edges].sort()).toEqual(
      [
        'CANDIDATE>ELIGIBLE',
        'ELIGIBLE>SEND_REQUESTED',
        'SEND_REQUESTED>SENT',
        'SENT>CONVERTED',
      ].sort(),
    );
    expect(drawn.ambiguous).toEqual(
      ['SUPPRESSED', 'INELIGIBLE', 'FAILED'].map((to) => ({
        candidates: ['CANDIDATE', 'CONVERTED'],
        to,
      })),
    );
  });

  test('the amendment adds exactly the arrows of decisions D-3 and D-5', () => {
    expect([...amendmentEdges('Campaign')].sort()).toEqual(
      ['PAUSED>RUNNING', 'RUNNING>COMPLETED'].sort(),
    );
    expect([...amendmentEdges('Recipient')].sort()).toEqual(
      [
        'CANDIDATE>SUPPRESSED',
        'CANDIDATE>INELIGIBLE',
        'ELIGIBLE>SUPPRESSED',
        'SEND_REQUESTED>FAILED',
      ].sort(),
    );
  });

  test('the amendment resolves each ambiguous target: SUPPRESSED, INELIGIBLE from CANDIDATE; FAILED from neither', () => {
    const amended = amendmentEdges('Recipient');
    const chosen = Object.fromEntries(
      specificationDrawing('Recipient').ambiguous.map((branch) => [
        branch.to,
        branch.candidates.filter((c) => amended.includes(`${c}>${branch.to}`)),
      ]),
    );
    expect(chosen).toEqual({ SUPPRESSED: ['CANDIDATE'], INELIGIBLE: ['CANDIDATE'], FAILED: [] });
    // nothing leaves CONVERTED: the syntactic reading is rejected for every target
    expect(
      amendedSpecificationEdges('Recipient').filter((e) => e.startsWith('CONVERTED>')),
    ).toEqual([]);
  });

  test('the parser: an indented arrow under its own tail is sure; under another state it is ambiguous', () => {
    expect(edgesOf('AA -> BB\n         -> CC').edges).toContain('BB>CC');
    expect(edgesOf('AA -> BB\n-> CC').edges).toContain('BB>CC');
    expect(edgesOf('AA -> BB\n   -> CC / DD').ambiguous).toEqual([
      { candidates: ['AA', 'BB'], to: 'CC' },
      { candidates: ['AA', 'BB'], to: 'DD' },
    ]);
    expect(edgesOf('AA -> BB -> DD\n        \\-> CC').edges).toContain('BB>CC');
  });
});

describe.each([
  ['Campaign', CAMPAIGN_MACHINE],
  ['Recipient', RECIPIENT_MACHINE],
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

  test('nothing leaves a terminal state; nothing enters the initial state; the terminal set is exact', () => {
    for (const terminal of machine.terminal as readonly string[]) {
      expect(edges.filter((e) => e.startsWith(`${terminal}>`))).toEqual([]);
    }
    expect(edges.filter((e) => e.endsWith(`>${machine.initial}`))).toEqual([]);
    const leaving = new Set(edges.map((e) => e.split('>')[0]));
    expect([...machine.terminal].sort()).toEqual(
      (machine.states as readonly string[]).filter((s) => !leaving.has(s)).sort(),
    );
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

  test('a definition holds no threshold, window or count (Constitution section 13 rule 5)', () => {
    const numbers: unknown[] = [];
    const visit = (node: unknown): void => {
      if (typeof node === 'number') numbers.push(node);
      else if (typeof node === 'object' && node !== null) Object.values(node).forEach(visit);
    };
    visit(machine);
    expect(numbers).toEqual([]);
  });
});

describe('every (state, operation) pair through the real operation', () => {
  const campaignCases = CAMPAIGN_STATES.flatMap((s) =>
    CAMPAIGN_OPERATIONS.map((o) => [s, o] as const),
  );
  test.each(campaignCases)('Campaign %s . %s', (state, operation) => {
    const row = CAMPAIGN_MACHINE.transitions.find(
      (t) => t.from === state && t.operation === operation,
    );
    const go = () => CAMPAIGN_RUN[operation](state);
    if (row === undefined) {
      expect(invalidTransition(go)).toEqual({ aggregate: 'Campaign', from: state, operation });
    } else {
      const result = go();
      expect(result.change.state).toBe(row.to);
      expect(result.transition.to).toBe(row.to);
    }
  });

  const recipientCases = RECIPIENT_STATES.flatMap((s) =>
    RECIPIENT_OPERATIONS.map((o) => [s, o] as const),
  );
  test.each(recipientCases)('CampaignRecipient %s . %s', (state, operation) => {
    const row = RECIPIENT_MACHINE.transitions.find(
      (t) => t.from === state && t.operation === operation,
    );
    const go = () => RECIPIENT_RUN[operation](state);
    if (row === undefined) {
      expect(invalidTransition(go)).toEqual({
        aggregate: 'CampaignRecipient',
        from: state,
        operation,
      });
    } else {
      const result = go();
      expect(result.change.state).toBe(row.to);
      expect(result.transition.to).toBe(row.to);
    }
  });

  test('the case lists are complete (non-vacuity)', () => {
    expect(campaignCases).toHaveLength(7 * 7);
    expect(recipientCases).toHaveLength(8 * 7);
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

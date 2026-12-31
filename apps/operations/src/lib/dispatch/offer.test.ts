import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type DispatchAction, dispatchOffer } from './offer';

/**
 * The offers (FIX-OPSW-006 D-4) and the contract test that holds them to Marketplace Fulfillment's
 * own sources: the transition table and the two command state checks the table does not show. The
 * sources are read as text (a client holds no domain code); a row added, removed or moved there
 * fails here until the offer is changed with it.
 */
const DOMAIN = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'domains',
  'marketplace-fulfillment',
  'src',
);
const read = (...path: string[]): string => readFileSync(join(DOMAIN, ...path), 'utf8');
const TABLE = read('domain', 'state-machines', 'transitions.ts');
const VOCABULARY = read('domain', 'value-objects', 'vocabulary.ts');
const MATCHING = read('application', 'commands', 'matching-commands.ts');
const CLOSING = read('application', 'commands', 'close-before-work-commands.ts');
const ASSIGNMENT = read('domain', 'state-machines', 'assignment-operations.ts');

const STATES: string[] = [
  ...(
    /SERVICE_REQUEST_STATES = Object\.freeze\(\[([\s\S]*?)\]/.exec(VOCABULARY)?.[1] ?? ''
  ).matchAll(/'([A-Z_]+)'/g),
].map((m) => m[1] ?? '');

/** The `from` states of every row of one request operation in the table (`row` and `fromEach`). */
function fromStates(operation: string): string[] {
  const single = [
    ...TABLE.matchAll(new RegExp(`row\\('([A-Z_]+)', '${operation}', '[A-Z_]+'\\)`, 'g')),
  ].map((m) => m[1] ?? '');
  const many = [
    ...TABLE.matchAll(new RegExp(`fromEach\\(\\[([^\\]]*)\\], '${operation}', '[A-Z_]+'\\)`, 'g')),
  ].flatMap((m) => [...(m[1] ?? '').matchAll(/'([A-Z_]+)'/g)].map((s) => s[1] ?? ''));
  return [...single, ...many];
}

describe('the dispatch offers follow Fulfillment’s sources (D-4)', () => {
  it('reads the eight request states', () => {
    expect(STATES).toEqual([
      'CREATED',
      'MATCHING',
      'OFFERING',
      'ASSIGNED',
      'SCHEDULED',
      'MANUAL_DISPATCH',
      'CANCELLED',
      'UNFULFILLED',
    ]);
  });

  it('the command checks the table does not show are still there', () => {
    // offerJob acts only on an OFFERING request
    expect(MATCHING).toContain(
      "if (request.state !== 'OFFERING') throw precondition('REQUEST_NOT_OFFERING');",
    );
    // the manual assignment acts only on a MANUAL_DISPATCH request (the OFFERING row is the accepted offer's)
    expect(ASSIGNMENT).toContain("if (request.state !== 'MANUAL_DISPATCH') {");
    expect(ASSIGNMENT).toContain("throw precondition('REQUEST_NOT_MANUAL_DISPATCH');");
    // a try to reach the customer is recorded only then too (G-FUL-002-1, Q7a)
    expect(CLOSING).toContain(
      "if (request.state !== 'MANUAL_DISPATCH') throw precondition('REQUEST_NOT_MANUAL_DISPATCH');",
    );
  });

  it('every state offers exactly the staff commands the sources allow from it', () => {
    const allowed = (state: string): DispatchAction[] =>
      [
        fromStates('startMatching').includes(state) ? 'start_matching' : undefined,
        fromStates('beginOffering').includes(state) ? 'generate_candidates' : undefined,
        state === 'OFFERING' ? 'offer' : undefined,
        fromStates('escalateToManualDispatch').includes(state) ? 'escalate' : undefined,
        fromStates('assignRequest').includes(state) && state === 'MANUAL_DISPATCH'
          ? 'assign'
          : undefined,
        fromStates('takeOverAssignment').includes(state) ? 'take_over' : undefined,
        state === 'MANUAL_DISPATCH' ? 'ask_customer' : undefined,
        state === 'MANUAL_DISPATCH' ? 'record_contact' : undefined,
        fromStates('closeRequestBeforeWork').includes(state) ? 'close_asked' : undefined,
      ].filter((action): action is DispatchAction => action !== undefined);
    for (const state of STATES) {
      expect([...dispatchOffer(state)].sort(), state).toEqual(allowed(state).sort());
    }
  });

  it('the table still has the rows the offers stand for', () => {
    expect(fromStates('startMatching')).toEqual(['CREATED']);
    expect(fromStates('beginOffering')).toEqual(['MATCHING']);
    expect(fromStates('escalateToManualDispatch').sort()).toEqual(['MATCHING', 'OFFERING']);
    expect(fromStates('takeOverAssignment').sort()).toEqual(['ASSIGNED', 'SCHEDULED']);
    expect(fromStates('assignRequest')).toContain('MANUAL_DISPATCH');
    expect(fromStates('closeRequestBeforeWork')).toEqual(['MANUAL_DISPATCH']);
  });

  it('a terminal, unknown or inherited-name state offers nothing', () => {
    for (const state of ['CANCELLED', 'UNFULFILLED', 'SOMETHING_NEW', 'toString', '__proto__']) {
      expect(dispatchOffer(state), state).toEqual([]);
    }
  });
});

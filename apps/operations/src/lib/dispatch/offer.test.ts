import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ALWAYS_LISTED,
  type DispatchAction,
  answerAfterRead,
  answerOffer,
  answerOutlivesRead,
  dispatchOffer,
} from './offer';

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
const ASSIGNMENT = read('domain', 'state-machines', 'assignment-operations.ts');
const REPOSITORY = read('infrastructure', 'repositories', 'service-request-repository.ts');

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

  it('the two command checks the table does not show are still there', () => {
    // offerJob acts only on an OFFERING request
    expect(MATCHING).toContain(
      "if (request.state !== 'OFFERING') throw precondition('REQUEST_NOT_OFFERING');",
    );
    // the manual assignment acts only on a MANUAL_DISPATCH request (the OFFERING row is the accepted offer's)
    expect(ASSIGNMENT).toContain("if (request.state !== 'MANUAL_DISPATCH') {");
    expect(ASSIGNMENT).toContain("throw precondition('REQUEST_NOT_MANUAL_DISPATCH');");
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
  });

  it('a terminal, unknown or inherited-name state offers nothing', () => {
    for (const state of ['CANCELLED', 'UNFULFILLED', 'SOMETHING_NEW', 'toString', '__proto__']) {
      expect(dispatchOffer(state), state).toEqual([]);
    }
  });
});

describe('what the open exceptions list must hold, and the server’s answer to a command (review I-1, I-2)', () => {
  it('ALWAYS_LISTED is the state the repository lists unconditionally, and only that one', () => {
    // DISPATCH_STATES binds $3 and $4: the first is listed whatever else holds, the second only with no live offer
    const states = /DISPATCH_STATES[^=]*= \[([^\]]*)\]/.exec(REPOSITORY)?.[1] ?? '';
    const bound = [...states.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
    expect(bound.slice(0, 2)).toEqual(['MANUAL_DISPATCH', 'OFFERING']);
    expect(REPOSITORY).toMatch(/WHERE r\.state = \$3\s+OR \(r\.state = \$4 AND NOT EXISTS/);
    expect(ALWAYS_LISTED).toEqual([bound[0]]);
  });

  it('an answer outlives a read that does not list the request only in a state the list may not show', () => {
    expect(answerOutlivesRead('MANUAL_DISPATCH')).toBe(false);
    for (const state of ['MATCHING', 'OFFERING', 'ASSIGNED', 'SCHEDULED']) {
      expect(answerOutlivesRead(state), state).toBe(true);
    }
  });

  it('a read that lists the request always replaces the answer; one that does not keeps it only where it may', () => {
    const answer = (state: string) => ({ state, version: 3 });
    expect(answerAfterRead(undefined, false)).toBeUndefined();
    for (const state of ['MATCHING', 'OFFERING', 'MANUAL_DISPATCH', 'ASSIGNED']) {
      expect(answerAfterRead(answer(state), true), state).toBeUndefined();
    }
    expect(answerAfterRead(answer('MANUAL_DISPATCH'), false)).toBeUndefined();
    expect(answerAfterRead(answer('MATCHING'), false)).toEqual(answer('MATCHING'));
    expect(answerAfterRead(answer('OFFERING'), false)).toEqual(answer('OFFERING'));
  });

  it('an answer never offers the takeover: it needs the listed state and version', () => {
    for (const state of ['ASSIGNED', 'SCHEDULED']) {
      expect(dispatchOffer(state), state).toEqual(['take_over']);
      expect(answerOffer(state), state).toEqual([]);
    }
    expect(answerOffer('MATCHING')).toEqual(dispatchOffer('MATCHING'));
    expect(answerOffer('OFFERING')).toEqual(dispatchOffer('OFFERING'));
  });
});

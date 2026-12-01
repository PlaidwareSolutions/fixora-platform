import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { isMintedChange } from './changes.js';
import { EMPTY_HEAD, HEAD, IDS, later, projection } from './fixtures.test-support.js';
import {
  completeBuild,
  completeRebuild,
  markStale,
  servedAsCurrent,
  startRebuild,
} from './projection-operations.js';

/**
 * The `Projection` operations (FIX-INT-003 decisions D-3, D-7, D-8): each edge's evidence, the
 * completeness rule of invariant 6, and the read rule that a projection not `CURRENT` is never
 * served as current.
 */

function refusal(run: () => unknown): { code: string; details: unknown } {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return { code: (error as AppError).code, details: (error as AppError).details };
  }
  throw new Error('expected a refusal');
}

const incomplete = (reason: string) => ({
  code: 'INTELLIGENCE_PROJECTION_INCOMPLETE',
  details: { reason },
});

describe('each edge returns a minted change under the version and state it read', () => {
  test('the four moves', () => {
    const moves = [
      completeBuild(projection('PENDING'), HEAD),
      markStale(projection('CURRENT')),
      startRebuild(projection('STALE')),
      completeRebuild(projection('REBUILDING'), HEAD),
    ];
    expect(moves.map((m) => `${m.change.expectedState}>${m.change.state}`)).toEqual([
      'PENDING>CURRENT',
      'CURRENT>STALE',
      'STALE>REBUILDING',
      'REBUILDING>CURRENT',
    ]);
    for (const m of moves) {
      expect(isMintedChange(m.change)).toBe(true);
      expect(Object.isFrozen(m.change)).toBe(true);
      expect(Object.isFrozen(m.transition)).toBe(true);
      expect(isMintedChange({ ...m.change })).toBe(false);
      expect(m.transition).toEqual({
        aggregate: 'EventProjection',
        operation: m.transition.operation,
        aggregateId: IDS.projection,
        versionRead: 3,
        from: m.change.expectedState,
        to: m.change.state,
      });
    }
  });

  test('a malformed projection is the caller TypeError, before any rule', () => {
    expect(() => markStale({} as never)).toThrow(/^markStale: projection\.id must be/);
    expect(() => markStale({ ...projection('CURRENT'), lastSourceEventId: null })).toThrow(
      /watermark must be both present or both absent/,
    );
  });
});

describe('invariant 6: a build or rebuild becomes CURRENT only when complete', () => {
  test.each([
    ['completeBuild', 'PENDING', completeBuild],
    ['completeRebuild', 'REBUILDING', completeRebuild],
  ] as const)('%s', (_name, state, operation) => {
    // complete: the watermark is the head
    expect(operation(projection(state), HEAD).change.state).toBe('CURRENT');
    // complete: an empty source and nothing applied
    expect(operation(projection(state, null), EMPTY_HEAD).change.state).toBe('CURRENT');
    // the head unknown: absent, null, malformed, partial, an extra key, a bad id or instant
    for (const head of [
      undefined,
      null,
      {},
      { kind: 'AT' },
      { kind: 'AT', eventId: IDS.headEvent },
      { kind: 'AT', eventId: 'not-a-uuid', occurredAt: later(5) },
      { kind: 'AT', eventId: IDS.headEvent, occurredAt: new Date('x') },
      { kind: 'EMPTY', eventId: IDS.headEvent },
      { kind: 'LATEST' },
    ]) {
      expect(
        refusal(() => operation(projection(state), head as never)),
        JSON.stringify(head),
      ).toEqual(incomplete('SOURCE_HEAD_UNKNOWN'));
    }
    // not at the head: nothing applied yet, an older event, the head event at another instant
    expect(refusal(() => operation(projection(state, null), HEAD))).toEqual(
      incomplete('WATERMARK_NOT_AT_HEAD'),
    );
    expect(
      refusal(() =>
        operation(projection(state, { eventId: IDS.olderEvent, occurredAt: later(4) }), HEAD),
      ),
    ).toEqual(incomplete('WATERMARK_NOT_AT_HEAD'));
    expect(
      refusal(() =>
        operation(projection(state, { eventId: IDS.headEvent, occurredAt: later(4) }), HEAD),
      ),
    ).toEqual(incomplete('WATERMARK_NOT_AT_HEAD'));
    // review m-1: the head's instant but another event (events of one instant have no order)
    expect(
      refusal(() =>
        operation(projection(state, { eventId: IDS.olderEvent, occurredAt: later(5) }), HEAD),
      ),
    ).toEqual(incomplete('WATERMARK_NOT_AT_HEAD'));
    // an empty source but something applied
    expect(refusal(() => operation(projection(state), EMPTY_HEAD))).toEqual(
      incomplete('WATERMARK_NOT_AT_HEAD'),
    );
  });

  test('the table is checked first: an illegal pair is the transition refusal even when incomplete', () => {
    expect(refusal(() => completeBuild(projection('STALE', null), undefined as never)).code).toBe(
      'INTELLIGENCE_INVALID_STATE_TRANSITION',
    );
  });
});

describe('a stale projection is marked STALE, never served as current', () => {
  test('only CURRENT is served as current; every other state is refused with its state', () => {
    const current = projection('CURRENT');
    expect(servedAsCurrent(current)).toBe(current);
    for (const state of ['PENDING', 'STALE', 'REBUILDING'] as const) {
      expect(refusal(() => servedAsCurrent(projection(state)))).toEqual({
        code: 'INTELLIGENCE_PROJECTION_NOT_CURRENT',
        details: { state },
      });
    }
  });

  test('marking a current projection stale stops it being served as current', () => {
    const current = projection('CURRENT');
    const { change } = markStale(current);
    const afterSave = { ...current, state: change.state, version: current.version + 1 };
    expect(refusal(() => servedAsCurrent(afterSave))).toMatchObject({
      code: 'INTELLIGENCE_PROJECTION_NOT_CURRENT',
    });
  });

  test('a rebuild in progress is not served: the old content is replaced only on completion', () => {
    const rebuilding = projection('REBUILDING', { eventId: IDS.olderEvent, occurredAt: later(4) });
    expect(refusal(() => servedAsCurrent(rebuilding)).code).toBe(
      'INTELLIGENCE_PROJECTION_NOT_CURRENT',
    );
    expect(refusal(() => completeRebuild(rebuilding, HEAD)).code).toBe(
      'INTELLIGENCE_PROJECTION_INCOMPLETE',
    );
  });
});

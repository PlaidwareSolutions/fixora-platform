import { describe, expect, it } from 'vitest';

import type { FindingIntent } from './finding-intents';
import {
  draftOfQueued,
  routeAccept,
  routeSave,
  shownAfterReplay,
  shownAfterSave,
} from './offline-findings';
import type { Standing } from './kept-sends';
import type { OfflineOperation } from './offline-queue';
import type { ReplayResult } from './offline-replay';

const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const F1 = '11111111-1111-4111-8111-111111111111';

const operation: OfflineOperation = {
  operation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
  operation_type: 'service.record_finding',
  operation_version: 1,
  entity_type: 'WorkOrder',
  entity_id: WORK_ORDER,
  expected_entity_version: 5,
  created_at: '2030-01-05T15:00:00.000Z',
  payload: {
    expected_version: 5,
    description: 'Queued words',
    observed_at: '2030-01-05T15:00:00.000Z',
    supersedes_finding_id: F1,
  },
  subject_id: REQUEST,
  owner_id: 'u1',
  correlation_id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
  status: 'QUEUED',
};
const intent = { idempotencyKey: 'k' } as unknown as FindingIntent;
const result = (
  replay: ReplayResult['replay'],
  settled: ReplayResult['settled'],
): ReplayResult => ({
  operationId: operation.operation_id,
  subjectId: REQUEST,
  operation,
  replay,
  settled,
});
const EMPTY = { text: '', correcting: null };

describe('FIX-TECH-016 D-5, D-6: where a Save goes', () => {
  it('offline with nothing unresolved: queued, never sent', () => {
    expect(routeSave({ online: false, earlier: { kind: 'none' } })).toEqual({
      kind: 'queue',
    });
  });
  it('online with nothing unresolved: the FIX-TECH-007 send', () => {
    expect(routeSave({ online: true, earlier: { kind: 'none' } })).toEqual({
      kind: 'send',
    });
  });
  it('a queued finding of the job blocks a new one, online or offline', () => {
    for (const online of [true, false]) {
      expect(routeSave({ online, earlier: { kind: 'waiting', operation } })).toEqual({
        kind: 'blocked',
        operation,
      });
    }
  });
  it('an unresolved online send is shown, offline too', () => {
    expect(routeSave({ online: false, earlier: { kind: 'pending', intent } })).toEqual({
      kind: 'pending',
      intent,
    });
  });
  it('an earlier try that is not here, or that cannot be asked about, makes no new send', () => {
    for (const online of [true, false]) {
      expect(routeSave({ online, earlier: { kind: 'unknown' } })).toEqual({ kind: 'unchecked' });
      expect(routeSave({ online, earlier: { kind: 'not_here', sameWords: true } })).toEqual({
        kind: 'ask',
        sameWords: true,
      });
    }
  });
});

describe('FIX-TECH-016 D-9: accepting is not allowlisted', () => {
  it('offline it is refused; online it is sent', () => {
    expect(routeAccept(false)).toBe('refuse_offline');
    expect(routeAccept(true)).toBe('send');
  });
});

describe('M16, MINOR-1: what goes back into the form after a replay', () => {
  it('a conflict puts the queued words AND the correction back into an empty form', () => {
    expect(shownAfterReplay(result('CONFLICT', { kind: 'changed' }), EMPTY)).toEqual({
      kind: 'settled',
      settled: { kind: 'changed' },
      words: { text: 'Queued words', correcting: F1 },
    });
    expect(draftOfQueued(operation)).toEqual({ text: 'Queued words', correcting: F1 });
  });
  it('a refusal does the same', () => {
    const shown = shownAfterReplay(result('REJECTED', { kind: 'forbidden' }), EMPTY);
    expect(shown.kind === 'settled' ? shown.words : undefined).toEqual({
      text: 'Queued words',
      correcting: F1,
    });
  });
  it('the person’s newer words are never overwritten', () => {
    const shown = shownAfterReplay(result('CONFLICT', { kind: 'changed' }), {
      text: 'Newer',
      correcting: null,
    });
    expect(shown.kind === 'settled' ? shown.words : 'x').toBeNull();
  });
  it('a committed finding returns nothing to the form', () => {
    expect(shownAfterReplay(result('COMMITTED', { kind: 'saved' }), EMPTY)).toEqual({
      kind: 'settled',
      settled: { kind: 'saved' },
      words: null,
    });
  });
  it('a committed finding leaves no copy of itself in the form, and other words stay', () => {
    const saved = result('COMMITTED', { kind: 'saved' });
    const words = (text: string) => {
      const shown = shownAfterReplay(saved, { text, correcting: null });
      return shown.kind === 'settled' ? shown.words : undefined;
    };
    expect(words('Queued words')).toEqual({ text: '', correcting: null });
    expect(words('Other words')).toBeNull();
  });
  it('no definite answer: still queued, with how the last try ended', () => {
    expect(shownAfterReplay(result('RETRYABLE_FAILURE', { kind: 'unconfirmed' }), EMPTY)).toEqual({
      kind: 'queued',
      lastTry: 'unconfirmed',
    });
    expect(shownAfterReplay(result('RETRYABLE_FAILURE', { kind: 'not_delivered' }), EMPTY)).toEqual(
      { kind: 'queued', lastTry: 'not_delivered' },
    );
  });
});

describe('after a Save offline', () => {
  const queued = (sure: boolean) => ({ kind: 'queued' as const, operation, sure });

  it('the form is emptied only for words that are known to be kept', () => {
    const empties = (
      sure: boolean,
      stands: Standing,
    ) => {
      const shown = shownAfterSave(queued(sure), () => stands);
      return shown.kind === 'waiting' && shown.empties;
    };
    expect([empties(true, 'stored'), empties(true, 'memory')]).toEqual([true, true]);
    for (const stands of ['provisional', 'suspended', 'unsure', 'missing', 'gone'] as const)
      expect(empties(true, stands), stands).toBe(false);
    for (const stands of ['stored', 'provisional', 'unsure', 'missing', 'gone'] as const)
      expect(empties(false, stands), stands).toBe(false);
  });

  it('what is not known is said, whatever the cause', () => {
    const say = (stands: 'missing' | 'gone') => shownAfterSave(queued(false), () => stands);
    expect(say('missing')).toEqual({ kind: 'words_stay', say: 'missing' });
    expect(say('gone')).toEqual({ kind: 'words_stay', say: 'missing' });
    expect(shownAfterSave({ kind: 'unreadable' }, () => 'gone')).toEqual({
      kind: 'words_stay',
      say: 'unchecked',
    });
    expect(shownAfterSave({ kind: 'unreadable', full: true }, () => 'gone')).toEqual({
      kind: 'words_stay',
      say: 'full',
    });
  });
});

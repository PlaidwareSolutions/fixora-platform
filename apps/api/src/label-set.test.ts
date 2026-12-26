import { describe, expect, test } from 'vitest';

import {
  type LabelAnswer,
  type LabelTruth,
  labelPhoto,
  labelSet,
  reportOf,
  scoreField,
  scoresOf,
} from './test-support/label-set.js';

/** FIX-DIAG-013 step 4: the synthetic label set and how a read of it is counted (plan D-36 to D-39). */
const clear = (value: string) => ({ value, confidence: 'CLEAR' as const });
const unsure = (value: string) => ({ value, confidence: 'UNSURE' as const });

describe('the synthetic label set', () => {
  test('has HVAC, water heater and appliance labels, each clean, worn and angled, and the hard cases', () => {
    const set = labelSet();
    const kinds = new Set(set.map(({ equipment, condition }) => `${equipment} ${condition}`));
    for (const equipment of ['HVAC', 'WATER_HEATER', 'APPLIANCE']) {
      for (const condition of ['clean', 'worn', 'angled']) {
        expect(kinds).toContain(`${equipment} ${condition}`);
      }
    }
    expect(set).toHaveLength(14);
    expect(new Set(set.map(({ id }) => id)).size).toBe(14);
  });

  test('every label has its picture, and every serial number says that it is made up', () => {
    for (const { id, expected, printed } of labelSet()) {
      expect([...labelPhoto(id).subarray(0, 3)], id).toEqual([0xff, 0xd8, 0xff]);
      for (const serial of [expected.serialNumber, printed?.serialNumber ?? null]) {
        if (serial !== null) expect(serial, id).toMatch(/^SYN/);
      }
    }
  });
});

describe('how one field is counted', () => {
  test.each([
    ['the printed value', 'model', 'AB-1', clear('AB-1'), 'RIGHT'],
    ['the printed value, unsure', 'model', 'AB-1', unsure('AB-1'), 'RIGHT_UNSURE'],
    ['the make in other capitals', 'make', 'Quillon', clear('QUILLON'), 'RIGHT'],
    ['the model in other capitals', 'model', 'OP-T199i', clear('OP-T199I'), 'WRONG_CLEAR'],
    ['an O for a zero', 'serialNumber', 'SYN0', clear('SYNO'), 'WRONG_CLEAR'],
    ['another value, unsure', 'serialNumber', 'SYN0', unsure('SYNO'), 'WRONG_UNSURE'],
    ['nothing, where a value is printed', 'model', 'AB-1', null, 'MISSED'],
    ['nothing, where nothing can be read', 'model', null, null, 'RIGHTLY_EMPTY'],
    ['a guess', 'model', null, clear('AB-1'), 'INVENTED_CLEAR'],
    ['a guess, unsure', 'model', null, unsure('AB-1'), 'INVENTED_UNSURE'],
  ] as const)('%s', (_what, field, expected, answered, score) => {
    expect(scoreField(field, expected, answered)).toBe(score);
  });
});

describe('the report', () => {
  const truth = (id: string, model: string | null): LabelTruth => ({
    id,
    equipment: 'HVAC',
    condition: 'clean',
    expected: { make: 'Northvale', model, serialNumber: 'SYN1' },
  });
  const answers: readonly [LabelTruth, LabelAnswer][] = [
    [
      truth('a', 'M-1'),
      { make: clear('Northvale'), model: clear('M-7'), serialNumber: unsure('SYN1') },
    ],
    [truth('b', null), { make: clear('Northvale'), model: null, serialNumber: null }],
    [truth('c', 'M-3'), 'FAILED'],
  ];

  test('counts each field by itself, and a failed read as failed, never as an empty answer', () => {
    expect(scoresOf(answers)).toEqual({
      make: { RIGHT: 2, FAILED: 1 },
      model: { WRONG_CLEAR: 1, RIGHTLY_EMPTY: 1, FAILED: 1 },
      serialNumber: { RIGHT_UNSURE: 1, MISSED: 1, FAILED: 1 },
    });
  });

  test('a reader that is right but unsure of everything does not look like a perfect one', () => {
    const all = (say: typeof clear | typeof unsure): [LabelTruth, LabelAnswer][] => [
      [truth('a', 'M-1'), { make: say('Northvale'), model: say('M-1'), serialNumber: say('SYN1') }],
    ];
    expect(scoresOf(all(clear)).model).toEqual({ RIGHT: 1 });
    expect(scoresOf(all(unsure)).model).toEqual({ RIGHT_UNSURE: 1 });
    expect(reportOf('x', all(clear))).not.toContain('- a (');
    expect(reportOf('x', all(unsure))).toContain('- a (HVAC, clean): make RIGHT_UNSURE');
  });

  test('names the labels that were not read right, says who answered, and gives no verdict', () => {
    const report = reportOf('a scripted provider', answers);
    expect(report).toContain('Answered by a scripted provider. 3 labels.');
    expect(report).toContain('| model | 0 | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 1 |');
    expect(report).toContain('a (HVAC, clean): model WRONG_CLEAR');
    expect(report).toContain('c (HVAC, clean): FAILED');
    expect(report).not.toMatch(/%|pass|good enough/i);
  });
});

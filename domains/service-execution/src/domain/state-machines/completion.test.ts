import { describe, expect, test } from 'vitest';

import { requireCompletionConditions, usableConditions } from './completion.js';
import {
  OTHER_WORK_ORDER_ID,
  T1,
  WORK_ORDER_ID,
  conditions,
  evidence,
} from './fixtures.test-support.js';

/** Invariant 5 and OD-W5-08 (decision D-7): the configuration, and what counts as evidence. */

const UNCONFIGURED = {
  code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
  details: { ops_review: true },
};

function refusal(work: () => unknown): unknown {
  try {
    work();
  } catch (error) {
    const e = error as { code?: string; details?: unknown };
    return { code: e.code, details: e.details };
  }
  return 'accepted';
}

describe('a configuration that is missing or malformed is never a pass', () => {
  test.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty list', { ...conditions(), requiredEvidence: [] }],
    ['a hole', { ...conditions(), requiredEvidence: new Array(1) }],
    ['an unknown kind', conditions([{ kind: 'VIDEO' as never, minimum: 1 }])],
    ['a zero minimum', conditions([{ kind: 'BEFORE', minimum: 0 }])],
    ['a fractional minimum', conditions([{ kind: 'BEFORE', minimum: 1.5 }])],
    [
      'a duplicated kind',
      conditions([
        { kind: 'BEFORE', minimum: 1 },
        { kind: 'BEFORE', minimum: 2 },
      ]),
    ],
    ['no policy name', { ...conditions(), policyName: '' }],
    ['no policy version', { ...conditions(), policyVersion: 0 }],
  ])('%s', (_name, configured) => {
    expect(refusal(() => usableConditions(configured))).toEqual(UNCONFIGURED);
  });

  test('a well-formed configuration is returned frozen', () => {
    const usable = usableConditions(conditions());
    expect(Object.isFrozen(usable)).toBe(true);
    expect(usable.requiredEvidence).toHaveLength(2);
  });
});

describe('only uploaded, verified, active evidence counts', () => {
  const need = conditions([{ kind: 'AFTER', minimum: 2 }]);
  const run = (rows: ReturnType<typeof evidence>[]) =>
    refusal(() => requireCompletionConditions(need, rows, WORK_ORDER_ID, 'test'));

  test('two good objects meet a minimum of two', () => {
    expect(run([evidence('AFTER'), evidence('AFTER')])).toBe('accepted');
  });

  test.each([
    ['pending upload', evidence('AFTER', {}, 'PENDING_UPLOAD')],
    [
      'pending upload with its instants written',
      evidence('AFTER', { uploadedAt: T1, verifiedAt: T1 }, 'PENDING_UPLOAD'),
    ],
    ['rejected', evidence('AFTER', {}, 'REJECTED')],
    [
      'rejected with its instants written',
      evidence('AFTER', { uploadedAt: T1, verifiedAt: T1 }, 'REJECTED'),
    ],
    ['not verified', evidence('AFTER', { verifiedAt: null })],
    ['deletion pending', evidence('AFTER', { deletionStatus: 'DELETION_PENDING' })],
    ['another kind', evidence('BEFORE')],
  ])('%s does not count', (_name, weak) => {
    expect(run([evidence('AFTER'), weak])).toEqual({
      code: 'SERVICE_COMPLETION_CONDITIONS_NOT_MET',
      details: { missing_kinds: ['AFTER'] },
    });
  });

  test("evidence of another work order is the caller's error", () => {
    expect(() =>
      requireCompletionConditions(
        need,
        [evidence('AFTER', { workOrderId: OTHER_WORK_ORDER_ID })],
        WORK_ORDER_ID,
        'test',
      ),
    ).toThrow(TypeError);
  });

  test('the configuration is checked before the evidence is counted: unconfigured wins', () => {
    expect(refusal(() => requireCompletionConditions(null, [], WORK_ORDER_ID, 'test'))).toEqual(
      UNCONFIGURED,
    );
  });
});

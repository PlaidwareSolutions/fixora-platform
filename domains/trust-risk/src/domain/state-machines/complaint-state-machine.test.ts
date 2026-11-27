import { describe, expect, test } from 'vitest';

import {
  COMPLAINT_STATUSES,
  COMPLAINT_STEPS,
  complaintStep,
  isComplaintStep,
} from './complaint-state-machine.js';

/*
 * FIX-RISK-008 decision D-5 (Trust & Risk specification section 5): the complaint machine is the
 * specification's chain, one command per step, no skip, no way back, `CLOSED` terminal.
 */

describe('FIX-RISK-008 the complaint state machine', () => {
  test('the states are section 5 in order', () => {
    expect(COMPLAINT_STATUSES).toEqual([
      'OPEN',
      'TRIAGED',
      'INVESTIGATING',
      'RESOLUTION_PENDING',
      'RESOLVED',
      'CLOSED',
    ]);
  });

  test('each state but CLOSED has exactly one step, to the next state, with its own command', () => {
    expect(COMPLAINT_STEPS.map((step) => [step.command, step.from, step.to])).toEqual([
      ['TriageComplaint', 'OPEN', 'TRIAGED'],
      ['StartComplaintInvestigation', 'TRIAGED', 'INVESTIGATING'],
      ['ProposeComplaintResolution', 'INVESTIGATING', 'RESOLUTION_PENDING'],
      ['ResolveComplaint', 'RESOLUTION_PENDING', 'RESOLVED'],
      ['CloseComplaint', 'RESOLVED', 'CLOSED'],
    ]);
    expect(COMPLAINT_STEPS.some((step) => step.from === 'CLOSED')).toBe(false);
  });

  test('no skip and no way back is a step', () => {
    for (const from of COMPLAINT_STATUSES) {
      for (const to of COMPLAINT_STATUSES) {
        const next = COMPLAINT_STATUSES.indexOf(to) === COMPLAINT_STATUSES.indexOf(from) + 1;
        expect(isComplaintStep(from, to), `${from} -> ${to}`).toBe(next);
      }
    }
  });

  test('an operation label names its step; any other label is a programming error', () => {
    expect(complaintStep('resolve').to).toBe('RESOLVED');
    expect(() => complaintStep('reopen' as never)).toThrow(TypeError);
  });
});

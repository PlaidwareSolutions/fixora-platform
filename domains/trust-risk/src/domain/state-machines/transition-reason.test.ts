import { describe, expect, test } from 'vitest';

import { MAX_HOLD_REASON_LENGTH } from '../aggregates/retention-hold.js';
import { appError } from './lifecycle-fixtures.test-support.js';
import {
  FIXED_REASON_REQUIRED,
  MAX_TRANSITION_REASON_LENGTH,
  TRANSITION_REASON_FAULTS,
  type TransitionReasonFault,
  fixedTransitionReason,
  transitionReason,
} from './transition-reason.js';

describe('D12: the transition reason', () => {
  test('the bound is 1,000 code points, the hold reason bound', () => {
    expect(MAX_TRANSITION_REASON_LENGTH).toBe(1000);
    expect(MAX_TRANSITION_REASON_LENGTH).toBe(MAX_HOLD_REASON_LENGTH);
    expect(TRANSITION_REASON_FAULTS).toEqual(['missing', 'too-long', 'control-character']);
  });

  test.each([
    'r',
    'Rollout approved by ops review',
    'r'.repeat(1000),
    '\u{1F600}'.repeat(1000),
    'é ü 中文',
  ])('accepts %j unchanged', (reason) => {
    expect(transitionReason(reason)).toBe(reason);
  });

  const refused: readonly (readonly [string, unknown, TransitionReasonFault])[] = [
    ['undefined', undefined, 'missing'],
    ['null', null, 'missing'],
    ['a number', 42, 'missing'],
    ['empty text', '', 'missing'],
    ['blank text', '   ', 'missing'],
    ['only a line break', '\n', 'missing'],
    ['1,001 characters', 'r'.repeat(1001), 'too-long'],
    ['1,001 code points of astral characters', '\u{1F600}'.repeat(1001), 'too-long'],
    ['a line break', 'line one\nline two', 'control-character'],
    ['a tab', 'tab\there', 'control-character'],
    ['a C1 control character', 'next\u0085line', 'control-character'],
    ['a NUL', 'nul\u0000here', 'control-character'],
  ];

  test.each(refused)('refuses %s with RISK_TRANSITION_REASON_REQUIRED', (_name, value, reason) => {
    const error = appError(() => transitionReason(value));
    expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    expect(error.status).toBe(400);
    expect(error.details).toEqual({ reason });
    if (typeof value === 'string' && value.trim() !== '') {
      expect(JSON.stringify(error)).not.toContain(value);
    }
  });
});

describe('FIX-RISK-002 D4: a fixed reason code (H-5)', () => {
  test('accepts exactly the fixed code', () => {
    expect(fixedTransitionReason('EFFECTIVE_WINDOW_CLOSED', 'EFFECTIVE_WINDOW_CLOSED')).toBe(
      'EFFECTIVE_WINDOW_CLOSED',
    );
  });

  test.each([
    undefined,
    '',
    'effective_window_closed',
    'EFFECTIVE_WINDOW_CLOSED ',
    'Window closed',
  ])('refuses %j with fixed-reason-required, never echoing it', (value) => {
    const error = appError(() => fixedTransitionReason(value, 'EFFECTIVE_WINDOW_CLOSED'));
    expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    expect(error.details).toEqual({ reason: FIXED_REASON_REQUIRED });
    expect(FIXED_REASON_REQUIRED).toBe('fixed-reason-required');
    if (typeof value === 'string' && value !== '') {
      expect(JSON.stringify(error)).not.toContain(value);
    }
  });
});

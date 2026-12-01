import { describe, expect, it } from 'vitest';

import { type FieldText, EMPTY_FIELD, valueOf, valueText, valuesOf } from './values';

const typed = (text: string): FieldText => ({ ...EMPTY_FIELD, text });
const waiting = (decision: string): FieldText => ({ mode: 'unresolved', text: '', decision });

describe('the value form (FIX-MGMT-004 D-4)', () => {
  it('turns each kind into the value sent', () => {
    expect(valueOf('integer', typed('24'))).toEqual({ ok: true, value: 24 });
    expect(valueOf('number', typed('2.5'))).toEqual({ ok: true, value: 2.5 });
    expect(valueOf('number', typed('-3'))).toEqual({ ok: true, value: -3 });
    expect(valueOf('boolean', typed('true'))).toEqual({ ok: true, value: true });
    expect(valueOf('boolean', typed('false'))).toEqual({ ok: true, value: false });
    expect(valueOf('string', typed('A b'))).toEqual({ ok: true, value: 'A b' });
    expect(valueOf('string-list', typed('A\n\nB \n'))).toEqual({ ok: true, value: ['A', 'B '] });
    expect(valueOf('string-list', typed(''))).toEqual({ ok: true, value: [] });
  });

  it('names what is wrong and sends nothing for it', () => {
    expect(valueOf('integer', typed('2.5'))).toMatchObject({ ok: false });
    expect(valueOf('integer', typed(''))).toMatchObject({ ok: false });
    expect(valueOf('number', typed('1e3'))).toMatchObject({ ok: false });
    expect(valueOf('number', typed('abc'))).toMatchObject({ ok: false });
    expect(valueOf('boolean', typed(''))).toMatchObject({ ok: false });
    expect(valueOf('string', typed(''))).toMatchObject({ ok: false });
    expect(valueOf('string', typed('x'.repeat(1001)))).toMatchObject({ ok: false });
    expect(valueOf('string-list', typed('x\n'.repeat(1001)))).toMatchObject({ ok: false });
  });

  it('a placeholder names its decision in the platform form, never a default', () => {
    expect(valueOf('integer', waiting('FD-09'))).toEqual({
      ok: true,
      value: { kind: 'unresolved', decision: 'FD-09' },
    });
    expect(valueOf('integer', waiting('fd-09'))).toMatchObject({ ok: false });
    expect(valueOf('integer', waiting('FD09'))).toMatchObject({ ok: false });
    expect(valueOf('integer', waiting(''))).toMatchObject({ ok: false });
  });

  it('builds every value or none', () => {
    const parameters = { limit: 'integer', on: 'boolean' } as const;
    expect(valuesOf(parameters, { limit: typed('3'), on: typed('true') })).toEqual({
      limit: 3,
      on: true,
    });
    expect(valuesOf(parameters, { limit: typed('3') })).toBeUndefined();
  });

  it('shows a value in words', () => {
    expect(valueText(true)).toBe('yes');
    expect(valueText(['A', 'B'])).toBe('A, B');
    expect(valueText([])).toBe('an empty list');
    expect(valueText({ kind: 'unresolved', decision: 'FD-09' })).toBe(
      'not decided yet (waits for FD-09)',
    );
  });
});

import { describe, expect, it } from 'vitest';

import { CODE, codeProblem, isCode } from './codes';

describe('the trade, skill and reason code (FIX-MGMT-003 D-4)', () => {
  it('matches the contract pattern exactly', () => {
    expect(CODE.source).toBe('^[A-Z][A-Z0-9_]{0,63}$');
  });

  it('accepts a code as typed and changes nothing', () => {
    for (const code of ['A', 'PLUMBING', 'HVAC_2', `A${'B'.repeat(63)}`]) {
      expect(isCode(code), code).toBe(true);
      expect(codeProblem(code)).toBeUndefined();
    }
  });

  it('refuses everything else with a reason in plain words; empty is not an error yet', () => {
    expect(codeProblem('')).toBeUndefined();
    expect(isCode('')).toBe(false);
    expect(codeProblem('plumbing')).toMatch(/upper case/);
    expect(codeProblem('HOT WATER')).toMatch(/no spaces/);
    expect(codeProblem('2HVAC')).toMatch(/starts with a capital letter/);
    expect(codeProblem('_HVAC')).toMatch(/starts with a capital letter/);
    expect(codeProblem('HVAC-2')).toMatch(/capital letters, digits and underscores only/);
    expect(codeProblem(`A${'B'.repeat(64)}`)).toMatch(/at most 64/);
  });
});

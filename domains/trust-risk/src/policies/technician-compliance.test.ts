import { readFileSync } from 'node:fs';

import { isPolicyDefinition } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import { createDeclaredPolicies } from '../domain/value-objects/declared-policies.js';
import {
  TECHNICIAN_COMPLIANCE_POLICY_NAME,
  contextSchema,
  technicianCompliancePolicy,
} from './technician-compliance.js';

/**
 * FIX-RISK-013 decision D-2: the structure of the technician compliance policy. It holds no
 * credential code, trade, insurance type or limit (OD-W3-02, OD-W3-03): the logic only refuses an
 * empty list, and every value is a version parameter.
 */

describe('FIX-RISK-013 the technician compliance policy definition', () => {
  const evaluate = (codes: readonly string[], skills: readonly string[] = []) =>
    technicianCompliancePolicy.evaluate(
      { subjectKind: 'technician' },
      { requiredCredentialCodes: codes, requiredSkillIds: skills },
    );

  test('is declared with definePolicy under its name, with exactly two list parameters', () => {
    expect(isPolicyDefinition(technicianCompliancePolicy)).toBe(true);
    expect(technicianCompliancePolicy.name).toBe(TECHNICIAN_COMPLIANCE_POLICY_NAME);
    expect(technicianCompliancePolicy.parameters).toEqual({
      requiredCredentialCodes: 'string-list',
      requiredSkillIds: 'string-list',
    });
    expect(() =>
      createDeclaredPolicies([{ definition: technicianCompliancePolicy, contextSchema }]),
    ).not.toThrow();
  });

  test('a non-empty credential list publishes the set; an empty one is denied', () => {
    expect(evaluate(['x'])).toEqual({ outcome: 'allow', reasons: ['REQUIREMENT_SET_PUBLISHED'] });
    expect(evaluate(['x'], [])).toMatchObject({ outcome: 'allow' });
    expect(evaluate([])).toEqual({ outcome: 'deny', reasons: ['REQUIREMENT_SET_EMPTY'] });
    expect(evaluate([], ['skill'])).toMatchObject({ outcome: 'deny' });
  });

  test('a blank or padded entry is denied as invalid, in either list', () => {
    const invalid = { outcome: 'deny', reasons: ['REQUIREMENT_SET_INVALID'] };
    expect(evaluate(['x', ' '])).toEqual(invalid);
    expect(evaluate([' x'])).toEqual(invalid);
    expect(evaluate(['x'], [''])).toEqual(invalid);
    expect(evaluate(['x'], ['y '])).toEqual(invalid);
  });

  test('the source holds no value: no string literal beyond the structure', () => {
    const source = readFileSync(new URL('./technician-compliance.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const literals = [...code.matchAll(/'([^'\n]*)'/g)].map((match) => match[1]);
    expect(new Set(literals)).toEqual(
      new Set([
        '',
        '@fixora/platform-policy',
        'object',
        'subjectKind',
        'string',
        'technician',
        'trust-risk.technician-compliance',
        'trust-risk',
        'The requirement set a technician is evaluated against: the credentials and skills the active version requires. An empty credential list is refused.',
        'string-list',
        'REQUIREMENT_SET_PUBLISHED',
        'REQUIREMENT_SET_EMPTY',
        'REQUIREMENT_SET_INVALID',
        'deny',
        'allow',
      ]),
    );
  });
});

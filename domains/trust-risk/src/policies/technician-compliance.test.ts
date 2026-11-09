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
    expect(evaluate(['X'])).toEqual({ outcome: 'allow', reasons: ['REQUIREMENT_SET_PUBLISHED'] });
    expect(evaluate(['X'], [])).toMatchObject({ outcome: 'allow' });
    expect(evaluate([])).toEqual({ outcome: 'deny', reasons: ['REQUIREMENT_SET_EMPTY'] });
    expect(evaluate([], ['skill'])).toMatchObject({ outcome: 'deny' });
  });

  test('an entry outside the Supply grammar is denied as invalid, in either list', () => {
    const invalid = { outcome: 'deny', reasons: ['REQUIREMENT_SET_INVALID'] };
    const skill = '5e7d1c2b-3a4f-4b6c-9d8e-000000005121';
    expect(evaluate(['X', ' '])).toEqual(invalid);
    expect(evaluate([' X'])).toEqual(invalid);
    expect(evaluate(['lower_case'])).toEqual(invalid);
    expect(evaluate(['1ABC'])).toEqual(invalid);
    expect(evaluate(['X'], [''])).toEqual(invalid);
    expect(evaluate(['X'], ['not-a-uuid'])).toEqual(invalid);
    expect(evaluate(['X'], [skill.toUpperCase()])).toEqual(invalid);
    expect(evaluate(['X_1'], [skill])).toMatchObject({ outcome: 'allow' });
  });

  test('the source holds no value: no single-quoted string literal beyond the structure (template and number literals rest on the definition freeze and the sha snapshot)', () => {
    const source = readFileSync(new URL('./technician-compliance.ts', import.meta.url), 'utf8');
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
    const literals = [...code.matchAll(/'([^'\n]*)'/g)].map((match) => match[1]);
    expect(new Set(literals)).toEqual(
      new Set([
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

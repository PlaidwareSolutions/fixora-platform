import { definePolicy } from '@fixora/platform-policy';
import { describe, expect, test } from 'vitest';

import {
  type DeclaredPolicyEntry,
  createDeclaredPolicies,
  isDeclaredPolicies,
} from './declared-policies.js';
import { isPolicyContextSchema } from './policy-context-schema.js';

function policy(name: string) {
  return definePolicy({
    name,
    owner: 'trust-risk',
    description: 'A policy declared for the FIX-RISK-002 intake tests.',
    parameters: { limit: 'number' },
    reasons: ['WITHIN_LIMIT'],
    evaluate: () => ({ outcome: 'allow', reasons: ['WITHIN_LIMIT'] }),
  });
}

const CONTEXT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['jobCount'],
  properties: { jobCount: { type: 'integer', minimum: 0 } },
};

const A = policy('fixture.intake-a');
const B = policy('fixture.intake-b');

describe('FIX-RISK-002 D7: createDeclaredPolicies (ADR-0010 PE-17, PE-25)', () => {
  test('the empty Wave 1 set', () => {
    const declared = createDeclaredPolicies([]);
    expect(declared.names).toEqual([]);
    expect(declared.definitions).toEqual([]);
    expect(declared.has('fixture.intake-a')).toBe(false);
    expect(declared.get('fixture.intake-a')).toBeUndefined();
    expect(isDeclaredPolicies(declared)).toBe(true);
    expect(Object.isFrozen(declared)).toBe(true);
  });

  test('declared entries keep their order; each context schema is read', () => {
    const declared = createDeclaredPolicies([
      { definition: B, contextSchema: CONTEXT_SCHEMA },
      { definition: A, contextSchema: CONTEXT_SCHEMA },
    ]);
    expect(declared.names).toEqual(['fixture.intake-b', 'fixture.intake-a']);
    expect(declared.definitions).toEqual([B, A]);
    const record = declared.get('fixture.intake-a');
    expect(record?.definition).toBe(A);
    expect(isPolicyContextSchema(record?.contextSchema)).toBe(true);
    expect(Object.isFrozen(declared.names)).toBe(true);
    expect(isDeclaredPolicies({ ...declared })).toBe(false);
  });

  test.each([
    ['not a list', 'fixture.intake-a', 'entries must be an array'],
    ['an entry that is not an object', [null], 'entry 1 must be { definition, contextSchema }'],
    [
      'a definition not declared with definePolicy',
      [{ definition: { ...A }, contextSchema: CONTEXT_SCHEMA }],
      'entry 1 definition must be declared with definePolicy',
    ],
    [
      'a name declared twice',
      [
        { definition: A, contextSchema: CONTEXT_SCHEMA },
        { definition: A, contextSchema: CONTEXT_SCHEMA },
      ],
      'entry 2 declares the policy "fixture.intake-a" again',
    ],
    [
      'a context schema with a free-text property',
      [
        {
          definition: A,
          contextSchema: {
            ...CONTEXT_SCHEMA,
            properties: { ...CONTEXT_SCHEMA.properties, notes: { type: 'string' } },
          },
        },
      ],
      'entry 1 ("fixture.intake-a") has a context schema outside the ADR-0010 PE-25 subset',
    ],
    [
      'a missing context schema',
      [{ definition: A }],
      'entry 1 ("fixture.intake-a") has a context schema outside',
    ],
  ])('refuses %s with a TypeError', (_name, entries, message) => {
    expect(() =>
      createDeclaredPolicies(entries as unknown as readonly DeclaredPolicyEntry[]),
    ).toThrow(TypeError);
    expect(() =>
      createDeclaredPolicies(entries as unknown as readonly DeclaredPolicyEntry[]),
    ).toThrow(message);
  });
});

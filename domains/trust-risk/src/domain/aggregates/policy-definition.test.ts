import { describe, expect, test } from 'vitest';

import { newPolicyDefinition } from './policy-definition.js';

describe('D2: a policy definition stores a name and an owner only', () => {
  test('a valid registration is copied and frozen', () => {
    const input = { name: 'fixture.sample-limit', owner: 'trust-risk', extra: 'dropped' };
    const definition = newPolicyDefinition(input);
    expect(definition).toEqual({ name: 'fixture.sample-limit', owner: 'trust-risk' });
    expect(Object.isFrozen(definition)).toBe(true);
  });

  test.each([
    ['a single-segment name', { name: 'limit', owner: 'trust-risk' }, /name/],
    ['an upper-case name', { name: 'Fixture.Limit', owner: 'trust-risk' }, /name/],
    ['a blank owner', { name: 'fixture.limit', owner: '  ' }, /owner/],
    ['an owner over 64 characters', { name: 'fixture.limit', owner: 'o'.repeat(65) }, /owner/],
    ['an owner with a control character', { name: 'fixture.limit', owner: 'a\nb' }, /owner/],
  ])('%s is refused with a TypeError naming the field', (_name, input, field) => {
    expect(() => newPolicyDefinition(input)).toThrow(TypeError);
    expect(() => newPolicyDefinition(input)).toThrow(field);
  });
});

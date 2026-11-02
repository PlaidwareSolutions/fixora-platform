import { describe, expect, test } from 'vitest';

import { ANONYMOUS_ID, SYSTEM_ID, TEST_REGISTRY, USER_ID } from './fixtures.test-support.js';
import { RISK_ACTOR_TYPES, actorReference, isRiskActorType } from './actor-reference.js';

describe('D10: actor references are internal user or registered system identifiers only', () => {
  test('the admitted types are user and system; anonymous is not admitted on risk tables', () => {
    expect(RISK_ACTOR_TYPES).toEqual(['user', 'system']);
    expect(isRiskActorType('anonymous')).toBe(false);
  });

  test('a user id passes with the default registry and is lower-cased', () => {
    expect(actorReference({ type: 'user', id: USER_ID.toUpperCase() }, 'createdBy')).toEqual({
      type: 'user',
      id: USER_ID,
    });
  });

  test('a system id passes only when a registry holds it', () => {
    expect(() => actorReference({ type: 'system', id: SYSTEM_ID }, 'createdBy')).toThrow(
      'createdBy: ACTOR_SYSTEM_UNREGISTERED',
    );
    expect(actorReference({ type: 'system', id: SYSTEM_ID }, 'createdBy', TEST_REGISTRY)).toEqual({
      type: 'system',
      id: SYSTEM_ID,
    });
  });

  test.each([
    ['anonymous', { type: 'anonymous', id: ANONYMOUS_ID }, 'ACTOR_TYPE_NOT_ADMITTED'],
    ['an unknown type', { type: 'service', id: USER_ID }, 'ACTOR_TYPE_NOT_ADMITTED'],
    ['an e-mail address as id', { type: 'user', id: 'someone@example.test' }, 'ACTOR_ID_INVALID'],
    ['a provider subject as id', { type: 'user', id: 'auth0|123' }, 'ACTOR_ID_INVALID'],
    ['a user with a registry id', { type: 'user', id: SYSTEM_ID }, 'ACTOR_USER_REGISTERED'],
    [
      'the anonymous entry as system',
      { type: 'system', id: ANONYMOUS_ID },
      'ACTOR_SYSTEM_ANONYMOUS',
    ],
  ])('%s is refused with a code, never the value', (_name, actor, code) => {
    let message = '';
    try {
      actorReference(actor, 'placedBy', TEST_REGISTRY);
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError);
      message = (error as TypeError).message;
    }
    expect(message).toContain(`placedBy: ${code}`);
    expect(message).not.toContain(actor.id);
  });

  test('a value that is not an actor object is refused', () => {
    expect(() => actorReference(USER_ID, 'actor')).toThrow(TypeError);
    expect(() => actorReference(null, 'actor')).toThrow(TypeError);
  });
});

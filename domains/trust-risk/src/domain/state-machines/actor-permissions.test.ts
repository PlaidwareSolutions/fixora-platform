import { describe, expect, test } from 'vitest';

import {
  ANONYMOUS_ID,
  SYSTEM,
  SYSTEM_ID,
  TEST_REGISTRY,
  USER,
} from '../value-objects/fixtures.test-support.js';
import {
  RISK_LIFECYCLE_OPERATIONS,
  type RiskLifecycleOperation,
  permittedActor,
} from './actor-permissions.js';
import { appError } from './lifecycle-fixtures.test-support.js';

describe('D11: the actor of each lifecycle operation', () => {
  test('the operations are PE-12 seven and the two hold operations', () => {
    expect(RISK_LIFECYCLE_OPERATIONS).toEqual([
      'create',
      'edit',
      'validate',
      'approve',
      'activate',
      'retire',
      'abandon',
      'place',
      'release',
    ]);
  });

  test.each(RISK_LIFECYCLE_OPERATIONS)(
    '%s accepts a user and returns a frozen lower-cased copy',
    (operation) => {
      const actor = permittedActor(operation, { type: 'user', id: USER.id.toUpperCase() });
      expect(actor).toEqual(USER);
      expect(Object.isFrozen(actor)).toBe(true);
    },
  );

  test.each(RISK_LIFECYCLE_OPERATIONS)(
    '%s refuses a registered system actor that no option lists with RISK_ACTOR_NOT_PERMITTED',
    (operation) => {
      const error = appError(() => permittedActor(operation, SYSTEM, { registry: TEST_REGISTRY }));
      expect(error.code).toBe('RISK_ACTOR_NOT_PERMITTED');
      expect(error.status).toBe(403);
      expect(error.details).toEqual({ operation, actorType: 'system' });
      expect(JSON.stringify(error)).not.toContain(SYSTEM_ID);
    },
  );

  test('only retire accepts a system actor listed in retireSystemActors', () => {
    const options = { registry: TEST_REGISTRY, retireSystemActors: [SYSTEM_ID.toUpperCase()] };
    expect(permittedActor('retire', SYSTEM, options)).toEqual(SYSTEM);
    for (const operation of RISK_LIFECYCLE_OPERATIONS.filter((name) => name !== 'retire')) {
      expect(appError(() => permittedActor(operation, SYSTEM, options)).code).toBe(
        'RISK_ACTOR_NOT_PERMITTED',
      );
    }
    // listing another id does not admit this one
    const otherListed = { registry: TEST_REGISTRY, retireSystemActors: [USER.id] };
    expect(appError(() => permittedActor('retire', SYSTEM, otherListed)).code).toBe(
      'RISK_ACTOR_NOT_PERMITTED',
    );
  });

  test('a malformed actor, an unregistered system id and anonymous stay TypeErrors (ADR-0012)', () => {
    expect(() => permittedActor('approve', undefined)).toThrow(TypeError);
    expect(() => permittedActor('approve', { type: 'user', id: 'not-a-uuid' })).toThrow(TypeError);
    expect(() => permittedActor('approve', { type: 'anonymous', id: ANONYMOUS_ID })).toThrow(
      TypeError,
    );
    // the default registry holds no system actor but anonymous
    expect(() => permittedActor('retire', SYSTEM, { retireSystemActors: [SYSTEM_ID] })).toThrow(
      TypeError,
    );
    expect(() => permittedActor('publish' as RiskLifecycleOperation, USER)).toThrow(TypeError);
  });
});

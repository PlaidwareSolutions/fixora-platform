import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import { describe, expect, test } from 'vitest';

import { PROVENANCE_ACTOR_TYPES, provenanceActorViolation } from './actor.js';

const USER_ID = '6c0d4f8e-3a1b-4c2d-8e9f-0a1b2c3d4e5f';
const ANONYMOUS_ID = SYSTEM_ACTORS.entries[0]?.actor_id ?? '';
const JOB_ID = '0b5a9a52-8d7e-4f3c-9a61-2c4d6e8f0a1b';

/** A test registry with one job entry, as FIX-HOME-005 will register its consumers. */
const TEST_REGISTRY: SystemActorRegistry = {
  version: 2,
  entries: [
    ...SYSTEM_ACTORS.entries,
    {
      key: 'home.test-job',
      actor_id: JOB_ID,
      kind: 'job',
      owner: 'FIX-HOME-001',
      since: 2,
      description: 'Test only.',
    },
  ],
};

describe('FIX-HOME-001 D11: the provenance actor (ADR-0012 R2 to R5)', () => {
  test('user and system only', () => {
    expect(PROVENANCE_ACTOR_TYPES).toEqual(['user', 'system']);
  });

  test('a user actor carries an internal User id that is not a registry id', () => {
    expect(provenanceActorViolation({ type: 'user', id: USER_ID })).toBeUndefined();
    expect(provenanceActorViolation({ type: 'user', id: ANONYMOUS_ID })).toBe(
      'ACTOR_USER_REGISTERED',
    );
    expect(provenanceActorViolation({ type: 'user', id: JOB_ID }, TEST_REGISTRY)).toBe(
      'ACTOR_USER_REGISTERED',
    );
  });

  test('a registered system actor passes with a test registry and fails with the default one', () => {
    expect(provenanceActorViolation({ type: 'system', id: JOB_ID }, TEST_REGISTRY)).toBeUndefined();
    expect(provenanceActorViolation({ type: 'system', id: JOB_ID })).toBe(
      'ACTOR_SYSTEM_UNREGISTERED',
    );
    expect(provenanceActorViolation({ type: 'system', id: ANONYMOUS_ID })).toBe(
      'ACTOR_SYSTEM_ANONYMOUS',
    );
  });

  test('anonymous is refused, even with the registry anonymous id', () => {
    expect(provenanceActorViolation({ type: 'anonymous', id: ANONYMOUS_ID })).toBe(
      'ACTOR_ANONYMOUS_REFUSED',
    );
  });

  test('malformed actors are refused: not an object, unknown type, bad or upper-case id', () => {
    expect(provenanceActorViolation(null)).toBe('ACTOR_NOT_AN_OBJECT');
    expect(provenanceActorViolation(USER_ID)).toBe('ACTOR_NOT_AN_OBJECT');
    expect(provenanceActorViolation({ type: 'person', id: USER_ID })).toBe('ACTOR_TYPE_UNKNOWN');
    expect(provenanceActorViolation({ type: 'user', id: 'someone@example.test' })).toBe(
      'ACTOR_ID_INVALID',
    );
    expect(provenanceActorViolation({ type: 'user', id: USER_ID.toUpperCase() })).toBe(
      'ACTOR_ID_INVALID',
    );
  });
});

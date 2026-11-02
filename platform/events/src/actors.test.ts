import { describe, expect, test } from 'vitest';

import {
  ACTOR_TYPES,
  ACTOR_VIOLATION_CODES,
  SYSTEM_ACTORS,
  type SystemActorRegistry,
  actorViolation,
  removedEntries,
  systemActorId,
} from './actors.js';
import { ACTOR_CASES } from './testing.js';

const ANONYMOUS_ID = SYSTEM_ACTORS.entries[0]?.actor_id ?? '';
const JOB_ID = '4d2c1b1a-0c9e-4a7f-8e2b-00000000a0d1';

/** The real registry plus one fixture job, for the valid `system` case the real registry lacks. */
const withJob: SystemActorRegistry = {
  version: 2,
  entries: [
    ...SYSTEM_ACTORS.entries,
    {
      key: 'fixture-job',
      actor_id: JOB_ID,
      kind: 'job',
      owner: 'FIX-ID-001',
      since: 2,
      description: 'A fixture job of the actor unit tests.',
    },
  ],
};

describe('the ADR-0012 actor vocabulary', () => {
  test('R2: exactly user, system and anonymous; the mirror is frozen', () => {
    expect(ACTOR_TYPES).toEqual(['user', 'system', 'anonymous']);
    expect(Object.isFrozen(ACTOR_TYPES)).toBe(true);
    expect(Object.isFrozen(SYSTEM_ACTORS)).toBe(true);
    expect(Object.isFrozen(SYSTEM_ACTORS.entries)).toBe(true);
    expect(SYSTEM_ACTORS.entries.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  test('AC-07: every case of the shared table reports its violation, and only the valid ones pass', () => {
    const seen = new Set<string>();
    for (const actorCase of ACTOR_CASES) {
      expect(actorViolation(actorCase.type, actorCase.id), actorCase.name).toBe(
        actorCase.violation,
      );
      if (actorCase.violation !== undefined) seen.add(actorCase.violation);
    }
    // the four refusal classes of ADR-0012 Verification, and the type and id checks before them
    expect([...seen].sort()).toEqual([...ACTOR_VIOLATION_CODES].sort());
  });

  test('R4: a registered system actor of a kind other than anonymous is valid', () => {
    expect(actorViolation('system', JOB_ID, withJob)).toBeUndefined();
    expect(actorViolation('system', JOB_ID.toUpperCase(), withJob)).toBeUndefined();
    expect(actorViolation('system', JOB_ID)).toBe('ACTOR_SYSTEM_UNREGISTERED');
    expect(actorViolation('user', JOB_ID, withJob)).toBe('ACTOR_USER_REGISTERED');
    expect(actorViolation('anonymous', JOB_ID, withJob)).toBe('ACTOR_ANONYMOUS_MISMATCH');
    expect(actorViolation('system', ANONYMOUS_ID, withJob)).toBe('ACTOR_SYSTEM_ANONYMOUS');
  });

  test('a value that is not a string is refused, never thrown on', () => {
    for (const [type, id] of [
      [undefined, ANONYMOUS_ID],
      [null, ANONYMOUS_ID],
      [['user'], ANONYMOUS_ID],
      [{ toString: () => 'user' }, ANONYMOUS_ID],
    ] as const) {
      expect(actorViolation(type, id)).toBe('ACTOR_TYPE_UNKNOWN');
    }
    for (const id of [undefined, null, 42, '', ' ', `${ANONYMOUS_ID} `]) {
      expect(actorViolation('user', id)).toBe('ACTOR_ID_INVALID');
    }
  });

  test('systemActorId names a registry entry or throws', () => {
    expect(systemActorId('anonymous')).toBe(ANONYMOUS_ID);
    expect(systemActorId('fixture-job', withJob)).toBe(JOB_ID);
    expect(systemActorId('retention-expiry')).toBe('c4be69ce-95d0-43c4-a059-98de6da62645');
    expect(() => systemActorId('fixture-job')).toThrow(TypeError);
  });
});

describe('removedEntries (R7: append-only)', () => {
  const [anonymous, ...later] = SYSTEM_ACTORS.entries;
  if (anonymous === undefined) throw new Error('the registry has no entry');

  test('nothing is removed by an unchanged or an appended registry', () => {
    expect(removedEntries(SYSTEM_ACTORS, SYSTEM_ACTORS)).toEqual([]);
    expect(removedEntries(SYSTEM_ACTORS, withJob)).toEqual([]);
  });

  test('a dropped entry, a changed id, kind or since, or a renamed key is a removal', () => {
    const changed = (patch: Partial<typeof anonymous>): SystemActorRegistry => ({
      version: SYSTEM_ACTORS.version,
      entries: [{ ...anonymous, ...patch }, ...later],
    });
    expect(removedEntries(withJob, SYSTEM_ACTORS).map((entry) => entry.key)).toEqual([
      'fixture-job',
    ]);
    for (const patch of [
      { actor_id: JOB_ID },
      { kind: 'job' as const },
      { since: 2 },
      { key: 'anonymous-actor' },
    ]) {
      expect(removedEntries(SYSTEM_ACTORS, changed(patch)), JSON.stringify(patch)).toEqual([
        anonymous,
      ]);
    }
  });

  test('a changed owner or description is not a removal; the id keeps its meaning', () => {
    expect(
      removedEntries(SYSTEM_ACTORS, {
        version: SYSTEM_ACTORS.version,
        entries: [{ ...anonymous, owner: 'customer-identity', description: 'Reworded.' }, ...later],
      }),
    ).toEqual([]);
    expect(
      removedEntries(SYSTEM_ACTORS, {
        version: SYSTEM_ACTORS.version,
        entries: [{ ...anonymous, actor_id: anonymous.actor_id.toUpperCase() }, ...later],
      }),
    ).toEqual([]);
  });
});

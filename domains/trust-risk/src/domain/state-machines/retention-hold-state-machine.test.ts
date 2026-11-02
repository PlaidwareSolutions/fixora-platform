import { describe, expect, test } from 'vitest';

import type { RetentionHoldAggregate } from '../aggregates/retention-hold.js';
import { SYSTEM, TEST_REGISTRY, USER } from '../value-objects/fixtures.test-support.js';
import { APPROVER, AT, appError, day, nextId } from './lifecycle-fixtures.test-support.js';
import * as stateMachine from './retention-hold-state-machine.js';
import {
  RETENTION_HOLD_OPERATIONS,
  RETENTION_HOLD_TRANSITIONS,
  holdPlaced,
  placeHold,
  releaseHold,
} from './retention-hold-state-machine.js';

const SUBJECT = Object.freeze({ type: 'job_media', id: 'media-104' });
const PLACE_REASON = 'Claim C-104 under review';
const RELEASE_REASON = 'Claim C-104 closed';

function held(overrides: Partial<RetentionHoldAggregate> = {}): RetentionHoldAggregate {
  return Object.freeze({
    id: nextId(),
    subject: SUBJECT,
    kind: 'claim',
    state: 'ACTIVE',
    reason: PLACE_REASON,
    placedBy: USER,
    placedAt: day(-5),
    release: null,
    version: 1,
    createdAt: day(-5),
    updatedAt: day(-5),
    ...overrides,
  });
}

describe('AC-08: the RetentionHold state machine', () => {
  test('place and release are the only operations; RELEASED is terminal; nothing expires', () => {
    expect(RETENTION_HOLD_OPERATIONS).toEqual(['place', 'release']);
    expect(RETENTION_HOLD_TRANSITIONS).toEqual([
      { from: null, operation: 'place', to: 'ACTIVE' },
      { from: 'ACTIVE', operation: 'release', to: 'RELEASED' },
    ]);
    expect(RETENTION_HOLD_TRANSITIONS.filter(({ from }) => from === 'RELEASED')).toEqual([]);
    expect(Object.isFrozen(RETENTION_HOLD_TRANSITIONS)).toBe(true);
    // no expiry, duration or automatic transition is exported
    expect(
      Object.keys(stateMachine).filter((name) => /expir|duration|until|auto|sweep/i.test(name)),
    ).toEqual([]);
  });

  test('place: kind, subject and reason give a hold to insert, placed at the given time, with no expiry', () => {
    const hold = placeHold({
      subject: SUBJECT,
      kind: 'legal',
      reason: PLACE_REASON,
      placedBy: USER,
      at: AT,
    });
    expect(hold).toEqual({
      subject: SUBJECT,
      kind: 'legal',
      reason: PLACE_REASON,
      placedBy: USER,
      placedAt: AT,
    });
    expect(Object.isFrozen(hold)).toBe(true);
    for (const key of ['expiresAt', 'duration', 'expiry', 'until'])
      expect(hold).not.toHaveProperty(key);
  });

  test.each([undefined, '', '   ', 'r'.repeat(1001), 'line\nbreak'])(
    'place with reason %j is RISK_TRANSITION_REASON_REQUIRED',
    (reason) => {
      const error = appError(() =>
        placeHold({ subject: SUBJECT, kind: 'claim', reason, placedBy: USER, at: AT }),
      );
      expect(error.code).toBe('RISK_TRANSITION_REASON_REQUIRED');
    },
  );

  test('place with a malformed subject or kind stays a TypeError (FIX-RISK-001 deviation 4)', () => {
    expect(() =>
      placeHold({
        subject: { type: 'Job', id: '1' },
        kind: 'claim',
        reason: PLACE_REASON,
        placedBy: USER,
        at: AT,
      }),
    ).toThrow(TypeError);
    expect(() =>
      placeHold({
        subject: SUBJECT,
        kind: 'regulatory',
        reason: PLACE_REASON,
        placedBy: USER,
        at: AT,
      }),
    ).toThrow(TypeError);
  });

  test('place and release by a system actor are RISK_ACTOR_NOT_PERMITTED (holds are placed by a person)', () => {
    const options = { registry: TEST_REGISTRY, retireSystemActors: [SYSTEM.id] };
    expect(
      appError(() =>
        placeHold(
          { subject: SUBJECT, kind: 'claim', reason: PLACE_REASON, placedBy: SYSTEM, at: AT },
          options,
        ),
      ).details,
    ).toEqual({ operation: 'place', actorType: 'system' });
    expect(
      appError(() =>
        releaseHold(held(), { releasedBy: SYSTEM, at: AT, reason: RELEASE_REASON }, options),
      ).details,
    ).toEqual({ operation: 'release', actorType: 'system' });
  });

  test('the placed record carries the hold, its subject and reason for the audit row', () => {
    const hold = held();
    expect(holdPlaced(hold, AT)).toEqual({
      operation: 'place',
      holdId: hold.id,
      kind: 'claim',
      subject: SUBJECT,
      before: null,
      after: 'ACTIVE',
      reason: PLACE_REASON,
      actor: USER,
      at: AT,
    });
  });

  test('release with a reason: ACTIVE -> RELEASED with the release record and the expected version', () => {
    const hold = held({ version: 4 });
    const { changes, record } = releaseHold(hold, {
      releasedBy: APPROVER,
      at: AT,
      reason: RELEASE_REASON,
    });
    expect(changes).toEqual({
      id: hold.id,
      version: 4,
      state: 'RELEASED',
      release: { releasedBy: APPROVER, releasedAt: AT, reason: RELEASE_REASON },
    });
    expect(record).toEqual({
      operation: 'release',
      holdId: hold.id,
      kind: 'claim',
      subject: SUBJECT,
      before: 'ACTIVE',
      after: 'RELEASED',
      reason: RELEASE_REASON,
      actor: APPROVER,
      at: AT,
    });
    expect(Object.isFrozen(changes)).toBe(true);
    expect(Object.isFrozen(record)).toBe(true);
  });

  test('a release stamped before the placement (clock skew) is recorded at the placement instant', () => {
    const hold = held({ placedAt: AT });
    const early = new Date(AT.getTime() - 50);
    const { changes, record } = releaseHold(hold, {
      releasedBy: APPROVER,
      at: early,
      reason: RELEASE_REASON,
    });
    expect(changes.release?.releasedAt).toEqual(AT);
    expect(record.at).toEqual(AT);
    // a release at or after the placement keeps its own time
    const later = new Date(AT.getTime() + 1);
    expect(
      releaseHold(hold, { releasedBy: APPROVER, at: later, reason: RELEASE_REASON }).record.at,
    ).toEqual(later);
    expect(
      releaseHold(hold, { releasedBy: APPROVER, at: AT, reason: RELEASE_REASON }).record.at,
    ).toEqual(AT);
  });

  test('a second release is RETENTION_HOLD_TRANSITION_INVALID, before the reason is read', () => {
    const released = held({
      state: 'RELEASED',
      release: { releasedBy: APPROVER, releasedAt: day(-1), reason: RELEASE_REASON },
    });
    for (const reason of [RELEASE_REASON, undefined]) {
      const error = appError(() => releaseHold(released, { releasedBy: USER, at: AT, reason }));
      expect(error.code).toBe('RETENTION_HOLD_TRANSITION_INVALID');
      expect(error.status).toBe(409);
      expect(error.details).toEqual({ from: 'RELEASED', operation: 'release' });
    }
  });

  test.each([undefined, '', ' ', 'r'.repeat(1001), 'tab\there'])(
    'release with reason %j is RISK_TRANSITION_REASON_REQUIRED',
    (reason) => {
      expect(appError(() => releaseHold(held(), { releasedBy: USER, at: AT, reason })).code).toBe(
        'RISK_TRANSITION_REASON_REQUIRED',
      );
    },
  );

  test('no error carries the subject or a reason', () => {
    const error = appError(() =>
      releaseHold(
        held({
          state: 'RELEASED',
          release: { releasedBy: USER, releasedAt: day(-1), reason: RELEASE_REASON },
        }),
        {
          releasedBy: USER,
          at: AT,
          reason: RELEASE_REASON,
        },
      ),
    );
    const serialised = JSON.stringify(error);
    for (const text of [SUBJECT.id, RELEASE_REASON, PLACE_REASON])
      expect(serialised).not.toContain(text);
  });
});

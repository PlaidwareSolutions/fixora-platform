import { describe, expect, test } from 'vitest';

import { SYSTEM, TEST_REGISTRY, USER } from '../value-objects/fixtures.test-support.js';
import {
  MAX_HOLD_REASON_LENGTH,
  RETENTION_HOLD_KINDS,
  RETENTION_HOLD_STATES,
  isRetentionHoldKind,
  isRetentionHoldState,
  newRetentionHold,
  retentionHoldRelease,
} from './retention-hold.js';

const input = {
  subject: { type: 'job_media', id: 'b7c1-media' },
  kind: 'claim',
  reason: 'Claim C-104 under review',
  placedBy: USER,
};

describe('D9: retention holds', () => {
  test('kinds are legal and claim (FD-14 statement 5); states ACTIVE and RELEASED', () => {
    expect(RETENTION_HOLD_KINDS).toEqual(['legal', 'claim']);
    expect(RETENTION_HOLD_STATES).toEqual(['ACTIVE', 'RELEASED']);
    for (const kind of ['LEGAL', 'Claim', 'regulatory', ''])
      expect(isRetentionHoldKind(kind)).toBe(false);
    for (const state of ['active', 'EXPIRED', '']) expect(isRetentionHoldState(state)).toBe(false);
  });

  test('a valid hold is frozen; no expiry, duration or default period exists', () => {
    const hold = newRetentionHold(input);
    expect(hold).toEqual(input);
    expect(Object.isFrozen(hold)).toBe(true);
    for (const key of ['expiresAt', 'duration', 'expiry', 'until']) {
      expect(hold).not.toHaveProperty(key);
    }
    const placedAt = new Date('2026-11-02T00:00:00Z');
    expect(newRetentionHold({ ...input, placedAt }).placedAt).toEqual(placedAt);
  });

  test('the reason is 1 to 1,000 characters, not blank, with no control character', () => {
    expect(MAX_HOLD_REASON_LENGTH).toBe(1000);
    expect(newRetentionHold({ ...input, reason: 'r' }).reason).toBe('r');
    expect(newRetentionHold({ ...input, reason: 'r'.repeat(1000) }).reason).toHaveLength(1000);
    for (const reason of ['', '   ', 'r'.repeat(1001), 'line one\nline two', 'tab\there']) {
      let message = '';
      try {
        newRetentionHold({ ...input, reason });
      } catch (error) {
        expect(error).toBeInstanceOf(TypeError);
        message = (error as TypeError).message;
      }
      expect(message).toMatch(/^reason must be/);
      // the reason itself is never echoed
      if (reason.trim() !== '') expect(message).not.toContain(reason);
    }
  });

  test('the subject uses the PolicySubject bounds; the kind is closed', () => {
    expect(() => newRetentionHold({ ...input, subject: { type: 'Job', id: '1' } })).toThrow(
      /^subject must be/,
    );
    expect(() => newRetentionHold({ ...input, subject: { type: 'job', id: '' } })).toThrow(
      /^subject must be/,
    );
    expect(() => newRetentionHold({ ...input, kind: 'LEGAL' })).toThrow(/^kind must be one of/);
  });

  test('D10: the placing actor is user or a registered system actor', () => {
    expect(() => newRetentionHold({ ...input, placedBy: SYSTEM })).toThrow(
      'placedBy: ACTOR_SYSTEM_UNREGISTERED',
    );
    expect(newRetentionHold({ ...input, placedBy: SYSTEM }, TEST_REGISTRY).placedBy).toEqual(
      SYSTEM,
    );
  });

  test('a release checks its actor, time and reason with the hold reason bounds', () => {
    const releasedAt = new Date('2026-11-03T00:00:00Z');
    expect(retentionHoldRelease({ releasedBy: USER, releasedAt, reason: 'Claim closed' })).toEqual({
      releasedBy: USER,
      releasedAt,
      reason: 'Claim closed',
    });
    expect(() => retentionHoldRelease({ releasedBy: USER, releasedAt, reason: ' ' })).toThrow(
      /^release reason must be/,
    );
    expect(() =>
      retentionHoldRelease({ releasedBy: SYSTEM, releasedAt, reason: 'Claim closed' }),
    ).toThrow('releasedBy: ACTOR_SYSTEM_UNREGISTERED');
    expect(() =>
      retentionHoldRelease({ releasedBy: USER, releasedAt: new Date('x'), reason: 'ok' }),
    ).toThrow('releasedAt must be a valid Date');
  });
});

import { describe, expect, test } from 'vitest';

import {
  INVITATION_OPERATIONS,
  INVITATION_TRANSITIONS,
  acceptHouseholdInvitation,
  expireHouseholdInvitation,
  markInvitationSent,
  revokeHouseholdInvitation,
  transitionInvitation,
} from './invitation.js';
import {
  INVITATION_STATUSES,
  type HouseholdInvitationState,
  type InvitationStatus,
} from '../aggregates/household.js';

/** FIX-ID-003 AC-01 and AC-08 for the Household invitation machine (D1, D5). */

const D1: Readonly<Record<string, readonly [readonly InvitationStatus[], InvitationStatus]>> = {
  MarkInvitationSent: [['CREATED'], 'SENT'],
  AcceptHouseholdInvitation: [['SENT'], 'ACCEPTED'],
  ExpireHouseholdInvitation: [['SENT'], 'EXPIRED'],
  RevokeHouseholdInvitation: [['CREATED', 'SENT'], 'REVOKED'],
};

const SENT_AT = new Date('2026-11-01T10:00:00.000Z');
const EXPIRES_AT = new Date('2026-11-08T10:00:00.000Z');
const BEFORE_EXPIRY = new Date('2026-11-02T10:00:00.000Z');
const AFTER_EXPIRY = new Date('2026-11-09T10:00:00.000Z');
const ACCEPTOR = '00000000-0000-4000-8000-0000000000aa';

const invitationAt = (status: InvitationStatus, expiresAt: Date | null = EXPIRES_AT) =>
  Object.freeze({
    id: '00000000-0000-4000-8000-000000000010',
    status,
    expiresAt,
    sentAt: status === 'CREATED' ? null : SENT_AT,
    acceptedAt: status === 'ACCEPTED' ? SENT_AT : null,
    acceptedByUserId: status === 'ACCEPTED' ? ACCEPTOR : null,
    revokedAt: status === 'REVOKED' ? SENT_AT : null,
  }) satisfies HouseholdInvitationState;

/** The `now` that makes each operation's time condition hold. */
const nowFor = (operation: string): Date =>
  operation === 'ExpireHouseholdInvitation' ? AFTER_EXPIRY : BEFORE_EXPIRY;

describe('FIX-ID-003 Household invitation state machine', () => {
  test('the module table is the requirement table', () => {
    for (const [operation, [from, to]] of Object.entries(D1)) {
      const rule = INVITATION_TRANSITIONS[operation as keyof typeof INVITATION_TRANSITIONS];
      expect([rule.from, rule.to]).toEqual([from, to]);
    }
    expect(Object.keys(INVITATION_TRANSITIONS)).toEqual(Object.keys(D1));
  });

  const cases = INVITATION_OPERATIONS.flatMap((operation) =>
    INVITATION_STATUSES.map((status) => ({ operation, status })),
  );

  test.each(cases)('AC-01/AC-08: $operation from $status', ({ operation, status }) => {
    const [from, to] = D1[operation] ?? [[], 'CREATED'];
    const now = nowFor(operation);
    const result = transitionInvitation(invitationAt(status), operation, {
      now,
      acceptedByUserId: ACCEPTOR,
    });
    if (from.includes(status)) {
      expect(result.outcome).toBe('changed');
      if (result.outcome !== 'changed') return;
      expect(result.state.status).toBe(to);
      expect(result.state.sentAt).toEqual(to === 'SENT' ? now : invitationAt(status).sentAt);
      expect(result.state.acceptedAt).toEqual(to === 'ACCEPTED' ? now : null);
      expect(result.state.acceptedByUserId).toBe(to === 'ACCEPTED' ? ACCEPTOR : null);
      expect(result.state.revokedAt).toEqual(to === 'REVOKED' ? now : null);
    } else {
      expect(result.outcome).toBe('refused');
      if (result.outcome !== 'refused') return;
      expect(result.error.code).toBe('IDENTITY_TRANSITION_NOT_ALLOWED');
      expect(result.error.details).toEqual({
        machine: 'household_invitation',
        operation,
        current_state: status,
      });
      expect(result.alreadyInState).toBe(status === to);
    }
  });

  test('AC-08: an invitation is accepted once, and never after EXPIRED or REVOKED', () => {
    for (const status of ['ACCEPTED', 'EXPIRED', 'REVOKED'] as const) {
      const result = acceptHouseholdInvitation(invitationAt(status), {
        now: BEFORE_EXPIRY,
        acceptedByUserId: ACCEPTOR,
      });
      expect(result.outcome === 'refused' && result.error.code).toBe(
        'IDENTITY_TRANSITION_NOT_ALLOWED',
      );
    }
  });

  test('D5: acceptance at or after expires_at, or with none (OD-ID-002-01), is IDENTITY_INVITATION_NOT_VALID', () => {
    for (const [now, expiresAt] of [
      [EXPIRES_AT, EXPIRES_AT],
      [AFTER_EXPIRY, EXPIRES_AT],
      [BEFORE_EXPIRY, null],
    ] as const) {
      const result = acceptHouseholdInvitation(invitationAt('SENT', expiresAt), {
        now,
        acceptedByUserId: ACCEPTOR,
      });
      expect(result.outcome === 'refused' && result.error.code).toBe(
        'IDENTITY_INVITATION_NOT_VALID',
      );
    }
  });

  test('D5: expiry before expires_at, or with none, is IDENTITY_INVITATION_NOT_EXPIRED; at expires_at it expires', () => {
    for (const [now, expiresAt] of [
      [BEFORE_EXPIRY, EXPIRES_AT],
      [AFTER_EXPIRY, null],
    ] as const) {
      const result = expireHouseholdInvitation(invitationAt('SENT', expiresAt), { now });
      expect(result.outcome === 'refused' && result.error.code).toBe(
        'IDENTITY_INVITATION_NOT_EXPIRED',
      );
    }
    expect(expireHouseholdInvitation(invitationAt('SENT'), { now: EXPIRES_AT }).outcome).toBe(
      'changed',
    );
  });

  test('named functions and a CREATED revocation keeps no sent_at', () => {
    expect(markInvitationSent(invitationAt('CREATED'), { now: SENT_AT }).outcome).toBe('changed');
    const revoked = revokeHouseholdInvitation(invitationAt('CREATED'), { now: SENT_AT });
    expect(revoked.outcome === 'changed' && revoked.state.sentAt).toBeNull();
    expect(() =>
      markInvitationSent(invitationAt('CREATED'), { now: new Date(Number.NaN) }),
    ).toThrow(TypeError);
  });
});

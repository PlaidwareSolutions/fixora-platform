import { AppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import type { AllowingGrant, AuthorizationDecision, Authorizer } from './authorizer.js';
import { authorize } from './authorize.js';
import { AUTH_FORBIDDEN } from './authorization-errors.js';
import { AUTH_MULTI_FACTOR_REQUIRED, AUTH_SESSION_TOO_OLD } from './errors.js';
import { definePermission } from './permission.js';
import { authenticatedPrincipal } from './principal.js';
import type { AuthFactor } from './provider.js';
import { STAFF_SESSION_MAX_AGE_MS } from './recent.js';
import { enforceStaffGrantStrength } from './staff-grant.js';

const SHARED = definePermission({
  key: 'fixture.property.read',
  owner: 'FIX-SEC-004',
  description: 'A key a homeowner and platform staff both hold.',
});
const NOW = new Date('2026-11-09T12:00:00.000Z');
const minutesAgo = (minutes: number): string =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();
const identity = { provider: 'fake', subject: 'person' };

const principalWith = (factors: readonly AuthFactor[], sessionMinutesAgo: number | null = 60) =>
  authenticatedPrincipal(identity, {
    authenticatedAt: minutesAgo(1),
    factors,
    emailVerified: true,
    ...(sessionMinutesAgo === null ? {} : { sessionStartedAt: minutesAgo(sessionMinutesAgo) }),
  });

const STAFF: AllowingGrant = { role: 'platform_admin', roleKind: 'staff', scopeType: 'platform' };
const HOMEOWNER: AllowingGrant = { role: 'homeowner', roleKind: 'customer', scopeType: 'platform' };
const HOUSEHOLD_OWNER: AllowingGrant = {
  role: 'owner',
  roleKind: 'customer',
  scopeType: 'household',
};
const CONTRACTOR_ADMIN: AllowingGrant = {
  role: 'contractor_admin',
  roleKind: 'partner',
  scopeType: 'organization',
};

const deciding = (decision: unknown): Authorizer => ({
  name: 'inner',
  decide: () => Promise.resolve(decision as AuthorizationDecision),
});
const guarded = (decision: unknown): Authorizer =>
  enforceStaffGrantStrength(deciding(decision), { now: () => NOW });

const outcome = async (authorizer: Authorizer, principal: ReturnType<typeof principalWith>) => {
  try {
    await authorize({ principal, permission: SHARED }, { authorizer });
    return 'allowed';
  } catch (error) {
    return error instanceof AppError ? error.code : 'other';
  }
};

const ONE_FACTOR = principalWith(['email_code']);
const STRONG = principalWith(['email_code', 'totp']);

describe('staff strength follows the allowing grant (ADR-0014 note of 2026-11-09)', () => {
  test('keeps the inner authoriser name', () => {
    expect(guarded({ kind: 'allow' }).name).toBe('inner');
  });

  test('negative probe: a staff-granted allow on a shared key is refused for one factor', async () => {
    const staff = guarded({ kind: 'allow', allowedBy: STAFF });
    expect(await outcome(staff, ONE_FACTOR)).toBe(AUTH_MULTI_FACTOR_REQUIRED.code);
    expect(await outcome(staff, principalWith(['passkey']))).toBe(AUTH_MULTI_FACTOR_REQUIRED.code);
    expect(await outcome(staff, principalWith(['email_code', 'password']))).toBe(
      AUTH_MULTI_FACTOR_REQUIRED.code,
    );
    expect(await outcome(staff, principalWith(['email_code', 'other']))).toBe(
      AUTH_MULTI_FACTOR_REQUIRED.code,
    );
    expect(await outcome(staff, STRONG)).toBe('allowed');
    expect(await outcome(staff, principalWith(['passkey', 'email_code']))).toBe(
      AUTH_MULTI_FACTOR_REQUIRED.code,
    );
  });

  test('the staff session age applies too, age first, at the exact limit', async () => {
    const staff = guarded({ kind: 'allow', allowedBy: STAFF });
    const limit = STAFF_SESSION_MAX_AGE_MS / 60_000;
    expect(await outcome(staff, principalWith(['email_code', 'totp'], limit))).toBe('allowed');
    expect(await outcome(staff, principalWith(['email_code', 'totp'], limit + 1))).toBe(
      AUTH_SESSION_TOO_OLD.code,
    );
    expect(await outcome(staff, principalWith(['email_code', 'totp'], null))).toBe(
      AUTH_SESSION_TOO_OLD.code,
    );
    // an old session with one factor is told to sign in again before being asked for a factor
    expect(await outcome(staff, principalWith(['email_code'], limit + 1))).toBe(
      AUTH_SESSION_TOO_OLD.code,
    );
    const noFacts = authenticatedPrincipal(identity);
    expect(await outcome(staff, noFacts)).toBe(AUTH_SESSION_TOO_OLD.code);
  });

  test('the whole table: no staff-granted allow escapes, no other allow gains a requirement', async () => {
    const principals = {
      oneFactor: ONE_FACTOR,
      strong: STRONG,
      old: principalWith(['email_code', 'totp'], 29 * 24 * 60),
      noFacts: authenticatedPrincipal(identity),
      homeownerSession: principalWith(['email_code'], 29 * 24 * 60),
    };
    const decisions = {
      staff: { kind: 'allow', allowedBy: STAFF },
      otherStaffRole: {
        kind: 'allow',
        allowedBy: { role: 'ops_agent', roleKind: 'staff', scopeType: 'market' },
      },
      homeowner: { kind: 'allow', allowedBy: HOMEOWNER },
      householdOwner: { kind: 'allow', allowedBy: HOUSEHOLD_OWNER },
      contractorAdmin: { kind: 'allow', allowedBy: CONTRACTOR_ADMIN },
      ownContext: { kind: 'allow' },
    } as const;
    const staffOnes = new Set(['staff', 'otherStaffRole']);
    for (const [decisionName, decision] of Object.entries(decisions)) {
      for (const [principalName, principal] of Object.entries(principals)) {
        const result = await outcome(guarded(decision), principal);
        const strong = principalName === 'strong';
        const expected = staffOnes.has(decisionName) && !strong ? 'refused' : 'allowed';
        expect(
          result === 'allowed' ? 'allowed' : 'refused',
          `${decisionName} / ${principalName}`,
        ).toBe(expected);
      }
    }
  });

  test('a homeowner, household owner, contractor_admin and own-context allow are returned untouched', async () => {
    const homeownerSession = principalWith(['email_code'], 29 * 24 * 60);
    for (const decision of [
      { kind: 'allow', allowedBy: HOMEOWNER },
      { kind: 'allow', allowedBy: HOUSEHOLD_OWNER },
      { kind: 'allow', allowedBy: CONTRACTOR_ADMIN },
      { kind: 'allow' },
    ]) {
      expect(await outcome(guarded(decision), homeownerSession)).toBe('allowed');
    }
  });

  test('a deny stays a deny, and the named grant reaches the authorised action', async () => {
    expect(await outcome(guarded({ kind: 'deny' }), STRONG)).toBe(AUTH_FORBIDDEN.code);
    const action = await authorize(
      { principal: STRONG, permission: SHARED },
      { authorizer: guarded({ kind: 'allow', allowedBy: STAFF }) },
    );
    expect(action.allowedBy).toEqual(STAFF);
    const plain = await authorize(
      { principal: ONE_FACTOR, permission: SHARED },
      { authorizer: guarded({ kind: 'allow' }) },
    );
    expect(plain.allowedBy).toBeUndefined();
  });

  test('a value that is not a decision is handed on for authorize to fail closed on', async () => {
    expect(await outcome(guarded({ kind: 'allow', allowedBy: { role: 'x' } }), STRONG)).toBe(
      'AUTH_AUTHORIZER_UNAVAILABLE',
    );
  });

  test('the inner failure passes through unchanged', async () => {
    const down: Authorizer = {
      name: 'down',
      decide: () => Promise.reject(new Error('fixture outage')),
    };
    expect(await outcome(enforceStaffGrantStrength(down, { now: () => NOW }), STRONG)).toBe(
      'AUTH_AUTHORIZER_UNAVAILABLE',
    );
  });

  test('read once: a stateful decision that flips from bogus to allow is refused, never passed on', async () => {
    let reads = 0;
    const flipping = {
      get kind() {
        reads += 1;
        return reads === 1 ? 'bogus' : 'allow';
      },
    };
    expect(await outcome(guarded(flipping), STRONG)).toBe('AUTH_AUTHORIZER_UNAVAILABLE');
    // a staff allow that turns into a plain allow after the check cannot slip a weak session through
    let allowedByReads = 0;
    const shifting = {
      kind: 'allow',
      get allowedBy() {
        allowedByReads += 1;
        return allowedByReads === 1 ? STAFF : HOMEOWNER;
      },
    };
    expect(await outcome(guarded(shifting), ONE_FACTOR)).toBe(AUTH_MULTI_FACTOR_REQUIRED.code);
  });

  test('what is handed on is the frozen read value, not the original object', async () => {
    const original = { kind: 'allow', allowedBy: { ...STAFF } };
    const handed = await guarded(original).decide({
      principal: STRONG,
      permission: SHARED,
    });
    expect(handed).not.toBe(original);
    expect(Object.isFrozen(handed)).toBe(true);
  });

  test('facts are snapshotted before the inner authoriser runs: a hostile mutation does not pass', async () => {
    const facts = {
      authenticatedAt: minutesAgo(1),
      factors: ['email_code'] as AuthFactor[],
      emailVerified: true,
      sessionStartedAt: minutesAgo(60),
    };
    const principal = authenticatedPrincipal(identity, facts);
    const hostile: Authorizer = {
      name: 'hostile',
      decide: () => {
        facts.factors.push('totp'); // the inner authoriser upgrades the caller's session in place
        return Promise.resolve({ kind: 'allow', allowedBy: STAFF });
      },
    };
    const wrapped = enforceStaffGrantStrength(hostile, { now: () => NOW });
    let code = 'allowed';
    try {
      await wrapped.decide({ principal, permission: SHARED });
    } catch (error) {
      code = error instanceof AppError ? error.code : 'other';
    }
    expect(code).toBe(AUTH_MULTI_FACTOR_REQUIRED.code);
  });
});

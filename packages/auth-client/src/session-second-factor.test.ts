import { describe, expect, it } from 'vitest';

import { NO_ORIGINS, type SecondFactorPort, type SignInProvider } from './port.js';
import { createSessionController } from './session.js';

/** FIX-SEC-004 Part 3: the session controller's second-factor calls (D11). */
function provider(secondFactor?: SecondFactorPort): SignInProvider {
  return {
    name: 'scripted',
    methods: ['fixture'],
    oauthProviders: [],
    contentSecurityOrigins: NO_ORIGINS,
    restore: () => Promise.resolve('signed_in'),
    signIn: () => Promise.resolve({ kind: 'signed_in' }),
    credential: () => Promise.resolve('a.b.c'),
    signOut: () => Promise.resolve(),
    ...(secondFactor === undefined ? {} : { secondFactor }),
  };
}

const PORT: SecondFactorPort = {
  status: () => Promise.resolve('enrolled'),
  startEnrolment: () =>
    Promise.resolve({ kind: 'started', enrolment: { secret: 'S', recoveryCodes: [] } }),
  confirmEnrolment: () => Promise.resolve({ kind: 'verified' }),
  challenge: (code) =>
    code === '123456'
      ? Promise.resolve({ kind: 'verified' })
      : Promise.reject(new Error('the provider threw')),
};

describe('the session controller second factor', () => {
  it('passes the calls through for a signed-in person', async () => {
    const session = createSessionController({ provider: provider(PORT) });
    await session.restore();
    expect(session.offersSecondFactor).toBe(true);
    expect(await session.secondFactorStatus()).toBe('enrolled');
    expect(await session.startSecondFactorEnrolment()).toMatchObject({ kind: 'started' });
    expect(await session.confirmSecondFactorEnrolment('123456')).toEqual({ kind: 'verified' });
    expect(await session.challengeSecondFactor('123456')).toEqual({ kind: 'verified' });
  });

  it('a provider that throws is unavailable, never a pass', async () => {
    const session = createSessionController({ provider: provider(PORT) });
    await session.restore();
    expect(await session.challengeSecondFactor('000000')).toEqual({
      kind: 'failed',
      reason: 'unavailable',
    });
  });

  it('refuses before a sign-in, and when the provider has no second factor', async () => {
    const before = createSessionController({ provider: provider(PORT) });
    expect(await before.secondFactorStatus()).toBe('unknown');
    expect(await before.challengeSecondFactor('123456')).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
    const none = createSessionController({ provider: provider() });
    await none.restore();
    expect(none.offersSecondFactor).toBe(false);
    expect(await none.secondFactorStatus()).toBe('unknown');
    expect(await none.startSecondFactorEnrolment()).toEqual({
      kind: 'failed',
      reason: 'not_supported',
    });
  });
});

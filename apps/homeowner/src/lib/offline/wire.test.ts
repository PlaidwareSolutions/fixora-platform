import { createSessionController } from '@fixora/auth-client';
import { describe, expect, it } from 'vitest';

import { scriptedProvider } from '../test-services';
import { wireKeptReads } from './wire';

/**
 * FIX-HO-019 plan D-9, acceptance criterion 3 (T-WI-*): the real session controller ends the
 * session in each way it can; every one of them clears the kept reads, and an unreachable provider
 * does not.
 */

function wired(provider = scriptedProvider()) {
  const session = createSessionController({ provider });
  let clears = 0;
  const unwire = wireKeptReads(session, {
    clear: () => {
      clears += 1;
      return Promise.resolve();
    },
  });
  return { session, cleared: () => clears, unwire };
}

describe('kept reads clear when the session that fetched them ends', () => {
  it('T-WI-1 the person signs out', async () => {
    const { session, cleared } = wired();
    await session.restore();
    expect(cleared()).toBe(0);
    await session.signOut();
    expect(cleared()).toBeGreaterThan(0);
  });

  it('T-WI-2 another person arrives on the tab (the sign-out cleanups run)', async () => {
    let subject = 'first';
    const { session, cleared } = wired(scriptedProvider({ subject: () => subject }));
    await session.restore();
    subject = 'second';
    await session.signIn({
      method: 'email_code',
      email: 'a@example.test',
      code: '123456',
    } as never);
    expect(cleared()).toBeGreaterThan(0);
  });

  it('T-WI-3 a restore finds no session (expired, capped, or signed out in another tab)', async () => {
    const { session, cleared } = wired(
      scriptedProvider({ restore: () => Promise.resolve('signed_out') }),
    );
    await session.restore();
    expect(cleared()).toBeGreaterThan(0);
  });

  it('T-WI-4 the API refuses the session (session expired)', async () => {
    const { session, cleared } = wired();
    await session.restore();
    session.markExpired();
    expect(session.getState().status).toBe('session_expired');
    expect(cleared()).toBeGreaterThan(0);
  });

  it('T-WI-5 the provider cannot be reached: nothing is decided, nothing is cleared', async () => {
    const { session, cleared } = wired(
      scriptedProvider({ restore: () => Promise.resolve('unavailable') }),
    );
    await session.restore();
    expect(session.getState().status).toBe('unavailable');
    expect(cleared()).toBe(0);
  });

  it('T-WI-6 the unwiring stops the clears', async () => {
    const { session, cleared, unwire } = wired();
    await session.restore();
    unwire();
    await session.signOut();
    expect(cleared()).toBe(0);
  });
});

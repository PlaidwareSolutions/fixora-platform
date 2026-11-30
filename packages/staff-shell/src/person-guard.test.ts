import { describe, expect, it } from 'vitest';

import { createDraftStore } from './drafts.js';
import { guardDrafts } from './person-guard.js';
import { scriptedProvider, testServices } from './test-support.js';

/**
 * Drafts and people through the real session controller (FIX-OPSW-005 AC-11, minor 13): the same
 * person keeps what was typed over an ended session; a different person never sees it; an unknown
 * person fails closed; sign-out drops it.
 */
const request = { method: 'email_code', step: 'confirm', code: '1' } as const;

async function setup(people: (string | undefined)[]) {
  let at = 0;
  let current: string | undefined = people[0];
  const parts = testServices(
    scriptedProvider({
      restore: () => Promise.resolve('signed_in'),
      signIn: () => {
        at += 1;
        current = people[at];
        return Promise.resolve({ kind: 'signed_in' as const });
      },
      subject: () => current,
    }),
  );
  await parts.session.restore();
  const drafts = createDraftStore(() => parts.session.getState().epoch ?? 0);
  guardDrafts(parts.session, parts.services.provider, drafts);
  drafts.set('review-a:note', 'typed by the first person');
  return { ...parts, drafts };
}

describe('drafts across an ended session', () => {
  it('the same person keeps what was typed', async () => {
    const { session, drafts } = await setup(['user-a', 'user-a']);
    session.markExpired();
    await session.signIn(request);
    expect(drafts.get('review-a:note')).toBe('typed by the first person');
  });

  it('a different person never sees it: the store reads another epoch as empty (the guard is not needed for this)', async () => {
    const { session, drafts } = await setup(['user-a', 'user-b']);
    session.markExpired();
    await session.signIn(request);
    expect(drafts.get('review-a:note')).toBeUndefined();
    // the session moved to a new epoch, which is what hides the first person's text
    expect(session.getState().epoch).toBe(1);
  });

  it('an unknown person after the session ended fails closed (minor 13; break B13b)', async () => {
    const { session, drafts } = await setup(['user-a', undefined]);
    session.markExpired();
    await session.signIn(request);
    // the controller fails closed too since FIX-AUTH-CLIENT-RENEWAL-SUBJECT (a new epoch); the app
    // drops its own copies either way
    expect(session.getState()).toEqual({ status: 'signed_in', epoch: 1 });
    expect(drafts.get('review-a:note')).toBeUndefined();
  });

  it('a person who was never named is treated as unknown', async () => {
    const { session, drafts } = await setup([undefined, 'user-a']);
    session.markExpired();
    await session.signIn(request);
    expect(drafts.get('review-a:note')).toBeUndefined();
  });
});

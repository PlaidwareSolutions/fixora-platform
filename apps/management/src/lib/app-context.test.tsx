import { describe, expect, it } from 'vitest';

import { build } from './app-context';
import { CONFIGURED } from './test-services';

/**
 * The composition root's wiring (FIX-OPSW-005 AC-11): the sign-out cleanup and the person guard are
 * connected to the real session controller built by `build`. Deleting either line there fails a test.
 * The development fixture adapter has no `subject()`, so with it drafts never survive an ended
 * session (development only; the identity provider names the person).
 */
describe('build: what typed text does at sign-out and at an ended session', () => {
  it('an explicit sign-out drops every draft (the wiring in build, not a cleanup the test registers)', async () => {
    const { session, drafts } = build(CONFIGURED);
    await session.restore();
    drafts.set('policy-a:note', 'typed');
    expect(drafts.get('policy-a:note')).toBe('typed');
    await session.signOut();
    expect(drafts.get('policy-a:note')).toBeUndefined();
  });

  it('an ended session over a provider that names no person drops the drafts at the next sign-in (fixture adapter)', async () => {
    const { session, drafts, provider } = build(CONFIGURED);
    // the fixture adapter names its person only by a minted uuid token; this token names nobody
    expect(provider.subject?.()).toBeUndefined();
    expect(
      (await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const)).kind,
    ).toBe('signed_in');
    drafts.set('policy-a:note', 'typed');
    session.markExpired();
    await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const);
    expect(drafts.get('policy-a:note')).toBeUndefined();
  });

  it('the recent sign-in notice is dropped once the person is signed in again (FIX-MGMT-001 D10)', async () => {
    const { session, notices } = build(CONFIGURED);
    await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const);
    notices.raise('recent_sign_in_required');
    session.markExpired();
    expect(notices.has('recent_sign_in_required')).toBe(true);
    await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const);
    expect(notices.has('recent_sign_in_required')).toBe(false);
  });
});

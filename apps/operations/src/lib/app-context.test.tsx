import { afterEach, describe, expect, it, vi } from 'vitest';

import { build } from './app-context';
import { PAYOUT_ID, PERSON_ID } from './payments/fixtures';
import { RELEASE_KEYS_ITEM, releaseKeys } from './payments/release-keys';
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
    drafts.set('review-a:note', 'typed');
    expect(drafts.get('review-a:note')).toBe('typed');
    await session.signOut();
    expect(drafts.get('review-a:note')).toBeUndefined();
  });

  it('an ended session over a provider that names no person drops the drafts at the next sign-in (fixture adapter)', async () => {
    const { session, drafts, provider } = build(CONFIGURED);
    // the fixture adapter names its person only by a minted uuid token; this token names nobody
    expect(provider.subject?.()).toBeUndefined();
    expect(
      (await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const)).kind,
    ).toBe('signed_in');
    drafts.set('review-a:note', 'typed');
    session.markExpired();
    await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const);
    expect(drafts.get('review-a:note')).toBeUndefined();
  });
});

describe('build: a sign-out in another tab', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ends the session here, drops typed text, and nothing sent before is sent again', async () => {
    let told: (() => void) | undefined;
    class Channel {
      set onmessage(listener: () => void) {
        told = listener;
      }
      postMessage = (): void => undefined;
    }
    vi.stubGlobal('window', { BroadcastChannel: Channel });
    const { session, drafts } = build(CONFIGURED);
    await session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const);
    const before = session.bind();
    drafts.set('payment-item:reason-text', 'typed');
    told?.();
    expect(session.getState().status).toBe('session_expired');
    expect(drafts.get('payment-item:reason-text')).toBeUndefined();
    expect(before.current()).toBe(false);
  });
});

describe('build: a kept payout request ends with the person (FIX-OPSW-008 D-15)', () => {
  const items = new Map<string, string>();
  const tab = () => {
    items.clear();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (name: string) => items.get(name) ?? null,
        setItem: (name: string, value: string) => void items.set(name, value),
        removeItem: (name: string) => void items.delete(name),
      },
    });
  };
  const keep = (): void => {
    releaseKeys.keep(PERSON_ID, PAYOUT_ID, {
      kind: 'release',
      key: '55555555-5555-4555-8555-555555555555',
      version: 3,
      reason: 'why',
    });
    expect(items.has(RELEASE_KEYS_ITEM)).toBe(true);
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const signIn = (session: ReturnType<typeof build>['session']) =>
    session.signIn({ method: 'fixture', token: 'fixture-0123456789' } as const);

  it('sign-out removes it', async () => {
    tab();
    const { session } = build(CONFIGURED);
    await signIn(session);
    keep();
    await session.signOut();
    expect(items.has(RELEASE_KEYS_ITEM)).toBe(false);
  });

  it('a page that finds nobody signed in removes it', async () => {
    tab();
    keep();
    const { session } = build(CONFIGURED);
    await session.restore();
    expect(session.getState().status).toBe('signed_out');
    expect(items.has(RELEASE_KEYS_ITEM)).toBe(false);
  });

  it('a step-up keeps it, and a next person who may be another removes it', async () => {
    tab();
    const { session } = build(CONFIGURED);
    await signIn(session);
    keep();
    session.markExpired();
    expect(items.has(RELEASE_KEYS_ITEM)).toBe(true);
    // the fixture adapter names nobody, so the next sign-in may be another person (fails closed)
    await signIn(session);
    expect(items.has(RELEASE_KEYS_ITEM)).toBe(false);
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { SignInAsked, StateView } from './state-view';

const html = (props: Parameters<typeof StateView>[0]): string =>
  renderToStaticMarkup(<StateView {...props} />);

describe('StateView', () => {
  it('leads a person whose account is not finished to the step that is left', () => {
    expect(html({ state: 'not_registered' })).toContain(
      '<a class="button" href="/home">Finish setting up</a>',
    );
    expect(html({ state: 'forbidden' })).not.toContain('Finish setting up');
  });

  it('a change that took too long: only the very same one counts once, a page is just read again', () => {
    expect(html({ state: 'timeout' })).toContain('Try again in a moment.');
    const sent = html({ state: 'timeout', change: true });
    expect(sent).toContain('It may already have gone through.');
    expect(sent).toContain('if you change nothing first, it counts only once');
  });

  it('shows the support reference and the support link on any state but loading (review 13)', () => {
    for (const state of ['unexpected', 'forbidden', 'not_found', 'unavailable'] as const) {
      const markup = html({ state, reference: 'ref-1234' });
      expect(markup).toContain('ref-1234');
      expect(markup).toContain('href="/support"');
    }
    expect(html({ state: 'loading', reference: 'ref-1234' })).not.toContain('ref-1234');
    expect(html({ state: 'unexpected' })).not.toContain('support-reference');
  });

  it('says the change was not saved on a conflict and does not claim to have loaded anything (review 15)', () => {
    const markup = html({ state: 'conflict', onRetry: () => undefined });
    expect(markup).toContain('was not saved');
    expect(markup).not.toContain('We loaded');
  });

  it('shows the wait the server asked for when it was too long to sit through (review 14)', () => {
    const markup = html({ state: 'rate_limited', retryAfterMs: 61_000 });
    expect(markup).toContain('about 61 seconds');
  });

  it('offers a retry on the retryable states and the access-denied state has none', () => {
    expect(html({ state: 'provider_unavailable', onRetry: () => undefined })).toContain(
      'Try again',
    );
    expect(html({ state: 'forbidden', onRetry: () => undefined })).not.toContain('Try again');
  });

  it('points to the panel that asks to sign in, where one is above, and does not repeat it', () => {
    const view = <StateView state="session_expired" onRetry={() => undefined} />;
    expect(renderToStaticMarkup(view)).toContain('Your session has ended');
    const under = renderToStaticMarkup(<SignInAsked value>{view}</SignInAsked>);
    expect(under).toContain('Sign in above first');
    expect(under).not.toContain('Your session has ended');
    expect(under).not.toContain('Try again');
    expect(under).toContain('data-state="session_expired"');
  });

  it('has every screen state: loading, empty, error, retry and access denied', () => {
    for (const state of ['loading', 'empty', 'unexpected', 'offline', 'forbidden'] as const) {
      expect(html({ state })).toContain(`data-state="${state}"`);
    }
  });
});

/**
 * FIX-HO-020: a state that takes the place of the page keeps the page's heading. No browser journey
 * reaches every one of these, so each file is held to the number of such states it has.
 */
describe('a state in place of the page names the page (FIX-HO-020 plan 7.2)', () => {
  it.each([
    ['components/tracking/tracking-screens.tsx', 'Your request', 2],
    ['components/booking/booking-screens.tsx', 'Request a technician', 3],
    ['app/onboarding/terms/page.tsx', 'Terms of service', 2],
    ['components/privacy/privacy-flow.tsx', 'Privacy', 3],
    ['components/onboarding/waitlist-flow.tsx', 'Your waitlist', 2],
  ] as const)('%s: "%s", %i times', (file, heading, times) => {
    const text = readFileSync(resolve(import.meta.dirname, '..', file), 'utf8');
    const named = [...text.matchAll(/pageHeading="([^"]+)"/g)].map((m) => m[1]);
    expect(named).toEqual(Array.from({ length: times }, () => heading));
  });
});

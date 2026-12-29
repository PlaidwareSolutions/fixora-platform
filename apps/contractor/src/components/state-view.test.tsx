import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { StateView } from './state-view';

const html = (props: Parameters<typeof StateView>[0]): string =>
  renderToStaticMarkup(<StateView {...props} />);

describe('StateView', () => {
  it('shows the support reference and the way to support on any state but loading (review 13)', () => {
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

  it('a change that took too long: only the very same one counts once, a page is just read again', () => {
    expect(html({ state: 'timeout' })).toContain('Try again in a moment.');
    const sent = html({ state: 'timeout', change: true });
    expect(sent).toContain('It may already have gone through.');
    expect(sent).toContain('if you change nothing first, it counts only once');
  });

  it('tells a refused change from a page that cannot be opened', () => {
    expect(html({ state: 'forbidden' })).toContain('cannot open this page');
    const refused = html({ state: 'forbidden', change: true });
    expect(refused).toContain('You cannot make this change');
    expect(refused).not.toContain('open this page');
  });

  it('never tells the person to reload: the installed app has no such control', () => {
    const markup = html({ state: 'key_reused' });
    expect(markup).not.toMatch(/reload|refresh/i);
    expect(markup).toContain('may already have gone through');
  });

  it('has every screen state: loading, empty, error, retry and access denied', () => {
    for (const state of ['loading', 'empty', 'unexpected', 'offline', 'forbidden'] as const) {
      expect(html({ state })).toContain(`data-state="${state}"`);
    }
  });
});

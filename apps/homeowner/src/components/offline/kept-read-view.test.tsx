import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { keptPropertySummary } from '../../lib/offline/kept-reads';
import { property } from '../../lib/property-dashboard/fixtures.test-support';
import { KEPT_WORDS, KeptReadPanel } from './kept-read-view';

/** FIX-HO-019 plan D-6 (T-KV-*): a kept read is never presented as current. */

const page = keptPropertySummary(property, Date.parse('2026-12-01T12:00:00.000Z'));
const html = (mode: 'checking' | 'offline') =>
  renderToStaticMarkup(<KeptReadPanel page={page} mode={mode} onRetry={() => undefined} />);

describe('the kept-read panel', () => {
  it('T-KV-1 always says when Fixora last confirmed it', () => {
    for (const mode of ['checking', 'offline'] as const) {
      expect(html(mode)).toContain(`Last confirmed by Fixora on ${page.confirmedText}.`);
    }
  });

  it('T-KV-2 while loading it says it is checking; after a failure it says it may be out of date, with Try again', () => {
    expect(html('checking')).toContain(KEPT_WORDS.checking);
    expect(html('checking')).not.toContain('<button');
    expect(html('offline')).toContain('may be out of date');
    expect(html('offline')).toContain('>Try again</button>');
  });

  it('T-KV-3 shows the kept text, as text, and offers no other action', () => {
    const markup = html('offline');
    expect(markup).toContain('1 Test Lane, Testville, ZZ 00000');
    expect(markup).toContain('Test Community');
    expect(markup).not.toContain('<a ');
    expect(markup).toContain('role="status"');
  });
});

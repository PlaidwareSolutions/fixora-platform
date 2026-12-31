import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TwiceNote, When } from './when.js';

// the rules themselves are tested where they live: `packages/shared-types/src/local-time.test.ts`
describe('times on the staff screens', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows the time of the computer, with UTC as the title', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    expect(renderToStaticMarkup(<When iso="2026-12-21T10:00:00.000Z" />)).toBe(
      '<time dateTime="2026-12-21T10:00:00.000Z" title="Dec 21, 2026, 10:00:00 AM UTC">Dec 21, 2026, 4:00 AM CST</time>',
    );
  });

  it('says below a field which one is taken of a time that comes twice, and nothing for any other', () => {
    vi.stubEnv('TZ', 'America/Chicago');
    expect(renderToStaticMarkup(<TwiceNote value="2026-11-01T01:30" id="x" />)).toBe(
      '<p class="help" id="x">This time comes twice, because the clocks go back. The first one is taken: Nov 1, 2026, 1:30 AM CDT.</p>',
    );
    expect(renderToStaticMarkup(<TwiceNote value="" id="x" />)).toBe('');
  });
});

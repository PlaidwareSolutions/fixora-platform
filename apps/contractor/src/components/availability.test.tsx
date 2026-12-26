import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { INTENT_NOTE, WindowList } from './availability';

describe('the availability views (FIX-CON-008)', () => {
  it('lists the windows in start order as plain text', () => {
    const markup = renderToStaticMarkup(
      <WindowList
        windows={[
          { starts_at: '2026-11-12T08:00:00.000Z', ends_at: '2026-11-12T12:00:00.000Z' },
          { starts_at: '2026-11-10T08:00:00.000Z', ends_at: '2026-11-10T17:00:00.000Z' },
        ]}
      />,
    );
    expect(markup.match(/data-testid="window"/g)).toHaveLength(2);
    // the start and the end are each kept whole, so a narrow screen breaks between them
    const first = '<span>Nov 10, 2026, 8:00 AM</span> <span>to 5:00 PM UTC</span>';
    const second = '<span>Nov 12, 2026, 8:00 AM</span> <span>to 12:00 PM UTC</span>';
    expect(markup).toContain(second);
    expect(markup.split(second)[0]).toContain(first);
  });

  it('says calmly that no windows are set', () => {
    const markup = renderToStaticMarkup(<WindowList windows={[]} />);
    expect(markup).toContain('No availability windows set.');
    expect(markup).not.toContain('role="alert"');
  });

  it('shows a malformed window as unreadable, never raw', () => {
    const markup = renderToStaticMarkup(
      <WindowList windows={[{ starts_at: 'junk', ends_at: 'junk' }]} />,
    );
    expect(markup).toContain('Window unreadable');
    expect(markup).not.toContain('>junk<');
  });

  it('states that availability is supply intent and offers no write', () => {
    expect(INTENT_NOTE).toMatch(/not a job assignment/);
    const markup = renderToStaticMarkup(
      <WindowList
        windows={[{ starts_at: '2026-11-10T08:00:00.000Z', ends_at: '2026-11-10T09:00:00.000Z' }]}
      />,
    );
    expect(markup).not.toMatch(/<button|<input|<form/);
  });

  it('never names the write operation: Wave 3 sets availability nowhere (G-3)', () => {
    for (const file of ['components/availability.tsx', 'app/availability/page.tsx']) {
      const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8');
      expect(text, file).not.toMatch(/setTechnicianAvailability|method:\s*'POST'/);
    }
  });
});

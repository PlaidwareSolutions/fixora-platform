import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { recordTarget } from './links';
import { noticeText } from './words';

const catalogue = readFileSync(
  resolve(
    import.meta.dirname,
    '../../../../../domains/engagement/src/domain/value-objects/catalogue.ts',
  ),
  'utf8',
);
const entries = [...catalogue.matchAll(/^ {2}entry\('([A-Z_]+)', '[a-z_]+', '([A-Z_]+)'\)/gm)].map(
  ([, kind = '', related = '']) => ({ kind, related }),
);
const neutral = { subject: 'An update from Fixora', body: 'You have an update in Fixora.' };

describe('what a notice says in the inbox', () => {
  it('every kind of the catalogue says what happened, and has a place that Open leads to', () => {
    expect(entries.length).toBeGreaterThanOrEqual(7);
    const headings = new Set<string | null>();
    for (const { kind, related } of entries) {
      const text = noticeText({ kind, ...neutral });
      expect(text.heading, kind).not.toBe(neutral.subject);
      expect(text.body, kind).toMatch(/^Press Open to .+\.$/);
      // no figure, amount, or place for a value in any of them (OD-W7-13)
      expect(`${text.heading ?? ''} ${text.body}`, kind).not.toMatch(/[\d$<>{}@]/);
      expect(recordTarget({ type: related, id: 'x' }).kind, kind).not.toBe('none');
      headings.add(text.heading);
    }
    expect(headings.size).toBe(entries.length);
  });

  it('a template with words of its own is shown as the server holds it', () => {
    const own = { subject: 'Hello', body: 'Words of the template.' };
    expect(noticeText({ kind: 'WORK_COMPLETED', ...own })).toEqual({
      heading: own.subject,
      body: own.body,
    });
    expect(noticeText({ kind: 'WORK_COMPLETED', ...neutral, body: own.body })).toEqual({
      heading: neutral.subject,
      body: own.body,
    });
    expect(noticeText({ kind: 'WORK_COMPLETED', ...neutral, subject: own.subject }).heading).toBe(
      own.subject,
    );
  });

  it('a kind this app does not know keeps the words of the server', () => {
    for (const kind of ['SOMETHING_NEW', 'PROMOTIONAL_SEASONAL_MAINTENANCE_REMINDER'])
      expect(noticeText({ kind, ...neutral })).toEqual({
        heading: neutral.subject,
        body: neutral.body,
      });
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { AvailabilityView } from '../lib/availability';
import { type Editor, EditorBody, announcementOf, takesFocus } from './availability';

const view: AvailabilityView = {
  technicianId: 't1',
  version: 2,
  windows: [{ startsAt: '2030-01-05T15:00:00Z', endsAt: '2030-01-05T19:00:00Z' }],
};
const handlers = {
  edit: () => undefined,
  add: () => undefined,
  remove: () => undefined,
  discard: () => undefined,
  save: () => undefined,
  check: () => undefined,
  reload: () => undefined,
};
const draft = [{ start: '2030-01-05T15:00', end: '2030-01-05T19:00' }];
const html = (editor: Editor, v: AvailabilityView | undefined = view, d = draft) =>
  renderToStaticMarkup(<EditorBody editor={editor} view={v} draft={d} handlers={handlers} />);

describe('the availability editor (FIX-TECH-004, OD-W4-11)', () => {
  it('shows what the server holds, in UTC, and an editor labelled UTC', () => {
    const out = html({ phase: 'ready' });
    expect(out).toContain('What Fixora holds for you now');
    expect(out).toContain('Sat, Jan 5, 3:00 PM UTC');
    expect(out).toContain('Window 1 starts (UTC)');
    expect(out).toContain('Saving replaces');
  });
  it('an empty server list says nobody is available, not a default', () => {
    const out = html({ phase: 'ready' }, { ...view, windows: [] }, []);
    expect(out).toContain('treats you as not available');
  });
  it('Save is off until something changed, and off while sending', () => {
    expect(html({ phase: 'ready' })).toMatch(
      /data-testid="save"[^>]*disabled|disabled=""[^>]*data-testid="save"/,
    );
    const dirty = html({ phase: 'ready' }, view, [
      ...draft,
      { start: '2030-01-06T15:00', end: '2030-01-06T16:00' },
    ]);
    expect(dirty).not.toMatch(/disabled=""[^>]*data-testid="save"|data-testid="save"[^>]*disabled/);
    const sending = html({ phase: 'sending' }, view, [
      ...draft,
      { start: '', end: '' },
      { start: '2030-01-06T15:00', end: '2030-01-06T16:00' },
    ]);
    expect(sending).toContain('It is not confirmed yet');
    expect(sending).toMatch(/disabled/);
    expect(sending).not.toContain('Fixora confirmed it');
  });
  it('a lost response is "not final" with a check; the form is hidden meanwhile', () => {
    const out = html({ phase: 'unconfirmed' });
    expect(out).toContain('It is not final');
    expect(out).toContain('Check with Fixora');
    expect(out).not.toContain('data-testid="save"');
  });
  it('each notice reads neutrally and the failure shows only the support reference', () => {
    expect(html({ phase: 'ready', notice: { kind: 'conflict' } })).toContain(
      'changed somewhere else',
    );
    expect(html({ phase: 'ready', notice: { kind: 'saved' } })).toContain('Fixora confirmed it');
    const refused = html({ phase: 'ready', notice: { kind: 'forbidden' } });
    expect(refused).toContain('did not allow this');
    expect(refused).not.toMatch(/because|not eligible|suspended/i);
    expect(html({ phase: 'ready', notice: { kind: 'invalid' } })).toContain(
      'did not accept those windows',
    );
    expect(
      html({ phase: 'ready', notice: { kind: 'failed', state: 'unexpected', reference: 'ref-9' } }),
    ).toContain('ref-9');
  });
  it('a failed read is a retryable state; a hostile notice kind is empty', () => {
    expect(html({ phase: 'error', state: 'unavailable', reference: 'r' }, undefined)).toContain(
      'Try again',
    );
    expect(announcementOf({ phase: 'ready', notice: { kind: '__proto__' } as never })).toBe('');
  });
  it('announces and takes focus when controls are replaced', () => {
    expect(announcementOf({ phase: 'sending' })).toContain('not confirmed');
    expect(announcementOf({ phase: 'ready' })).toBe('');
    expect(takesFocus({ phase: 'ready' })).toBe(false);
    expect(takesFocus({ phase: 'ready', notice: { kind: 'saved' } })).toBe(true);
    expect(takesFocus({ phase: 'sending' })).toBe(true);
    expect(html({ phase: 'loading' }, undefined)).toContain('data-testid="live-region"');
  });
});

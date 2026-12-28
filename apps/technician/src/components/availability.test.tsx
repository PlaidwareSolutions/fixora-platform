import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { AvailabilityView } from '../lib/availability';
import { whenHere } from '../lib/time';
import { type Editor, EditorBody, announcementOf, takesFocus } from './availability';

/** The key of the unresolved send a screen shows. */
const SHOWN_KEY = 'aaaaaaaa-0000-4000-8000-00000000000a';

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
    expect(out.replace(/<[^>]+>/g, '')).toMatch(/Sat, Jan 5, 3:00 PM to \d+:00 PM UTC/);
    expect(out).toContain('Window 1 starts (UTC)');
    // once under what Fixora holds and once under what is typed, on the reader's own clock
    const clock = `On your clock: ${whenHere('2030-01-05T15:00:00Z')} to ${whenHere('2030-01-05T19:00:00Z')}`;
    expect(out.replace(/<[^>]+>/g, '').split(clock)).toHaveLength(3);
  });
  it('a half-typed window has no time on the clock yet', () => {
    const out = html({ phase: 'ready' }, { ...view, windows: [] }, [
      { start: '2030-01-05T15:00', end: '' },
    ]);
    expect(out).not.toContain('On your clock');
    expect(out).toContain('Saving replaces');
  });
  it('an empty server list says only that none is held, never a policy', () => {
    const out = html({ phase: 'ready' }, { ...view, windows: [] }, []);
    expect(out).toContain('Fixora holds no availability windows for you.');
    expect(out).not.toMatch(/treats you|not available/);
  });
  it('a not-accepted save claims no cause and keeps what was typed', () => {
    const typed = [...draft, { start: '2030-01-06T15:00', end: '2030-01-06T16:00' }];
    const out = html({ phase: 'ready', notice: { kind: 'not_accepted' } }, view, typed);
    expect(out).toContain('did not accept that save');
    expect(out).not.toContain('changed somewhere else');
    expect(out).toContain('value="2030-01-06T15:00"');
    expect(out).toContain('value="2030-01-06T16:00"');
    expect(announcementOf({ phase: 'ready', notice: { kind: 'not_accepted' } })).toContain(
      'did not accept that save',
    );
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
    const out = html({ phase: 'unconfirmed', sendKey: SHOWN_KEY });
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
    // in-session transition takes focus; the same state shown from a stored intent on first load does not
    expect(takesFocus({ phase: 'unconfirmed', sendKey: SHOWN_KEY })).toBe(true);
    expect(takesFocus({ phase: 'unconfirmed', sendKey: SHOWN_KEY, initial: true })).toBe(false);
    expect(html({ phase: 'loading' }, undefined)).toContain('data-testid="live-region"');
  });
});

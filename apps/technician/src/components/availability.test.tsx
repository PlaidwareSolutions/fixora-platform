import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { type AvailabilityView, rowOf } from '../lib/availability';
import { type Editor, EditorBody, announcementOf, takesFocus } from './availability';
import { TypedTimeNote } from './typed-time-note';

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
const draft = [rowOf('2030-01-05T15:00:00Z', '2030-01-05T19:00:00Z')];
const html = (editor: Editor, v: AvailabilityView | undefined = view, d = draft) =>
  renderToStaticMarkup(<EditorBody editor={editor} view={v} draft={d} handlers={handlers} />);

describe('the availability editor (FIX-TECH-004, OD-W4-11)', () => {
  it('shows what the server holds and an editor, both in the zone of the device, which is named', () => {
    const out = html({ phase: 'ready' });
    expect(out).toContain('What Fixora holds for you now');
    expect(out.replace(/<[^>]+>/g, '')).toContain('Sat, Jan 5, 9:00 AM to 1:00 PM CST');
    expect(out).toContain('value="2030-01-05T09:00"');
    expect(out).toContain('>Window 1 starts</label>');
    expect(out).toContain('data-testid="device-zone">Central Time (America/Indiana/Knox)</span>');
    expect(out).not.toContain('UTC');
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

describe('the note below a typed time', () => {
  const note = (text: string, iso: string | undefined) =>
    renderToStaticMarkup(<TypedTimeNote id="n" text={text} iso={iso} />);
  it('is silent for an ordinary time, an empty one and a half-typed one', () => {
    for (const [text, iso] of [
      ['2030-01-05T09:00', '2030-01-05T15:00:00Z'],
      ['', undefined],
      ['2030-02-30T09:00', undefined],
    ] as const) {
      expect(note(text, iso), text).toBe('<p class="notice" id="n" hidden=""></p>');
    }
  });
  it('says that a time does not exist, and which one it is when it comes twice', () => {
    expect(note('2030-03-10T02:30', undefined)).toContain(
      'This time does not exist: the clocks go forward.',
    );
    expect(note('2030-11-03T01:30', '2030-11-03T06:30:00.000Z')).toContain(
      'The first one is taken: Nov 3, 2030, 1:30 AM CDT.',
    );
    expect(note('2030-11-03T01:30', '2030-11-03T07:30:00Z')).toContain(
      'This time comes twice, because the clocks go back. This is Sun, Nov 3, 1:30 AM CST.',
    );
  });
});

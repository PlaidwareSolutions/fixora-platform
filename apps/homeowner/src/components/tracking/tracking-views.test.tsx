import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
  type AppointmentOutcome,
  type AppointmentView,
  NO_ALLOWANCE,
} from '../../lib/tracking/appointment-view';
import {
  ActionRefusalView,
  AppointmentPanelView,
  type Mode,
  TechnicianCard,
  reasonLabel,
} from './tracking-views';
import type { Statement } from '../../lib/tracking/after-action';
import { takesFocus } from '../booking/booking-views';

const noop = () => undefined;
// G-HO-009-1: written out, not imported, so a changed sentence fails here
const CANCEL_FREE =
  'You can cancel until your technician is on the way, and you are not charged for it.';
const CANCEL_VISIT_ONLY = 'This cancels the visit only: your request stays open.';
const CANCEL_CLOSED = 'This visit can no longer be cancelled here.';
const W = { startsAt: '2030-03-01T15:00:00.000Z', endsAt: '2030-03-01T17:00:00.000Z' };
const PRICE =
  /\$|\bprice|\bcost|\bestimate|\bquote|\bpay(ment|ing)?\b|\bfee\b|\bcharge|\bdeposit|\bfree\b|\bbill|\binvoice|\brefund/i;
const model = (outcome: AppointmentOutcome, allowed = true): AppointmentView => ({
  id: '44444444-4444-4444-8444-444444444444',
  outcome,
  window: W,
  allowance: allowed
    ? { reschedule: [W], cancel: ['NO_LONGER_NEEDED', 'ZZ_UNKNOWN'] }
    : NO_ALLOWANCE,
});
const panel = (
  m: AppointmentView,
  mode: Mode = 'view',
  over: { sending?: boolean; statement?: Statement; stale?: boolean } = {},
): string =>
  renderToStaticMarkup(
    <AppointmentPanelView
      model={m}
      stale={over.stale ?? false}
      mode={mode}
      sending={over.sending ?? false}
      statement={over.statement}
      onMode={noop}
      onReschedule={noop}
      onCancel={noop}
      onRetry={noop}
    />,
  );
const OUTCOMES: AppointmentOutcome[] = [
  'unscheduled',
  'scheduled',
  'enroute',
  'arrived',
  'replaced',
  'cancelled',
  'closed',
  'neutral',
];

describe('the appointment panel (FIX-HO-009)', () => {
  it('shows the server window and both actions only when the server allowed them', () => {
    const html = panel(model('scheduled'));
    expect(html).toContain('data-testid="appointment-window"');
    expect(html).toContain('data-testid="reschedule-open"');
    expect(html).toContain('data-testid="cancel-open"');
    const none = panel(model('scheduled', false));
    expect(none).not.toContain('reschedule-open');
    expect(none).not.toContain('cancel-open');
  });
  it('a window that is over is not called expected, and says where to ask', () => {
    const over = { startsAt: '2020-03-01T15:00:00.000Z', endsAt: '2020-03-01T17:00:00.000Z' };
    const html = panel({ ...model('scheduled'), window: over });
    expect(html).toContain('This time has passed, and we have no newer update on your visit.');
    expect(html).toContain('href="/support"');
    expect(html).not.toContain('is expected in this window');
    // the actions stay the server's
    expect(html).toContain('reschedule-open');
    expect(panel(model('scheduled'))).toContain('Your technician is expected in this window.');
    expect(panel({ ...model('enroute'), window: over })).not.toContain('This time has passed');
  });
  it('each action stands alone', () => {
    const only = (allowance: AppointmentView['allowance']) =>
      panel({ ...model('scheduled'), allowance });
    const r = only({ reschedule: [W], cancel: [] });
    expect(r).toContain('reschedule-open');
    expect(r).not.toContain('cancel-open');
    const c = only({ reschedule: [], cancel: ['OTHER'] });
    expect(c).toContain('cancel-open');
    expect(c).not.toContain('reschedule-open');
  });
  it('a form of an action the server did not allow is never rendered, even in that mode', () => {
    expect(panel(model('scheduled', false), 'reschedule')).not.toContain('reschedule-form');
    expect(panel(model('scheduled', false), 'cancel')).not.toContain('cancel-form');
  });
  it('every outcome has its own title and only a scheduled one offers an action', () => {
    const titles = new Set<string>();
    for (const o of OUTCOMES) {
      const html = panel(model(o, o === 'scheduled'));
      titles.add(/<h2[^>]*>([^<]*)</.exec(html)?.[1] ?? '');
      if (o !== 'scheduled') expect(html).not.toMatch(/reschedule-open|cancel-open/);
    }
    expect(titles.size).toBe(OUTCOMES.length);
  });
  it('a cancelled appointment shows no window', () => {
    expect(panel(model('cancelled'))).not.toContain('appointment-window');
  });
  it('the reschedule form lists the server windows; the cancel form the server reasons, unknown codes neutral', () => {
    const r = panel(model('scheduled'), 'reschedule');
    expect(r.match(/data-testid="reschedule-window"/g)).toHaveLength(1);
    const c = panel(model('scheduled'), 'cancel');
    expect(c).toContain('I no longer need this');
    expect(c.match(/Another reason/g)).toHaveLength(1);
    expect(reasonLabel('toString')).toBe('Another reason');
    expect(reasonLabel('__proto__')).toBe('Another reason');
  });
  it('says before the send that cancelling is not charged until the technician is on the way, and what it cancels (G-HO-009-1)', () => {
    const form = panel(model('scheduled'), 'cancel');
    expect(form).toContain(`${CANCEL_FREE} ${CANCEL_VISIT_ONLY}`);
    expect(form.indexOf(CANCEL_FREE)).toBeLessThan(form.indexOf('cancel-send'));
    for (const o of OUTCOMES) {
      // from "on the way" on: the promise is gone, and the screen says why the button is
      const html = panel(model(o), 'cancel');
      expect(html.includes(CANCEL_FREE), o).toBe(o === 'scheduled');
      expect(html.includes(CANCEL_CLOSED), o).toBe(o === 'enroute' || o === 'arrived');
    }
  });
  it('announces pending and confirmed in a polite status region that exists beforehand', () => {
    expect(panel(model('scheduled'))).toMatch(
      /role="status" aria-live="polite" data-testid="appointment-status"><\/p>/,
    );
    expect(panel(model('scheduled'), 'reschedule', { sending: true })).toContain(
      'Sending your change. Please wait.',
    );
    expect(panel(model('scheduled'), 'view', { statement: 'rescheduled' })).toContain(
      'Fixora confirmed the new time.',
    );
    expect(panel(model('cancelled'), 'view', { statement: 'cancelled' })).toContain(
      'Fixora confirmed the cancellation.',
    );
    // nothing says "confirmed" unless the visit read from the server proves it
    expect(panel(model('scheduled'))).not.toMatch(/confirmed/i);
    for (const statement of [
      'time_changed',
      'visit_changed',
      'reading',
      'replaced',
      'unclear',
    ] as const)
      expect(panel(model('scheduled'), 'view', { statement })).not.toMatch(/confirmed/i);
    expect(panel(model('scheduled'), 'view', { statement: 'time_changed' })).toContain(
      'The time of this visit has changed. The time shown here is the current one.',
    );
    expect(panel(model('scheduled'), 'view', { statement: 'visit_changed' })).toContain(
      'This visit has changed. This page shows how it stands now.',
    );
  });
  it('does not say "now" of a visit that may be out of date', () => {
    for (const statement of ['time_changed', 'visit_changed', 'unclear'] as const) {
      expect(panel(model('scheduled'), 'view', { statement })).toMatch(/current one|stands now/);
      const old = panel(model('scheduled'), 'view', { statement, stale: true });
      expect(old).not.toMatch(/current one|stands now/);
      expect(old).toMatch(/has changed\.|could not confirm your change\./);
      expect(old).toContain('This may be out of date.');
    }
    const reading = panel(model('replaced'), 'view', { statement: 'replaced' });
    expect(reading).toContain('We are reading your visit again.');
    expect(reading).not.toMatch(/answered|could not confirm/);
  });
  it('the sending submit stays focusable (aria-disabled, not disabled)', () => {
    const html = panel(model('scheduled'), 'cancel', { sending: true });
    expect(html).toMatch(/aria-disabled="true"[^>]*data-testid="cancel-send"/);
    expect(/<button[^>]*\bdisabled=""[^>]*data-testid="cancel-send"/.test(html)).toBe(false);
  });
  it('the heading is a programmatic focus target and a stale panel is marked', () => {
    expect(panel(model('scheduled'))).toMatch(/<h2 id="appointment-heading" tabindex="-1">/);
    expect(panel(model('scheduled'), 'view', { stale: true })).toContain('appointment-stale');
  });
});

describe('copy that must not mislead (m2, m7, m9)', () => {
  it('the replaced, neutral and under-way texts promise nothing they cannot', () => {
    const text = (o: AppointmentOutcome) =>
      /data-testid="appointment-text">([^<]*)</.exec(panel(model(o, false)))?.[1] ?? '';
    expect(text('replaced')).not.toMatch(/reload/i);
    expect(text('replaced')).toContain('Your request shows it.');
    expect(text('neutral')).not.toMatch(/try again/i);
    expect(panel(model('enroute', false))).toContain('Your technician is on the way');
    expect(text('enroute')).toContain('not live tracking');
    expect(panel(model('arrived', false))).toContain('Your technician has arrived');
    expect(text('scheduled')).not.toMatch(/on the way|arrived/i);
  });
  it('FIX-HO-010: no outcome promises a time, a count of minutes or a position', () => {
    const ETA =
      /\beta\b|estimated|arrives? (in|by|at)|\bminutes?\b|\bsoon\b|\bshortly\b|\bmiles?\b|\bmap\b/i;
    for (const o of OUTCOMES) expect(ETA.test(panel(model(o, false))), o).toBe(false);
  });
  it('FIX-HO-010: en route and arrived show no action even when the model carries an allowance', () => {
    for (const o of ['enroute', 'arrived'] as const) {
      const html = panel(model(o, true));
      expect(html).toContain(`data-outcome="${o}"`);
      expect(html).not.toContain('reschedule-open');
      expect(html).not.toContain('cancel-open');
    }
  });
  it('FIX-HO-010: a stale visit says it has no recent update; a stale card keeps its own words', () => {
    const stale = (o: AppointmentOutcome) => panel(model(o, false), 'view', { stale: true });
    expect(stale('enroute')).toContain('We don&#x27;t have a recent update on this visit');
    expect(stale('arrived')).toContain('the last we received');
    expect(stale('scheduled')).toContain('This may be out of date.');
    expect(panel(model('enroute', false))).not.toContain('appointment-stale');
  });
  it('FIX-HO-010: a form left open while a poll moves the visit on falls back to the view, with no form', () => {
    for (const o of ['enroute', 'arrived'] as const)
      for (const mode of ['reschedule', 'cancel'] as const) {
        const html = panel(model(o, true), mode);
        expect(html, `${o} ${mode}`).not.toContain('reschedule-form');
        expect(html).not.toContain('cancel-form');
        expect(html).toContain(`data-outcome="${o}"`);
        expect(html).not.toContain('reschedule-send');
      }
    expect(panel(model('scheduled'), 'reschedule')).toContain('reschedule-form');
  });
  it('FIX-HO-010: dark by default, an unknown outcome shows no progress claim', () => {
    const html = panel(model('neutral', false));
    expect(html).not.toMatch(/on the way|has arrived/);
  });
});

describe('returning from a refusal (m5)', () => {
  it('the panel takes focus on that mount, and on no other first mount', () => {
    expect(takesFocus(true, false)).toBe(false);
    expect(takesFocus(true, true)).toBe(true);
    expect(takesFocus(false, false)).toBe(true);
    // the panel accepts the flag and renders the same heading target
    const html = renderToStaticMarkup(
      <AppointmentPanelView
        model={model('scheduled')}
        stale={false}
        mode="view"
        sending={false}
        statement={undefined}
        focusOnMount
        onMode={noop}
        onReschedule={noop}
        onCancel={noop}
        onRetry={noop}
      />,
    );
    expect(html).toMatch(/<h2 id="appointment-heading" tabindex="-1">/);
  });
});

describe('the reschedule-limit refusal (m9c)', () => {
  it('shows the support reference only for the limit', () => {
    const limit = renderToStaticMarkup(
      <ActionRefusalView kind="limit" reference="corr-123" onBack={noop} />,
    );
    expect(limit).toContain('corr-123');
    expect(limit).toContain('Contact support');
    const other = renderToStaticMarkup(
      <ActionRefusalView kind="time" reference="corr-123" onBack={noop} />,
    );
    expect(other).not.toContain('corr-123');
  });
});

describe('the technician card', () => {
  it('renders nothing for no rows and exactly the rows given otherwise', () => {
    expect(renderToStaticMarkup(<TechnicianCard rows={[]} />)).toBe('');
    const html = renderToStaticMarkup(<TechnicianCard rows={[{ label: 'Name', value: 'Ana' }]} />);
    expect(html).toContain('<dt>Name</dt>');
    expect(html).toContain('<dd>Ana</dd>');
  });
});

describe('action refusals', () => {
  it('say only what the code proves, that nothing changed, and take focus', () => {
    for (const kind of ['limit', 'time', 'state', 'unavailable', 'other'] as const) {
      const html = renderToStaticMarkup(<ActionRefusalView kind={kind} onBack={noop} />);
      expect(html).toContain('Nothing was changed.');
      expect(html).toMatch(/<h2 id="action-refused-heading" tabindex="-1">/);
      expect(html).toContain('role="alert"');
      expect(html).not.toMatch(/\bbecause\b|too late|\bpolicy\b|\bnot allowed\b/i);
    }
  });
});

describe('no price or payment word', () => {
  it('in any state, but for the one sentence that a cancellation is not charged (G-HO-009-1)', () => {
    const pages = [
      ...OUTCOMES.flatMap((o) => [
        panel(model(o)),
        panel(model(o), 'reschedule'),
        panel(model(o), 'cancel'),
      ]),
      ...(['limit', 'time', 'state', 'unavailable', 'other'] as const).map((k) =>
        renderToStaticMarkup(<ActionRefusalView kind={k} onBack={noop} />),
      ),
    ].map((h) => h.replace(/<[^>]*>/g, ' ').replace(CANCEL_FREE, ''));
    for (const text of pages) expect(PRICE.test(text), text).toBe(false);
  });
});

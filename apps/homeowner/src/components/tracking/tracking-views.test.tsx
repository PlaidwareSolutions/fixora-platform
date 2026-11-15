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
import { takesFocus } from '../booking/booking-views';

const noop = () => undefined;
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
  over: { sending?: boolean; confirmed?: 'rescheduled' | 'cancelled'; stale?: boolean } = {},
): string =>
  renderToStaticMarkup(
    <AppointmentPanelView
      model={m}
      stale={over.stale ?? false}
      mode={mode}
      sending={over.sending ?? false}
      confirmed={over.confirmed}
      onMode={noop}
      onReschedule={noop}
      onCancel={noop}
      onRetry={noop}
    />,
  );
const OUTCOMES: AppointmentOutcome[] = [
  'unscheduled',
  'scheduled',
  'underway',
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
  it('announces pending and confirmed in a polite status region that exists beforehand', () => {
    expect(panel(model('scheduled'))).toMatch(
      /role="status" aria-live="polite" data-testid="appointment-status"><\/p>/,
    );
    expect(panel(model('scheduled'), 'reschedule', { sending: true })).toContain(
      'Sending your change. Please wait.',
    );
    expect(panel(model('scheduled'), 'view', { confirmed: 'rescheduled' })).toContain(
      'Fixora confirmed the new time.',
    );
    expect(panel(model('cancelled'), 'view', { confirmed: 'cancelled' })).toContain(
      'Fixora confirmed the cancellation.',
    );
    // nothing says "confirmed" without the server's answer
    expect(panel(model('scheduled'))).not.toMatch(/confirmed/i);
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
    expect(text('replaced')).toContain('request screen shows the current state');
    expect(text('neutral')).not.toMatch(/try again/i);
    expect(text('underway')).not.toMatch(/started/i);
    expect(text('underway')).toContain('on the way');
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
        confirmed={undefined}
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
  it('in any state', () => {
    const pages = [
      ...OUTCOMES.flatMap((o) => [
        panel(model(o)),
        panel(model(o), 'reschedule'),
        panel(model(o), 'cancel'),
      ]),
      ...(['limit', 'time', 'state', 'unavailable', 'other'] as const).map((k) =>
        renderToStaticMarkup(<ActionRefusalView kind={k} onBack={noop} />),
      ),
    ].map((h) => h.replace(/<[^>]*>/g, ' '));
    for (const text of pages) expect(PRICE.test(text), text).toBe(false);
  });
});

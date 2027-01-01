import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Settled } from '../lib/appointment-actions';
import type { AppointmentView } from '../lib/appointments';
import { createActionIntentStore } from '../lib/action-intents';
import type { NewTime } from '../lib/visit-time';
import { deviceZone, zoneOf } from '../lib/zoned-time';
import {
  AreaWindow,
  type Detail,
  DetailBody,
  announcementOf,
  focusKeyOf,
  loadedDetail,
  startTap,
  takesFocus,
} from './appointment-detail';

/** The key of the unresolved send a screen shows. */
const SHOWN_KEY = 'aaaaaaaa-0000-4000-8000-00000000000a';

const appt = (over: Partial<AppointmentView> = {}): AppointmentView => ({
  id: 'a1',
  state: 'SCHEDULED',
  startsAt: '2030-01-05T15:00:00Z',
  endsAt: '2030-01-05T17:00:00Z',
  version: 1,
  requestId: '99999999-9999-4999-8999-999999999999',
  allowed: [],
  disclosure: null,
  timeZone: null,
  ...over,
});
const handlers = {
  openForm: () => undefined,
  closeForm: () => undefined,
  submitReschedule: () => undefined,
  submitCancel: () => undefined,
  markEnRoute: () => undefined,
  markArrived: () => undefined,
  check: () => undefined,
  reload: () => undefined,
};
const html = (detail: Detail, area: string | null | undefined = '77406') =>
  renderToStaticMarkup(<DetailBody detail={detail} area={area} handlers={handlers} />);
const ready = (a = appt()): Detail => ({ phase: 'ready', appointment: a, form: 'none' });

describe('the appointment detail (FIX-TECH-004)', () => {
  it('shows window, state and area; with no server section there is no address, contact or action', () => {
    const out = html(ready());
    expect(out).toContain(
      'Arrival window (<span data-testid="appointment-zone">Central Time (America/Indiana/Knox)</span>)',
    );
    expect(out.replace(/<[^>]+>/g, '')).toContain('Sat, Jan 5, 9:00 AM to 11:00 AM CST');
    expect(out.replace(/<[^>]+>/g, '')).toContain('Scheduled.');
    expect(out).toContain('77406');
    expect(out).toContain('No address or contact is shown here.');
    expect(out).not.toMatch(/has not sent/);
    expect(out).not.toMatch(/data-testid="appointment-(address|contact)/);
    expect(out).toContain('data-testid="no-actions"');
    // the request id is in the brief link's path and nowhere on the screen (FIX-TECH-006)
    expect(out).toContain('href="/jobs/99999999-9999-4999-8999-999999999999/brief"');
    expect(out.replace(/href="[^"]*"/g, '')).not.toMatch(/<button|99999999/);
  });
  it('FIX-TECH-020: with the zone the single read states, the window is shown in it and named', () => {
    const out = html(ready(appt({ timeZone: 'America/Chicago' })));
    expect(out).toContain('Central Time (America/Chicago)');
    expect(out.replace(/<[^>]+>/g, '')).toContain('Sat, Jan 5, 9:00 AM to 11:00 AM CST');
    expect(out).not.toContain('did not state');
  });
  it('draws no brief link, and does not crash, when the request id is not a UUID', () => {
    for (const requestId of ['a\uD800', '..', '', 'REQUEST-ID']) {
      const out = html({ phase: 'ready', appointment: appt({ requestId }), form: 'none' });
      expect(out).not.toContain('open-brief');
      expect(out).not.toContain('/jobs/');
    }
  });
  it('an unstated area is stated as unstated; a pending area reads loading', () => {
    expect(html(ready(), null)).toContain('Area not stated');
    expect(
      renderToStaticMarkup(<DetailBody detail={ready()} area={undefined} handlers={handlers} />),
    ).toContain('Loading');
  });
  it('address and contact appear exactly when the view carries them, as text', () => {
    const out = html(
      ready(
        appt({
          disclosure: {
            address: '12 <b>Elm</b> St',
            contactName: undefined,
            contactPhone: '555-0100',
          },
        }),
      ),
    );
    expect(out).toContain('data-testid="appointment-address"');
    expect(out).toContain('12 &lt;b&gt;Elm&lt;/b&gt; St');
    expect(out).toContain('555-0100');
    expect(out).not.toContain('appointment-contact-name');
    expect(out).not.toContain('No address or contact is shown here.');
  });
  it('actions render only for what the server response allows', () => {
    expect(html(ready(appt({ allowed: ['CANCEL'] })))).toMatch(/data-testid="cancel"/);
    expect(html(ready(appt({ allowed: ['CANCEL'] })))).not.toMatch(/data-testid="reschedule"/);
    const both = html(ready(appt({ allowed: ['RESCHEDULE', 'CANCEL'] })));
    expect(both).toMatch(/data-testid="reschedule"/);
    expect(both).toMatch(/data-testid="cancel"/);
    for (const state of ['SCHEDULED', 'CONFIRMED', 'UNSCHEDULED']) {
      expect(html(ready(appt({ state }))), state).not.toMatch(/data-testid="(reschedule|cancel)"/);
    }
  });
  it('the reschedule form names the zone of the device and sends nothing by itself', () => {
    const out = html({
      phase: 'ready',
      appointment: appt({ allowed: ['RESCHEDULE'] }),
      form: 'reschedule',
    });
    expect(out).toContain('>New start</label>');
    expect(out).toContain(
      'Enter the times in <span data-testid="reschedule-zone">Central Time (America/Indiana/Knox)</span>',
    );
    expect(out).not.toContain('UTC');
    expect(out).not.toContain('The job is in');
    // before anything is typed: the job is in another zone
    expect(
      html({
        phase: 'ready',
        appointment: appt({ allowed: ['RESCHEDULE'], timeZone: 'America/Denver' }),
        form: 'reschedule',
      }),
    ).toContain(
      'The job is in Mountain Time (America/Denver); the form says what your window is there.',
    );
    // another name for the same clock: nothing to say, so nothing is promised
    expect(
      html({
        phase: 'ready',
        appointment: appt({ allowed: ['RESCHEDULE'], timeZone: 'America/Chicago' }),
        form: 'reschedule',
      }),
    ).not.toContain('The job is in');
    // the same clock at the start and another one at the end: only one of the two changed in between
    expect(
      html({
        phase: 'ready',
        appointment: appt({
          allowed: ['RESCHEDULE'],
          timeZone: 'America/Regina',
          startsAt: '2030-03-10T07:00:00Z',
          endsAt: '2030-03-10T09:00:00Z',
        }),
        form: 'reschedule',
      }),
    ).toContain('The job is in');
    expect(out).toContain('type="datetime-local"');
    expect(out).toContain('nothing changes until it confirms');
  });
  it('says what a typed window is at the job, only when that is another zone than the one typed in', () => {
    const area = (stated: string | null, start = '2030-02-01T09:00') =>
      renderToStaticMarkup(
        <AreaWindow start={start} end="2030-02-01T11:00" zone={zoneOf(stated)} />,
      );
    expect(area('America/Denver')).toContain(
      'At the job, in Mountain Time (America/Denver), this is Fri, Feb 1, 8:00 AM MST to Fri, Feb 1, 10:00 AM MST.',
    );
    expect(area('America/Chicago')).toBe('');
    expect(area(null)).toBe('');
    expect(area('America/Denver', '')).toBe('');
  });
  it('the cancel form offers only the listed reasons and no free text', () => {
    const out = html({
      phase: 'ready',
      appointment: appt({ allowed: ['CANCEL'] }),
      form: 'cancel',
    });
    expect(out).toContain('I have a scheduling conflict');
    expect(out).toContain('Another reason');
    expect(out).not.toMatch(/<textarea|type="text"/);
  });
  it('sending and unconfirmed are not final', () => {
    const sending = html({ phase: 'sending', appointment: appt(), action: 'cancel' });
    expect(sending).toContain('It is not confirmed yet');
    expect(sending).not.toContain('Fixora confirmed it');
    const lost = html({
      phase: 'unconfirmed',
      sendKey: SHOWN_KEY,
      appointment: appt(),
      action: 'reschedule',
    });
    expect(lost).toContain('It is not final');
    expect(lost).toContain('Check with Fixora');
  });
  it('each settled state reads in its own words, claiming no reason the code does not prove', () => {
    const settled = (s: Settled) => html({ phase: 'settled', appointment: appt(), settled: s });
    expect(settled({ kind: 'limit' })).toContain('allowance is used up');
    expect(settled({ kind: 'overlap' })).toContain('overlaps another appointment');
    const invalid = settled({ kind: 'window_invalid' });
    expect(invalid).toContain('did not accept that window');
    expect(invalid).not.toMatch(/too soon|too far|short|lead/i);
    // a known cause, in the words of the visit-time form; without one nothing is claimed
    expect(settled({ kind: 'window_invalid', cause: 'window_past' })).toContain(
      'had already passed when Fixora checked it. Nothing was changed.',
    );
    expect(settled({ kind: 'window_invalid', cause: 'window_outside_availability' })).toContain(
      'inside your availability as Fixora holds it',
    );
    expect(invalid).toContain('It does not say why here. Nothing was changed.');
    const changed = settled({ kind: 'changed', appointment: appt({ state: 'CANCELLED' }) });
    expect(changed).toContain('Fixora did not accept that request');
    expect(changed).not.toContain('This appointment changed');
    expect(changed.replace(/<[^>]+>/g, '')).toContain('Cancelled.');
    expect(changed).not.toMatch(/because (you|the homeowner)|homeowner cancelled/i);
    const done = settled({ kind: 'cancelled', appointment: appt({ state: 'CANCELLED' }) });
    expect(done).toContain('Cancelled. Fixora confirmed it.');
    expect(done).toContain('data-testid="appointment-state">Cancelled<');
  });
  it('announces states through a mounted live region and moves focus when controls are replaced', () => {
    expect(html({ phase: 'loading' })).toContain('data-testid="live-region"');
    expect(announcementOf({ phase: 'sending', appointment: appt(), action: 'cancel' })).toContain(
      'not confirmed',
    );
    expect(announcementOf(ready())).toBe('');
    const moving = (newTime?: NewTime) =>
      announcementOf({
        phase: 'ready',
        appointment: appt(),
        form: 'reschedule',
        ...(newTime === undefined ? {} : { newTime }),
      });
    expect(moving({ kind: 'loading' })).toContain('Reading the times you can choose.');
    expect(moving({ kind: 'choices', starts: [1], arrival: 120, zone: deviceZone() })).toContain(
      'The times you can choose are on the page.',
    );
    expect(moving({ kind: 'none', reason: 'all_busy' })).toContain('no other time to choose');
    expect(moving()).toContain('Type the new time, in the time zone of this device.');
    expect(takesFocus(ready())).toBe(false);
    expect(takesFocus({ phase: 'sending', appointment: appt(), action: 'cancel' })).toBe(true);
    // in-session unconfirmed takes focus; the same state shown from a stored intent on first load does not
    expect(
      takesFocus({
        phase: 'unconfirmed',
        sendKey: SHOWN_KEY,
        appointment: appt(),
        action: 'cancel',
      }),
    ).toBe(true);
    expect(
      takesFocus({
        phase: 'unconfirmed',
        sendKey: SHOWN_KEY,
        appointment: appt(),
        action: 'cancel',
        initial: true,
      }),
    ).toBe(false);
    expect(
      announcementOf({
        phase: 'settled',
        appointment: undefined,
        settled: { kind: 'reread' },
      }),
    ).toBe('Fixora did not accept that request');
    expect(takesFocus({ phase: 'ready', appointment: appt(), form: 'cancel' })).toBe(true);
    expect(
      announcementOf({
        phase: 'settled',
        appointment: undefined,
        settled: { kind: '__proto__' } as never,
      }),
    ).toBe('');
  });
});

describe('en route, arrival and the maps hand-off (FIX-TECH-005)', () => {
  it('offers each tap only when the server allowed it, whatever the state', () => {
    for (const state of ['CONFIRMED', 'EN_ROUTE', 'SCHEDULED']) {
      const none = html(ready(appt({ state })));
      expect(none, state).not.toMatch(/data-testid="(en-route|arrived)"/);
    }
    const out = html(ready(appt({ state: 'SCHEDULED', allowed: ['MARK_EN_ROUTE'] })));
    expect(out).toContain('data-testid="en-route"');
    expect(out).toContain('I&#x27;m on my way');
    expect(out).not.toContain('data-testid="arrived"');
    const both = html(ready(appt({ allowed: ['MARK_ARRIVED'] })));
    expect(both).toContain('data-testid="arrived"');
    expect(both).not.toContain('data-testid="en-route"');
  });
  it('the maps link exists only when an address was sent, and it carries the encoded address', () => {
    const none = html(
      ready(
        appt({ disclosure: { address: undefined, contactName: 'A', contactPhone: undefined } }),
      ),
    );
    expect(none).not.toContain('data-testid="maps-link"');
    expect(html(ready())).not.toContain('maps-link');
    const out = html(
      ready(
        appt({
          disclosure: {
            address: '1 A St&query=x"><b>',
            contactName: undefined,
            contactPhone: undefined,
          },
        }),
      ),
    );
    expect(out).toContain('data-testid="maps-link"');
    expect(out).toContain('query=1%20A%20St%26query%3Dx%22%3E%3Cb%3E');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).toContain('Fixora does not read or send your location');
  });
  it('an address that is unavailable now is said, and the time and the buttons stay (OD-W4-09)', () => {
    const allowed = ['MARK_EN_ROUTE'] as const;
    const out = html(ready(appt({ allowed: [...allowed], disclosureUnavailable: true })));
    expect(out).toContain('The address cannot be shown now. Try again.');
    expect(out).not.toContain('No address or contact is shown here.');
    expect(out).toContain('data-testid="en-route"');
    expect(out).toContain('Arrival window');
    const usual = html(ready(appt({ allowed: [...allowed] })));
    expect(usual).toContain('No address or contact is shown here.');
    expect(usual).not.toContain('cannot be shown now');
  });
  it('FIX-TECH-016 Part 2: a progress tap refused offline says nothing was sent or kept, keeps the buttons, and is announced', () => {
    for (const [action, words] of [
      ['en_route', 'This device is offline, so you were not marked on your way'],
      ['arrived', 'This device is offline, so you were not marked as arrived'],
    ] as const) {
      const detail: Detail = {
        phase: 'refused_offline',
        appointment: appt({ allowed: ['MARK_EN_ROUTE', 'MARK_ARRIVED'] }),
        action,
        seq: 1,
      };
      const out = html(detail);
      expect(out, action).toContain('data-state="refused_offline"');
      expect(out, action).toContain(words);
      expect(out, action).toContain('Nothing was sent and nothing is kept on this device.');
      expect(out, action).toContain('tap it again when you are back online');
      // nothing is promised for later and nothing is claimed as pending or confirmed
      expect(out, action).not.toMatch(
        /queued|will be sent|is sent when|not confirmed|Fixora confirmed/i,
      );
      // the server-allowed buttons stay, for a tap once online
      expect(out, action).toContain('data-testid="en-route"');
      expect(out, action).toContain('data-testid="arrived"');
      expect(announcementOf(detail), action).toBe(`${words}. Nothing was sent.`);
      expect(takesFocus(detail), action).toBe(true);
    }
  });
  it('FIX-TECH-016 Part 2: a tap the Wave 4 build had queued is said to be deleted unsent', () => {
    const dropped = (action: 'en_route' | 'arrived', removed = true): Detail => ({
      phase: 'ready',
      appointment: appt({ allowed: ['MARK_ARRIVED'] }),
      form: 'none',
      dropped: { action, removed },
    });
    const out = html(dropped('arrived'));
    expect(out).toContain('data-testid="queued-tap-dropped"');
    expect(out).toContain('your &quot;I&#x27;ve arrived&quot; tap');
    expect(out).toContain('It was not sent to Fixora and is no longer kept.');
    expect(out).toContain('data-testid="arrived"');
    expect(html(ready())).not.toContain('queued-tap-dropped');
    expect(html(dropped('en_route'))).toContain('your &quot;I&#x27;m on my way&quot; tap');
    // review MINOR-3a: a delete the device refused is not claimed
    const kept = html(dropped('arrived', false));
    expect(kept).toContain('It was not sent to Fixora.');
    expect(kept).toContain('would not let the app remove it, but the app will never send it');
    expect(kept).not.toContain('no longer kept');
    // review MINOR-3c: the notice stays on the "not confirmed" state too
    const unconfirmed = html({
      phase: 'unconfirmed',
      sendKey: SHOWN_KEY,
      appointment: appt(),
      action: 'cancel',
      initial: true,
      dropped: { action: 'en_route', removed: true },
    });
    expect(unconfirmed).toContain('data-testid="queued-tap-dropped"');
    expect(unconfirmed).toContain('We could not confirm your cancellation');
  });
  it('review MINOR-2: a repeated offline refusal moves focus and is announced again', () => {
    const refused = (seq: number): Detail => ({
      phase: 'refused_offline',
      appointment: appt({ allowed: ['MARK_EN_ROUTE'] }),
      action: 'en_route',
      seq,
    });
    expect(focusKeyOf(refused(2))).not.toBe(focusKeyOf(refused(1)));
    expect(focusKeyOf(refused(3))).not.toBe(focusKeyOf(refused(2)));
    expect(announcementOf(refused(2))).not.toBe(announcementOf(refused(1)));
    expect(announcementOf(refused(3))).not.toBe(announcementOf(refused(2)));
    expect(announcementOf(refused(2)).trim()).toBe(announcementOf(refused(1)));
    expect(focusKeyOf(ready())).toBe('');
  });

  it('no state of the screen says a tap is queued on this device', () => {
    const states: Detail[] = [
      ready(appt({ allowed: ['MARK_EN_ROUTE'] })),
      { phase: 'sending', appointment: appt(), action: 'en_route' },
      { phase: 'unconfirmed', sendKey: SHOWN_KEY, appointment: appt(), action: 'arrived' },
      { phase: 'settled', appointment: appt(), settled: { kind: 'not_allowed' } },
      {
        phase: 'settled',
        appointment: appt(),
        settled: { kind: 'en_route', appointment: appt({ state: 'EN_ROUTE' }) },
      },
    ];
    for (const detail of states) {
      expect(html(detail), detail.phase).not.toMatch(/queued|while offline|Try sending now/i);
    }
  });
  it('each refusal code reads in its own words with no reason it does not prove', () => {
    const precondition = html({
      phase: 'settled',
      appointment: appt(),
      settled: { kind: 'precondition' },
    });
    expect(precondition).toContain('A condition for that step is not met');
    expect(precondition).toContain('does not say which');
    expect(precondition).not.toMatch(/ended|cancelled by|too early|too late/i);
  });
  it('sending and unconfirmed use the tap words', () => {
    expect(announcementOf({ phase: 'sending', appointment: appt(), action: 'arrived' })).toContain(
      'arrival mark',
    );
    const lost = html({
      phase: 'unconfirmed',
      sendKey: SHOWN_KEY,
      appointment: appt(),
      action: 'en_route',
    });
    expect(lost).toContain('en-route mark');
  });
});

const memoryStorage = (initial: string | null = null) => {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
    raw: () => value,
  };
};
const wave4 = (subjectId: string, extra: readonly Record<string, unknown>[] = []) =>
  JSON.stringify({
    version: 1,
    intents: [
      {
        subjectId,
        action: 'arrived',
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
        correlationId: '22222222-2222-4222-8222-222222222222',
        payload: {},
        createdAt: 1,
        offline: true,
        sent: false,
      },
      ...extra,
    ],
  });

const A = 'user-a';
const B = 'user-b';

describe('FIX-TECH-016 Part 2: what the screen does on opening and on a tap (pure decisions)', () => {
  it('on opening, a Wave 4 queued tap of this appointment is deleted and named on the ready state', () => {
    const storage = memoryStorage(wave4('a1'));
    const store = createActionIntentStore(storage, { now: () => 2 });
    const detail = loadedDetail(appt(), store, A);
    expect(detail).toMatchObject({ phase: 'ready', dropped: { action: 'arrived', removed: true } });
    expect(storage.raw()).not.toContain('11111111-1111-4111-8111-111111111111');
    expect(loadedDetail(appt(), store, A)).toEqual(ready());
  });
  it('a refused delete is named as not removed, and the tap is still never returned', () => {
    const value = wave4('a1');
    const store = createActionIntentStore(
      {
        getItem: () => value,
        setItem: () => {
          throw new Error('quota');
        },
      },
      { now: () => 2 },
    );
    expect(loadedDetail(appt(), store, A)).toMatchObject({
      phase: 'ready',
      dropped: { action: 'arrived', removed: false },
    });
    expect(store.get('a1', A)).toBeUndefined();
  });
  it('a stored unresolved send shows "not confirmed" (never sent on opening) and keeps the notice', () => {
    const cancel = {
      subjectId: 'a2',
      ownerId: A,
      action: 'cancel',
      idempotencyKey: '33333333-3333-4333-8333-333333333333',
      correlationId: '44444444-4444-4444-8444-444444444444',
      payload: { reason_code: 'X' },
      createdAt: 1,
    };
    const store = createActionIntentStore(memoryStorage(wave4('a2', [cancel])), { now: () => 2 });
    expect(loadedDetail(appt({ id: 'a2' }), store, A)).toEqual({
      phase: 'unconfirmed',
      sendKey: '33333333-3333-4333-8333-333333333333',
      appointment: appt({ id: 'a2' }),
      action: 'cancel',
      initial: true,
      dropped: { action: 'arrived', removed: true },
    });
  });
  it('another appointment is not named; nothing stored is a plain ready state', () => {
    const store = createActionIntentStore(memoryStorage(wave4('other')), { now: () => 2 });
    expect(loadedDetail(appt(), store, A)).toEqual(ready());
  });
  it('a progress tap offline is refused BEFORE anything is stored; online it is stored and sent', () => {
    for (const action of ['en_route', 'arrived'] as const) {
      const storage = memoryStorage();
      const store = createActionIntentStore(storage, { now: () => 1 });
      expect(startTap(store, 'a1', A, action, {}, false)).toBe('refused_offline');
      expect(storage.raw()).toBeNull();
      expect(store.get('a1', A)).toBeUndefined();
      expect(startTap(store, 'a1', A, action, {}, true)).toBe('send');
      expect(store.get('a1', A)).toMatchObject({ action });
    }
  });
  it('reschedule and cancel are unchanged offline (G-TECH-016-4); a different unresolved response blocks', () => {
    const store = createActionIntentStore(memoryStorage(), { now: () => 1 });
    expect(startTap(store, 'a1', A, 'cancel', { reason_code: 'X' }, false)).toBe('send');
    expect(startTap(store, 'a1', A, 'reschedule', {}, true)).toBe('blocked');
  });
});

describe('FIX-TECH-OWNER-BIND: the appointment opened by another person shows and sends nothing of the first', () => {
  const KEY = '33333333-3333-4333-8333-333333333333';
  const stored = (ownerId?: string) =>
    memoryStorage(
      JSON.stringify({
        version: 1,
        intents: [
          {
            subjectId: 'a1',
            ...(ownerId === undefined ? {} : { ownerId }),
            action: 'en_route',
            idempotencyKey: KEY,
            correlationId: '44444444-4444-4444-8444-444444444444',
            payload: {},
            createdAt: 1,
          },
        ],
      }),
    );

  it('person A sees their own unresolved en-route tap as "not confirmed" with the check', () => {
    const store = createActionIntentStore(stored(A), { now: () => 2 });
    const detail = loadedDetail(appt(), store, A);
    expect(detail).toEqual({
      phase: 'unconfirmed',
      sendKey: '33333333-3333-4333-8333-333333333333',
      appointment: appt(),
      action: 'en_route',
      initial: true,
    });
    expect(html(detail)).toContain('Check with Fixora');
  });

  it("person B sees the ready appointment; A's key is gone from the device and B's tap is a NEW key", () => {
    const storage = stored(A);
    const store = createActionIntentStore(storage, { now: () => 2 });
    const detail = loadedDetail(appt(), store, B);
    expect(detail).toEqual(ready());
    expect(html(detail)).not.toContain('Check with Fixora');
    expect(storage.raw()).not.toContain(KEY);
    expect(startTap(store, 'a1', B, 'en_route', {}, true)).toBe('send');
    expect(store.get('a1', B)?.idempotencyKey).not.toBe(KEY);
  });

  it('no owner known, or an entry stored without an owner: nothing is shown and no tap is started', () => {
    const store = createActionIntentStore(stored(A), { now: () => 2 });
    expect(loadedDetail(appt(), store, undefined)).toEqual(ready());
    expect(startTap(store, 'a1', undefined, 'en_route', {}, true)).toBe('blocked');
    const legacy = stored();
    expect(loadedDetail(appt(), createActionIntentStore(legacy, { now: () => 2 }), A)).toEqual(
      ready(),
    );
    expect(legacy.raw()).not.toContain(KEY);
  });
});

describe('a step done on a visit the server does not show any more', () => {
  it.each([
    ['rescheduled', 'Rescheduled.'],
    ['cancelled', 'Cancelled.'],
    ['en_route', 'Marked en route.'],
    ['arrived', 'Marked arrived.'],
  ] as const)('%s: confirmed, with nothing of the visit and no button', (done, title) => {
    const detail: Detail = {
      phase: 'settled',
      appointment: undefined,
      settled: { kind: 'done_not_shown', done },
    };
    const out = html(detail);
    expect(out).toContain(`${title} Fixora confirmed it.`);
    expect(out).toContain('Fixora is not showing you this visit any more');
    expect(out).not.toMatch(/77406|<button|data-testid="appointment"/);
    expect(announcementOf(detail)).toContain(`${title} Fixora confirmed it.`);
    expect(takesFocus(detail)).toBe(true);
  });
});

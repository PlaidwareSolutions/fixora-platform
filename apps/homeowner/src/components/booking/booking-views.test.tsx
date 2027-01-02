import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { readBookingOffer, windowId } from '../../lib/booking/offer';
import { CASE, at, rawOffer, resultWith } from '../../lib/booking/fixtures.test-support';
import type { ClosedByFixora, Outcome } from '../../lib/booking/request-view';
import { CANCEL_FREE } from '../../lib/tracking/cancel-words';
import type { VisitStage } from '../../lib/tracking/visit-stage';
import { BookingEntryView } from './booking-entry';
import {
  blockLabel,
  windowLabel,
  BookingForm,
  NoOfferView,
  OpenRequestView,
  RefusalView,
  RequestOutcomeView,
  SentView,
  type TimesPassed,
} from './booking-views';

const noop = () => undefined;
const offer = readBookingOffer(resultWith(rawOffer()));
if (offer === undefined) throw new Error('fixture');
const form = (step: 'choose' | 'review', picked: number, sending = false): string =>
  renderToStaticMarkup(
    <BookingForm
      caseId={CASE}
      offer={offer}
      chosen={new Set(offer.windows.slice(0, picked).map(windowId))}
      step={step}
      sending={sending}
      onToggle={noop}
      onReview={noop}
      onBack={noop}
      onSend={noop}
    />,
  );
const PRICE =
  /\$|\bprice\b|\bcost\b|\bestimate\b|\bquote\b|\bpay(ment|ing)?\b|\bfee\b|\bcharge\b|\bdeposit\b|\bfree\b|\bbilled?\b/i;

describe('the entry action (FIX-HO-008 D1; FIX-FUL-006 D-9)', () => {
  const REQUEST = '33333333-3333-4333-8333-333333333333';
  it('is shown only when the server offers booking', () => {
    const shown = renderToStaticMarkup(
      <BookingEntryView
        caseId={CASE}
        read={{ offer: readBookingOffer(resultWith(rawOffer())), requests: [] }}
      />,
    );
    expect(shown).toContain('data-testid="booking-entry"');
    expect(shown).toContain(`/diagnose/book?case=${CASE}`);
    for (const none of [{}, resultWith(null), resultWith(rawOffer({ max_windows: 0 }))]) {
      expect(
        renderToStaticMarkup(
          <BookingEntryView caseId={CASE} read={{ offer: readBookingOffer(none), requests: [] }} />,
        ),
      ).toBe('');
    }
  });

  it('shows the sentence about booking only where there is no action', () => {
    for (const offer of [undefined, readBookingOffer(resultWith(rawOffer()))]) {
      const shown = renderToStaticMarkup(
        <BookingEntryView
          caseId={CASE}
          read={{ offer, requests: [{ id: REQUEST, state: 'SCHEDULED' }] }}
          notice={<p>SERVER BOOKING</p>}
        />,
      );
      expect(shown.includes('SERVER BOOKING')).toBe(offer === undefined);
      expect(shown.includes('data-testid="booking-entry"')).toBe(offer !== undefined);
    }
  });

  it('lists the existing requests with a link to each tracking page, with or without an offer', () => {
    for (const offer of [undefined, readBookingOffer(resultWith(rawOffer()))]) {
      const shown = renderToStaticMarkup(
        <BookingEntryView
          caseId={CASE}
          read={{ offer, requests: [{ id: REQUEST, state: 'MATCHING' }] }}
        />,
      );
      expect(shown).toContain('data-testid="booking-request-link"');
      expect(shown).toContain(`/diagnose/request?request=${REQUEST}`);
      expect(shown).toContain('looking for a technician');
      expect(shown.includes('data-testid="booking-entry"')).toBe(offer !== undefined);
    }
  });

  it('review m7: a visit window is labelled in the zone the server names, and always with a zone', () => {
    const w = { startsAt: '2030-03-01T15:00:00.000Z', endsAt: '2030-03-01T17:00:00.000Z' };
    expect(windowLabel(w, 'America/New_York')).toBe('Friday, March 1 at 10:00 AM to 12:00 PM EST');
    expect(windowLabel(w)).toMatch(/ [A-Z][A-Za-z0-9+:-]*$/);
  });

  it('labels a block in the region zone with its part of the day', () => {
    const offer = readBookingOffer(resultWith(rawOffer()));
    if (offer === undefined) throw new Error('no offer');
    expect(blockLabel(at(offer.windows, 0), offer.timeZone)).toBe(
      'Friday, March 1, morning, 8 AM to 12 PM, Central Time',
    );
    expect(blockLabel(at(offer.windows, 1), offer.timeZone)).toBe(
      'Friday, March 1, afternoon, 12 PM to 5 PM, Central Time',
    );
  });
});

describe('the form', () => {
  it('lists only the windows the server listed, with a labelled group', () => {
    const html = form('choose', 0);
    expect(html.match(/data-testid="booking-window"/g)).toHaveLength(3);
    expect(html).toContain('<legend>When are you available?</legend>');
    expect(html).toContain('<button type="submit" disabled=""');
  });
  it('stops at the limit the server set', () => {
    const html = form('choose', 2);
    // exactly the one unticked box is disabled; the submit button stays enabled
    expect(html.match(/disabled=""/g)).toHaveLength(1);
  });
  it('the review says what is not yet true and shows no created text while sending', () => {
    const html = form('review', 1, true);
    expect(html).toContain('No technician is booked yet');
    expect(html).toContain('SERVER COMMITMENT NOTICE');
    expect(html).toContain('Sending');
    expect(html).not.toMatch(/\b(booked for|confirmed for|on its way|found a technician|success)/i);
  });
  it('shows no server notice when the server sent none', () => {
    const none = readBookingOffer(resultWith(rawOffer({ notice: null })));
    if (none === undefined) throw new Error('fixture');
    const html = renderToStaticMarkup(
      <BookingForm
        caseId={CASE}
        offer={none}
        chosen={new Set([windowId(at(none.windows, 0))])}
        step="review"
        sending={false}
        onToggle={noop}
        onReview={noop}
        onBack={noop}
        onSend={noop}
      />,
    );
    expect(html).not.toContain('booking-notice');
  });
});

describe('an open request for the same problem', () => {
  const [A, B] = [
    '33333333-3333-4333-8333-333333333333',
    '44444444-4444-4444-8444-444444444444',
  ] as const;
  const view = (requests: Parameters<typeof OpenRequestView>[0]['requests']) =>
    renderToStaticMarkup(
      <OpenRequestView
        requests={requests}
        windows={offer.windows.slice(0, 1)}
        zone="America/Chicago"
        onAnother={noop}
        onChooseAgain={noop}
      />,
    );
  it('says what it is and since when, offers to open it first, and another one second', () => {
    const html = view([{ id: A, state: 'MATCHING', since: '2030-01-01T18:00:00.000Z' }]);
    expect(html).toContain('You already have a request for this problem');
    expect(html).toContain(
      'Your request: looking for a technician, since Jan 1, 2030, 12:00 PM CST',
    );
    expect(html.indexOf('Open it')).toBeLessThan(html.indexOf('Ask for another one as well'));
    expect(html.indexOf('Ask for another one as well')).toBeLessThan(
      html.indexOf('Choose other times'),
    );
    expect(html).toContain(blockLabel(at(offer.windows, 0), 'America/Chicago'));
    expect(html).not.toMatch(PRICE);
  });
  it('names each of several, and guesses nothing that could not be read', () => {
    const html = view([
      { id: A, state: undefined, since: undefined },
      { id: B, state: 'SCHEDULED', since: '2030-01-01T18:00:00.000Z' },
    ]);
    expect(html).toContain('You already have requests for this problem');
    expect(html).toContain('Request 2: see the request<');
    expect(html).toContain('aria-label="Open it: request 1"');
  });
});

describe('outcomes and refusals', () => {
  const outcomes: Outcome[] = [
    'matching',
    'manual',
    'none',
    'cancelled',
    'assigned',
    'scheduled',
    'neutral',
  ];
  it('each outcome has its own title, no cancel control and no waitlist', () => {
    const titles = new Set<string>();
    for (const o of outcomes) {
      const html = renderToStaticMarkup(
        <RequestOutcomeView outcome={o} stale={false} onRetry={noop} />,
      );
      expect(html).toContain(`data-outcome="${o}"`);
      titles.add(/data-testid="request-title">([^<]*)</.exec(html)?.[1] ?? '');
      expect(html).not.toMatch(/cancel (this|your) request|<button[^>]*>\s*Cancel/i);
    }
    expect(titles.size).toBe(outcomes.length);
  });
  it('names the service when the server does, in words, and says nothing without it', () => {
    const html = (tradeCode?: string) =>
      renderToStaticMarkup(
        <RequestOutcomeView
          outcome="matching"
          tradeCode={tradeCode}
          stale={false}
          onRetry={noop}
        />,
      );
    expect(html('HVAC')).toContain('Service: AC &amp; heat');
    expect(html()).not.toContain('Service:');
  });
  it('only a matching request says it is looking, and none says a technician is booked', () => {
    const text = (o: Outcome) =>
      renderToStaticMarkup(<RequestOutcomeView outcome={o} stale={false} onRetry={noop} />);
    expect(text('matching')).toContain('Looking for a technician');
    for (const o of outcomes.filter((x) => x !== 'matching'))
      expect(text(o)).not.toContain('Looking for');
    for (const o of outcomes)
      expect(
        text(o).replace('No technician is booked yet and no appointment time is confirmed.', ''),
      ).not.toMatch(/\bbooked\b|confirmed for/i);
  });
  it('an assigned request says no time is set only while the server names no visit', () => {
    const text = (o: Outcome, noVisit: boolean) =>
      renderToStaticMarkup(
        <RequestOutcomeView outcome={o} noVisit={noVisit} stale={false} onRetry={noop} />,
      );
    expect(text('assigned', true)).toContain('No visit time is set for this request yet.');
    expect(text('assigned', true)).toContain('href="/calendar"');
    expect(text('assigned', false)).not.toMatch(/visit time|not confirmed/);
    for (const o of outcomes.filter((x) => x !== 'assigned'))
      expect(text(o, true)).toBe(text(o, false));
  });
  it('times that are over: the page says so and what to do, instead of waiting for a visit time', () => {
    const text = (
      o: Outcome,
      timesPassed: TimesPassed | undefined,
      visitStage: VisitStage = 'planned',
    ) =>
      renderToStaticMarkup(
        <RequestOutcomeView
          outcome={o}
          noVisit
          timesPassed={timesPassed}
          visitStage={visitStage}
          stale={false}
          onRetry={noop}
        />,
      );
    const mine = { mayCancel: true, caseId: 'c-1', notStarted: true };
    for (const html of [text('assigned', mine), text('scheduled', mine, 'cancelled')]) {
      expect(html).toContain('The times you gave us have passed, and no visit is booked.');
      expect(html).toContain('cancel this request and send a new one');
      expect(html).toContain(CANCEL_FREE);
      expect(html).toContain('href="/diagnose/result?case=c-1"');
      expect(html).toContain('If that is not possible, start a new diagnosis.');
      expect(html).not.toMatch(/Once it is|If a new time is set|No visit time is set/);
    }
    // a member of the household cannot cancel it: they are told who can, and nothing about a charge
    const member = text('assigned', { ...mine, mayCancel: false });
    expect(member).toContain(
      'The times given for this request have passed, and no visit is booked.',
    );
    expect(member).toContain('The person who made the request can cancel it');
    expect(member).not.toMatch(/charged|href="\/diagnose/);
    expect(text('assigned', { ...mine, caseId: undefined })).not.toContain('your result');
    // the cancelled visit itself is not read yet: no visit is called scheduled meanwhile
    expect(text('scheduled', mine)).toContain('No visit is planned now');
    expect(text('scheduled', mine)).not.toContain('Your appointment');
    // a visit that began or is over, or a request that is something else, keeps its words
    for (const stage of ['begun', 'done'] as const)
      expect(text('scheduled', mine, stage)).toBe(text('scheduled', undefined, stage));
    // waiting for a person: the same way on, without the sentence that speaks of a technician
    const waits = text('manual', mine);
    expect(waits).toContain('A person is looking at your request');
    expect(waits).toContain('cancel this request and send a new one');
    expect(waits).toContain('href="/diagnose/result?case=c-1"');
    expect(waits).not.toMatch(/technician|charged|yet/i);
    expect(text('manual', { ...mine, mayCancel: false })).toContain(
      'The person who made the request can cancel it',
    );
    expect(text('manual', undefined)).toContain('No technician is booked yet');
    // work may have started: the fact stays, nobody is told to start again or that it is free
    for (const mayCancel of [true, false])
      for (const html of [
        text('assigned', { ...mine, mayCancel, notStarted: false }),
        text('scheduled', { ...mine, mayCancel, notStarted: false }, 'cancelled'),
      ]) {
        expect(html).toContain('have passed, and no visit is booked.');
        expect(html).toContain('href="/support"');
        expect(html).not.toMatch(/charged|send a new one|Open your result|Once it is/);
      }
    for (const o of outcomes.filter((x) => !['assigned', 'scheduled', 'manual'].includes(x)))
      expect(text(o, mine)).toBe(text(o, undefined));
  });
  it('a visit begun, cancelled or done is no longer called scheduled; no other state changes its words', () => {
    const text = (o: Outcome, visitStage: VisitStage) =>
      renderToStaticMarkup(
        <RequestOutcomeView outcome={o} visitStage={visitStage} stale={false} onRetry={noop} />,
      );
    expect(text('scheduled', 'planned')).toContain('Your appointment is scheduled');
    const words = {
      begun: 'How it stands now is shown below.',
      cancelled: 'Your appointment was cancelled. Your request is still open',
      done: 'visit is over',
    } as const;
    for (const stage of ['begun', 'cancelled', 'done'] as const) {
      expect(text('scheduled', stage)).not.toMatch(/scheduled(?!")/);
      expect(text('scheduled', stage)).toContain(words[stage]);
      for (const o of outcomes.filter((x) => x !== 'scheduled'))
        expect(text(o, stage)).toBe(text(o, 'planned'));
    }
  });
  it('a request Fixora closed says who closed it and why; a reason the server does not tell is not guessed', () => {
    const text = (closed: ClosedByFixora | undefined, o: Outcome = 'cancelled') =>
      renderToStaticMarkup(
        <RequestOutcomeView outcome={o} closedByFixora={closed} stale={false} onRetry={noop} />,
      );
    for (const [closed, why] of [
      ['HOMEOWNER_NOT_REACHED', 'We tried to reach you and could not'],
      ['HOMEOWNER_ASKED', 'Someone in your household asked us to close it'],
      [null, 'A person at Fixora closed it. Contact support'],
    ] as const) {
      expect(text(closed)).toContain('Fixora closed this request');
      expect(text(closed)).toContain(why);
      expect(text(closed)).toContain('Nothing further will happen on it.');
    }
    expect(text(undefined)).toContain('This request was cancelled');
    expect(text('HOMEOWNER_ASKED', 'manual')).toBe(text(undefined, 'manual'));
  });
  it('a stale outcome is marked', () => {
    expect(
      renderToStaticMarkup(<RequestOutcomeView outcome="matching" stale onRetry={noop} />),
    ).toContain('request-stale');
  });
  it('a refusal says nothing was sent and offers the waitlist only as a conditional option', () => {
    const waitlist = renderToStaticMarkup(
      <RefusalView
        refusal={{ kind: 'precondition', alternative: 'waitlist' }}
        onChooseAgain={noop}
        onRetry={noop}
      />,
    );
    expect(waitlist).toContain('Nothing was sent');
    expect(waitlist).toContain('href="/waitlist"');
    expect(waitlist).toContain('can&#x27;t be created right now');
    expect(waitlist).toContain('If Fixora doesn&#x27;t serve your area yet');
    // no claim that this homeowner is out of area, and no "here"
    expect(waitlist).not.toMatch(/out of (the |our )?area|cannot take|for this job here|\bhere\b/i);
    const none = renderToStaticMarkup(
      <RefusalView
        refusal={{ kind: 'trade', alternative: 'none' }}
        onChooseAgain={noop}
        onRetry={noop}
      />,
    );
    expect(none).not.toContain('/waitlist');
    expect(none).toContain('href="/support"');
  });
  it('each refusal kind has its own neutral sentence with no geographic or capability claim', () => {
    const text = (
      kind: 'trade' | 'urgency' | 'windows' | 'unavailable' | 'precondition' | 'other',
    ) =>
      renderToStaticMarkup(
        <RefusalView refusal={{ kind, alternative: 'none' }} onChooseAgain={noop} onRetry={noop} />,
      );
    expect(text('trade')).toContain('This job can&#x27;t be booked right now.');
    expect(text('urgency')).toContain('urgency can&#x27;t be booked online right now.');
    for (const k of ['trade', 'urgency', 'precondition', 'other'] as const)
      expect(text(k)).not.toMatch(/\bhere\b|for this job|area|cannot take/i);
  });
  it('no state shows a price or payment word', () => {
    const pages = [
      form('choose', 1),
      form('review', 1),
      renderToStaticMarkup(<NoOfferView caseId={CASE} />),
      ...outcomes.map((o) =>
        renderToStaticMarkup(<RequestOutcomeView outcome={o} stale onRetry={noop} />),
      ),
      ...(['windows', 'trade', 'urgency', 'unavailable', 'precondition'] as const).map((kind) =>
        renderToStaticMarkup(
          <RefusalView
            refusal={{ kind, alternative: 'retry' }}
            onChooseAgain={noop}
            onRetry={noop}
          />,
        ),
      ),
    ].map((h) => h.replace(/<[^>]*>/g, ' '));
    for (const text of pages) expect(PRICE.test(text), text).toBe(false);
  });
});

describe('focus and announcement (m3)', () => {
  it('each step heading is a programmatic focus target', () => {
    for (const html of [form('choose', 1), form('review', 1)])
      expect(html).toMatch(/<h1 id="booking-heading" tabindex="-1">/);
    const refused = renderToStaticMarkup(
      <RefusalView
        refusal={{ kind: 'trade', alternative: 'none' }}
        onChooseAgain={noop}
        onRetry={noop}
      />,
    );
    expect(refused).toMatch(/<h1 id="refusal-heading" tabindex="-1">/);
    expect(renderToStaticMarkup(<SentView requestId={CASE} />)).toMatch(
      /<h1 id="sent-heading" tabindex="-1">/,
    );
  });
  it('while sending, a polite status is announced and the send button stays focusable', () => {
    const sending = form('review', 1, true);
    expect(sending).toMatch(/data-testid="booking-sending"[^>]*>Sending your request/);
    expect(sending).toContain('aria-live="polite"');
    expect(sending).toMatch(/aria-disabled="true"[^>]*data-testid="booking-send"/);
    expect(/<button[^>]*\bdisabled=""[^>]*data-testid="booking-send"/.test(sending)).toBe(false);
    // the status region exists, empty, before sending so the change is announced
    expect(form('review', 1)).toMatch(/data-testid="booking-sending"[^>]*><\/p>/);
  });
  it('the sent view keeps a link to the request when the move on does not happen (m7)', () => {
    const html = renderToStaticMarkup(<SentView requestId={CASE} />);
    expect(html).toContain(`/diagnose/request?request=${CASE}`);
    expect(html).toContain('No technician is booked yet');
  });
});

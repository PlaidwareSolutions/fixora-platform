import { describe, expect, it } from 'vitest';

import { readBookingOffer, signatureOf, sortedChoice, windowId } from './offer';
import { CASE, PROPERTY, at, W1, W2, W3, rawOffer, resultWith } from './fixtures.test-support';

describe('the booking offer allowlist (FIX-HO-008 D3)', () => {
  it('reads a valid offer and nothing else', () => {
    const offer = readBookingOffer(resultWith(rawOffer()));
    expect(offer).toBeDefined();
    expect(offer?.propertyId).toBe(PROPERTY);
    expect(offer?.tradeCode).toBe('TEST_TRADE');
    expect(offer?.urgency).toBe('STANDARD');
    expect(offer?.maxWindows).toBe(2);
    expect(offer?.windows).toHaveLength(3);
    expect(offer?.notice).toBe('SERVER COMMITMENT NOTICE');
  });

  it('copies no field outside the allowlist, at any level', () => {
    const hostile = rawOffer({
      price: '$99',
      html: '<img src=x onerror=alert(1)>',
      allowed_windows: [{ ...W1, quote: 'HOSTILE' }, W2],
    });
    const offer = readBookingOffer({ ...resultWith(hostile), extra: 'HOSTILE' });
    expect(Object.keys(offer ?? {}).sort()).toEqual(
      ['maxWindows', 'notice', 'propertyId', 'timeZone', 'tradeCode', 'urgency', 'windows'].sort(),
    );
    expect(JSON.stringify(offer)).not.toMatch(/HOSTILE|price|\$99|onerror/);
    expect(Object.keys(offer?.windows[0] ?? {}).sort()).toEqual(['endsAt', 'part', 'startsAt']);
  });

  it('no offer is no action', () => {
    expect(readBookingOffer(undefined)).toBeUndefined();
    expect(readBookingOffer(null)).toBeUndefined();
    expect(readBookingOffer({})).toBeUndefined();
    expect(readBookingOffer(resultWith(null))).toBeUndefined();
    expect(readBookingOffer(resultWith([]))).toBeUndefined();
    expect(readBookingOffer(resultWith('yes'))).toBeUndefined();
  });

  it.each([
    ['a property id that is not a uuid', { property_id: 'abc' }],
    ['a trade code that is not a code', { trade_code: 'plumbing; drop' }],
    ['no urgency', { urgency: undefined }],
    ['a max of zero', { max_windows: 0 }],
    ['a fractional max', { max_windows: 1.5 }],
    ['a max beyond the listed windows', { max_windows: 9 }],
    ['no windows', { allowed_windows: [] }],
    [
      'a window that ends before it starts',
      {
        max_windows: 1,
        allowed_windows: [{ ...W1, starts_at: W1.ends_at, ends_at: W1.starts_at }],
      },
    ],
    [
      'a window that is not a date',
      { max_windows: 1, allowed_windows: [{ ...W1, starts_at: 'soon' }] },
    ],
    ['a duplicate window', { allowed_windows: [W1, W1] }],
    ['a notice that is not a string', { notice: 4 }],
    // FIX-FUL-006: the zone and the part of the day are the server's; a missing or unknown one refuses
    ['no zone', { time_zone: undefined }],
    ['a zone the browser does not know', { time_zone: 'Mars/Olympus' }],
    [
      'a window without its part of the day',
      { allowed_windows: [{ ...W1, part_of_day: undefined }, W2] },
    ],
    [
      'a part of the day the server does not name',
      { allowed_windows: [{ ...W1, part_of_day: 'EVENING' }, W2] },
    ],
  ])('refuses the whole offer for %s', (_name, over) => {
    expect(readBookingOffer(resultWith(rawOffer(over)))).toBeUndefined();
  });

  it('a missing notice is none, not an error', () => {
    expect(readBookingOffer(resultWith(rawOffer({ notice: undefined })))?.notice).toBeNull();
    expect(readBookingOffer(resultWith(rawOffer({ notice: '' })))?.notice).toBeNull();
  });
});

describe('the submission identity (retry creates one request)', () => {
  const offer = readBookingOffer(resultWith(rawOffer()));
  if (offer === undefined) throw new Error('fixture');
  it('does not depend on the order of ticking', () => {
    const a = sortedChoice(
      offer,
      new Set([windowId(at(offer.windows, 1)), windowId(at(offer.windows, 0))]),
    );
    const b = sortedChoice(
      offer,
      new Set([windowId(at(offer.windows, 0)), windowId(at(offer.windows, 1))]),
    );
    expect(signatureOf(CASE, offer, a)).toBe(signatureOf(CASE, offer, b));
    expect(a.map((w) => w.startsAt)).toEqual([W1.starts_at, W2.starts_at]);
  });
  it('sorts by start even when the server lists the windows out of order', () => {
    const shuffled = readBookingOffer(
      resultWith(rawOffer({ allowed_windows: [W3, W1, W2], max_windows: 3 })),
    );
    if (shuffled === undefined) throw new Error('fixture');
    const all = new Set(shuffled.windows.map(windowId));
    expect(sortedChoice(shuffled, all).map((w) => w.startsAt)).toEqual([
      W1.starts_at,
      W2.starts_at,
      W3.starts_at,
    ]);
  });
  it('changes with the selection and the case', () => {
    const one = sortedChoice(offer, new Set([windowId(at(offer.windows, 0))]));
    const two = sortedChoice(offer, new Set([windowId(at(offer.windows, 2))]));
    expect(signatureOf(CASE, offer, one)).not.toBe(signatureOf(CASE, offer, two));
    expect(signatureOf(CASE, offer, one)).not.toBe(signatureOf('other', offer, one));
    expect(W3.starts_at).toBeTruthy();
  });
  it('changes with the trade, the urgency and the property (m4)', () => {
    const one = sortedChoice(offer, new Set([windowId(at(offer.windows, 0))]));
    const base = signatureOf(CASE, offer, one);
    expect(signatureOf(CASE, { ...offer, tradeCode: 'OTHER_TRADE' }, one)).not.toBe(base);
    expect(signatureOf(CASE, { ...offer, urgency: 'URGENT' }, one)).not.toBe(base);
    expect(
      signatureOf(CASE, { ...offer, propertyId: '33333333-3333-4333-8333-333333333333' }, one),
    ).not.toBe(base);
  });
});

describe('the offer ids follow the server rule (m5)', () => {
  it('accepts any 8-4-4-4-12 hex id, with no version or variant requirement', () => {
    for (const id of [
      '00000000-0000-0000-0000-000000000000',
      '12345678-1234-1234-1234-123456789abc',
    ]) {
      expect(readBookingOffer(resultWith(rawOffer({ property_id: id })))?.propertyId).toBe(id);
    }
  });
  it('still refuses what is not an id', () => {
    for (const id of [
      'abc',
      '1234567812341234123412345678',
      'zzzzzzzz-1234-1234-1234-123456789abc',
    ]) {
      expect(readBookingOffer(resultWith(rawOffer({ property_id: id })))).toBeUndefined();
    }
  });
});

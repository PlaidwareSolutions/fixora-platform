import type { ApiFailure, ApiResult, TechnicianOfferResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  CLOSED_COPY,
  CLOSED_FALLBACK,
  closedCopy,
  OFFER_OPERATIONS,
  hasExpiry,
  loadClosedState,
  loadOffers,
  nextExpiryMs,
  phaseOf,
  remainingText,
  toView,
  vanished,
} from './offers';

const NOW = Date.parse('2026-11-20T12:00:00Z');
const offer = (over: Partial<TechnicianOfferResponse> = {}): TechnicianOfferResponse => ({
  id: 'o1',
  service_request_id: 'r1',
  state: 'OFFERED',
  offered_at: '2026-11-20T11:00:00Z',
  expires_at: '2026-11-20T13:52:00Z',
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: 'g1',
  availability_windows: [{ starts_at: '2026-11-22T15:00:00Z', ends_at: '2026-11-22T19:00:00Z' }],
  version: 1,
  ...over,
});
const ok = <T>(data: T): ApiResult<T> => ({
  ok: true,
  status: 200,
  data,
  replayed: false,
  correlationId: 'c',
});
const api = (status: number, code: string): ApiResult<never> => ({
  ok: false,
  failure: {
    kind: 'api',
    status,
    code,
    message: 'x',
    retryable: false,
    details: {},
    correlationId: 'c',
  } satisfies ApiFailure,
});
const reader = (answers: Record<string, ApiResult<unknown>>) =>
  ({
    call: (operation: string) => {
      const answer = answers[operation];
      return answer === undefined
        ? Promise.reject(new Error(`unexpected operation ${operation}`))
        : Promise.resolve(answer);
    },
  }) as never;

describe('offer view model (FIX-TECH-002 D5)', () => {
  it('copies exactly the allowlisted area-level fields, nothing else', () => {
    const hostile = { ...offer(), street_address: '1 Main St', price: 100, distance_km: 3 };
    const view = toView(hostile);
    expect(Object.keys(view).sort()).toEqual(
      ['expiresAt', 'id', 'postalCode', 'state', 'tradeCode', 'windows'].sort(),
    );
    expect(JSON.stringify(view)).not.toMatch(/Main St|price|distance|service_request|r1|g1/);
  });
});

describe('phaseOf (FIX-TECH-002 D2: the device clock only closes, never opens)', () => {
  it('an OFFERED row before its instant is open, at or after it is expired', () => {
    expect(phaseOf(toView(offer()), NOW)).toBe('open');
    expect(phaseOf(toView(offer({ expires_at: '2026-11-20T12:00:00Z' })), NOW)).toBe('expired');
    expect(phaseOf(toView(offer({ expires_at: '2026-11-20T11:59:59Z' })), NOW)).toBe('expired');
  });
  it('a row the server does not call OFFERED is never open, whatever the clock says', () => {
    for (const state of ['EXPIRED', 'WITHDRAWN', 'ACCEPTED', 'DECLINED', 'CREATED', 'UNKNOWN_X']) {
      expect(phaseOf(toView(offer({ state })), NOW - 10 ** 9)).not.toBe('open');
    }
    expect(phaseOf(toView(offer({ state: 'EXPIRED' })), NOW)).toBe('expired');
    expect(phaseOf(toView(offer({ state: 'WITHDRAWN' })), NOW)).toBe('closed');
  });
});

describe('remainingText and nextExpiryMs', () => {
  it('formats the time left from the server instant', () => {
    expect(remainingText('2026-11-20T13:52:00Z', NOW)).toBe('1 h 52 min left');
    expect(remainingText('2026-11-20T12:30:00Z', NOW)).toBe('30 min left');
    expect(remainingText('2026-11-20T12:00:30Z', NOW)).toBe('under a minute left');
    expect(remainingText('2026-11-20T12:00:00Z', NOW)).toBe('');
    expect(remainingText(null, NOW)).toBe('');
  });
  it('finds the soonest future expiry among OFFERED rows only', () => {
    const rows = [
      toView(offer({ id: 'a', expires_at: '2026-11-20T13:00:00Z' })),
      toView(offer({ id: 'b', expires_at: '2026-11-20T12:10:00Z' })),
      toView(offer({ id: 'c', expires_at: '2026-11-20T12:05:00Z', state: 'WITHDRAWN' })),
      toView(offer({ id: 'd', expires_at: '2026-11-20T11:00:00Z' })),
    ];
    expect(nextExpiryMs(rows, NOW)).toBe(Date.parse('2026-11-20T12:10:00Z'));
    expect(nextExpiryMs([], NOW)).toBeUndefined();
  });
  it('once the earliest instant has passed, the next later offer gets the timer', () => {
    const rows = [
      toView(offer({ id: 'a', expires_at: '2026-11-20T12:10:00Z' })),
      toView(offer({ id: 'b', expires_at: '2026-11-20T12:40:00Z' })),
    ];
    const later = Date.parse('2026-11-20T12:15:00Z');
    expect(nextExpiryMs(rows, later)).toBe(Date.parse('2026-11-20T12:40:00Z'));
    expect(nextExpiryMs(rows, Date.parse('2026-11-20T12:41:00Z'))).toBeUndefined();
    // a wait from the device clock never lands on the past instant
    expect(nextExpiryMs(rows, NOW)).toBe(Date.parse('2026-11-20T12:10:00Z'));
  });
  it('knows whether an expiry is usable', () => {
    expect(hasExpiry('2026-11-20T12:10:00Z')).toBe(true);
    expect(hasExpiry(null)).toBe(false);
    expect(hasExpiry('not a time')).toBe(false);
  });
});

describe('loadOffers (FIX-TECH-002 D4)', () => {
  it('maps the server list to views, in the server order', async () => {
    const result = await loadOffers(
      reader({ listMyJobOffers: ok({ offers: [offer({ id: 'a' }), offer({ id: 'b' })] }) }),
      'c',
    );
    expect(
      result.ok && result.data.kind === 'offers' && result.data.offers.map((o) => o.id),
    ).toEqual(['a', 'b']);
  });
  it('a 403 is the refused state; an outage, a timeout and an expired session are failures', async () => {
    const refused = await loadOffers(
      reader({ listMyJobOffers: api(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED') }),
      'c',
    );
    expect(refused.ok && refused.data.kind).toBe('refused');
    for (const [status, code] of [
      [503, 'DATABASE_UNAVAILABLE'],
      [401, 'AUTH_CREDENTIAL_EXPIRED'],
    ] as const) {
      expect((await loadOffers(reader({ listMyJobOffers: api(status, code) }), 'c')).ok).toBe(
        false,
      );
    }
  });
  it('uses only the two read operations; accept and decline are not among them', () => {
    expect([...OFFER_OPERATIONS]).toEqual(['listMyJobOffers', 'getJobOffer']);
  });
});

describe('offers that left the list (FIX-TECH-002 D3)', () => {
  it('finds exactly the OFFERED rows missing from the fresh answer', () => {
    const before = [toView(offer({ id: 'a' })), toView(offer({ id: 'b' }))];
    expect(vanished(before, [toView(offer({ id: 'b' }))]).map((o) => o.id)).toEqual(['a']);
    expect(vanished(before, before)).toEqual([]);
  });
  it('reads the closed state from the server, or nothing when the read fails', async () => {
    expect(
      await loadClosedState(reader({ getJobOffer: ok(offer({ state: 'WITHDRAWN' })) }), 'o1', 'c'),
    ).toEqual({ kind: 'state', state: 'WITHDRAWN' });
    expect(
      await loadClosedState(reader({ getJobOffer: api(503, 'DATABASE_UNAVAILABLE') }), 'o1', 'c'),
    ).toEqual({ kind: 'unreadable' });
  });
  it('says when the server does not show the offer to the person any more', async () => {
    expect(
      await loadClosedState(
        reader({ getJobOffer: api(403, 'FULFILLMENT_ACTOR_NOT_PERMITTED') }),
        'o1',
        'c',
      ),
    ).toEqual({ kind: 'refused' });
  });
  it('says when it is the account that is refused, not this offer only', async () => {
    expect(
      await loadClosedState(
        reader({ getJobOffer: api(403, 'IDENTITY_ACCOUNT_RESTRICTED') }),
        'o1',
        'c',
      ),
    ).toMatchObject({ kind: 'account_refused', state: 'account_restricted' });
  });
  it('indexes the copy by own keys only', () => {
    expect(closedCopy('__proto__')).toBe(CLOSED_FALLBACK);
    expect(closedCopy('constructor')).toBe(CLOSED_FALLBACK);
    expect(closedCopy('WITHDRAWN')).toBe(CLOSED_COPY.WITHDRAWN);
  });
  it('has fixed copy for each closed state the server can report', () => {
    expect(Object.keys(CLOSED_COPY).sort()).toEqual([
      'ACCEPTED',
      'DECLINED',
      'EXPIRED',
      'WITHDRAWN',
    ]);
  });
});

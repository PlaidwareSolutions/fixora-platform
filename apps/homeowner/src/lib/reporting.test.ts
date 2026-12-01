import { describe, expect, it } from 'vitest';

import { type ClientReport, createReporter } from './reporting';

describe('the client reporter (AC-16)', () => {
  it('passes a report of the allowed fields', () => {
    const seen: ClientReport[] = [];
    createReporter((report) => seen.push(report)).report({
      kind: 'error',
      name: 'load_failed',
      route: '/home',
      state: 'unexpected',
      correlationId: '22222222-2222-4222-8222-222222222222',
    });
    expect(seen).toHaveLength(1);
  });

  it.each([
    { token: 'x' },
    { authorization: 'Bearer x' },
    { email: 'person@example.test' },
    { subject: 'provider-subject' },
    { sessionId: 'x' },
    { idempotencyKey: 'x' },
    { password: 'x' },
    { route: 'person@example.test' },
    { name: 'a b c' },
  ])('drops a report carrying %j', (extra) => {
    const seen: ClientReport[] = [];
    createReporter((report) => seen.push(report)).report({
      kind: 'funnel',
      name: 'sign_in_started',
      route: '/sign-in',
      ...extra,
    });
    expect(seen).toEqual([]);
  });
});

describe('the market field and the property funnel (K1)', () => {
  const market = 'acd061c7-60c3-4619-b6e2-c138cbb34abe';
  const base = { kind: 'funnel', name: 'property_created_viewed', route: '/property/onboard' };

  it('passes a uuid market id', () => {
    const seen: ClientReport[] = [];
    createReporter((report) => seen.push(report)).report({ ...base, marketId: market });
    expect(seen).toHaveLength(1);
  });

  it.each(['Placeholder market', '77002', '12 Elm Street', '', 'acd061c7'])(
    'drops a market id that is not a uuid: %j',
    (marketId) => {
      const seen: ClientReport[] = [];
      createReporter((report) => seen.push(report)).report({ ...base, marketId });
      expect(seen).toEqual([]);
    },
  );

  it('has no field for an address, a ZIP, a consent text or an identifier', () => {
    const seen: ClientReport[] = [];
    const reporter = createReporter((report) => seen.push(report));
    for (const field of ['address', 'postalCode', 'consentText', 'model', 'serial']) {
      reporter.report({ ...base, [field]: 'x' });
    }
    expect(seen).toEqual([]);
  });

  it('lists the funnel events once each', async () => {
    const { FUNNEL_EVENTS } = await import('./reporting');
    expect(new Set(FUNNEL_EVENTS).size).toBe(FUNNEL_EVENTS.length);
    // 14 until FIX-HO-004, which adds three diagnostic intake events ; FIX-HO-005 adds seven capture and upload events;
    // FIX-HO-018 adds five install and update events; FIX-HO-015 one service-history event
    expect(FUNNEL_EVENTS).toHaveLength(45);
  });

  it('pins the three first-task events of the install offer to the event list (FIX-HO-018, review m8)', async () => {
    const { FIRST_TASK_EVENTS, FUNNEL_EVENTS } = await import('./reporting');
    expect(Object.values(FIRST_TASK_EVENTS).sort()).toEqual([
      'booking_request_sent',
      'capture_submitted',
      'property_created_viewed',
    ]);
    for (const name of Object.values(FIRST_TASK_EVENTS)) {
      expect(FUNNEL_EVENTS as readonly string[]).toContain(name);
    }
  });
});

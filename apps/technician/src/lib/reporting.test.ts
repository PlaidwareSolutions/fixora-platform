import { describe, expect, it } from 'vitest';

import { FUNNEL_EVENTS, type ClientReport, createReporter } from './reporting';

describe('the client reporter (FIX-TECH-001 D9)', () => {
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
    { technicianId: 'abcdef12' },
    { marketId: 'acd061c7-60c3-4619-b6e2-c138cbb34abe' },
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

  it('lists the funnel events once each, and only those of this app', () => {
    expect(new Set(FUNNEL_EVENTS).size).toBe(FUNNEL_EVENTS.length);
    expect([...FUNNEL_EVENTS]).toEqual([
      'sign_in_started',
      'sign_in_completed',
      'technician_context_viewed',
      'job_offers_viewed',
      'job_offer_opened',
      'job_offer_accept_confirmed',
      'job_offer_decline_confirmed',
      'pwa_update_available',
      'pwa_update_applied',
    ]);
  });
});

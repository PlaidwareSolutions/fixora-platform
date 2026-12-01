import { describe, expect, it } from 'vitest';

import { FUNNEL_EVENTS, type ClientReport, createReporter } from './reporting';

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

describe('the contractor funnel (FIX-CON-001 D-10)', () => {
  it('lists the funnel events once each, with no identifier, name or role in any of them', () => {
    expect(new Set(FUNNEL_EVENTS).size).toBe(FUNNEL_EVENTS.length);
    expect(FUNNEL_EVENTS).toEqual([
      'sign_in_started',
      'sign_in_completed',
      'organization_context_viewed',
      'no_organization_viewed',
      'roster_viewed',
      'technician_detail_viewed',
      'availability_viewed',
      'technician_invited',
      'members_viewed',
      'member_removed',
      'profile_viewed',
      'profile_saved',
      'agreement_accepted',
      'service_zones_viewed',
      'service_zones_saved',
      'team_viewed',
      'member_roles_changed',
      'credentials_viewed',
      'credential_submitted',
      'credential_document_uploaded',
      'insurance_viewed',
      'insurance_recorded',
      'insurance_document_uploaded',
      'job_report_viewed',
      'payout_report_viewed',
      'payout_report_exported',
    ]);
  });

  it('refuses the market field the homeowner report carries', () => {
    const seen: ClientReport[] = [];
    createReporter((report) => seen.push(report)).report({
      kind: 'funnel',
      name: 'organization_context_viewed',
      route: '/dashboard',
      marketId: 'acd061c7-60c3-4619-b6e2-c138cbb34abe',
    });
    expect(seen).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import { type ToDoFacts, toDosOf } from './to-do';

type Credential = NonNullable<ToDoFacts['credentials']>[number];
type Technician = NonNullable<ToDoFacts['technicians']>[number];

const credential = (over: Partial<Credential> = {}): Credential => ({
  id: 'c1',
  contractor_id: 'o1',
  technician_id: null,
  kind: 'LICENSE',
  credential_code: 'FIXTURE_LICENCE',
  status: 'VERIFIED',
  expires_at: '2031-02-03T00:00:00.000Z',
  decision_reason_code: null,
  version: 1,
  ...over,
});
const insurance = credential({ id: 'c2', kind: 'INSURANCE', credential_code: 'FIXTURE_POLICY' });
const technician = (status: Technician['status']): Technician => ({
  id: 't1',
  contractor_id: 'o1',
  status,
  created_at: '2026-10-28T00:00:00.000Z',
  profile_started_at: '2026-10-30T00:00:00.000Z',
  status_changed_at: '2026-11-01T00:00:00.000Z',
  version: 1,
  service_profile_approved: true,
});
const settled: ToDoFacts = {
  agreement: {
    contractor_id: 'o1',
    status: 'ACCEPTED',
    active_version_label: 'v1',
    acceptance: { version_label: 'v1', accepted_at: '2026-11-01T00:00:00.000Z' },
  },
  credentials: [credential(), insurance],
  technicians: [technician('ACTIVE')],
  zones: [{ trade_id: null, service_region_id: 'r1', postal_code: null }],
};
const keys = (facts: ToDoFacts): string[] => toDosOf(facts).map((item) => item.key);
const licenses = (...statuses: Credential['status'][]): ToDoFacts => ({
  ...settled,
  credentials: [
    insurance,
    ...statuses.map((status, i) => credential({ id: `l${String(i)}`, status })),
  ],
});

describe('the to-do list of the dashboard', () => {
  it('is empty when nothing waits for the company', () => {
    expect(keys(settled)).toEqual([]);
  });

  it('leads a new company through what is missing, each item to the page where it is done', () => {
    const items = toDosOf({
      agreement: { ...settled.agreement, status: 'PENDING', acceptance: null } as NonNullable<
        ToDoFacts['agreement']
      >,
      credentials: [],
      technicians: [],
      zones: [],
    });
    expect(items.map((item) => [item.key, item.href])).toEqual([
      ['agreement', '/profile'],
      ['credentials', '/credentials'],
      ['insurance', '/insurance'],
      ['zones', '/service-zones'],
      ['invite', '/technicians/invite'],
    ]);
  });

  it('says nothing about a read that was not answered: unknown is never shown as missing', () => {
    expect(keys({})).toEqual([]);
    expect(keys({ ...settled, credentials: undefined, technicians: undefined })).toEqual([]);
  });

  it('names a credential that was not accepted, expired or expires soon, by the word of the server', () => {
    for (const status of ['REJECTED', 'EXPIRED', 'EXPIRING'] as const) {
      const [item, ...rest] = toDosOf(licenses(status));
      expect(rest).toEqual([]);
      expect(item).toMatchObject({ title: 'Fixture license', href: '/credentials' });
    }
    expect(toDosOf(licenses('EXPIRING'))[0]?.note).toContain('Feb 3, 2031');
    expect(
      toDosOf({ ...settled, credentials: [credential(), { ...insurance, status: 'EXPIRED' }] })[0],
    ).toMatchObject({ href: '/insurance' });
  });

  it('never computes an expiry itself: a past date with a verified status is left to the server', () => {
    const past = credential({ expires_at: '2001-01-01T00:00:00.000Z' });
    expect(keys({ ...settled, credentials: [past, insurance] })).toEqual([]);
  });

  it('stops asking once a newer record of the same credential was sent, and asks once for two old ones', () => {
    for (const status of ['SUBMITTED', 'VERIFYING', 'VERIFIED'] as const) {
      expect(keys(licenses('EXPIRED', status))).toEqual([]);
    }
    expect(keys(licenses('EXPIRED', 'REJECTED'))).toHaveLength(1);
    // another credential does not take its place
    const other = credential({ id: 'x', credential_code: 'FIXTURE_OTHER' });
    expect(
      keys({ ...settled, credentials: [insurance, other, credential({ status: 'EXPIRED' })] }),
    ).toHaveLength(1);
  });

  it('names the newest record when two of the same credential need the company', () => {
    const [item, ...rest] = toDosOf(licenses('EXPIRED', 'REJECTED'));
    expect(rest).toEqual([]);
    expect(item?.note).toContain('did not accept it');
    expect(toDosOf(licenses('REJECTED', 'EXPIRED'))[0]?.note).toContain('It has expired');
  });

  it('points at the technicians only where the company can do something', () => {
    const of = (...statuses: Technician['status'][]) =>
      keys({ ...settled, technicians: statuses.map(technician) });
    for (const status of ['INVITED', 'PROFILE_STARTED', 'DOCUMENTS_PENDING'] as const)
      expect(of('ACTIVE', status)).toEqual(['technicians']);
    // Fixora does these steps, or the technician left
    for (const status of [
      'IDENTITY_PENDING',
      'PAYMENT_PENDING',
      'TRAINING_PENDING',
      'SANDBOX_TEST',
      'REVIEW',
      'APPROVED',
      'INACTIVE',
    ] as const)
      expect(of('ACTIVE', status)).toEqual([]);
    for (const status of ['REJECTED', 'SUSPENDED'] as const)
      expect(of('ACTIVE', status)).toEqual(['technicians-stopped']);
  });

  it('does not vouch for technicians it did not read', () => {
    const [item, ...rest] = toDosOf({ ...settled, moreTechnicians: true });
    expect(rest).toEqual([]);
    expect(item).toMatchObject({ key: 'technicians', href: '/technicians' });
    expect(item?.note).toContain('Only the first ones were checked here.');
    expect(keys({ ...settled, technicians: undefined, moreTechnicians: true })).toEqual([]);
  });

  it('names the payment setup only where the server offers the company a step (FIX-CON-013)', () => {
    for (const [paymentStep, title] of [
      ['START', 'Set up how your company is paid'],
      ['ADDRESS', 'Check your payment setup'],
    ] as const) {
      const [item, ...rest] = toDosOf({ ...settled, paymentStep });
      expect(rest).toEqual([]);
      expect(item).toMatchObject({ key: 'payment-setup', href: '/payouts', title });
    }
    for (const paymentStep of [null, undefined]) {
      expect(keys({ ...settled, paymentStep })).toEqual([]);
    }
  });
});

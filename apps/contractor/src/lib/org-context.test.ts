import { describe, expect, it } from 'vitest';

import { type Loaded, NAV, deriveContext, navFor, offersSection, resolveView } from './org-context';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const member = (organization_id: string, ...role_keys: string[]) => ({
  organization_id,
  role_keys,
});

describe('deriveContext (D-2)', () => {
  it('has no organization without a membership, or without a partner role in one', () => {
    expect(deriveContext([])).toEqual({ kind: 'none' });
    expect(deriveContext([member(A, 'homeowner'), member(B, 'platform_admin')])).toEqual({
      kind: 'none',
    });
    expect(deriveContext([member(A)])).toEqual({ kind: 'none' });
  });

  it('takes the role from the server answer: administrator, technician', () => {
    expect(deriveContext([member(A, 'contractor_admin')])).toEqual({
      kind: 'organization',
      organizationId: A,
      role: 'contractor_admin',
    });
    expect(deriveContext([member(A, 'technician')])).toEqual({
      kind: 'organization',
      organizationId: A,
      role: 'technician',
    });
  });

  it('lets the administrator role outrank the technician role in one organization', () => {
    for (const keys of [
      ['technician', 'contractor_admin'],
      ['contractor_admin', 'technician'],
    ]) {
      expect(deriveContext([member(A, ...keys)])).toMatchObject({ role: 'contractor_admin' });
    }
    // the same organization listed twice
    expect(deriveContext([member(A, 'technician'), member(A, 'contractor_admin')])).toMatchObject({
      kind: 'organization',
      role: 'contractor_admin',
    });
  });

  it('ignores a non-partner membership beside a partner one', () => {
    expect(deriveContext([member(B, 'homeowner'), member(A, 'technician')])).toMatchObject({
      organizationId: A,
    });
  });

  it('shows the one administrator organization, not the technician one (technician at A, administrator at B)', () => {
    expect(deriveContext([member(A, 'technician'), member(B, 'contractor_admin')])).toEqual({
      kind: 'organization',
      organizationId: B,
      role: 'contractor_admin',
    });
    expect(deriveContext([member(B, 'contractor_admin'), member(A, 'technician')])).toMatchObject({
      organizationId: B,
    });
  });

  it('shows nothing, and never guesses, for two administrator organizations', () => {
    expect(deriveContext([member(A, 'contractor_admin'), member(B, 'contractor_admin')])).toEqual({
      kind: 'ambiguous',
    });
  });

  it('shows nothing for two technician organizations and no administrator one', () => {
    expect(deriveContext([member(A, 'technician'), member(B, 'technician')])).toEqual({
      kind: 'ambiguous',
    });
  });
});

describe('resolveView (D-3, D-4)', () => {
  const ok = <T>(data: T): Loaded<T> => ({ phase: 'success', data });
  const company = ok({ legal_name: 'Acme Plumbing LLC' });
  const failed = (state: 'not_registered' | 'forbidden' | 'unavailable'): Loaded<never> => ({
    phase: 'error',
    state,
    failure: { correlationId: 'c-1' },
  });

  it('waits for the memberships, then for the name', () => {
    expect(resolveView({ phase: 'loading' }, ok(undefined))).toEqual({ phase: 'loading' });
    expect(resolveView(ok([member(A, 'contractor_admin')]), { phase: 'loading' })).toEqual({
      phase: 'loading',
    });
  });

  it('is ready with the name, the organization and the role', () => {
    expect(resolveView(ok([member(A, 'contractor_admin')]), company)).toEqual({
      phase: 'ready',
      organizationId: A,
      name: 'Acme Plumbing LLC',
      role: 'contractor_admin',
    });
  });

  it('shows no organization, not an error, for no membership and for a person with no account', () => {
    expect(resolveView(ok([]), ok(undefined))).toEqual({ phase: 'none' });
    expect(resolveView(failed('not_registered'), ok(undefined))).toEqual({ phase: 'none' });
    expect(resolveView(ok([member(A, 'homeowner')]), ok(undefined))).toEqual({ phase: 'none' });
  });

  it('never shows a company name for no organization, even if one is supplied', () => {
    expect(resolveView(ok([]), company)).toEqual({ phase: 'none' });
  });

  it('shows the error, with its support reference, for a failed read; never a partial context', () => {
    expect(resolveView(failed('unavailable'), ok(undefined))).toEqual({
      phase: 'error',
      state: 'unavailable',
      reference: 'c-1',
    });
    expect(resolveView(failed('forbidden'), ok(undefined))).toMatchObject({
      phase: 'error',
      state: 'forbidden',
    });
    expect(resolveView(ok([member(A, 'technician')]), failed('forbidden'))).toMatchObject({
      phase: 'error',
      state: 'forbidden',
    });
  });

  it('is ready for the administrator organization when the person is a technician elsewhere', () => {
    expect(
      resolveView(ok([member(A, 'technician'), member(B, 'contractor_admin')]), company),
    ).toMatchObject({ phase: 'ready', organizationId: B, role: 'contractor_admin' });
  });

  it('is ambiguous for two organizations, without reading a name', () => {
    expect(
      resolveView(
        ok([member(A, 'contractor_admin'), member(B, 'contractor_admin')]),
        ok(undefined),
      ),
    ).toEqual({ phase: 'ambiguous' });
  });
});

describe('navigation (D-8)', () => {
  it('lists only entries that name the role; the dashboard and support are for both partner roles', () => {
    expect(navFor('contractor_admin').map((e) => e.href)).toEqual([
      '/dashboard',
      '/notifications',
      '/jobs',
      '/payouts',
      '/availability',
      '/technicians',
      '/team',
      '/profile',
      '/service-zones',
      '/credentials',
      '/insurance',
      '/support',
    ]);
    expect(navFor('technician').map((e) => e.href)).toEqual(['/dashboard', '/support']);
    for (const entry of NAV) expect(entry.roles.length).toBeGreaterThan(0);
  });

  it('offers the service areas to the administrator only, from the same table as the menu (FIX-CON-007)', () => {
    expect(offersSection('contractor_admin', '/service-zones')).toBe(true);
    expect(offersSection('technician', '/service-zones')).toBe(false);
  });

  it('offers the credentials to the administrator only, from the same table as the menu (FIX-CON-005)', () => {
    expect(offersSection('contractor_admin', '/credentials')).toBe(true);
    expect(offersSection('technician', '/credentials')).toBe(false);
  });

  it('offers the insurance records to the administrator only, from the same table as the menu (FIX-CON-006)', () => {
    expect(offersSection('contractor_admin', '/insurance')).toBe(true);
    expect(offersSection('technician', '/insurance')).toBe(false);
  });

  it('offers availability to the administrator only, from the same table as the menu (FIX-CON-008)', () => {
    expect(offersSection('contractor_admin', '/availability')).toBe(true);
    expect(offersSection('technician', '/availability')).toBe(false);
  });

  it('offers the job report to the administrator only, from the same table as the menu (FIX-CON-009)', () => {
    expect(offersSection('contractor_admin', '/jobs')).toBe(true);
    expect(offersSection('technician', '/jobs')).toBe(false);
    expect(navFor('technician').some((entry) => entry.href === '/jobs')).toBe(false);
  });

  it('offers the payout report to the administrator only, from the same table as the menu (FIX-CON-010 D-2)', () => {
    expect(offersSection('contractor_admin', '/payouts')).toBe(true);
    expect(offersSection('technician', '/payouts')).toBe(false);
    expect(navFor('technician').some((entry) => entry.href === '/payouts')).toBe(false);
  });

  it('offers the notifications to the administrator only, from the same table as the menu (FIX-CON-013 D-24)', () => {
    expect(offersSection('contractor_admin', '/notifications')).toBe(true);
    expect(offersSection('technician', '/notifications')).toBe(false);
  });

  it('offers the roster to the administrator only, from the same table as the menu (FIX-CON-003)', () => {
    expect(offersSection('contractor_admin', '/technicians')).toBe(true);
    expect(offersSection('technician', '/technicians')).toBe(false);
    expect(offersSection('contractor_admin', '/nowhere')).toBe(false);
  });
});

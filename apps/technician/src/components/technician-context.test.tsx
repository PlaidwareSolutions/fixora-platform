import { describe, expect, it } from 'vitest';

import type { TechnicianContext } from '../lib/context';
import type { TechnicianStatus } from '../lib/status-copy';
import { newsOf, withKnownNames } from './technician-context';

const USER = '44444444-4444-4444-8444-444444444444';
const COMPANY = '33333333-3333-4333-8333-333333333333';
const context = (
  status: TechnicianStatus,
  contractorName: string | undefined = 'Acme Heating LLC',
  userId = USER,
): TechnicianContext => ({
  kind: 'profiles',
  userId,
  profiles: [
    {
      technician: {
        id: 'abcdef12-3333-4333-8333-333333333333',
        contractor_id: COMPANY,
        status,
        status_changed_at: '2026-11-02T00:00:00Z',
        version: 3,
        service_profile_approved: false,
        created_at: '2026-11-01T00:00:00Z',
        profile_started_at: null,
      },
      contractorName,
    },
  ],
});
const nameIn = (c: TechnicianContext) =>
  c.kind === 'profiles' ? c.profiles[0]?.contractorName : undefined;

describe('what a return to the page says (FIX-TECH-001)', () => {
  it('names the company and the new status, and nothing on the first answer or without a change', () => {
    const now = context('ACTIVE');
    expect(newsOf(now, undefined)).toBe('');
    expect(newsOf(now, { data: context('ACTIVE'), failed: false })).toBe('');
    expect(newsOf(now, { data: context('APPROVED'), failed: false })).toBe(
      'Acme Heating LLC: your status is now “Active”. Your profile is active.',
    );
  });
  it('says that the profile is back after an error, and compares nothing with another person', () => {
    const now = context('ACTIVE');
    expect(newsOf(now, { failed: true })).toBe('Your profile is shown again.');
    const other = context('APPROVED', undefined, '45555555-4444-4444-8444-444444444444');
    expect(newsOf(now, { data: other, failed: false })).toBe('');
  });
});

describe('the name of the company', () => {
  it('stays when only its own read fails, and is never made up', () => {
    const known = new Map<string, string>();
    const nameless = withKnownNames(
      {
        ...context('ACTIVE'),
        kind: 'none',
        claimable: [
          { contractorId: COMPANY, contractorName: undefined, slot: { id: 's', version: 1 } },
        ],
      },
      known,
    );
    expect(nameless.claimable?.[0]?.contractorName).toBeUndefined();
    expect(nameIn(withKnownNames(context('APPROVED'), known))).toBe('Acme Heating LLC');
    const failed = context('ACTIVE');
    if (failed.kind !== 'profiles') throw new Error('no profile');
    const profiles = failed.profiles.map((p) => ({ ...p, contractorName: undefined }));
    expect(nameIn(withKnownNames({ ...failed, profiles }, known))).toBe('Acme Heating LLC');
  });
});

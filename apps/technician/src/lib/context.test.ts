import type { ApiFailure, ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { CONTEXT_OPERATIONS, loadTechnicianContext } from './context';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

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
const network: ApiResult<never> = { ok: false, failure: { kind: 'network', correlationId: 'c' } };

const memberships = (...orgs: string[]) =>
  ok({
    user_id: 'u',
    memberships: orgs.map((organization_id, i) => ({
      organization_membership_id: `m${String(i)}`,
      organization_id,
      started_at: '2026-11-01T00:00:00Z',
      role_keys: ['opaque'],
    })),
  });
const technician = (contractorId: string, status = 'ACTIVE') =>
  ok({
    id: `t-${contractorId}`,
    contractor_id: contractorId,
    status,
    status_changed_at: '2026-11-01T00:00:00Z',
    version: 1,
    service_profile_approved: true,
  });

/** A scripted API: answers by operation and contractor, and records every call. */
function scripted(answers: {
  memberships: ApiResult<unknown>;
  self?: Record<string, ApiResult<unknown>>;
  company?: Record<string, ApiResult<unknown>>;
  claimable?: Record<string, ApiResult<unknown>>;
}) {
  const calls: string[] = [];
  return {
    calls,
    api: {
      call: (operation: string, input: { params?: { contractorId: string } }) => {
        calls.push(operation);
        const id = input.params?.contractorId ?? '';
        if (operation === 'getOrganizationMemberships') return Promise.resolve(answers.memberships);
        if (operation === 'getMyTechnician') return Promise.resolve(answers.self?.[id]);
        if (operation === 'getContractor') return Promise.resolve(answers.company?.[id]);
        if (operation === 'listClaimableTechnicians')
          return Promise.resolve(answers.claimable?.[id]);
        return Promise.reject(new Error(`unexpected operation ${operation}`));
      },
    } as never,
  };
}

describe('loadTechnicianContext (FIX-TECH-001 AC-1, AC-3)', () => {
  it('returns the profile exactly as the server reported it, with the company name', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: technician(ORG_A, 'SUSPENDED') },
      company: { [ORG_A]: ok({ id: ORG_A, legal_name: 'Acme Heating LLC', version: 1 }) },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    const profiles = result.ok && result.data.kind === 'profiles' ? result.data.profiles : [];
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.technician).toMatchObject({ status: 'SUSPENDED', contractor_id: ORG_A });
    expect(profiles[0]?.contractorName).toBe('Acme Heating LLC');
    expect(s.calls).toEqual(['getOrganizationMemberships', 'getMyTechnician', 'getContractor']);
  });

  it('no organization at all is "no profile", with no further call', async () => {
    const s = scripted({ memberships: memberships() });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok && result.data).toEqual({ kind: 'none', userId: 'u' });
    expect(s.calls).toEqual(['getOrganizationMemberships']);
  });

  it('a 404 (unclaimed) or a 403 (not a technician there) is "no profile", not an error', async () => {
    const s = scripted({
      memberships: memberships(ORG_A, ORG_B),
      self: {
        [ORG_A]: api(404, 'SUPPLY_TECHNICIAN_NOT_FOUND'),
        [ORG_B]: api(403, 'AUTH_FORBIDDEN'),
      },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok && result.data).toEqual({ kind: 'none', userId: 'u' });
  });

  it('keeps the profile when only the company name could not be read', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: technician(ORG_A) },
      company: { [ORG_A]: api(503, 'DATABASE_UNAVAILABLE') },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok && result.data.kind === 'profiles' && result.data.profiles[0]).toMatchObject({
      contractorName: undefined,
    });
  });

  it('a company name read refused for the account refuses the whole read, not the name only', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: technician(ORG_A) },
      company: { [ORG_A]: api(403, 'IDENTITY_ACCOUNT_RESTRICTED') },
    });
    expect(await loadTechnicianContext(s.api, 'c')).toEqual(
      api(403, 'IDENTITY_ACCOUNT_RESTRICTED'),
    );
  });

  it('one card per organization with a profile, in the server order', async () => {
    const s = scripted({
      memberships: memberships(ORG_A, ORG_B),
      self: { [ORG_A]: api(403, 'AUTH_FORBIDDEN'), [ORG_B]: technician(ORG_B, 'REVIEW') },
      company: { [ORG_B]: ok({ id: ORG_B, legal_name: 'B Co', version: 1 }) },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok && result.data.kind === 'profiles' && result.data.profiles).toHaveLength(1);
  });
});

describe('failures are never "no profile" (AC-4)', () => {
  it('an outage on a self read is an error', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: api(503, 'DATABASE_UNAVAILABLE') },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok).toBe(false);
  });

  it('a lost connection on a self read is an error', async () => {
    const s = scripted({ memberships: memberships(ORG_A), self: { [ORG_A]: network } });
    expect((await loadTechnicianContext(s.api, 'c')).ok).toBe(false);
  });

  it('an expired session on a self read is returned as the expiry, not skipped', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: api(401, 'AUTH_CREDENTIAL_EXPIRED') },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(!result.ok && result.failure.kind === 'api' && result.failure.code).toBe(
      'AUTH_CREDENTIAL_EXPIRED',
    );
  });

  it('an unregistered account fails at the first read, before any self read', async () => {
    const s = scripted({ memberships: api(403, 'API_ACTOR_NOT_REGISTERED') });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok).toBe(false);
    expect(s.calls).toEqual(['getOrganizationMemberships']);
  });
});

describe('only self-scoped operations (AC-5)', () => {
  it('the derivation names exactly four operations (the claimable read since FIX-VS-003 7.5)', () => {
    expect([...CONTEXT_OPERATIONS]).toEqual([
      'getOrganizationMemberships',
      'getMyTechnician',
      'getContractor',
      'listClaimableTechnicians',
    ]);
  });
});

const slots = (contractorId: string, ...items: { id: string; version: number }[]) =>
  ok({
    contractor_id: contractorId,
    technicians: items,
  });

describe('the claimable slots (FIX-VS-003 section 7.5)', () => {
  it('asks only when asked to, so the other screens keep their three reads', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: api(404, 'SUPPLY_TECHNICIAN_NOT_FOUND') },
    });
    const result = await loadTechnicianContext(s.api, 'c');
    expect(result.ok && result.data).toEqual({ kind: 'none', userId: 'u' });
    expect(s.calls).toEqual(['getOrganizationMemberships', 'getMyTechnician']);
  });

  it('a 404 asks for the open slot; the one listed (the oldest) is kept with the company name', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: api(404, 'SUPPLY_TECHNICIAN_NOT_FOUND') },
      claimable: {
        [ORG_A]: slots(ORG_A, { id: 's-old', version: 3 }),
      },
      company: { [ORG_A]: ok({ id: ORG_A, legal_name: 'Acme Heating LLC', version: 1 }) },
    });
    const result = await loadTechnicianContext(s.api, 'c', { claimable: true });
    expect(result.ok && result.data).toEqual({
      kind: 'none',
      userId: 'u',
      claimable: [
        {
          contractorId: ORG_A,
          contractorName: 'Acme Heating LLC',
          slot: { id: 's-old', version: 3 },
        },
      ],
    });
    expect(s.calls).toEqual([
      'getOrganizationMemberships',
      'getMyTechnician',
      'listClaimableTechnicians',
      'getContractor',
    ]);
  });

  it('an empty list, or a refused one, leaves "no profile"; a 403 on the self read is not asked again', async () => {
    const s = scripted({
      memberships: memberships(ORG_A, ORG_B),
      self: {
        [ORG_A]: api(404, 'SUPPLY_TECHNICIAN_NOT_FOUND'),
        [ORG_B]: api(403, 'AUTH_FORBIDDEN'),
      },
      claimable: { [ORG_A]: slots(ORG_A) },
    });
    const result = await loadTechnicianContext(s.api, 'c', { claimable: true });
    expect(result.ok && result.data).toEqual({ kind: 'none', userId: 'u', claimable: [] });
    expect(s.calls.filter((call) => call === 'listClaimableTechnicians')).toHaveLength(1);
  });

  it('an outage on the claimable read is an error, never "nothing to claim"', async () => {
    const s = scripted({
      memberships: memberships(ORG_A),
      self: { [ORG_A]: api(404, 'SUPPLY_TECHNICIAN_NOT_FOUND') },
      claimable: { [ORG_A]: network },
    });
    expect((await loadTechnicianContext(s.api, 'c', { claimable: true })).ok).toBe(false);
  });

  it('a profile in one company and an open slot in another are both kept', async () => {
    const s = scripted({
      memberships: memberships(ORG_A, ORG_B),
      self: { [ORG_A]: technician(ORG_A), [ORG_B]: api(404, 'SUPPLY_TECHNICIAN_NOT_FOUND') },
      claimable: { [ORG_B]: slots(ORG_B, { id: 's-b', version: 1 }) },
      company: {
        [ORG_A]: ok({ id: ORG_A, legal_name: 'A Co', version: 1 }),
        [ORG_B]: api(503, 'DATABASE_UNAVAILABLE'),
      },
    });
    const result = await loadTechnicianContext(s.api, 'c', { claimable: true });
    expect(result.ok && result.data.kind).toBe('profiles');
    expect(result.ok && result.data.claimable).toEqual([
      { contractorId: ORG_B, contractorName: undefined, slot: { id: 's-b', version: 1 } },
    ]);
  });
});

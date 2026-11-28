import type { ApiResult } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_STATUS_COPY,
  type CredentialStatusView,
  REASON_WORDS,
  alertsOf,
  credentialStatusCopy,
  kindWord,
  loadCredentialStatus,
  reasonWords,
} from './credentials';

const TECH = 'abcdef12-3333-4333-8333-333333333333';
const credential = (status: string, id = `c-${status}`) => ({
  id,
  kind: 'LICENSE',
  code: 'FIXTURE_CODE',
  status,
  expiresAt: '2030-01-05T00:00:00Z',
  reasonCode: null,
});
const view = (over: Partial<CredentialStatusView> = {}): CredentialStatusView => ({
  technicianId: TECH,
  technicianStatus: 'ACTIVE',
  credentials: [credential('VERIFIED')],
  eligible: true,
  reasons: [],
  ...over,
});

describe('alertsOf (FIX-TECH-014 D-4): only the three server states raise an alert', () => {
  it('raises nothing for an eligible ACTIVE technician with a verified credential', () => {
    expect(alertsOf(view())).toEqual([]);
  });

  it('suspended: from the account status the server states', () => {
    expect(alertsOf(view({ technicianStatus: 'SUSPENDED' }))).toEqual([{ kind: 'suspended' }]);
  });

  it('blocked: from the eligibility reason ELIGIBILITY_BLOCKED, and from nothing else', () => {
    expect(alertsOf(view({ eligible: false, reasons: ['ELIGIBILITY_BLOCKED'] }))).toEqual([
      { kind: 'blocked' },
    ]);
    // other reasons, an unknown block state included, are state, not an alert
    for (const reason of Object.keys(REASON_WORDS).filter((r) => r !== 'ELIGIBILITY_BLOCKED')) {
      expect(alertsOf(view({ eligible: false, reasons: [reason] })), reason).toEqual([]);
    }
  });

  it('expired: one per credential the server says is EXPIRED', () => {
    const a = credential('EXPIRED', 'a');
    const b = credential('EXPIRED', 'b');
    expect(alertsOf(view({ credentials: [a, credential('VERIFIED'), b] }))).toEqual([
      { kind: 'expired', credential: a },
      { kind: 'expired', credential: b },
    ]);
  });

  it('AC-2 (OD-W5-13 placeholder): EXPIRING raises no alert and reads exactly as VERIFIED', () => {
    expect(alertsOf(view({ credentials: [credential('EXPIRING')] }))).toEqual([]);
    expect(credentialStatusCopy('EXPIRING')).toEqual(credentialStatusCopy('VERIFIED'));
    expect(CREDENTIAL_STATUS_COPY.EXPIRING?.heading).toBe('Verified');
  });

  it('a past expiry date with a VERIFIED status raises nothing: the client reads no date', () => {
    const stale = { ...credential('VERIFIED'), expiresAt: '2000-01-01T00:00:00Z' };
    expect(alertsOf(view({ credentials: [stale] }))).toEqual([]);
  });

  it('all three together, in a stable order', () => {
    expect(
      alertsOf(
        view({
          technicianStatus: 'SUSPENDED',
          eligible: false,
          reasons: ['TECHNICIAN_NOT_ACTIVE', 'ELIGIBILITY_BLOCKED'],
          credentials: [credential('EXPIRED', 'x')],
        }),
      ).map((alert) => alert.kind),
    ).toEqual(['suspended', 'blocked', 'expired']);
  });
});

describe('the words', () => {
  it('every reason of the server list has words; an unknown one is said to be unknown', () => {
    for (const code of [
      'NO_ACTIVE_REQUIREMENTS',
      'TECHNICIAN_NOT_ACTIVE',
      'CREDENTIAL_NOT_CURRENT',
      'SKILL_MISSING',
      'ELIGIBILITY_BLOCKED',
      'BLOCK_STATE_UNKNOWN',
      'OUTSIDE_SERVICE_AREA',
      'SERVICE_AREA_UNKNOWN',
    ]) {
      expect(reasonWords(code).length, code).toBeGreaterThan(10);
    }
    expect(reasonWords('SOMETHING_NEW')).toBe('A reason this app does not recognise.');
    expect(reasonWords('toString')).toBe('A reason this app does not recognise.');
  });

  it('an unknown status or kind is shown honestly, never guessed', () => {
    expect(credentialStatusCopy('SOMETHING_NEW').heading).toBe('Status not recognised');
    expect(credentialStatusCopy('constructor').heading).toBe('Status not recognised');
    expect(kindWord('LICENSE')).toBe('Licence');
    expect(kindWord('toString')).toBe('Credential');
  });
});

describe('loadCredentialStatus', () => {
  const body = {
    technician_id: TECH,
    technician_status: 'SUSPENDED' as const,
    credentials: [
      {
        id: 'c1',
        contractor_id: 'k',
        technician_id: TECH,
        kind: 'LICENSE' as const,
        credential_code: 'FIXTURE_CODE',
        status: 'EXPIRED' as const,
        expires_at: '2026-01-01T00:00:00Z',
        decision_reason_code: null,
        version: 3,
      },
    ],
    eligibility: {
      technician_id: TECH,
      eligible: false,
      reason_codes: ['TECHNICIAN_NOT_ACTIVE'],
      policy_name: null,
      policy_version: null,
    },
  };

  it('asks the one self read for the record it names and copies what the screens use', async () => {
    const asked: unknown[] = [];
    const api = {
      call: (operationId: string, input: unknown) => {
        asked.push([operationId, input]);
        return Promise.resolve({
          ok: true,
          status: 200,
          replayed: false,
          correlationId: 'c',
          data: body,
        });
      },
    } as unknown as Parameters<typeof loadCredentialStatus>[0];
    const answer = await loadCredentialStatus(api, TECH, 'corr');
    expect(asked).toEqual([
      ['getMyCredentialStatus', { params: { technicianId: TECH }, correlationId: 'corr' }],
    ]);
    expect(answer.ok && answer.data).toEqual({
      technicianId: TECH,
      technicianStatus: 'SUSPENDED',
      credentials: [
        {
          id: 'c1',
          kind: 'LICENSE',
          code: 'FIXTURE_CODE',
          status: 'EXPIRED',
          expiresAt: '2026-01-01T00:00:00Z',
          reasonCode: null,
        },
      ],
      eligible: false,
      reasons: ['TECHNICIAN_NOT_ACTIVE'],
    });
  });

  it('passes a failure through untouched', async () => {
    const failure = { ok: false, status: 503 } as unknown as ApiResult<never>;
    const api = { call: () => Promise.resolve(failure) } as unknown as Parameters<
      typeof loadCredentialStatus
    >[0];
    expect(await loadCredentialStatus(api, TECH, 'corr')).toBe(failure);
  });
});

import { AppError } from '@fixora/platform-errors';
import { DATABASE_UNAVAILABLE } from '@fixora/platform-database';
import type { AppEnvironment } from '@fixora/platform-config';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { REFUSING_SOLE_HOLDER_QUERY } from './composition/trust-risk.js';
import { type IdentityApi, type Principal, startIdentityApi } from './test-support/identity-api.js';
import {
  REASON,
  adminUser,
  admins,
  auditRows,
  counts,
  fixturePolicies,
  transition,
  walk,
} from './test-support/risk-api.js';

/**
 * FIX-RISK-005 AC-04 and AC-18 (decision D4; ADR-0010 PE-19; OD-0010-1; founder decisions of
 * 2026-11-02 and 2026-11-03) through the approve route: in Staging and Production the creator is
 * refused even holding every permission and a second administrator approves; in Development a
 * sole holder approves their own version with a reason, marked in the audit row, and is refused
 * without a reason, when the sole-holder fact is false (a second ACTIVE holder, or the refusing
 * stub composed until FIX-ID-005), or when the read fails (closed, nothing written). The fact is
 * read on every approval in every environment (reading R-3). Against the switchable double now;
 * re-run against the Customer & Identity facade query after FIX-ID-005.
 */

function suite(environment: AppEnvironment): void {
  describe(`approval in ${environment}`, () => {
    let api: IdentityApi | undefined;
    const a = (): IdentityApi => {
      if (api === undefined) throw new Error('api not started');
      return api;
    };
    const { policies, declared } = fixturePolicies(6);
    const name = (index: number): string => {
      const found = policies[index];
      if (found === undefined) throw new Error('no fixture policy');
      return found.name;
    };
    let creator: Principal;
    let creatorId: string;
    let second: Principal;

    beforeAll(async () => {
      api = await startIdentityApi({ declared, environment });
      const created = await adminUser(a());
      creator = created.principal;
      creatorId = created.userId;
      second = (await adminUser(a())).principal;
      admins(a(), [creator, second]);
    });

    afterAll(async () => {
      await api?.close();
    });

    async function validated(index: number): Promise<{ id: string; version: number }> {
      const data = await walk(a(), creator, second, name(index), { until: 'VALIDATED' });
      return { id: data.policy_version_id as string, version: data.version as number };
    }

    if (environment !== 'development') {
      test('AC-04: the creator holding every permission is refused, whatever the sole-holder answer; nothing is written', async () => {
        for (const sole of [false, true]) {
          a().soleHolder.answer(sole);
          const { id, version } = await validated(sole ? 1 : 0);
          const before = await counts(a());
          const refused = await transition(a(), creator, 'approve', id, {
            expected_version: version,
            reason: REASON,
          });
          expect([refused.status, refused.code]).toEqual([
            409,
            'POLICY_APPROVAL_SEPARATION_REQUIRED',
          ]);
          expect((refused.body.error as { details?: unknown }).details).toEqual({
            reason: 'self-approval-environment',
          });
          expect(await counts(a())).toEqual(before);
        }
        a().soleHolder.answer(false);
      });

      test('AC-04: a second administrator approves; the audit row carries no self-approval mark', async () => {
        const { id, version } = await validated(2);
        const reads = a().soleHolder.reads.length;
        const approved = await transition(a(), second, 'approve', id, {
          expected_version: version,
          reason: REASON,
        });
        expect(approved.status).toBe(200);
        // R-3: the fact is read on every approval, here too, with the approve permission's key
        expect(a().soleHolder.reads.slice(reads)).toEqual([
          { userId: expect.any(String) as string, permissionKey: 'policy-version.approve' },
        ]);
        const row = (await auditRows(a(), id)).find(
          (entry) => entry.action === 'policy-version.approve',
        );
        expect(row?.after_summary).not.toHaveProperty('selfApproval');
        expect(row?.reason).toBe(REASON);
      });
      return;
    }

    test('AC-18: a sole holder approves their own version with a reason; the audit row marks it', async () => {
      a().soleHolder.answer(true);
      const { id, version } = await validated(0);
      const approved = await transition(a(), creator, 'approve', id, {
        expected_version: version,
        reason: REASON,
      });
      expect(approved.status).toBe(200);
      expect(approved.data.state).toBe('APPROVED');
      expect(a().soleHolder.reads.at(-1)).toEqual({
        userId: creatorId,
        permissionKey: 'policy-version.approve',
      });
      const row = (await auditRows(a(), id)).find(
        (entry) => entry.action === 'policy-version.approve',
      );
      expect(row?.after_summary).toMatchObject({ selfApproval: true, state: 'APPROVED' });
      expect(row?.actor_id).toBe(creatorId);
    });

    test('AC-18: without a reason the self-approval is RISK_TRANSITION_REASON_REQUIRED; nothing is written', async () => {
      a().soleHolder.answer(true);
      const { id, version } = await validated(1);
      const before = await counts(a());
      const refused = await transition(a(), creator, 'approve', id, { expected_version: version });
      expect([refused.status, refused.code]).toEqual([400, 'RISK_TRANSITION_REASON_REQUIRED']);
      expect(await counts(a())).toEqual(before);
    });

    test('AC-18: once a second ACTIVE holder exists (the fact is false), or with the refusing stub, the self-approval is refused', async () => {
      expect(await REFUSING_SOLE_HOLDER_QUERY('any-user', 'policy-version.approve')).toBe(false);
      a().soleHolder.answer(false);
      const { id, version } = await validated(2);
      const before = await counts(a());
      const refused = await transition(a(), creator, 'approve', id, {
        expected_version: version,
        reason: REASON,
      });
      expect([refused.status, refused.code]).toEqual([409, 'POLICY_APPROVAL_SEPARATION_REQUIRED']);
      expect((refused.body.error as { details?: unknown }).details).toEqual({
        reason: 'self-approval-not-sole-holder',
      });
      expect(await counts(a())).toEqual(before);
    });

    test('AC-18: a failed or malformed sole-holder read fails closed with RISK_INPUT_SOURCE_UNAVAILABLE; nothing is written', async () => {
      const { id, version } = await validated(3);
      const before = await counts(a());
      a().soleHolder.fail(new AppError(DATABASE_UNAVAILABLE));
      const failed = await transition(a(), creator, 'approve', id, {
        expected_version: version,
        reason: REASON,
      });
      expect([failed.status, failed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      expect(failed.body.error).toMatchObject({ details: { source: 'sole-holder' } });
      a().soleHolder.answer('yes');
      const malformed = await transition(a(), second, 'approve', id, {
        expected_version: version,
        reason: REASON,
      });
      expect([malformed.status, malformed.code]).toEqual([503, 'RISK_INPUT_SOURCE_UNAVAILABLE']);
      expect(await counts(a())).toEqual(before);
      a().soleHolder.answer(false);
    });

    test('a second administrator approves in Development too, without the mark', async () => {
      a().soleHolder.answer(false);
      const { id, version } = await validated(4);
      const approved = await transition(a(), second, 'approve', id, {
        expected_version: version,
        reason: REASON,
      });
      expect(approved.status).toBe(200);
      const row = (await auditRows(a(), id)).find(
        (entry) => entry.action === 'policy-version.approve',
      );
      expect(row?.after_summary).not.toHaveProperty('selfApproval');
    });
  });
}

describe('FIX-RISK-005 separation of duties through the approve route (AC-04, AC-18)', () => {
  suite('staging');
  suite('production');
  suite('development');
});

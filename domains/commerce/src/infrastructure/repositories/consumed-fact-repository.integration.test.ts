import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { constraintOf, newId, rejection, useTestDatabase } from './commerce.test-support.js';
import { consumedFactRepository } from './consumed-fact-repository.js';

/**
 * FIX-COM-004 Part 1, migration 0081 (plan D-9, D-10): the schema guards of the two records of
 * consumed facts, by raw statements as well as through the repository. The claim and its work order
 * never change; a placement and a release are written once; nothing is deleted or truncated; the
 * service facts are append only.
 */
describe('FIX-COM-004: commerce.payout_claim_holds and commerce.work_order_service_facts', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = handle.inTx;
  const at = new Date('2026-11-27T15:00:01.000Z');

  async function placed(): Promise<{ claimId: string; workOrderId: string }> {
    const claimId = newId();
    const workOrderId = newId();
    await inTx((tx) =>
      consumedFactRepository.placeClaimHold(tx, {
        claimId,
        workOrderId,
        serviceRequestId: newId(),
        eventId: newId(),
        at,
      }),
    );
    return { claimId, workOrderId };
  }

  const refused = async (sql: string, params: readonly unknown[]): Promise<string | undefined> =>
    constraintOf(await rejection(inTx((tx) => tx.query(sql, params as never))));

  test('the claim and its work order are fixed', async () => {
    const { claimId } = await placed();
    expect(
      await refused(
        'UPDATE commerce.payout_claim_holds SET work_order_id = $2, version = version + 1 WHERE claim_id = $1',
        [claimId, newId()],
      ),
    ).toBe('payout_claim_holds_identity_fixed');
  });

  test('a placement is written once; a release is written once; every change raises the version', async () => {
    const { claimId } = await placed();
    expect(
      await refused(
        'UPDATE commerce.payout_claim_holds SET placed_event_id = $2, version = version + 1 WHERE claim_id = $1',
        [claimId, newId()],
      ),
    ).toBe('payout_claim_holds_placed_fixed');
    expect(
      await refused(
        'UPDATE commerce.payout_claim_holds SET released_event_id = $2, released_at = now() WHERE claim_id = $1',
        [claimId, newId()],
      ),
    ).toBe('payout_claim_holds_version_step');
    await inTx((tx) =>
      tx.query(
        'UPDATE commerce.payout_claim_holds SET released_event_id = $2, released_at = now(), version = version + 1 WHERE claim_id = $1',
        [claimId, newId()],
      ),
    );
    expect(
      await refused(
        'UPDATE commerce.payout_claim_holds SET released_event_id = $2, version = version + 1 WHERE claim_id = $1',
        [claimId, newId()],
      ),
    ).toBe('payout_claim_holds_released_fixed');
  });

  test('a row with neither event, or half a pair, is refused', async () => {
    expect(
      await refused(
        'INSERT INTO commerce.payout_claim_holds (claim_id, work_order_id, service_request_id) VALUES ($1, $2, $3)',
        [newId(), newId(), newId()],
      ),
    ).toBe('payout_claim_holds_written_check');
    expect(
      await refused(
        'INSERT INTO commerce.payout_claim_holds (claim_id, work_order_id, service_request_id, placed_event_id) VALUES ($1, $2, $3, $4)',
        [newId(), newId(), newId(), newId()],
      ),
    ).toBe('payout_claim_holds_placed_shape_check');
  });

  test('no hold is deleted or truncated', async () => {
    const { claimId } = await placed();
    expect(
      await refused('DELETE FROM commerce.payout_claim_holds WHERE claim_id = $1', [claimId]),
    ).toBe('payout_claim_holds_no_delete');
    expect(await refused('TRUNCATE commerce.payout_claim_holds', [])).toBe(
      'payout_claim_holds_no_delete',
    );
  });

  test('the service facts are append only', async () => {
    const subjectId = newId();
    await inTx((tx) =>
      consumedFactRepository.recordServiceFact(tx, {
        kind: 'WORK_COMPLETED',
        subjectId,
        workOrderId: newId(),
        eventId: newId(),
        occurredAt: at,
      }),
    );
    expect(
      await refused(
        'UPDATE commerce.work_order_service_facts SET occurred_at = now() WHERE subject_id = $1',
        [subjectId],
      ),
    ).toBe('work_order_service_facts_append_only');
    expect(
      await refused('DELETE FROM commerce.work_order_service_facts WHERE subject_id = $1', [
        subjectId,
      ]),
    ).toBe('work_order_service_facts_append_only');
    expect(
      await refused(
        "INSERT INTO commerce.work_order_service_facts (kind, subject_id, work_order_id, event_id, occurred_at) VALUES ('OTHER', $1, $2, $3, now())",
        [newId(), newId(), newId()],
      ),
    ).toBe('work_order_service_facts_kind_check');
  });

  test('openClaimHoldsOf answers placed and unreleased holds only, oldest first', async () => {
    const workOrderId = newId();
    const ids = [newId(), newId()];
    for (const [i, claimId] of ids.entries()) {
      await inTx((tx) =>
        consumedFactRepository.placeClaimHold(tx, {
          claimId,
          workOrderId,
          serviceRequestId: newId(),
          eventId: newId(),
          at: new Date(at.getTime() + i * 1000),
        }),
      );
    }
    expect(
      (await inTx((tx) => consumedFactRepository.openClaimHoldsOf(tx, workOrderId))).map(
        (h) => h.claimId,
      ),
    ).toEqual(ids);
  });
});

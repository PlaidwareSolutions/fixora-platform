import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { runWithContext } from '@fixora/platform-observability';

import type { IdentityApi } from './identity-api.js';

/**
 * FIX-COM-002 and FIX-COM-005 proofs over HTTP (test-only): the steps before a payout that no route
 * performs. A policy version is written by one person and approved by another through Trust & Risk's
 * own commands, and a payout is created by Commerce's own consumer and job, on the application the
 * routes run. Every value is a test value.
 */
const inTx = <T>(api: IdentityApi, work: (tx: Transaction) => Promise<T>): Promise<T> =>
  runWithContext({ correlation_id: randomUUID(), request_id: randomUUID() }, () =>
    api.database.transaction(work),
  );

/**
 * The approved scope version of a payment's work order, as the payer's page has it when a hold is asked for
 * (G-COM-005-33); an id that names nothing for a payment that does not exist.
 */
export async function scopeSeenFor(api: IdentityApi, paymentId: string): Promise<string> {
  const { rows } = await inTx(api, (tx) =>
    tx.query<{ readonly id: string }>(
      `SELECT s.id::text AS id FROM commerce.payments p
       JOIN service.scope_versions s ON s.work_order_id = p.work_order_id
      WHERE p.id = $1 AND NOT EXISTS (
        SELECT 1 FROM service.scope_changes c
         WHERE c.proposed_scope_version_id = s.id AND c.status <> 'APPROVED')
      ORDER BY s.version_number DESC LIMIT 1`,
      [paymentId],
    ),
  );
  return rows[0]?.id ?? randomUUID();
}

export async function activatePolicyVersion(
  api: IdentityApi,
  policyName: string,
  values: Readonly<Record<string, number | boolean | string>>,
): Promise<void> {
  const risk = api.risk.commands;
  const author = { type: 'user' as const, id: randomUUID() };
  const approver = { type: 'user' as const, id: randomUUID() };
  const reason = 'fixture version for a Commerce proof';
  const created = await inTx(api, (tx) =>
    risk.createPolicyVersion(tx, {
      policyName,
      scope: {},
      values,
      effectiveFrom: null,
      effectiveTo: null,
      actor: author,
    }),
  );
  const versionId = created.policy_version_id;
  const validated = await inTx(api, (tx) =>
    risk.validatePolicyVersion(tx, { versionId, expectedVersion: created.version, actor: author }),
  );
  const approved = await inTx(api, (tx) =>
    risk.approvePolicyVersion(tx, {
      versionId,
      expectedVersion: validated.version,
      reason,
      environment: 'staging',
      approverIsSoleHolder: false,
      actor: approver,
    }),
  );
  await inTx(api, (tx) =>
    risk.activatePolicyVersion(tx, {
      environment: 'development',
      versionId,
      expectedVersion: approved.version,
      reason,
      actor: approver,
    }),
  );
}

/**
 * The payout of a captured payment, `NOT_ELIGIBLE`: the completed work reaches Commerce's consumer,
 * then the job reads the card fee (the caller scripted the provider's answer) and creates the payout.
 */
export async function createPayoutOf(
  api: IdentityApi,
  payment: { readonly paymentId: string; readonly workOrderId: string },
): Promise<string> {
  const commerce = api.commerce?.application;
  if (commerce === undefined) throw new Error('the harness composed no Commerce');
  const consumer = commerce.consumers.find((one) => one.name === 'commerce.work-completed');
  if (consumer === undefined) throw new Error('no commerce.work-completed consumer');
  await inTx(api, (tx) =>
    consumer.handle(tx, {
      event_id: randomUUID(),
      event_type: consumer.eventType,
      event_version: 1,
      payload: {
        technician_completion_id: randomUUID(),
        work_order_id: payment.workOrderId,
        completed_at: new Date(Date.now() - 60_000).toISOString(),
      },
    } as never),
  );
  await commerce.jobs.createCapturePayouts();
  const { rows } = await inTx(api, (tx) =>
    tx.query<{ id: string }>('SELECT id::text AS id FROM commerce.payouts WHERE payment_id = $1', [
      payment.paymentId,
    ]),
  );
  const [payout] = rows;
  if (payout === undefined || rows.length !== 1)
    throw new Error('the job created no single payout');
  return payout.id;
}

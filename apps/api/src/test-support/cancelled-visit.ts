import { expect } from 'vitest';

type Sql = (text: string, values?: string[]) => Promise<unknown>;

/**
 * G-FUL-002-1, test-only: a request that was cancelled while its visit was under way. The API refuses
 * that now, which `refused` proves; the rows are then written as a cancellation made before the rule
 * left them (the assignment ended, the visit unchanged). Work orders in that state still exist and
 * still have to be closed by staff (OD-SVC-003-02).
 */
export async function cancelledDuringTheVisit(
  sql: Sql,
  requestId: string,
  refused: () => Promise<{ readonly status: number; readonly body: unknown }>,
): Promise<void> {
  const answer = await refused();
  expect([answer.status, answer.body]).toMatchObject([
    409,
    {
      error: {
        code: 'FULFILLMENT_PRECONDITION_NOT_MET',
        details: { precondition: 'VISIT_UNDER_WAY' },
      },
    },
  ]);
  await sql(
    `UPDATE fulfillment.service_requests
        SET state = 'CANCELLED', state_changed_at = now(), version = version + 1 WHERE id = $1`,
    [requestId],
  );
  await sql(
    `UPDATE fulfillment.assignments
        SET ended_at = now(), end_reason = 'REQUEST_CANCELLED', version = version + 1
      WHERE service_request_id = $1 AND ended_at IS NULL`,
    [requestId],
  );
}

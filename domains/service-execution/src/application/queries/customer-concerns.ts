import type { Transaction } from '@fixora/platform-database';

import type { OpenCustomerConcernListDto } from '../../domain/aggregates/customer-concerns.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { type ServiceRuntime, requestInvalid } from '../commands/runtime.js';
import { LIST_LIMIT } from './queries.js';

/**
 * FIX-HO-014 Part 3 (G-HO-014-1 option A; plan section 4 condition: the statement reaches a person):
 * `ListOpenCustomerConcerns`, the staff list of the homeowners' statements on work orders a person
 * has not closed yet (`COMPLETED` or `CUSTOMER_REVIEW`), for the OD-W5-02 person path. Staff only
 * (the route's `work-order.staff-read` under the staff session rules); each page is one read of
 * `LIST_LIMIT + 1` rows, oldest first, keyset on `(reported_at, id)` (the
 * `listUnconfirmedRejectionPaths` precedent, G-TECH-009-1), and one audit row in the same
 * transaction (the FIX-SVC-007 D-8 precedent) that names the page size and the page's concern ids,
 * never the text. The
 * statement is the case fact the person acts on (OD-W8-06 A); the homeowner's user id is not
 * returned. Service Execution's own facts only: no other domain is read.
 */

export const CUSTOMER_CONCERN_LIST_ACTION = 'work-order.customer-concern.list';

export async function listOpenCustomerConcerns(
  runtime: ServiceRuntime,
  tx: Transaction,
  viewerUserId: string,
  after?: string,
): Promise<OpenCustomerConcernListDto> {
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  if (!isUuid(viewerUserId)) throw new TypeError('listOpenCustomerConcerns: viewer must be a uuid');
  const rows = await runtime.concerns.listOpenCustomerConcerns(tx, LIST_LIMIT + 1, after);
  const page = rows.slice(0, LIST_LIMIT);
  await runtime.audit(tx, {
    actor: { type: 'user', id: viewerUserId },
    action: CUSTOMER_CONCERN_LIST_ACTION,
    // review m1: the page's concern ids (identifiers only, never the text), so who saw which statement is traceable
    after: {
      rows: page.length,
      after: after ?? null,
      concern_ids: page.map(({ concern }) => concern.id),
    },
  });
  return Object.freeze({
    concerns: Object.freeze(
      page.map(({ concern, serviceRequestId, workOrderState }) =>
        Object.freeze({
          concern_id: concern.id,
          work_order_id: concern.workOrderId,
          service_request_id: serviceRequestId,
          work_order_state: workOrderState,
          work_order_version_read: concern.workOrderVersion,
          statement: concern.statement,
          reported_at: concern.reportedAt.toISOString(),
        }),
      ),
    ),
    next_after: rows.length > LIST_LIMIT ? (page.at(-1)?.concern.id ?? null) : null,
  });
}

import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-SVC-001';

/**
 * The stable errors of the Service Execution repositories (FIX-SVC-001 decision D-19). Messages
 * are fixed text and no error carries `details` that could hold an id or a technician's text. A
 * stale save is `VERSION_CONFLICT` of `@fixora/platform-database` (409, `details.current_version`),
 * not a domain code. FIX-SVC-002 lists these in the API contract.
 */

export const SERVICE_WORK_ORDER_NOT_FOUND = defineError({
  code: 'SERVICE_WORK_ORDER_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The work order was not found.',
  owner: OWNER,
});

export const SERVICE_SCOPE_CHANGE_NOT_FOUND = defineError({
  code: 'SERVICE_SCOPE_CHANGE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The scope change was not found.',
  owner: OWNER,
});

export const SERVICE_COMPLETION_EVIDENCE_NOT_FOUND = defineError({
  code: 'SERVICE_COMPLETION_EVIDENCE_NOT_FOUND',
  category: 'NOT_FOUND',
  status: 404,
  retryable: false,
  message: 'The completion evidence was not found.',
  owner: OWNER,
});

/**
 * A write met a record that already holds the place it names: a second work order for one
 * assignment, a second confirmation of one scope version, a version number already taken, a second
 * completion or sign-off of a work order, a row already superseded, a decided scope change, upload
 * facts already written or a retried create. The caller re-reads and decides; nothing was written.
 */
export const SERVICE_WRITE_CONFLICT = defineError({
  code: 'SERVICE_WRITE_CONFLICT',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The service record conflicts with one that already exists.',
  owner: OWNER,
});

/**
 * PostgreSQL refused a service write that no repository outcome expects: a CHECK, NOT NULL,
 * unique or foreign key, or a guard trigger. The FIX-DATA-003 error stays on `cause` with its
 * constraint name for server-side diagnosis; the unit of work rolls back.
 */
export const SERVICE_WRITE_REJECTED = defineError({
  code: 'SERVICE_WRITE_REJECTED',
  category: 'INTERNAL',
  status: 500,
  retryable: false,
  message: 'A service record could not be written.',
  owner: OWNER,
});

/**
 * OD-W5-06 option A: a work order has at most one pending scope change. A request while one is
 * pending is refused and writes nothing; once the pending change is decided a new one may be
 * requested. Raised for `scope_changes_one_pending_per_work_order_key`.
 */
export const SERVICE_SCOPE_CHANGE_PENDING = defineError({
  code: 'SERVICE_SCOPE_CHANGE_PENDING',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The work order already has a pending scope change.',
  owner: OWNER,
});

export const SERVICE_ERRORS = Object.freeze([
  SERVICE_WORK_ORDER_NOT_FOUND,
  SERVICE_SCOPE_CHANGE_NOT_FOUND,
  SERVICE_COMPLETION_EVIDENCE_NOT_FOUND,
  SERVICE_SCOPE_CHANGE_PENDING,
  SERVICE_WRITE_CONFLICT,
  SERVICE_WRITE_REJECTED,
]);

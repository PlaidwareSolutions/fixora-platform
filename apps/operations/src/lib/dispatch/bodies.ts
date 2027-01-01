import type {
  AssignTechnicianRequest,
  CloseBeforeWorkRequest,
  DispatchCommandRequest,
  EscalateManualDispatchRequest,
  RecordHomeownerContactRequest,
  TakeOverServiceRequestRequest,
} from '@fixora/api-client';

import { CLOSE_REASON, type ContactChannel, type ContactOutcome } from './contact';

/**
 * The request bodies of the dispatch commands (FIX-OPSW-006 D-5, D-6). Each is exactly the
 * contract's shape. The only local checks are the limits the server states (the reason-code pattern
 * of Fulfillment's `isCode` and of the takeover's contract, a technician identifier that is a uuid),
 * so a body the server would refuse for its shape is never sent; every other rule is the server's.
 * The reason is chosen from the approved list (`src/lib/reason-codes.ts`, founder round 34 item 4).
 */

/** Fulfillment's reason-code pattern (`isCode`; the takeover's contract `pattern`). */
export const CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A request or technician identifier: a lower-case uuid, or nothing is read or sent. */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Start matching, generate candidates and offer carry nothing beyond the path. */
export const emptyBody = (): DispatchCommandRequest => ({});

export const escalateBody = (reasonCode: string): EscalateManualDispatchRequest => ({
  reason_code: reasonCode,
});

export const assignBody = (technicianId: string): AssignTechnicianRequest => ({
  assignee_technician_id: technicianId,
});

export const takeOverBody = (
  expectedVersion: number,
  reasonCode: string,
): TakeOverServiceRequestRequest => ({
  expected_version: expectedVersion,
  reason_code: reasonCode,
});

/** One try to reach the customer: two closed codes, never a number, an address or a note. */
export const contactBody = (
  channel: ContactChannel,
  outcome: ContactOutcome,
): RecordHomeownerContactRequest => ({ channel, outcome });

/** The close this screen offers: only because the customer asked, under the version it read. */
export const closeAskedBody = (expectedVersion: number): CloseBeforeWorkRequest => ({
  expected_version: expectedVersion,
  reason_code: CLOSE_REASON,
});

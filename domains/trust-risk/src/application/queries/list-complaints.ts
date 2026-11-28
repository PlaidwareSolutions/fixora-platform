import type { Transaction } from '@fixora/platform-database';

import type { ComplaintRepository } from '../../domain/aggregates/complaint-repository.js';
import { complaintRepository } from '../../infrastructure/repositories/complaint-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import type { ComplaintDto } from '../commands/open-complaint.js';
import { COMPLAINT_READ } from '../commands/permissions.js';
import { complaintDtos } from './get-complaint.js';

/**
 * `ListComplaints` (FIX-RISK-008 decision D-12; Trust & Risk specification section 8 by the
 * amendment of 2026-11-27): the complaints of one work order, newest first, at most
 * `COMPLAINTS_LIMIT`, with a `truncated` flag. The work order is a plain reference: an id no
 * complaint names answers an empty list (this domain does not know which work orders exist).
 * Permission `risk.complaint.read`, enforced by the caller; the application entry wraps the read in
 * its own audited transaction.
 */

/** The most complaints one read returns: an implementation bound, not a business rule. */
export const COMPLAINTS_LIMIT = 50;

export interface ListComplaintsInput {
  readonly workOrderId: string;
}

export interface ComplaintListResult {
  readonly complaints: readonly ComplaintDto[];
  readonly truncated: boolean;
}

export interface ListComplaintsDeps extends CommandDeps {
  /** Test-only: a wrapper over the complaint repository. */
  readonly complaints?: Pick<ComplaintRepository, 'listByWorkOrder'>;
}

const NAME = 'ListComplaints';

export function createListComplaints(
  deps: ListComplaintsDeps,
): TrustRiskOperation<ListComplaintsInput, ComplaintListResult> {
  const runtime = commandRuntime(deps, NAME);
  const complaints = deps.complaints ?? complaintRepository;

  return Object.freeze({
    name: NAME,
    permission: COMPLAINT_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: ListComplaintsInput): Promise<ComplaintListResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const workOrderId = inputId(inputRecord(input, NAME).workOrderId, 'workOrderId', NAME);
        // one more than the bound, to say whether the answer was cut
        const found = await complaints.listByWorkOrder(tx, workOrderId, COMPLAINTS_LIMIT + 1);
        const page = found.slice(0, COMPLAINTS_LIMIT);
        return Object.freeze({
          complaints: await complaintDtos(tx, page),
          truncated: found.length > COMPLAINTS_LIMIT,
        });
      });
    },
  });
}

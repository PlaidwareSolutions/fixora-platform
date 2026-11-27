import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';

import type { ComplaintAggregate } from '../../domain/aggregates/complaint.js';
import type { ComplaintRepository } from '../../domain/aggregates/complaint-repository.js';
import { COMPLAINT_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { complaintRepository } from '../../infrastructure/repositories/complaint-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { type ComplaintDto, complaintDto } from '../commands/open-complaint.js';
import { COMPLAINT_READ } from '../commands/permissions.js';

/**
 * `GetComplaint` (FIX-RISK-008 decision D-12; Trust & Risk specification section 8): one complaint
 * by id, with the `v<n>` label of the category list version that listed its code. Never the
 * operation id or an actor. An unknown id is `COMPLAINT_NOT_FOUND`. Permission `risk.complaint.read`
 * (no resource type, platform staff only), enforced by the caller; the application entry wraps the
 * read in its own audited transaction (section 18).
 */

export interface GetComplaintInput {
  readonly complaintId: string;
}

export interface GetComplaintDeps extends CommandDeps {
  /** Test-only: a wrapper over the complaint repository. */
  readonly complaints?: Pick<ComplaintRepository, 'load'>;
}

/** The `v<n>` labels of the versions the complaints name, read once each from this domain's rows. */
export async function complaintDtos(
  tx: Transaction,
  complaints: readonly ComplaintAggregate[],
): Promise<readonly ComplaintDto[]> {
  const labels = new Map<string, string>();
  for (const id of new Set(complaints.map((complaint) => complaint.categoryPolicyVersionId))) {
    const version = await policyVersionReadRepository.load(tx, id);
    // the foreign key guarantees the row; a missing one is a broken invariant, never a blank label
    if (version === undefined) throw new Error('a complaint names a policy version that is gone');
    labels.set(id, version.label);
  }
  return Object.freeze(
    complaints.map((complaint) =>
      complaintDto(complaint, labels.get(complaint.categoryPolicyVersionId) ?? ''),
    ),
  );
}

const NAME = 'GetComplaint';

export function createGetComplaint(
  deps: GetComplaintDeps,
): TrustRiskOperation<GetComplaintInput, ComplaintDto> {
  const runtime = commandRuntime(deps, NAME);
  const complaints = deps.complaints ?? complaintRepository;

  return Object.freeze({
    name: NAME,
    permission: COMPLAINT_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetComplaintInput): Promise<ComplaintDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const id = inputId(inputRecord(input, NAME).complaintId, 'complaintId', NAME);
        const complaint = await complaints.load(tx, id);
        if (complaint === undefined) throw new AppError(COMPLAINT_NOT_FOUND);
        context.complaint_id = complaint.id;
        const [dto] = await complaintDtos(tx, [complaint]);
        if (dto === undefined) throw new Error(`${NAME}: no DTO for the loaded complaint`);
        return dto;
      });
    },
  });
}

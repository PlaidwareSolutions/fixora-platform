import type { Transaction } from '@fixora/platform-database';

import { type ClaimStatus, isClaimStatus } from '../../domain/aggregates/claim.js';
import type { ClaimRepository } from '../../domain/aggregates/claim-repository.js';
import { claimRepository } from '../../infrastructure/repositories/claim-repository.js';
import { type ClaimDto, claimDto, outcomeLabelOf } from '../commands/claim-commands.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { CLAIM_READ } from '../commands/permissions.js';

/**
 * `ListClaims` (FIX-RISK-009 decision D-9; Trust & Risk specification section 8 by the amendment of
 * 2026-11-27): the claims of one work order, or the queue of one state, oldest opened first, at most
 * `CLAIMS_LIMIT`, with a `truncated` flag. Exactly one filter. The work order is a plain reference: an
 * id no claim names answers an empty list. Permission `risk.claim.read`, enforced by the caller; the
 * application entry wraps the read in its own audited transaction.
 */

/** The most claims one read returns: an implementation bound, not a business rule. */
export const CLAIMS_LIMIT = 50;

export type ListClaimsInput =
  | { readonly workOrderId: string; readonly status?: undefined }
  | { readonly status: ClaimStatus; readonly workOrderId?: undefined };

export interface ClaimListResult {
  readonly claims: readonly ClaimDto[];
  readonly truncated: boolean;
}

export interface ListClaimsDeps extends CommandDeps {
  /** Test-only: a wrapper over the claim repository. */
  readonly claims?: Pick<ClaimRepository, 'listByWorkOrder' | 'listByStatus'>;
}

const NAME = 'ListClaims';

export function createListClaims(
  deps: ListClaimsDeps,
): TrustRiskOperation<ListClaimsInput, ClaimListResult> {
  const runtime = commandRuntime(deps, NAME);
  const claims = deps.claims ?? claimRepository;

  return Object.freeze({
    name: NAME,
    permission: CLAIM_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: ListClaimsInput): Promise<ClaimListResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const byWorkOrder = fields.workOrderId !== undefined;
        if (byWorkOrder === (fields.status !== undefined)) {
          throw new TypeError(`${NAME}: exactly one of workOrderId and status is required`);
        }
        // one more than the bound, to say whether the answer was cut
        let found;
        if (byWorkOrder) {
          const workOrderId = inputId(fields.workOrderId, 'workOrderId', NAME);
          found = await claims.listByWorkOrder(tx, workOrderId, CLAIMS_LIMIT + 1);
        } else {
          if (!isClaimStatus(fields.status)) {
            throw new TypeError(`${NAME}: status must be a claim status`);
          }
          found = await claims.listByStatus(tx, fields.status, CLAIMS_LIMIT + 1);
        }
        const page = found.slice(0, CLAIMS_LIMIT);
        const dtos = [];
        for (const claim of page) dtos.push(claimDto(claim, await outcomeLabelOf(tx, claim)));
        return Object.freeze({
          claims: Object.freeze(dtos),
          truncated: found.length > CLAIMS_LIMIT,
        });
      });
    },
  });
}

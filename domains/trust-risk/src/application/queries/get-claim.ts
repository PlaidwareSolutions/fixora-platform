import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';

import type { ClaimRepository } from '../../domain/aggregates/claim-repository.js';
import { CLAIM_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { claimRepository } from '../../infrastructure/repositories/claim-repository.js';
import {
  type ClaimDto,
  type ClaimEvidenceDto,
  type ClaimStepDto,
  claimDto,
  claimEvidenceDto,
  claimStepDto,
  outcomeLabelOf,
} from '../commands/claim-commands.js';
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
 * `GetClaim` (FIX-RISK-009 decision D-9; Trust & Risk specification section 8): one claim by id, with
 * its evidence references (oldest first) and its steps (in order), and the `v<n>` label of the
 * outcome list version once decided. Never an operation id or an actor. An unknown id is
 * `CLAIM_NOT_FOUND`. Permission `risk.claim.read` (no resource type, platform staff only), enforced by
 * the caller; the application entry wraps the read in its own audited transaction.
 */

export interface GetClaimInput {
  readonly claimId: string;
}

export interface ClaimDetail {
  readonly claim: ClaimDto;
  readonly evidence: readonly ClaimEvidenceDto[];
  readonly steps: readonly ClaimStepDto[];
}

export interface GetClaimDeps extends CommandDeps {
  /** Test-only: a wrapper over the claim repository. */
  readonly claims?: Pick<ClaimRepository, 'load' | 'listEvidence' | 'listTransitions'>;
}

const NAME = 'GetClaim';

export function createGetClaim(deps: GetClaimDeps): TrustRiskOperation<GetClaimInput, ClaimDetail> {
  const runtime = commandRuntime(deps, NAME);
  const claims = deps.claims ?? claimRepository;

  return Object.freeze({
    name: NAME,
    permission: CLAIM_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetClaimInput): Promise<ClaimDetail> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const id = inputId(inputRecord(input, NAME).claimId, 'claimId', NAME);
        const claim = await claims.load(tx, id);
        if (claim === undefined) throw new AppError(CLAIM_NOT_FOUND);
        context.claim_id = claim.id;
        const evidence = await claims.listEvidence(tx, claim.id);
        const steps = await claims.listTransitions(tx, claim.id);
        return Object.freeze({
          claim: claimDto(claim, await outcomeLabelOf(tx, claim)),
          evidence: Object.freeze(evidence.map(claimEvidenceDto)),
          steps: Object.freeze(steps.map(claimStepDto)),
        });
      });
    },
  });
}

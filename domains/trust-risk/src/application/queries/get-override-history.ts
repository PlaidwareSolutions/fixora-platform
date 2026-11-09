import type { Transaction } from '@fixora/platform-database';
import type { JsonObject } from '@fixora/shared-types';

import { eligibilityBlockSubject } from '../../domain/aggregates/eligibility-block.js';
import type { ManualOverrideRepository } from '../../domain/aggregates/manual-override-repository.js';
import { manualOverrideRepository } from '../../infrastructure/repositories/manual-override-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
} from '../commands/command-support.js';
import { type ManualOverrideDto } from '../commands/create-manual-override.js';
import { MANUAL_OVERRIDE_READ } from '../commands/permissions.js';

/**
 * `GetOverrideHistory` (FIX-RISK-012 decision D-13; Trust & Risk specification section 8): the
 * overrides recorded for one technician or contractor, newest first, at most
 * `OVERRIDE_HISTORY_LIMIT`. Each carries its kind, subject, block, clear reason, related policy,
 * actor, authority time and the closed before and after summaries; **never the reason text**
 * (RESTRICTED: it stays in the table and the audit trail). Permission `risk.manual-override.read`
 * (no resource type), enforced by the caller; the application entry wraps the read in its own
 * audited transaction.
 */

/** The most overrides one read returns: an implementation bound, not a business rule. */
export const OVERRIDE_HISTORY_LIMIT = 50;

export interface OverrideHistoryEntry extends ManualOverrideDto {
  readonly actorId: string;
  readonly signedInAt: string;
  readonly before: JsonObject;
  readonly after: JsonObject;
}

export interface GetOverrideHistoryInput {
  readonly subject: { readonly type: string; readonly id: string };
}

export interface OverrideHistoryResult {
  readonly overrides: readonly OverrideHistoryEntry[];
}

export interface GetOverrideHistoryDeps extends CommandDeps {
  /** Test-only: a wrapper over the override repository. */
  readonly overrides?: Pick<ManualOverrideRepository, 'listForSubject'>;
}

const NAME = 'GetOverrideHistory';

export function createGetOverrideHistory(
  deps: GetOverrideHistoryDeps,
): TrustRiskOperation<GetOverrideHistoryInput, OverrideHistoryResult> {
  const runtime = commandRuntime(deps, NAME);
  const overrides = deps.overrides ?? manualOverrideRepository;

  return Object.freeze({
    name: NAME,
    permission: MANUAL_OVERRIDE_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetOverrideHistoryInput): Promise<OverrideHistoryResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const subject = eligibilityBlockSubject(
          inputRecord(input, NAME).subject,
          `${NAME}: subject`,
        );
        const found = await overrides.listForSubject(tx, subject, OVERRIDE_HISTORY_LIMIT);
        return Object.freeze({
          overrides: Object.freeze(
            found.map((override) =>
              Object.freeze({
                id: override.id,
                kind: override.kind,
                subject: Object.freeze({ type: override.subject.type, id: override.subject.id }),
                blockId: override.blockId,
                clearReasonCode: override.clearReasonCode,
                policyName: override.policyName,
                policyVersionLabel: override.policyVersionLabel,
                createdAt: override.createdAt.toISOString(),
                actorId: override.actor.id,
                signedInAt: override.signedInAt.toISOString(),
                before: override.before,
                after: override.after,
              }),
            ),
          ),
        });
      });
    },
  });
}

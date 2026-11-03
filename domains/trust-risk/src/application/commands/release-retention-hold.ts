import type { Transaction } from '@fixora/platform-database';

import { createRetentionHoldLifecycle } from '../../domain/state-machines/retention-hold-lifecycle.js';
import { createRetentionHoldRepository } from '../../infrastructure/repositories/retention-hold-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type RetentionHoldDto,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
  inputVersion,
  repositoryOptions,
  retentionHoldDto,
} from './command-support.js';
import { RETENTION_HOLD_RELEASE } from './permissions.js';

/**
 * `ReleaseRetentionHold` (FIX-RISK-002 decisions D5 and D6; FD-14 F-6): an authorized person
 * releases an `ACTIVE` hold at its expected version, with a reason, through the FIX-RISK-003
 * `release` (a `user` only; `RELEASED` is terminal, so a second release is
 * `RETENTION_HOLD_TRANSITION_INVALID`). One audit row `retention-hold.release` carries the reason
 * and the `{ state, kind }` summaries before and after.
 */

export interface ReleaseRetentionHoldInput {
  readonly holdId: string;
  readonly expectedVersion: number;
  readonly reason: unknown;
  readonly actor: unknown;
}

const NAME = 'ReleaseRetentionHold';

export function createReleaseRetentionHold(
  deps: CommandDeps,
): TrustRiskOperation<ReleaseRetentionHoldInput, RetentionHoldDto> {
  const runtime = commandRuntime(deps, NAME);
  const lifecycle = createRetentionHoldLifecycle({
    holds: createRetentionHoldRepository(repositoryOptions(runtime)),
    logger: runtime.logger,
    telemetry: deps.telemetry,
    ...(runtime.registry === undefined ? {} : { systemActors: runtime.registry }),
  });

  return Object.freeze({
    name: NAME,
    permission: RETENTION_HOLD_RELEASE,
    resource: (input: ReleaseRetentionHoldInput) => ({
      type: 'retention_hold' as const,
      id: inputId(input.holdId, 'holdId', NAME),
    }),
    handle(tx: Transaction, input: ReleaseRetentionHoldInput): Promise<RetentionHoldDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const id = inputId(fields.holdId, 'holdId', NAME);
        context.hold_id = id;
        const { hold, record } = await lifecycle.release(tx, {
          expected: { id, version: inputVersion(fields.expectedVersion, NAME) },
          releasedBy: fields.actor,
          at: runtime.now(),
          reason: fields.reason,
        });
        await runtime.audit(tx, {
          actor: { type: record.actor.type, id: record.actor.id },
          action: RETENTION_HOLD_RELEASE.key,
          resource: { type: 'retention_hold', id: hold.id },
          reason: record.reason,
          before: { state: record.before ?? 'ACTIVE', kind: record.kind },
          after: { state: record.after, kind: record.kind },
        });
        return retentionHoldDto(hold);
      });
    },
  });
}

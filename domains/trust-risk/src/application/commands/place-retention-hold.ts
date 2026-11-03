import type { Transaction } from '@fixora/platform-database';

import { createRetentionHoldLifecycle } from '../../domain/state-machines/retention-hold-lifecycle.js';
import { createRetentionHoldRepository } from '../../infrastructure/repositories/retention-hold-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type RetentionHoldDto,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
  repositoryOptions,
  retentionHoldDto,
} from './command-support.js';
import { RETENTION_HOLD_PLACE } from './permissions.js';

/**
 * `PlaceRetentionHold` (FIX-RISK-002 decisions D5 and D6; FD-14 F-6; requirement rule 7): an
 * authorized person places a legal or claim hold on a subject, with a reason, through the
 * FIX-RISK-003 `place` (a `user` only; the reason required). No rule, criterion, expiry or system
 * actor places a hold. One audit row `retention-hold.place` carries the reason and `{ state, kind }`;
 * the subject is the hold's own data, never logged.
 */

export interface PlaceRetentionHoldInput {
  readonly subject: { readonly type: string; readonly id: string };
  readonly kind: 'legal' | 'claim';
  readonly reason: unknown;
  readonly actor: unknown;
}

const NAME = 'PlaceRetentionHold';

export function createPlaceRetentionHold(
  deps: CommandDeps,
): TrustRiskOperation<PlaceRetentionHoldInput, RetentionHoldDto> {
  const runtime = commandRuntime(deps, NAME);
  const lifecycle = createRetentionHoldLifecycle({
    holds: createRetentionHoldRepository(repositoryOptions(runtime)),
    logger: runtime.logger,
    telemetry: deps.telemetry,
    ...(runtime.registry === undefined ? {} : { systemActors: runtime.registry }),
  });

  return Object.freeze({
    name: NAME,
    permission: RETENTION_HOLD_PLACE,
    resource: () => undefined,
    handle(tx: Transaction, input: PlaceRetentionHoldInput): Promise<RetentionHoldDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const fields = inputRecord(input, NAME);
        const { hold, record } = await lifecycle.place(tx, {
          subject: fields.subject as PlaceRetentionHoldInput['subject'],
          kind: fields.kind as string,
          reason: fields.reason,
          placedBy: fields.actor,
          at: runtime.now(),
        });
        context.hold_id = hold.id;
        await runtime.audit(tx, {
          actor: { type: record.actor.type, id: record.actor.id },
          action: RETENTION_HOLD_PLACE.key,
          resource: { type: 'retention_hold', id: hold.id },
          reason: record.reason,
          after: { state: record.after, kind: record.kind },
        });
        return retentionHoldDto(hold);
      });
    },
  });
}

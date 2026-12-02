import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import {
  type CommandResult,
  type CommandRuntime,
  assertSystemActor,
  audit,
  observe,
} from './command-support.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `RecordMarketingOptOut` (FIX-ENG-007 plan D-11, hand-off H-4 item 3; invariant 4). A person used
 * the unsubscribe link of a promotional message; Engagement, which never writes `identity`, asks
 * Customer & Identity to switch their `marketing` preference off on every channel.
 *
 * Only the system actor `engagement.marketing-opt-out-forward` may call it (ADR-0012: the operation
 * names its actors); anyone else is a `TypeError` before any statement. It disables every enabled
 * marketing preference the person had not changed after `occurredAt` (the instant they used the
 * link), so a call delivered late never undoes a later opt-in, and publishes
 * `COMMUNICATION_PREFERENCE_CHANGED` for each one, exactly as a marketing consent withdrawal does.
 * It is idempotent: a second call, an unknown user and an erased one change nothing and answer
 * `unchanged`. The consent record is untouched (withdrawing consent is the person's own act); a
 * preference that was never set is already off (OD-W7-12). It only ever narrows contact.
 */
export const RECORD_MARKETING_OPT_OUT_SYSTEM_ACTOR_KEYS: readonly string[] = Object.freeze([
  'engagement.marketing-opt-out-forward',
]);

export interface RecordMarketingOptOutInput {
  readonly actor: unknown;
  readonly userId: unknown;
  /** The caller's idempotency reference: logged with the audit row, never a decision input. */
  readonly operationId: unknown;
  /** When the person used the link. */
  readonly occurredAt: unknown;
}

export interface MarketingOptOutDto {
  readonly user_id: string;
  readonly disabled_preferences: readonly { readonly channel: string; readonly topic: string }[];
}

export function recordMarketingOptOut(
  runtime: CommandRuntime,
  tx: Transaction,
  input: RecordMarketingOptOutInput,
): Promise<CommandResult<MarketingOptOutDto>> {
  const operation = 'RecordMarketingOptOut';
  return observe(runtime, { operation, aggregateType: 'communication_preference' }, async () => {
    if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
    const actor = assertSystemActor(
      runtime,
      operation,
      RECORD_MARKETING_OPT_OUT_SYSTEM_ACTOR_KEYS,
      input.actor,
    );
    const { userId, operationId, occurredAt } = input;
    if (!isUuid(userId)) throw new TypeError(`${operation}: userId must be a lowercase uuid`);
    if (!isUuid(operationId)) {
      throw new TypeError(`${operation}: operationId must be a lowercase uuid`);
    }
    if (!(occurredAt instanceof Date) || Number.isNaN(occurredAt.getTime())) {
      throw new TypeError(`${operation}: occurredAt must be a valid Date`);
    }
    const disabled = await runtime.store.runRecordMarketingOptOut(tx, { userId, occurredAt });
    const data: MarketingOptOutDto = Object.freeze({
      user_id: userId,
      disabled_preferences: Object.freeze(
        disabled.map((p) => Object.freeze({ channel: p.channel, topic: p.topic })),
      ),
    });
    const [first, ...rest] = disabled;
    if (first === undefined) {
      return { outcome: 'unchanged', aggregateId: userId, data, event: null };
    }
    const eventActor = { type: 'system' as const, id: actor.id };
    await audit(runtime, tx, {
      actor: eventActor,
      action: 'identity.communication_preference.marketing-opt-out',
      resource: { type: 'user', id: userId },
      before: { enabled: 'true' },
      after: {
        enabled: 'false',
        operation_id: operationId,
        disabled_preferences: [...data.disabled_preferences],
      },
    });
    const factsOf = (p: typeof first) => ({
      eventType: 'COMMUNICATION_PREFERENCE_CHANGED',
      aggregateType: 'communication_preference',
      aggregateId: p.id,
      facts: { user_id: userId, channel: p.channel, topic: p.topic, enabled: p.enabled },
    });
    return appendCommandEvents(
      runtime,
      tx,
      eventActor,
      {
        outcome: 'changed',
        aggregateId: userId,
        data,
        event: factsOf(first),
        additionalEvents: rest.map(factsOf),
      },
      eventActor,
    );
  });
}

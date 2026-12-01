import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND,
  ECOSYSTEM_ATTENTION_ITEM_RESOLVED,
} from '../../domain/errors/ecosystem-errors.js';
import { isCode } from '../../domain/value-objects/checks.js';
import { type AttentionItemDto, toAttentionItemDto } from '../queries/dto.js';
import {
  type CommandResult,
  type EcosystemRuntime,
  auditChange,
  frozen,
  observed,
  readId,
  requestInvalid,
  userActor,
} from './runtime.js';

/**
 * `ResolveAttentionItem` (FIX-ECO-005 plan section 4, D-3 to D-7; OD-W10-14 A): a staff member
 * records that a person resolved an item needing one. It writes the item's resolution once (a
 * compare-and-set on an open item) and one audit row, in the caller's transaction, and **nothing
 * else**: no delivery, integration or entitlement moves and no event is written. A staff member who
 * wants an integration moved uses that move's own governed command. The resolution code is an opaque
 * upper-case code (plan D-5: no closed list is chosen here).
 */
export const ATTENTION_RESOLVED_ACTION = 'ecosystem.attention-item.resolved';

export interface ResolveAttentionItemInput {
  readonly actor: unknown;
  readonly attentionItemId: unknown;
  readonly resolutionCode: unknown;
}

export function resolveAttentionItemCommand(
  runtime: EcosystemRuntime,
  tx: Transaction,
  input: ResolveAttentionItemInput,
): Promise<CommandResult<AttentionItemDto>> {
  const name = 'ResolveAttentionItem';
  const actor = userActor(input.actor, name);
  const id = readId(input.attentionItemId, 'attention_item_id');
  return observed(runtime, name, { type: 'AttentionItem', id }, async () => {
    if (!isCode(input.resolutionCode)) throw requestInvalid(['resolution_code']);
    const result = await runtime.attention.resolveAttentionItem(tx, {
      id,
      resolvedBy: actor.userId,
      resolutionCode: input.resolutionCode,
    });
    if (result.outcome !== 'resolved') {
      throw new AppError(
        result.outcome === 'NOT_FOUND'
          ? ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND
          : ECOSYSTEM_ATTENTION_ITEM_RESOLVED,
      );
    }
    const { item } = result;
    await auditChange(runtime, tx, {
      actor,
      action: ATTENTION_RESOLVED_ACTION,
      resource: { type: 'attention_item', id: item.id },
      before: { state: 'OPEN' },
      after: {
        state: 'RESOLVED',
        kind: item.kind,
        reason_code: item.reasonCode,
        resolution_code: input.resolutionCode,
        partner_id: item.partnerId,
        integration_id: item.integrationId,
      },
    });
    return frozen('changed', item.id, toAttentionItemDto(item));
  });
}

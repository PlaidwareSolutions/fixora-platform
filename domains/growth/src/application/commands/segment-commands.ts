import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { GROWTH_AUDIENCE_DEFINITION_NOT_FOUND } from '../../domain/errors/growth-errors.js';
import { assertSegmentAttributePermitted } from '../../domain/state-machines/invariant-rules.js';
import {
  isCode,
  isDisplayName,
  isSegmentValue,
  isUuid,
} from '../../domain/value-objects/checks.js';
import {
  type SegmentAttribute,
  VALUELESS_SEGMENT_ATTRIBUTE,
} from '../../domain/value-objects/vocabulary.js';
import { type SegmentView, toSegmentView } from '../queries/dto.js';
import {
  type CommandResult,
  type GrowthRuntime,
  auditChange,
  isReason,
  observed,
  requestInvalid,
  userActor,
} from './runtime.js';

/**
 * `CreateSegment` (specification section 7; FIX-GROW-002 plan D-7; OD-W9-07, founder round 27).
 * A segment is one criterion of an audience definition: an attribute of the closed allowlist and
 * the code or reference it is matched against, never free text or a free-form query. Equipment type
 * and past service are on the allowlist but refused until counsel answers
 * (`GROWTH_SEGMENT_ATTRIBUTE_GATED`, OD-W9-22); anything else is
 * `GROWTH_SEGMENT_ATTRIBUTE_NOT_ALLOWED`. Diagnosis outcomes are not on the list. The segment is
 * added to an existing definition (refused once a campaign version names it,
 * `segments_definition_in_use`) or to a new one created in the same command, the drafter recorded
 * on both (OD-W9-06).
 */

export type SegmentCommandResult = CommandResult<SegmentView>;

export interface CreateSegmentInput {
  readonly actor: unknown;
  /** The new segment's id and, when no definition is named, the new definition's: route-minted. */
  readonly segmentId: unknown;
  readonly newAudienceDefinitionId: unknown;
  /** An existing definition, or absent with `audienceDisplayName` for a new one. */
  readonly audienceDefinitionId: unknown;
  readonly audienceDisplayName: unknown;
  readonly attribute: unknown;
  readonly attributeValue: unknown;
  readonly reason: unknown;
}

export function createSegmentCommand(
  runtime: GrowthRuntime,
  tx: Transaction,
  input: CreateSegmentInput,
): Promise<SegmentCommandResult> {
  const name = 'CreateSegment';
  const actor = userActor(input.actor, name);
  return observed(runtime, name, { type: 'AudienceDefinition', id: undefined }, async () => {
    const invalid: string[] = [];
    if (!isUuid(input.segmentId)) invalid.push('segment_id');
    const existing = input.audienceDefinitionId !== undefined;
    if (existing === (input.audienceDisplayName !== undefined)) {
      // exactly one: a definition to add to, or the name of a new one
      invalid.push('audience_definition_id', 'audience_display_name');
    } else if (existing && !isUuid(input.audienceDefinitionId)) {
      invalid.push('audience_definition_id');
    } else if (!existing) {
      if (!isDisplayName(input.audienceDisplayName)) invalid.push('audience_display_name');
      if (!isUuid(input.newAudienceDefinitionId)) invalid.push('audience_definition_id');
    }
    if (!isCode(input.attribute)) invalid.push('attribute');
    const valueless = input.attribute === VALUELESS_SEGMENT_ATTRIBUTE;
    if (valueless ? input.attributeValue !== undefined : !isSegmentValue(input.attributeValue)) {
      invalid.push('attribute_value');
    }
    if (!isReason(input.reason)) invalid.push('reason');
    if (invalid.length > 0) throw requestInvalid(invalid);
    // OD-W9-07, OD-W9-22: the allowlist and the counsel gate, before anything is written
    assertSegmentAttributePermitted(input.attribute);
    const { audiences } = runtime.repositories;
    let definitionId: string;
    if (existing) {
      definitionId = input.audienceDefinitionId as string;
      if ((await audiences.loadAudienceDefinition(tx, definitionId)) === undefined) {
        throw new AppError(GROWTH_AUDIENCE_DEFINITION_NOT_FOUND);
      }
    } else {
      const created = await audiences.createAudienceDefinition(tx, {
        id: input.newAudienceDefinitionId as string,
        displayName: input.audienceDisplayName as string,
        createdByUserId: actor.userId,
      });
      definitionId = created.id;
    }
    const segment = await audiences.addSegment(tx, definitionId, {
      id: input.segmentId as string,
      attribute: input.attribute as SegmentAttribute,
      attributeValue: valueless ? null : (input.attributeValue as string),
      createdByUserId: actor.userId,
    });
    await auditChange(runtime, tx, {
      actor,
      action: 'growth.segment.created',
      resource: { type: 'audience_definition', id: definitionId },
      reason: input.reason as string,
      before: null,
      // the attribute only: a segment value (a region or a code) is not copied into the audit row
      after: { segment_id: segment.id, attribute: segment.attribute, new_definition: !existing },
    });
    return { outcome: 'created', aggregateId: segment.id, data: toSegmentView(segment) };
  });
}

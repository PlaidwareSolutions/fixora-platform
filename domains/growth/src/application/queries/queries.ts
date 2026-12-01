import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  GROWTH_CAMPAIGN_NOT_FOUND,
  GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND,
  GROWTH_CAMPAIGN_RUN_NOT_FOUND,
  GROWTH_LIFECYCLE_STATE_NOT_FOUND,
} from '../../domain/errors/growth-errors.js';
import { GROWTH_SEGMENT_NOT_FOUND } from '../../domain/errors/growth-application-errors.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { RECIPIENT_STATES, type RecipientState } from '../../domain/value-objects/vocabulary.js';
import {
  type AttributionListView,
  type CampaignRunStatusView,
  type CampaignView,
  type LifecycleStateView,
  type RecipientStatusView,
  type SegmentView,
  toAttributionList,
  toLifecycleView,
  toRecipientStatus,
  toRunView,
  toSegmentView,
} from './dto.js';
import { campaignView } from '../commands/campaign-commands.js';
import { type GrowthRuntime, requestInvalid } from '../commands/runtime.js';

/**
 * The queries of FIX-GROW-002 (specification section 8; plan D-16). Each is authorised by its route
 * (`campaign.read`) before it runs, opens its own transaction on the composition database (a GET
 * holds none) and answers a purpose-built DTO. A malformed id is `GROWTH_REQUEST_INVALID`; an
 * unknown record its own not-found. `GetCapacityOpportunity` is not built: capacity campaigns are
 * not decided (OD-W9-04, FD-12; outline A-9).
 */

function id(value: unknown, field: string): string {
  if (!isUuid(value)) throw requestInvalid([field]);
  return value;
}

/** A refusal before the transaction opens is a rejected promise, never a synchronous throw. */
function rejecting<T>(work: () => Promise<T>): Promise<T> {
  try {
    return work();
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

export function createGrowthQueries(runtime: GrowthRuntime, database: Database) {
  const { campaigns, runs, recipients, audiences, lifecycle, attributions } = runtime.repositories;
  return Object.freeze({
    getCampaign(campaignId: unknown): Promise<CampaignView> {
      return rejecting(() => {
        const key = id(campaignId, 'campaign_id');
        return database.transaction(async (tx) => {
          if ((await campaigns.loadCampaign(tx, key)) === undefined) {
            throw new AppError(GROWTH_CAMPAIGN_NOT_FOUND);
          }
          return campaignView(runtime, tx, key);
        });
      });
    },

    getCampaignRun(campaignRunId: unknown): Promise<CampaignRunStatusView> {
      return rejecting(() => {
        const key = id(campaignRunId, 'campaign_run_id');
        return database.transaction(async (tx) => {
          const run = await runs.loadRun(tx, key);
          if (run === undefined) throw new AppError(GROWTH_CAMPAIGN_RUN_NOT_FOUND);
          const counts = await recipients.countRecipientsByState(tx, key);
          const all = Object.fromEntries(
            RECIPIENT_STATES.map((s) => [s, counts[s] ?? 0]),
          ) as Record<RecipientState, number>;
          return Object.freeze({ ...toRunView(run), recipient_counts: Object.freeze(all) });
        });
      });
    },

    getRecipientStatus(recipientId: unknown): Promise<RecipientStatusView> {
      return rejecting(() => {
        const key = id(recipientId, 'campaign_recipient_id');
        return database.transaction(async (tx) => {
          const recipient = await recipients.loadRecipient(tx, key);
          if (recipient === undefined) throw new AppError(GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND);
          return toRecipientStatus(recipient);
        });
      });
    },

    getAttribution(recipientId: unknown): Promise<AttributionListView> {
      return rejecting(() => {
        const key = id(recipientId, 'campaign_recipient_id');
        return database.transaction(async (tx) => {
          if ((await recipients.loadRecipient(tx, key)) === undefined) {
            throw new AppError(GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND);
          }
          return toAttributionList(key, await attributions.listAttributions(tx, key));
        });
      });
    },

    getSegment(segmentId: unknown): Promise<SegmentView> {
      return rejecting(() => {
        const key = id(segmentId, 'segment_id');
        return database.transaction(async (tx) => {
          const segment = await audiences.loadSegment(tx, key);
          if (segment === undefined) throw new AppError(GROWTH_SEGMENT_NOT_FOUND);
          return toSegmentView(segment);
        });
      });
    },

    getLifecycleState(userId: unknown): Promise<LifecycleStateView> {
      return rejecting(() => {
        const key = id(userId, 'user_id');
        return database.transaction(async (tx) => {
          const state = await lifecycle.loadLifecycleState(tx, key);
          if (state === undefined) throw new AppError(GROWTH_LIFECYCLE_STATE_NOT_FOUND);
          return toLifecycleView(state);
        });
      });
    },
  });
}

export type GrowthQueries = ReturnType<typeof createGrowthQueries>;

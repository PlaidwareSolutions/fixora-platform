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
  type AudienceListView,
  type CampaignListView,
  type CampaignRunStatusView,
  type CampaignView,
  type LifecycleStateView,
  type RecipientStatusView,
  type SegmentView,
  toAttributionList,
  toAudienceView,
  toCampaignSummary,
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

/** The staff lists' page (FIX-MGMT-010 D-2): 50 by default, at most 100. */
export const LIST_DEFAULT_LIMIT = 50;
export const LIST_MAX_LIMIT = 100;

export interface ListInput {
  readonly limit?: unknown;
  readonly after?: unknown;
}

/** `limit` as a query string: absent is the default; otherwise a whole number from 1 to the bound. */
function pageOf(input: ListInput): { readonly limit: number; readonly after: string | undefined } {
  let limit = LIST_DEFAULT_LIMIT;
  if (input.limit !== undefined && input.limit !== null) {
    if (typeof input.limit !== 'string' || !/^[1-9][0-9]{0,2}$/.test(input.limit)) {
      throw requestInvalid(['limit']);
    }
    limit = Number(input.limit);
    if (limit > LIST_MAX_LIMIT) throw requestInvalid(['limit']);
  }
  const after = input.after ?? undefined;
  if (after !== undefined && !isUuid(after)) throw requestInvalid(['after']);
  return { limit, after };
}

export function createGrowthQueries(runtime: GrowthRuntime, database: Database) {
  const { campaigns, runs, recipients, audiences, lifecycle, attributions } = runtime.repositories;
  return Object.freeze({
    /** FIX-MGMT-010 D-2: the campaigns of every state, newest first, a page at a time. */
    listCampaigns(input: ListInput = {}): Promise<CampaignListView> {
      return rejecting(() => {
        const { limit, after } = pageOf(input);
        return database.transaction(async (tx) => {
          const page = await campaigns.listCampaigns(tx, limit + 1, after);
          const rows = page.slice(0, limit);
          return Object.freeze({
            campaigns: Object.freeze(rows.map(toCampaignSummary)),
            next_after: page.length > limit ? (rows.at(-1)?.id ?? null) : null,
          });
        });
      });
    },

    /** FIX-MGMT-010 D-2: the audience definitions with their segments, newest first. */
    listAudiences(input: ListInput = {}): Promise<AudienceListView> {
      return rejecting(() => {
        const { limit, after } = pageOf(input);
        return database.transaction(async (tx) => {
          const page = await audiences.listAudienceDefinitions(tx, limit + 1, after);
          const rows = page.slice(0, limit);
          const views = [];
          for (const definition of rows) {
            views.push(toAudienceView(definition, await audiences.listSegments(tx, definition.id)));
          }
          return Object.freeze({
            audiences: Object.freeze(views),
            next_after: page.length > limit ? (rows.at(-1)?.id ?? null) : null,
          });
        });
      });
    },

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

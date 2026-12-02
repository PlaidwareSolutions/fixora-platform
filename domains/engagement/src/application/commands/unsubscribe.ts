import type { Transaction } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';

import { ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID } from '../../domain/errors/engagement-application-errors.js';
import { derivedOperationId } from '../../domain/value-objects/operation-ids.js';
import {
  issueUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../../domain/value-objects/unsubscribe-token.js';
import { DELIVERY_CHANNELS } from '../../domain/value-objects/vocabulary.js';
import { actorIdOf } from './consumers.js';
import { type EngagementRuntime, creationRecord, handOver, systemActor } from './runtime.js';

/**
 * The marketing unsubscribe link (FIX-ENG-007 plan D-10, D-11, section 9; tier HIGH).
 *
 * **Applying a link** (`UnsubscribeFromMarketing`, the anonymous route's one command). In order: the
 * token is verified (MAC, version, key id, purpose, topic, expiry) BEFORE any database statement,
 * so a forged request costs one HMAC and reads nothing; the notice it names must exist and be
 * `PROMOTIONAL`; the person's erasure must not be underway; a link issued before the person later
 * switched `marketing` on changes nothing (B16). Then, under the per-recipient lock the promotional
 * recheck takes, one `MARKETING` suppression per delivery channel is created under an id derived
 * from the person and the channel (a replay creates nothing), `SUPPRESSION_CREATED` is announced for
 * each new one, the opt-out request is written (D-11) and one audit row records the notice and the
 * count. Scope `MARKETING` only (B17): a service notice is untouched.
 *
 * **Every refusal** throws the one `ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID`, so the caller's
 * transaction rolls back and nothing is written; a refusal writes no audit row (anonymous traffic)
 * and is counted. Nothing of the token, a key, the person or an address reaches a log line, an audit
 * row, a metric, an event or an error.
 *
 * **Forwarding** (`engagement.marketing-opt-out-forward`): each unforwarded request is handed to
 * Customer & Identity's `RecordMarketingOptOut` through the `MarketingOptOut` port under an
 * operation id derived from the request, then marked forwarded once. A failed call is tried again
 * next run; a request still unforwarded after the engineering stale age is recorded once for a
 * person. The suppression already stops every promotional send in the meantime.
 */

export const UNSUBSCRIBE_COMMAND = 'UnsubscribeFromMarketing';
export const UNSUBSCRIBE_LINK_ACTOR = 'engagement.unsubscribe-link';
export const UNSUBSCRIBE_APPLIED_ACTION = 'engagement.unsubscribe.applied';
/** The closed reason of the suppressions a link creates. */
export const MARKETING_UNSUBSCRIBE_REASON = 'MARKETING_UNSUBSCRIBE';

export const MARKETING_OPT_OUT_FORWARD_JOB = 'engagement.marketing-opt-out-forward';
export const MARKETING_OPT_OUT_FORWARD_JOB_NAME = 'engagement-marketing-opt-out-forward';
export const MARKETING_OPT_OUT_FORWARDED_ACTION = 'engagement.marketing-opt-out.forwarded';
export const MARKETING_OPT_OUT_STALE_ACTION = 'engagement.marketing-opt-out.stale';

export type UnsubscribeResult = 'applied' | 'already';

function count(runtime: EngagementRuntime, result: UnsubscribeResult | 'refused'): void {
  try {
    runtime.counter.add(1, {
      operation: UNSUBSCRIBE_COMMAND,
      result,
      ...(result === 'refused' ? { error_code: ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID.code } : {}),
    });
    // the result code only: never the token, the notice or the person
    runtime.logger.info('engagement unsubscribe link', { operation: UNSUBSCRIBE_COMMAND, result });
  } catch {
    // telemetry never changes the outcome
  }
}

const refuse = (runtime: EngagementRuntime): never => {
  count(runtime, 'refused');
  throw new AppError(ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID);
};

/**
 * The check a composition runs BEFORE it opens the command's transaction (section 9): a token that
 * does not verify is refused here, so a forged request costs one HMAC and takes no connection. The
 * command verifies again inside its transaction and stays the authority.
 */
export function refuseUnverifiedUnsubscribeToken(runtime: EngagementRuntime, token: unknown): void {
  const links = runtime.unsubscribeLinks;
  if (
    links === undefined ||
    verifyUnsubscribeToken(links.keyring, token, runtime.clock()) === undefined
  ) {
    refuse(runtime);
  }
}

export async function unsubscribeFromMarketingCommand(
  runtime: EngagementRuntime,
  tx: Transaction,
  input: { readonly actor: unknown; readonly token: unknown },
): Promise<{ readonly outcome: UnsubscribeResult }> {
  const actor = systemActor(runtime, input.actor, UNSUBSCRIBE_COMMAND);
  const links = runtime.unsubscribeLinks;
  const now = runtime.clock();
  // section 9: the MAC and every claim before any statement
  const verified =
    links === undefined ? undefined : verifyUnsubscribeToken(links.keyring, input.token, now);
  if (verified === undefined) return refuse(runtime);
  const notification = await runtime.notifications.loadNotification(tx, verified.notificationId);
  if (notification?.messageClass !== 'PROMOTIONAL') return refuse(runtime);
  const userId = notification.recipientUserId;
  // one promotional decision per person at a time: a send in flight sees the suppression or waits
  await runtime.promotionalSends.lockRecipient(tx, userId);
  if (await runtime.erasures.isErasureUnderway(tx, userId)) return refuse(runtime);
  // B16: a link issued before a later opt-in changes nothing
  if (await runtime.marketingEnabledSince(tx, { userId, since: verified.issuedAt })) {
    return refuse(runtime);
  }
  const existing = new Set(
    (await runtime.suppressions.listSuppressions(tx, userId)).map((s) => s.id),
  );
  const created: string[] = [];
  for (const channel of DELIVERY_CHANNELS) {
    const id = derivedOperationId(UNSUBSCRIBE_COMMAND, 'suppression', userId, channel);
    if (existing.has(id)) continue;
    await runtime.suppressions.createSuppression(tx, {
      id,
      userId,
      channel,
      reasonCode: MARKETING_UNSUBSCRIBE_REASON,
      // B17: promotional notices only
      scope: 'MARKETING',
      effectiveAt: now,
    });
    created.push(id);
  }
  await handOver(
    runtime,
    tx,
    UNSUBSCRIBE_COMMAND,
    created.map((id) => creationRecord('Suppression', 'createSuppression', id)),
    actor,
  );
  // B19: the opt-out request in the same transaction as the suppressions
  const request = await runtime.marketingOptOuts.recordRequest(tx, {
    id: derivedOperationId(UNSUBSCRIBE_COMMAND, 'request', userId),
    userId,
    requestedAt: now,
  });
  const outcome: UnsubscribeResult = created.length > 0 || request.created ? 'applied' : 'already';
  if (outcome === 'applied') {
    await runtime.audit(tx, {
      actor,
      action: UNSUBSCRIBE_APPLIED_ACTION,
      resource: { type: 'notification', id: notification.id },
      after: { suppressions_created: created.length, opt_out_requested: request.created },
    });
  }
  count(runtime, outcome);
  return Object.freeze({ outcome });
}

/**
 * The link of one promotional notice, or `null` when none can be issued (no keyring, no configured
 * lifetime, no page or endpoint address): the email hand-off then refuses
 * `UNSUBSCRIBE_LINK_UNCONFIGURED` before the spend claim (D-10, B22). `pageUrl` is the homeowner
 * page (a `GET` changes nothing); `postUrl` is what `List-Unsubscribe` names (RFC 8058).
 */
export function unsubscribeLinkOf(
  runtime: EngagementRuntime,
  notificationId: string,
): { readonly pageUrl: string; readonly postUrl: string } | null {
  const links = runtime.unsubscribeLinks;
  if (links === undefined) return null;
  const { lifetimeSeconds, baseUrl, postUrl } = links;
  if (lifetimeSeconds === null || baseUrl === null || postUrl === null) return null;
  const token = issueUnsubscribeToken(links.keyring, {
    notificationId,
    issuedAt: runtime.clock(),
    lifetimeSeconds,
  });
  const withToken = (base: string): string => {
    const url = new URL(base);
    url.searchParams.set('token', token);
    return url.toString();
  };
  return Object.freeze({ pageUrl: withToken(baseUrl), postUrl: withToken(postUrl) });
}

// the forward job (D-11) --------------------------------------------------------------------------

export interface MarketingOptOutJobDeps {
  readonly runtime: EngagementRuntime;
  readonly database: { transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> };
  readonly settings: {
    readonly intervalMs: number;
    readonly runBoundMs: number;
    readonly pageSize: number;
  };
  /** How long a request may stay unforwarded before it is surfaced for a person: engineering. */
  readonly staleAfterMs: number;
}

export function createMarketingOptOutForwardJob(deps: MarketingOptOutJobDeps): ScheduledJob {
  const { runtime, database } = deps;
  const actor = {
    type: 'system' as const,
    id: actorIdOf(runtime, MARKETING_OPT_OUT_FORWARD_JOB),
  };
  return Object.freeze({
    name: MARKETING_OPT_OUT_FORWARD_JOB_NAME,
    intervalMs: deps.settings.intervalMs,
    runBoundMs: deps.settings.runBoundMs,
    async run(context: JobRunContext): Promise<JobRunResult> {
      const counts = { scanned: 0, forwarded: 0, failed: 0, stale: 0 };
      const done = (interrupted: boolean): JobRunResult =>
        Object.freeze({
          outcome: interrupted ? 'interrupted' : counts.failed > 0 ? 'partial' : 'succeeded',
          summary: { ...counts },
        });
      const pending = await database.transaction((tx) =>
        runtime.marketingOptOuts.listUnforwarded(tx, deps.settings.pageSize),
      );
      for (const request of pending) {
        if (context.signal.aborted || context.boundReached()) return done(true);
        counts.scanned += 1;
        try {
          const port = runtime.marketingOptOut;
          if (port === undefined) throw new Error('the MarketingOptOut port is not composed');
          // outside any Engagement transaction: the call holds no connection of ours
          await port.recordMarketingOptOut({
            actor,
            userId: request.userId,
            operationId: derivedOperationId(MARKETING_OPT_OUT_FORWARD_JOB, request.id),
            requestedAt: request.requestedAt,
          });
          const first = await database.transaction(async (tx) => {
            const marked = await runtime.marketingOptOuts.markForwarded(
              tx,
              request.id,
              runtime.clock(),
            );
            if (marked) {
              await runtime.audit(tx, {
                actor,
                action: MARKETING_OPT_OUT_FORWARDED_ACTION,
                resource: { type: 'marketing_opt_out_request', id: request.id },
                after: { forwarded: true },
              });
            }
            return marked;
          });
          if (first) counts.forwarded += 1;
        } catch (error) {
          counts.failed += 1;
          try {
            runtime.logger.warn('engagement job step failed', {
              job: MARKETING_OPT_OUT_FORWARD_JOB_NAME,
              marketing_opt_out_request_id: request.id,
              error_code: isAppError(error)
                ? error.code
                : error instanceof Error
                  ? error.name
                  : 'UNKNOWN',
            });
          } catch {
            // telemetry never fails the run
          }
          const staleBefore = runtime.clock().getTime() - deps.staleAfterMs;
          if (request.staleFlaggedAt === null && request.requestedAt.getTime() <= staleBefore) {
            try {
              const flagged = await database.transaction(async (tx) => {
                const marked = await runtime.marketingOptOuts.markStaleFlagged(
                  tx,
                  request.id,
                  runtime.clock(),
                );
                if (marked) {
                  await runtime.audit(tx, {
                    actor,
                    action: MARKETING_OPT_OUT_STALE_ACTION,
                    resource: { type: 'marketing_opt_out_request', id: request.id },
                    reason: 'NOT_FORWARDED',
                    after: { escalate: true },
                  });
                }
                return marked;
              });
              if (flagged) counts.stale += 1;
            } catch {
              // the next run flags it
            }
          }
        }
      }
      return done(false);
    },
  });
}

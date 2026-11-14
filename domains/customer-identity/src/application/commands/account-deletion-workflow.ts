import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { describeError } from '@fixora/platform-observability';
import { type UnresolvedValue, unresolved } from '@fixora/platform-policy';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import { type CommandRuntime, audit } from './command-support.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `AccountDeletionWorkflow` (FIX-ID-004 decision D10; specification section 16; ADR-0011 "Account
 * deletion"): a scheduled job on the FIX-DATA-007 scheduler of `fixora-worker` that publishes
 * `USER_DELETION_DUE` for each user whose deletion is due, as the registered system actor
 * `customer-identity.account-deletion-workflow`. Each domain that holds the user's data consumes the
 * event and deletes or anonymises its own rows (FD-14 statement 2).
 *
 * What triggers deletion is the user's own request (FIX-ID-006 Part A, plan D5 and D7:
 * `RequestAccountDeletion`; closing an account is not one, OD-ID-006-03). The delay before a request
 * is due is founder data counsel has not returned a value for (OD-0011-2), so it stays the governed
 * placeholder `unresolved('OD-0011-2')`: every run logs `deferred`, publishes nothing and deletes
 * nothing, in every environment. Tests pass a fixture rule (`fixtureDeletionRule`: an open
 * `REQUESTED` request of a `CLOSED`, not-erased user, both older than `delayMs`), which is not a
 * reading of OD-0011-2; the production composition passes none. A selected request moves to `DUE` in
 * the transaction that appends the event.
 *
 * With a rule, one run selects at most `ACCOUNT_DELETION_BATCH` due users and appends one event per
 * user in a transaction of its own with its audit row, stopping between users on the signal or the
 * run bound (`interrupted`). No table records that a user was published: a user still due on the
 * next run (its erase held, or its consumer failed) is published again, which is how a held user is
 * retried (FD-14 F-6 owns the cross-domain retry). A failure for one user is logged with its code
 * and the run goes on (`partial`). The summary holds counts only.
 */

export const ACCOUNT_DELETION_JOB_NAME = 'account-deletion-workflow';

/** The workflow's system actor (ADR-0012 R4; FIX-ID-004 D12). */
export const ACCOUNT_DELETION_ACTOR_KEY = 'customer-identity.account-deletion-workflow';

/** The decision that governs when deletion happens (ADR-0011 OD-0011-2). */
export const DELETION_TIMING_DECISION = 'OD-0011-2';

/** The governed placeholder of the delay and the selection rule: nothing is ever due. */
export const ACCOUNT_DELETION_DELAY: UnresolvedValue = unresolved(DELETION_TIMING_DECISION);

/** The most users one run publishes: an engineering bound (as FIX-RISK-004's), not a business value. */
export const ACCOUNT_DELETION_BATCH = 100;

/** Test-only: a fixture rule standing in for OD-0011-2 (closed at least `delayMs` ago). */
export interface FixtureDeletionRule {
  readonly delayMs: number;
}

export interface AccountDeletionSettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
}

export interface AccountDeletionWorkflowDeps {
  readonly runtime: CommandRuntime;
  readonly database: Pick<Database, 'transaction'>;
  readonly settings: AccountDeletionSettings;
  readonly fixtureDeletionRule?: FixtureDeletionRule;
}

export function createAccountDeletionWorkflowJob(deps: AccountDeletionWorkflowDeps): ScheduledJob {
  const owner = 'createAccountDeletionWorkflowJob';
  if (
    !isRecord(deps) ||
    !isRecord(deps.database) ||
    typeof deps.database.transaction !== 'function'
  ) {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const { runtime, database, settings, fixtureDeletionRule } = deps;
  if (
    fixtureDeletionRule !== undefined &&
    (!isRecord(fixtureDeletionRule) ||
      !Number.isSafeInteger(fixtureDeletionRule.delayMs) ||
      fixtureDeletionRule.delayMs < 0)
  ) {
    throw new TypeError(`${owner}: fixtureDeletionRule.delayMs must be a non-negative integer`);
  }
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  // fail closed at construction: the actor must be registered before any run
  const actor = {
    type: 'system' as const,
    id: systemActorId(ACCOUNT_DELETION_ACTOR_KEY, registry),
  };
  const logger = runtime.logger.child({ job: ACCOUNT_DELETION_JOB_NAME });

  async function run(context: JobRunContext): Promise<JobRunResult> {
    if (fixtureDeletionRule === undefined) {
      logger.info('account deletion deferred', {
        decision: ACCOUNT_DELETION_DELAY.decision,
        published: 0,
      });
      return { outcome: 'succeeded', summary: { deferred: ACCOUNT_DELETION_DELAY.decision } };
    }
    const asOf = runtime.clock();
    const closedBefore = new Date(asOf.getTime() - fixtureDeletionRule.delayMs);
    const due = await database.transaction((tx) =>
      runtime.store.listDueDeletionRequests(tx, closedBefore, ACCOUNT_DELETION_BATCH),
    );
    let published = 0;
    let failed = 0;
    for (const candidate of due) {
      if (context.signal.aborted || context.boundReached()) {
        logger.info('account deletion run interrupted', { published, failed });
        return { outcome: 'interrupted', summary: { published, failed, due: due.length } };
      }
      try {
        // counted only after the commit: a fault after the append rolls the event back
        const appended = await database.transaction(async (tx) => {
          // re-read under a share lock: a user erased meanwhile is no longer due
          const [locked] = await runtime.store.lockUsersForShare(tx, [candidate.userId]);
          if (locked === undefined || locked.erased || locked.status !== 'CLOSED') return false;
          // FIX-ID-006 D7: the request is what makes the user due; one cancelled meanwhile is not
          const marked = await runtime.store.markDeletionRequestDue(tx, {
            id: candidate.requestId,
            dueAt: asOf,
          });
          if (marked === undefined) return false;
          await audit(runtime, tx, {
            actor,
            action: 'identity.user.deletion_due',
            resource: { type: 'user', id: candidate.userId },
            before: { deletion_due: false, deletion_request_state: 'REQUESTED' },
            after: { deletion_due: true, deletion_request_state: 'DUE' },
          });
          await appendCommandEvents(runtime, tx, actor, {
            outcome: 'changed',
            aggregateId: candidate.userId,
            data: null,
            event: {
              eventType: 'USER_DELETION_DUE',
              aggregateType: 'user',
              aggregateId: candidate.userId,
              facts: { user_id: candidate.userId, effective_at: asOf.toISOString() },
            },
          });
          return true;
        });
        if (appended) published += 1;
      } catch (error) {
        failed += 1;
        logger.error('account deletion publication failed', {
          user_id: candidate.userId,
          ...describeError(error),
        });
      }
    }
    logger.info('account deletion run', { published, failed, due: due.length });
    return {
      outcome: failed > 0 ? 'partial' : 'succeeded',
      summary: { published, failed, due: due.length },
    };
  }

  return Object.freeze({
    name: ACCOUNT_DELETION_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}

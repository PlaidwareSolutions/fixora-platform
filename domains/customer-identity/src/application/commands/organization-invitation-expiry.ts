import type { Database } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { describeError } from '@fixora/platform-observability';
import type { JobRunContext, JobRunResult, ScheduledJob } from '@fixora/platform-scheduler';
import { isRecord } from '@fixora/shared-types';

import { type CommandRuntime, audit } from './command-support.js';

/**
 * `ExpireOrganizationInvitations` (FIX-ID-007 step 6; specification section 16): a scheduled job
 * of `fixora-worker` that moves each `SENT` organization invitation past its `expires_at` to
 * `EXPIRED`, as the registered system actor `customer-identity.organization-invitation-expiry`.
 * The job exists only once the invitation lifetime setting does (OD-W3-08): the worker composes it
 * from `createCustomerIdentityWorker` only when the setting is given, and with no setting no
 * invitation can have been created, so there is nothing to expire. Acceptance never relies on this
 * job: it compares `expires_at` itself, so an invitation the job has not reached yet is already
 * refused. One invitation per transaction; a failure is logged with its code and the run goes on.
 */

export const ORGANIZATION_INVITATION_EXPIRY_JOB_NAME = 'organization-invitation-expiry';
export const ORGANIZATION_INVITATION_EXPIRY_ACTOR_KEY =
  'customer-identity.organization-invitation-expiry';

/** The most invitations one run expires: an engineering bound, not a business value. */
export const ORGANIZATION_INVITATION_EXPIRY_BATCH = 100;

export interface OrganizationInvitationExpirySettings {
  readonly intervalMs: number;
  readonly runBoundMs: number;
}

export function createOrganizationInvitationExpiryJob(deps: {
  readonly runtime: CommandRuntime;
  readonly database: Pick<Database, 'transaction'>;
  readonly settings: OrganizationInvitationExpirySettings;
}): ScheduledJob {
  const owner = 'createOrganizationInvitationExpiryJob';
  if (
    !isRecord(deps) ||
    !isRecord(deps.database) ||
    typeof deps.database.transaction !== 'function'
  ) {
    throw new TypeError(`${owner}: deps.database must be a Database`);
  }
  const { runtime, database, settings } = deps;
  if (runtime.organizationInvitationLifetimeMs === undefined) {
    // the job does not exist before the setting does (AC-06)
    throw new TypeError(`${owner}: the organization invitation lifetime is not set (OD-W3-08)`);
  }
  const registry = runtime.systemActors?.registry ?? SYSTEM_ACTORS;
  const actor = {
    type: 'system' as const,
    id: systemActorId(ORGANIZATION_INVITATION_EXPIRY_ACTOR_KEY, registry),
  };
  const logger = runtime.logger.child({ job: ORGANIZATION_INVITATION_EXPIRY_JOB_NAME });

  async function run(context: JobRunContext): Promise<JobRunResult> {
    const asOf = runtime.clock();
    const due = await database.transaction((tx) =>
      runtime.store.listExpirableOrganizationInvitations(
        tx,
        asOf,
        ORGANIZATION_INVITATION_EXPIRY_BATCH,
      ),
    );
    let expired = 0;
    let failed = 0;
    for (const id of due) {
      if (context.signal.aborted || context.boundReached()) {
        logger.info('organization invitation expiry interrupted', { expired, failed });
        return { outcome: 'interrupted', summary: { expired, failed, due: due.length } };
      }
      try {
        const done = await database.transaction(async (tx) => {
          const invitation = await runtime.store.runExpireOrganizationInvitation(tx, {
            invitationId: id,
            now: asOf,
          });
          if (invitation === undefined) return false;
          await audit(runtime, tx, {
            actor,
            action: 'identity.organization_invitation.expire',
            resource: { type: 'organization_invitation', id },
            before: { invitation_id: id, status: 'SENT' },
            after: {
              invitation_id: id,
              status: 'EXPIRED',
              organization_id: invitation.organizationId,
            },
          });
          return true;
        });
        if (done) expired += 1;
      } catch (error) {
        failed += 1;
        logger.error('organization invitation expiry failed', {
          invitation_id: id,
          ...describeError(error),
        });
      }
    }
    logger.info('organization invitation expiry run', { expired, failed, due: due.length });
    return {
      outcome: failed > 0 ? 'partial' : 'succeeded',
      summary: { expired, failed, due: due.length },
    };
  }

  return Object.freeze({
    name: ORGANIZATION_INVITATION_EXPIRY_JOB_NAME,
    intervalMs: settings.intervalMs,
    runBoundMs: settings.runBoundMs,
    run,
  });
}

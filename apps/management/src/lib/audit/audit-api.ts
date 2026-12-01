import type { AuditEventListResponse, RevealedAuditEventResponse } from '@fixora/api-client';

import {
  type CommandDeps,
  type CommandResult,
  isExpiredForCommand,
  readWith,
} from '../commands/command-api';
import { type AuditRefusal, auditRefusalOf } from './refusals';
import type { AuditFilter } from './rules';

/**
 * Every call the audit history makes (FIX-MGMT-013 D-1, D-4): the Platform staff routes under
 * `/api/v1/manage/audit`, through the shared command layer. Both are reads with no key: the list is
 * a GET, and the reveal a POST read that is not idempotent (a stored answer would keep the text it
 * showed). The reveal is a staff power action, so a refusal for a fresh sign-in goes to the step-up,
 * never to a renewal and a resend.
 */

export type AuditResult<T> = CommandResult<T, AuditRefusal>;

export const AUDIT_SCOPE = 'audit';

export const readAuditEvents = (
  deps: CommandDeps,
  filter: AuditFilter,
  after: string | undefined,
): Promise<AuditResult<AuditEventListResponse>> =>
  readWith(deps, auditRefusalOf, (correlationId) =>
    deps.api.call('listAuditEvents', {
      query: {
        ...(filter.area === '' ? {} : { resource_type: filter.area }),
        ...(filter.actorId === '' ? {} : { actor_id: filter.actorId }),
        ...(filter.from === '' ? {} : { occurred_from: filter.from }),
        ...(filter.before === '' ? {} : { occurred_before: filter.before }),
        ...(after === undefined ? {} : { after }),
      },
      correlationId,
    }),
  );

/** The reveal: a power action with a reason, kept in the reveal's own audit row only. */
export const revealAuditEvent = (
  deps: CommandDeps,
  auditId: string,
  reason: string,
): Promise<AuditResult<RevealedAuditEventResponse>> =>
  readWith(
    deps,
    auditRefusalOf,
    (correlationId) =>
      deps.api.call('revealAuditEvent', { params: { auditId }, body: { reason }, correlationId }),
    isExpiredForCommand,
  );

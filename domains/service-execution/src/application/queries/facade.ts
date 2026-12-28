import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { authorisedScopeVersion, pendingScopeChange } from '../../domain/state-machines/scope.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import type { ScopePrice } from '../../domain/value-objects/price.js';
import type { WorkOrderState, WorkStart } from '../../domain/value-objects/vocabulary.js';
import { scopeChangeRepository } from '../../infrastructure/repositories/scope-change-repository.js';
import { workOrderRepository } from '../../infrastructure/repositories/work-order-repository.js';

/**
 * The cross-domain facade of Service Execution (`contracts/public.ts`; ADR-0011 S2, T2, P1), added by
 * FIX-SVC-006 (review m2) for the one read Commerce needs: the approved scope version of a work order
 * and its technician-confirmed price (Initial Deployment Specification section 7,
 * `ServiceExecution.getApprovedScopeVersion()`; specification section 8 by the amendment of
 * 2026-11-25, `GetApprovedScopeVersion`). Each call reads on its own transaction of the handle it is
 * given (the composition passes the decision pool, P1); nothing here accepts or returns a caller's
 * transaction (T2), and this facade calls no other domain (P2). A failed read rejects with the
 * database's own error: it is never read as "no price" (S6). Authorization is the caller's: the
 * facade answers facts by id to a composition root, never to a client.
 */

/** What Commerce reads to authorize and capture exactly the approved price. */
export interface ApprovedScopeVersion {
  readonly workOrderId: string;
  readonly serviceRequestId: string;
  /** The assignment the work order was made for; fixed (G-COM-002-21: whose company is paid). */
  readonly assignmentId: string;
  readonly workOrderState: WorkOrderState;
  /**
   * Whether work had started, also when the work order is `CANCELLED` now (G-FUL-002-1 step 2). A
   * decision about money treats everything except `NOT_STARTED` as started.
   */
  readonly workStart: WorkStart;
  /**
   * The current authorised version: the confirmed version, or the latest approved proposal
   * (FIX-SVC-003 D-8); `null` before the scope is confirmed.
   */
  readonly current: {
    readonly scopeVersionId: string;
    readonly versionNumber: number;
    /** `null` for a version recorded without a price (OD-SVC-006-02): nothing to authorize. */
    readonly price: ScopePrice | null;
  } | null;
  /** A proposal waits for the homeowner: its price is not approved. */
  readonly changePending: boolean;
}

export interface ServiceExecutionFacade {
  /** `undefined` for an unknown work order (or an id that is not a uuid). */
  readonly getApprovedScopeVersion: (
    workOrderId: string,
  ) => Promise<ApprovedScopeVersion | undefined>;
}

export function createServiceExecutionFacade(options: {
  readonly database: Database;
}): ServiceExecutionFacade {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createServiceExecutionFacade: database is required');
  }
  const { database } = options;
  return Object.freeze({
    getApprovedScopeVersion: async (workOrderId: string) => {
      if (!isUuid(workOrderId)) return undefined;
      return database.transaction(async (tx) => {
        const found = await workOrderRepository.loadWorkOrder(tx, workOrderId);
        if (found === undefined) return undefined;
        const versions = await workOrderRepository.listScopeVersions(tx, found.id);
        const confirmations = await workOrderRepository.listScopeConfirmations(tx, found.id);
        const changes = await scopeChangeRepository.listScopeChanges(tx, found.id);
        const scope = { versions, confirmations, changes };
        const current = authorisedScopeVersion(scope);
        return Object.freeze({
          workOrderId: found.id,
          serviceRequestId: found.serviceRequestId,
          assignmentId: found.assignmentId,
          workOrderState: found.state,
          workStart: found.workStart,
          current:
            current === undefined
              ? null
              : Object.freeze({
                  scopeVersionId: current.id,
                  versionNumber: current.versionNumber,
                  price: current.price,
                }),
          changePending: pendingScopeChange(scope) !== undefined,
        });
      });
    },
  });
}

import type { Transaction } from '@fixora/platform-database';

import type { RetentionHoldKind } from '../../domain/aggregates/retention-hold.js';
import type { RetentionHoldRepository } from '../../domain/aggregates/retention-hold-repository.js';
import { subjectReference } from '../../domain/value-objects/identifiers.js';
import { retentionHoldRepository } from '../../infrastructure/repositories/retention-hold-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputRecord,
} from '../commands/command-support.js';
import { RETENTION_HOLD_READ } from '../commands/permissions.js';

/**
 * `GetRetentionHolds` (FIX-RISK-002 decision D6; ADR-0011 S6; requirement rule 8): is this subject
 * held. Returns `held` and the subject's `ACTIVE` holds, oldest first, as `{ id, kind, placedAt,
 * version }`, without reasons or actors (least privilege; whether an administrator view adds them
 * and audits the read is FIX-RISK-005's). It never answers "not held" when it cannot read: any
 * failure throws, a database code unchanged (retryable), and the facade's callers treat a throw as
 * "held". Permission `retention-hold.read` (no resource type, D3) behind a route; none through the
 * facade. The read takes no lock (a plain `SELECT` over the active-subject index): the answer is a
 * snapshot of the transaction it runs in, with no check-then-act guarantee once that transaction
 * ends, as it does inside the facade (OD-RISK-002-04, hand-off H-15). Subject ids are matched in
 * their canonical spelling (`subjectReference`: a uuid lower-cased, no surrounding whitespace).
 */

export interface GetRetentionHoldsInput {
  readonly subject: { readonly type: string; readonly id: string };
}

export interface RetentionHoldSummaryDto {
  readonly id: string;
  readonly kind: RetentionHoldKind;
  readonly placedAt: string;
  readonly version: number;
}

export interface RetentionHoldsResult {
  readonly held: boolean;
  readonly holds: readonly RetentionHoldSummaryDto[];
}

export interface GetRetentionHoldsDeps extends CommandDeps {
  /** Test-only: a wrapper over the hold repository. */
  readonly holds?: Pick<RetentionHoldRepository, 'listActiveBySubject'>;
}

const NAME = 'GetRetentionHolds';

export function createGetRetentionHolds(
  deps: GetRetentionHoldsDeps,
): TrustRiskOperation<GetRetentionHoldsInput, RetentionHoldsResult> {
  const runtime = commandRuntime(deps, NAME);
  const holds = deps.holds ?? retentionHoldRepository;

  return Object.freeze({
    name: NAME,
    permission: RETENTION_HOLD_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetRetentionHoldsInput): Promise<RetentionHoldsResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const subject = subjectReference(inputRecord(input, NAME).subject, `${NAME}: subject`);
        const active = await holds.listActiveBySubject(tx, subject);
        return Object.freeze({
          held: active.length > 0,
          holds: Object.freeze(
            active.map((hold) =>
              Object.freeze({
                id: hold.id,
                kind: hold.kind,
                placedAt: hold.placedAt.toISOString(),
                version: hold.version,
              }),
            ),
          ),
        });
      });
    },
  });
}

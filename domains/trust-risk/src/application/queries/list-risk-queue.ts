import type { Transaction } from '@fixora/platform-database';

import type { RiskFindingRepository } from '../../domain/aggregates/risk-finding-repository.js';
import { riskFindingRepository } from '../../infrastructure/repositories/risk-finding-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
} from '../commands/command-support.js';
import { RISK_FINDING_READ } from '../commands/permissions.js';
import { type RiskFindingDto, riskFindingDto } from '../commands/record-risk-finding.js';

/**
 * `ListRiskQueue` (FIX-RISK-006 decision D-10; Trust & Risk specification section 8; requirement
 * "ListRiskQueue filtered to findings"): the findings still waiting for a person (`OPEN` and
 * `ACKNOWLEDGED`), oldest first, at most `RISK_QUEUE_LIMIT`; `truncated` says that more exist. The
 * DTO carries the subject reference, the closed kind, severity and status, the source event id and
 * the time: never case content, a reason or a payload. Permission `risk.finding.read` (no resource
 * type), enforced by the route before this runs; platform reviewers only. The read takes no lock.
 */

/** The longest queue one read returns: an implementation bound, not a business rule. */
export const RISK_QUEUE_LIMIT = 100;

export interface RiskQueueResult {
  readonly findings: readonly RiskFindingDto[];
  readonly truncated: boolean;
}

export interface ListRiskQueueDeps extends CommandDeps {
  /** Test-only: a wrapper over the finding repository. */
  readonly findings?: Pick<RiskFindingRepository, 'listQueue'>;
}

const NAME = 'ListRiskQueue';

export function createListRiskQueue(
  deps: ListRiskQueueDeps,
): TrustRiskOperation<Record<string, never>, RiskQueueResult> {
  const runtime = commandRuntime(deps, NAME);
  const findings = deps.findings ?? riskFindingRepository;

  return Object.freeze({
    name: NAME,
    permission: RISK_FINDING_READ,
    resource: () => undefined,
    handle(tx: Transaction): Promise<RiskQueueResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        // one more than the limit tells whether the queue was cut
        const rows = await findings.listQueue(tx, RISK_QUEUE_LIMIT + 1);
        const truncated = rows.length > RISK_QUEUE_LIMIT;
        return Object.freeze({
          findings: Object.freeze(rows.slice(0, RISK_QUEUE_LIMIT).map(riskFindingDto)),
          truncated,
        });
      });
    },
  });
}

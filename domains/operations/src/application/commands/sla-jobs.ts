import type { Transaction } from '@fixora/platform-database';

import type { OpsQueueRepository, SlaRepository } from '../../domain/aggregates/model.js';

/**
 * `SLAMonitor` and `StaleCaseReminder` (Operations specification section 16; FIX-OPS-004 plan D-11;
 * OD-W8-05 option B, founder round 23: age only, no at-risk warning, no automatic reminder). Each run
 * reads the SLA targets of every queue and, while none exists (`operations.slas` refuses every row
 * until the FD-15 values are named), computes nothing, writes nothing and publishes no
 * `SLA_AT_RISK`. No threshold, count or age is a constant here: a target that exists without the
 * rule that reads it is refused (fail closed), so the requirement that names the FD-15 values adds
 * that rule. Neither run is scheduled in `fixora-worker` yet (Part A2 or the FD-15 row).
 */

export interface SlaJobDeps {
  readonly queues: OpsQueueRepository;
  readonly slas: SlaRepository;
}

export interface SlaRunResult {
  readonly queues: number;
  readonly targets: number;
  /** Cases flagged (SLAMonitor) or reminded (StaleCaseReminder): always 0 while no target exists. */
  readonly flagged: number;
}

async function countTargets(
  deps: SlaJobDeps,
  tx: Transaction,
): Promise<{ queues: number; targets: number }> {
  const queues = await deps.queues.listQueues(tx);
  let targets = 0;
  for (const queue of queues) targets += (await deps.slas.listSlasForQueue(tx, queue.id)).length;
  return { queues: queues.length, targets };
}

async function inertRun(job: string, deps: SlaJobDeps, tx: Transaction): Promise<SlaRunResult> {
  const { queues, targets } = await countTargets(deps, tx);
  if (targets > 0) {
    throw new Error(
      `${job}: an SLA target exists but no rule reads it (OD-W8-05; the FD-15 row adds the rule)`,
    );
  }
  return Object.freeze({ queues, targets, flagged: 0 });
}

/** SLAMonitor: with no target, nothing is at risk and no `SLA_AT_RISK` is published. */
export function runSlaMonitor(deps: SlaJobDeps, tx: Transaction): Promise<SlaRunResult> {
  return inertRun('SLAMonitor', deps, tx);
}

/** StaleCaseReminder: with no target, no case is stale and no reminder is written. */
export function runStaleCaseReminder(deps: SlaJobDeps, tx: Transaction): Promise<SlaRunResult> {
  return inertRun('StaleCaseReminder', deps, tx);
}

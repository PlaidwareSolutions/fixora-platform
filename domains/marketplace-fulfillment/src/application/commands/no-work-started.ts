import { AppError } from '@fixora/platform-errors';

import { FULFILLMENT_PORT_UNAVAILABLE } from '../../domain/errors/fulfillment-application-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import type { AssignmentWork } from '../../domain/value-objects/visit-work.js';
import { readFact } from './read-fact.js';
import type { FulfillmentRuntime } from './runtime.js';

const isWorkList = (value: unknown): value is readonly AssignmentWork[] => Array.isArray(value);

/**
 * Refuses once work has started or was done, for any assignment the request ever had, and when that
 * cannot be known (G-FUL-002-1). One rule for the two ways a whole request is cancelled before its work:
 * the homeowner's cancellation and the staff close. `nextStep` names who can go on, where the caller cannot.
 */
export async function requireNoWork(
  runtime: Pick<FulfillmentRuntime, 'logger'>,
  readWork: () => Promise<readonly AssignmentWork[]>,
  nextStep?: 'CONTACT_FIXORA',
): Promise<void> {
  const work = await readFact(runtime.logger, 'state of the work', readWork, isWorkList);
  if (work === undefined) throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  if (work.some((one) => one.work === 'COMPLETED')) throw precondition('WORK_COMPLETED', nextStep);
  if (work.some((one) => one.work === 'STARTED' || one.work === 'STOP_CONFIRMED')) {
    throw precondition('WORK_STARTED', nextStep);
  }
  if (work.some((one) => one.work !== 'NOT_STARTED')) {
    throw new AppError(FULFILLMENT_PORT_UNAVAILABLE);
  }
}

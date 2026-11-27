import type { Transaction } from '@fixora/platform-database';

import type { IncidentRepository } from '../../domain/aggregates/incident-repository.js';
import { incidentRepository } from '../../infrastructure/repositories/incident-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import type { IncidentDto } from '../commands/open-incident.js';
import { INCIDENT_READ } from '../commands/permissions.js';
import { incidentDtos } from './get-incident.js';

/**
 * `ListIncidents` (FIX-RISK-007 decision D-9; Trust & Risk specification section 8 by the amendment
 * of 2026-11-27): the incidents of one work order, newest first, at most `INCIDENTS_LIMIT`, with a
 * `truncated` flag. The work order is a plain reference: an id no incident names answers an empty
 * list (this domain does not know which work orders exist). Permission `risk.incident.read`,
 * enforced by the caller; the application entry wraps the read in its own audited transaction.
 */

/** The most incidents one read returns: an implementation bound, not a business rule. */
export const INCIDENTS_LIMIT = 50;

export interface ListIncidentsInput {
  readonly workOrderId: string;
}

export interface IncidentListResult {
  readonly incidents: readonly IncidentDto[];
  readonly truncated: boolean;
}

export interface ListIncidentsDeps extends CommandDeps {
  /** Test-only: a wrapper over the incident repository. */
  readonly incidents?: Pick<IncidentRepository, 'listByWorkOrder'>;
}

const NAME = 'ListIncidents';

export function createListIncidents(
  deps: ListIncidentsDeps,
): TrustRiskOperation<ListIncidentsInput, IncidentListResult> {
  const runtime = commandRuntime(deps, NAME);
  const incidents = deps.incidents ?? incidentRepository;

  return Object.freeze({
    name: NAME,
    permission: INCIDENT_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: ListIncidentsInput): Promise<IncidentListResult> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const workOrderId = inputId(inputRecord(input, NAME).workOrderId, 'workOrderId', NAME);
        // one more than the bound, to say whether the answer was cut
        const found = await incidents.listByWorkOrder(tx, workOrderId, INCIDENTS_LIMIT + 1);
        const page = found.slice(0, INCIDENTS_LIMIT);
        return Object.freeze({
          incidents: await incidentDtos(tx, page),
          truncated: found.length > INCIDENTS_LIMIT,
        });
      });
    },
  });
}

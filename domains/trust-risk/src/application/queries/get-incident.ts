import { AppError } from '@fixora/platform-errors';
import type { Transaction } from '@fixora/platform-database';

import type { IncidentAggregate } from '../../domain/aggregates/incident.js';
import type { IncidentRepository } from '../../domain/aggregates/incident-repository.js';
import { INCIDENT_NOT_FOUND } from '../../domain/errors/risk-errors.js';
import { incidentRepository } from '../../infrastructure/repositories/incident-repository.js';
import { policyVersionReadRepository } from '../../infrastructure/repositories/policy-version-read-repository.js';
import {
  type CommandDeps,
  type CommandLogContext,
  type TrustRiskOperation,
  commandRuntime,
  inputId,
  inputRecord,
} from '../commands/command-support.js';
import { type IncidentDto, incidentDto } from '../commands/open-incident.js';
import { INCIDENT_READ } from '../commands/permissions.js';

/**
 * `GetIncident` (FIX-RISK-007 decision D-9; Trust & Risk specification section 8 by the amendment of
 * 2026-11-27): one incident by id, with the `v<n>` label of the reason list version that listed its
 * code. Never the operation id or the opener. An unknown id is `INCIDENT_NOT_FOUND`. Permission
 * `risk.incident.read` (no resource type, platform staff only), enforced by the caller; the
 * application entry wraps the read in its own audited transaction.
 */

export interface GetIncidentInput {
  readonly incidentId: string;
}

export interface GetIncidentDeps extends CommandDeps {
  /** Test-only: a wrapper over the incident repository. */
  readonly incidents?: Pick<IncidentRepository, 'load'>;
}

/** The `v<n>` labels of the versions the incidents name, read once each from this domain's rows. */
export async function incidentDtos(
  tx: Transaction,
  incidents: readonly IncidentAggregate[],
): Promise<readonly IncidentDto[]> {
  const labels = new Map<string, string>();
  for (const id of new Set(incidents.map((incident) => incident.reasonPolicyVersionId))) {
    const version = await policyVersionReadRepository.load(tx, id);
    // the foreign key guarantees the row; a missing one is a broken invariant, never a blank label
    if (version === undefined) throw new Error('an incident names a policy version that is gone');
    labels.set(id, version.label);
  }
  return Object.freeze(
    incidents.map((incident) =>
      incidentDto(incident, labels.get(incident.reasonPolicyVersionId) ?? ''),
    ),
  );
}

const NAME = 'GetIncident';

export function createGetIncident(
  deps: GetIncidentDeps,
): TrustRiskOperation<GetIncidentInput, IncidentDto> {
  const runtime = commandRuntime(deps, NAME);
  const incidents = deps.incidents ?? incidentRepository;

  return Object.freeze({
    name: NAME,
    permission: INCIDENT_READ,
    resource: () => undefined,
    handle(tx: Transaction, input: GetIncidentInput): Promise<IncidentDto> {
      const context: CommandLogContext = {};
      return runtime.observe(NAME, context, async () => {
        const id = inputId(inputRecord(input, NAME).incidentId, 'incidentId', NAME);
        const incident = await incidents.load(tx, id);
        if (incident === undefined) throw new AppError(INCIDENT_NOT_FOUND);
        context.incident_id = incident.id;
        const [dto] = await incidentDtos(tx, [incident]);
        if (dto === undefined) throw new Error(`${NAME}: no DTO for the loaded incident`);
        return dto;
      });
    },
  });
}

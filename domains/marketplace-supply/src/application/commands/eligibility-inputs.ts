import type { Transaction } from '@fixora/platform-database';

import type { TechnicianAggregate } from '../../domain/aggregates/model.js';
import type { EligibilityInput } from '../../domain/state-machines/eligibility.js';
import type { SupplyRuntime } from './runtime.js';

/**
 * The eligibility inputs that come from outside Supply (FIX-SUP-002 decision D7), read for both
 * `GetTechnicianEligibility` and `ActivateTechnician` so the same function answers both. Every port
 * failure, and every answer outside its vocabulary, becomes the "unknown" the pure check already
 * treats as a problem (specification section 17); a port is never read as a pass.
 */
export type OutsideInputs = Pick<EligibilityInput, 'requirements' | 'blockState' | 'serviceArea'>;

const BLOCK_STATES: readonly string[] = ['CLEAR', 'BLOCKED', 'UNKNOWN'];
const AREAS: readonly string[] = ['COVERED', 'NOT_COVERED', 'UNKNOWN'];

export async function readOutsideInputs(
  runtime: Pick<SupplyRuntime, 'requirements' | 'blocks' | 'zones' | 'serviceArea'>,
  tx: Transaction,
  aggregate: TechnicianAggregate,
): Promise<OutsideInputs> {
  const subject = {
    technicianId: aggregate.technician.id,
    contractorId: aggregate.technician.contractorId,
  };
  let requirements: OutsideInputs['requirements'];
  try {
    requirements = await runtime.requirements.requirementsFor(subject);
  } catch {
    requirements = null;
  }
  let blockState: OutsideInputs['blockState'] = 'UNKNOWN';
  try {
    const answer: unknown = await runtime.blocks.blockStateOf(subject);
    if (typeof answer === 'string' && BLOCK_STATES.includes(answer)) {
      blockState = answer as OutsideInputs['blockState'];
    }
  } catch {
    blockState = 'UNKNOWN';
  }
  // the zones are Supply's own rows: a failed read is a database failure and propagates
  const technicianZones = await runtime.zones.listZones(tx, {
    contractorId: subject.contractorId,
    technicianId: subject.technicianId,
  });
  const contractorZones = await runtime.zones.listZones(tx, {
    contractorId: subject.contractorId,
    technicianId: null,
  });
  const regionIds = [
    ...new Set(
      [...technicianZones, ...contractorZones]
        .map((zone) => zone.serviceRegionId)
        .filter((id): id is string => id !== null),
    ),
  ];
  let serviceArea: OutsideInputs['serviceArea'] = 'UNKNOWN';
  if (regionIds.length > 0) {
    try {
      const answer: unknown = await runtime.serviceArea.coverageOf(regionIds);
      if (typeof answer === 'string' && AREAS.includes(answer)) {
        serviceArea = answer as OutsideInputs['serviceArea'];
      }
    } catch {
      serviceArea = 'UNKNOWN';
    }
  }
  return Object.freeze({ requirements, blockState, serviceArea });
}

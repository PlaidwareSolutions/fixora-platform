import type { Transaction } from '@fixora/platform-database';

import type { TechnicianAggregate } from '../../domain/aggregates/model.js';
import type { EligibilityInput } from '../../domain/state-machines/eligibility.js';
import type { SupplyRuntime } from './runtime.js';

/**
 * The eligibility inputs that come from outside Supply (FIX-SUP-002 decision D7), read for both
 * `GetTechnicianEligibility` and `ActivateTechnician` so the same function answers both. Every port
 * failure, and every answer outside its vocabulary, becomes the "unknown" the pure check already
 * treats as a problem (specification section 17); a port is never read as a pass.
 *
 * `mustRead` is for the recalculation, which writes the decision down (G-COM-005-62): there a port that
 * could not be read ends the evaluation instead, because "could not read" is no decision to keep. An
 * answer a port gave, such as "no requirement set" or an unknown service area, stays an answer.
 */
export type OutsideInputs = Pick<EligibilityInput, 'requirements' | 'blockState' | 'serviceArea'>;

const BLOCK_STATES: readonly string[] = ['CLEAR', 'BLOCKED', 'UNKNOWN'];
const AREAS: readonly string[] = ['COVERED', 'NOT_COVERED', 'UNKNOWN'];

export async function readOutsideInputs(
  runtime: Pick<SupplyRuntime, 'requirements' | 'blocks' | 'zones' | 'serviceArea'>,
  tx: Transaction,
  aggregate: TechnicianAggregate,
  { mustRead = false }: { readonly mustRead?: boolean } = {},
): Promise<OutsideInputs> {
  const subject = {
    technicianId: aggregate.technician.id,
    contractorId: aggregate.technician.contractorId,
  };
  let requirements: OutsideInputs['requirements'];
  try {
    requirements = await runtime.requirements.requirementsFor(subject);
  } catch (error) {
    if (mustRead) throw error;
    requirements = null;
  }
  let blockState: OutsideInputs['blockState'] = 'UNKNOWN';
  try {
    const answer: unknown = await runtime.blocks.blockStateOf(subject);
    if (typeof answer === 'string' && BLOCK_STATES.includes(answer)) {
      blockState = answer as OutsideInputs['blockState'];
    }
  } catch (error) {
    if (mustRead) throw error;
    blockState = 'UNKNOWN';
  }
  // the block feed says UNKNOWN only when it could not read its blocks
  if (mustRead && blockState === 'UNKNOWN') throw new Error('the block state could not be read');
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
    } catch (error) {
      if (mustRead) throw error;
      serviceArea = 'UNKNOWN';
    }
  }
  return Object.freeze({ requirements, blockState, serviceArea });
}

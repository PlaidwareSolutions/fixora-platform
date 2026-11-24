import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import {
  type ContractorDto,
  type CredentialDto,
  toContractorDto,
  toCredentialDto,
} from '../../domain/aggregates/dto.js';
import {
  SUPPLY_CONTRACTOR_NOT_FOUND,
  SUPPLY_CREDENTIAL_NOT_FOUND,
  SUPPLY_TECHNICIAN_NOT_FOUND,
} from '../../domain/errors/supply-errors.js';
import { evaluateEligibility } from '../../domain/state-machines/eligibility.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { activeAgreementVersion } from '../commands/contractor-commands.js';
import { readOutsideInputs } from '../commands/eligibility-inputs.js';
import type { SupplyRuntime } from '../commands/runtime.js';
import {
  type AvailabilityResponse,
  type ClaimableTechniciansResponse,
  type ContractorAgreementResponse,
  type ContractorCredentialsResponse,
  type CredentialsResponse,
  type EligibilityResponse,
  type ServiceZonesResponse,
  type SkillsResponse,
  type TechniciansResponse,
  type TradesResponse,
  type TechnicianView,
  toAgreementResponse,
  toAvailabilityResponse,
  toClaimableTechniciansResponse,
  toContractorCredentialsResponse,
  toCredentialsResponse,
  toEligibilityResponse,
  toServiceZonesResponse,
  toSkillsResponse,
  toTechnicianViewOf,
  toTechniciansResponse,
  toTradesResponse,
} from './dto.js';

/** The most open slots `listClaimableTechnicians` answers: the client claims the oldest. */
export const CLAIMABLE_TECHNICIANS_LIMIT = 20;

/**
 * The queries of specification section 8 (FIX-SUP-002 decisions D1, D3). Each reads on a
 * transaction of its own and returns a purpose-built DTO. Authorisation happened at the route
 * (ADR-0011 S5); the resolvers at the end are what a route calls to learn the organization a
 * resource belongs to (FIX-ID-007 hand-off H-3): they answer `undefined` for an unknown or malformed
 * id, which the route turns into the same denial as a foreign organization.
 */
export interface SupplyQueries {
  getContractor(contractorId: string): Promise<ContractorDto>;
  getTechnician(technicianId: string): Promise<TechnicianView>;
  /**
   * The technicians of one contractor, oldest first, one page (FIX-CON-003). Org-scoped by the
   * contractor id alone; `after` is the last id of the previous page. Same view as `getTechnician`.
   */
  listTechnicians(
    contractorId: string,
    page: { readonly limit: number; readonly after?: string },
  ): Promise<TechniciansResponse>;
  /** The technician of a contractor who is this user (`GET .../technicians/me`). */
  getMyTechnician(contractorId: string, userId: string): Promise<TechnicianView>;
  /**
   * The open slots of a contractor this user could claim with `createTechnicianProfile` (decision
   * D8): `INVITED` with no person, oldest first, at most `CLAIMABLE_TECHNICIANS_LIMIT`. Empty when
   * the user already holds a technician record of the contractor (the unique key allows one).
   */
  listClaimableTechnicians(
    contractorId: string,
    userId: string,
  ): Promise<ClaimableTechniciansResponse>;
  getTechnicianSkills(technicianId: string): Promise<SkillsResponse>;
  getAvailability(technicianId: string): Promise<AvailabilityResponse>;
  getServiceZones(scope: {
    readonly contractorId?: string;
    readonly technicianId?: string;
  }): Promise<ServiceZonesResponse>;
  /** The trades held as data, in code order; none until the founder's list is loaded (FIX-CON-007). */
  listTrades(): Promise<TradesResponse>;
  getCredentialStatus(credentialId: string): Promise<CredentialDto>;
  listTechnicianCredentials(technicianId: string): Promise<CredentialsResponse>;
  /**
   * The credentials the company itself holds, oldest first (FIX-CON-005). Technician-held rows are
   * not here (`listTechnicianCredentials`). Org-scoped by the contractor id alone; an unknown
   * company is `SUPPLY_CONTRACTOR_NOT_FOUND`.
   */
  listContractorCredentials(contractorId: string): Promise<ContractorCredentialsResponse>;
  getTechnicianEligibility(technicianId: string): Promise<EligibilityResponse>;
  contractorOfTechnician(technicianId: string): Promise<string | undefined>;
  contractorOfCredential(credentialId: string): Promise<string | undefined>;
  contractorExists(contractorId: string): Promise<string | undefined>;
  /** The agreement status of a company: never the wording (FIX-CON-002). */
  getContractorAgreement(contractorId: string): Promise<ContractorAgreementResponse>;
}

export function createSupplyQueries(
  runtime: SupplyRuntime,
  database: Pick<Database, 'transaction'>,
): SupplyQueries {
  const read = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => database.transaction(work);

  async function technicianOrThrow(tx: Transaction, id: string) {
    const aggregate = isUuid(id) ? await runtime.technicians.loadTechnician(tx, id) : undefined;
    if (aggregate === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
    return aggregate;
  }

  return Object.freeze<SupplyQueries>({
    getContractor: (contractorId) =>
      read(async (tx) => {
        const found = isUuid(contractorId)
          ? await runtime.contractors.loadContractor(tx, contractorId)
          : undefined;
        if (found === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
        return toContractorDto(found);
      }),

    getTechnician: (technicianId) =>
      read(async (tx) => toTechnicianViewOf(await technicianOrThrow(tx, technicianId))),

    listTechnicians: (contractorId, page) =>
      read(async (tx) => {
        const found = isUuid(contractorId)
          ? await runtime.contractors.loadContractor(tx, contractorId)
          : undefined;
        if (found === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
        // one extra row tells whether another page exists
        const rows = await runtime.technicians.listTechniciansForContractor(
          tx,
          found.id,
          page.limit + 1,
          page.after,
        );
        const shown = rows.slice(0, page.limit);
        const views = [];
        for (const row of shown)
          views.push(toTechnicianViewOf(await technicianOrThrow(tx, row.id)));
        const last = shown[shown.length - 1];
        return toTechniciansResponse(
          found.id,
          views,
          rows.length > page.limit && last !== undefined ? last.id : null,
        );
      }),

    getMyTechnician: (contractorId, userId) =>
      read(async (tx) => {
        const id = await runtime.app.findTechnicianIdByUser(tx, contractorId, userId);
        if (id === undefined) throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
        return toTechnicianViewOf(await technicianOrThrow(tx, id));
      }),

    listClaimableTechnicians: (contractorId, userId) =>
      read(async (tx) => {
        if ((await runtime.app.findTechnicianIdByUser(tx, contractorId, userId)) !== undefined) {
          return toClaimableTechniciansResponse(contractorId, []);
        }
        return toClaimableTechniciansResponse(
          contractorId,
          await runtime.app.listClaimableTechnicians(tx, contractorId, CLAIMABLE_TECHNICIANS_LIMIT),
        );
      }),

    getTechnicianSkills: (technicianId) =>
      read(async (tx) => toSkillsResponse(await technicianOrThrow(tx, technicianId))),

    getAvailability: (technicianId) =>
      read(async (tx) => toAvailabilityResponse(await technicianOrThrow(tx, technicianId))),

    getServiceZones: (scope) =>
      read(async (tx) => {
        let contractorId = scope.contractorId;
        let technicianId: string | null = null;
        if (scope.technicianId !== undefined) {
          const technician = await technicianOrThrow(tx, scope.technicianId);
          contractorId = technician.technician.contractorId;
          technicianId = technician.technician.id;
        }
        const contractor =
          contractorId !== undefined && isUuid(contractorId)
            ? await runtime.contractors.loadContractor(tx, contractorId)
            : undefined;
        if (contractor === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
        return toServiceZonesResponse(
          contractor.id,
          technicianId,
          contractor.version,
          await runtime.zones.listZones(tx, { contractorId: contractor.id, technicianId }),
        );
      }),

    listTrades: () => read(async (tx) => toTradesResponse(await runtime.reference.listTrades(tx))),

    getCredentialStatus: (credentialId) =>
      read(async (tx) => {
        const found = isUuid(credentialId)
          ? await runtime.credentials.loadCredential(tx, credentialId)
          : undefined;
        if (found === undefined) throw new AppError(SUPPLY_CREDENTIAL_NOT_FOUND);
        return toCredentialDto(found.credential);
      }),

    listTechnicianCredentials: (technicianId) =>
      read(async (tx) => {
        const technician = await technicianOrThrow(tx, technicianId);
        return toCredentialsResponse(
          technician.technician.id,
          await runtime.credentials.listCredentialsForTechnician(tx, technician.technician.id),
        );
      }),

    listContractorCredentials: (contractorId) =>
      read(async (tx) => {
        const found = isUuid(contractorId)
          ? await runtime.contractors.loadContractor(tx, contractorId)
          : undefined;
        if (found === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
        return toContractorCredentialsResponse(
          found.id,
          await runtime.credentials.listCredentialsForContractor(tx, found.id),
        );
      }),

    getTechnicianEligibility: (technicianId) =>
      read(async (tx) => {
        const aggregate = await technicianOrThrow(tx, technicianId);
        const { technician } = aggregate;
        const own = await runtime.credentials.listCredentialsForTechnician(tx, technician.id);
        const held = await runtime.credentials.listCredentialsForContractor(
          tx,
          technician.contractorId,
        );
        const outside = await readOutsideInputs(runtime, tx, aggregate);
        return toEligibilityResponse(
          technician.id,
          evaluateEligibility(technician.status, {
            ...outside,
            credentials: [...own, ...held],
            skillIds: aggregate.skillIds,
            now: runtime.clock(),
          }),
        );
      }),

    contractorOfTechnician: (technicianId) =>
      read((tx) => runtime.app.contractorIdOfTechnician(tx, technicianId)),

    contractorOfCredential: (credentialId) =>
      read((tx) => runtime.app.contractorIdOfCredential(tx, credentialId)),

    getContractorAgreement: (contractorId) =>
      read(async (tx) => {
        const found = isUuid(contractorId)
          ? await runtime.contractors.loadContractor(tx, contractorId)
          : undefined;
        if (found === undefined) throw new AppError(SUPPLY_CONTRACTOR_NOT_FOUND);
        const active = activeAgreementVersion(runtime);
        const latest = await runtime.agreements.latestAcceptance(tx, contractorId);
        const acceptedActive =
          active !== null &&
          (await runtime.agreements.acceptanceOf(tx, contractorId, active)) !== undefined;
        return toAgreementResponse(contractorId, active, latest, acceptedActive);
      }),

    contractorExists: (contractorId) =>
      read(async (tx) =>
        isUuid(contractorId) &&
        (await runtime.contractors.loadContractor(tx, contractorId)) !== undefined
          ? contractorId
          : undefined,
      ),
  });
}

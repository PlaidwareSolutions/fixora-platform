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
import {
  type EligibilityResult,
  evaluateEligibility,
} from '../../domain/state-machines/eligibility.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { activeAgreementVersion } from '../commands/contractor-commands.js';
import { readOutsideInputs } from '../commands/eligibility-inputs.js';
import { SELF_AVAILABILITY_CLOSED } from '../commands/technician-commands.js';
import type { SupplyRuntime } from '../commands/runtime.js';
import type { TechnicianAggregate } from '../../domain/aggregates/model.js';
import { type ReviewerReads, createReviewerReads } from './reviewer-reads.js';
import {
  type AvailabilityResponse,
  type ClaimableTechniciansResponse,
  type ContractorAgreementResponse,
  type ContractorCredentialsResponse,
  type CredentialsResponse,
  type EligibilityResponse,
  type MyCredentialStatusResponse,
  type ServiceZonesResponse,
  type SkillsResponse,
  type TechnicianServiceArea,
  type TechniciansResponse,
  type TradesResponse,
  type TradesWithSkillsResponse,
  type TechnicianView,
  toAgreementResponse,
  toAvailabilityResponse,
  toClaimableTechniciansResponse,
  toContractorCredentialsResponse,
  toCredentialsResponse,
  toEligibilityResponse,
  toMyCredentialStatusResponse,
  toServiceZonesResponse,
  toSkillsResponse,
  toTechnicianServiceArea,
  toTechnicianViewOf,
  toTechniciansResponse,
  toTradeView,
  toTradesResponse,
} from './dto.js';

/**
 * The queries of specification section 8 (FIX-SUP-002 decisions D1, D3). Each reads on a
 * transaction of its own and returns a purpose-built DTO. Authorisation happened at the route
 * (ADR-0011 S5); the resolvers at the end are what a route calls to learn the organization a
 * resource belongs to (FIX-ID-007 hand-off H-3): they answer `undefined` for an unknown or malformed
 * id, which the route turns into the same denial as a foreign organization.
 */
export interface SupplyQueries extends ReviewerReads {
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
   * The slot of a contractor this user could claim with `createTechnicianProfile` (decision D8):
   * the oldest `INVITED` slot with no person, as a list of at most one. Empty when the user already
   * holds a technician record of the contractor in any status (the unique key allows one).
   */
  listClaimableTechnicians(
    contractorId: string,
    userId: string,
  ): Promise<ClaimableTechniciansResponse>;
  getTechnicianSkills(technicianId: string): Promise<SkillsResponse>;
  getAvailability(technicianId: string): Promise<AvailabilityResponse>;
  /**
   * The caller's own availability (FIX-SUP-006): `SUPPLY_TECHNICIAN_NOT_FOUND` unless the technician
   * record is this user's. The route has already proved it (`contractorOfOwnTechnician`); this is the
   * domain's own guard behind that gate.
   */
  getMyAvailability(technicianId: string, userId: string): Promise<AvailabilityResponse>;
  /**
   * The places a technician can be matched in (G-TECH-020-3): the service regions and ZIP codes that
   * their own and their company's zones name, for any trade, each once and sorted. The two zone lists
   * are the ones Supply's coverage rule reads for matching (`technicianMatchingFacts`). For the server
   * only: the API reads the time zones of these places and never sends the places to the technician.
   */
  serviceAreaOfTechnician(technicianId: string): Promise<TechnicianServiceArea>;
  getServiceZones(scope: {
    readonly contractorId?: string;
    readonly technicianId?: string;
  }): Promise<ServiceZonesResponse>;
  /**
   * The trades held as data, in code order; none until the founder's list is loaded (FIX-CON-007).
   * Active trades only (FIX-SUP-007, OD-W8-23 A): a retired trade is no new choice.
   */
  listTrades(): Promise<TradesResponse>;
  /**
   * FIX-SUP-007 (review of 2026-11-28): the retired trades this company's zones still name, ids and
   * codes, so the zone list can name them as no longer offered. Never a choice.
   */
  listHeldRetiredTrades(contractorId: string): Promise<TradesResponse>;
  /**
   * Every trade in code order with its skills in code order (FIX-SUP-006, staff), retired ones
   * included with the instant they were retired (FIX-SUP-007: history for staff).
   */
  listTradesWithSkills(): Promise<TradesWithSkillsResponse>;
  getCredentialStatus(credentialId: string): Promise<CredentialDto>;
  listTechnicianCredentials(technicianId: string): Promise<CredentialsResponse>;
  /**
   * The credentials the company itself holds, oldest first (FIX-CON-005). Technician-held rows are
   * not here (`listTechnicianCredentials`). Org-scoped by the contractor id alone; an unknown
   * company is `SUPPLY_CONTRACTOR_NOT_FOUND`.
   */
  listContractorCredentials(contractorId: string): Promise<ContractorCredentialsResponse>;
  getTechnicianEligibility(technicianId: string): Promise<EligibilityResponse>;
  /**
   * The caller's own credential status (FIX-TECH-014 D-2): the account status, the credentials the
   * technician holds and the eligibility answer of `getTechnicianEligibility`, in one READ COMMITTED transaction.
   * `SUPPLY_TECHNICIAN_NOT_FOUND` unless the record is this user's, in any status. The route has
   * already proved it (`contractorOfOwnTechnicianRecord`); this is the domain's own guard behind it.
   */
  getMyCredentialStatus(technicianId: string, userId: string): Promise<MyCredentialStatusResponse>;
  contractorOfTechnician(technicianId: string): Promise<string | undefined>;
  /**
   * The contractor of a technician record **only when that record is this user's own** (FIX-SUP-006):
   * `undefined` for an unknown or malformed id, for another person's record (a colleague's, another
   * company's) and for an invited slot with no person yet. The technician-self availability routes
   * resolve their organization with it, so every record that is not the caller's is refused by the
   * authoriser with one and the same answer. A `REJECTED` or `INACTIVE` record resolves to nothing too
   * (review m1): the technician's own availability routes are closed on a terminal record.
   */
  contractorOfOwnTechnician(technicianId: string, userId: string): Promise<string | undefined>;
  /**
   * The contractor of a technician record **only when that record is this user's own, in any status**
   * (FIX-TECH-014 D-2): a suspended, rejected or inactive person still reads why they cannot work.
   * `undefined` for an unknown or malformed id, another person's record and an invited slot with no
   * person, so the authoriser refuses each with the one `AUTH_FORBIDDEN`.
   */
  contractorOfOwnTechnicianRecord(
    technicianId: string,
    userId: string,
  ): Promise<string | undefined>;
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

  /**
   * `GetTechnicianEligibility`'s answer (invariants 1 and 3): the technician's and the company's
   * credentials, the skills and the outside inputs, read on `tx`. One function, so the administrator's
   * read and the technician's own read answer alike (FIX-TECH-014 D-2).
   */
  async function eligibilityOf(
    tx: Transaction,
    aggregate: TechnicianAggregate,
    own: Awaited<ReturnType<SupplyRuntime['credentials']['listCredentialsForTechnician']>>,
  ): Promise<EligibilityResult> {
    const { technician } = aggregate;
    const held = await runtime.credentials.listCredentialsForContractor(
      tx,
      technician.contractorId,
    );
    const outside = await readOutsideInputs(runtime, tx, aggregate);
    return evaluateEligibility(technician.status, {
      ...outside,
      credentials: [...own, ...held],
      skillIds: aggregate.skillIds,
      now: runtime.clock(),
    });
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
          return toClaimableTechniciansResponse(contractorId, undefined);
        }
        return toClaimableTechniciansResponse(
          contractorId,
          await runtime.app.oldestClaimableTechnician(tx, contractorId),
        );
      }),

    getTechnicianSkills: (technicianId) =>
      read(async (tx) => toSkillsResponse(await technicianOrThrow(tx, technicianId))),

    getAvailability: (technicianId) =>
      read(async (tx) => toAvailabilityResponse(await technicianOrThrow(tx, technicianId))),

    getMyAvailability: (technicianId, userId) =>
      read(async (tx) => {
        const aggregate = await technicianOrThrow(tx, technicianId);
        if (
          aggregate.technician.userId === null ||
          aggregate.technician.userId !== userId ||
          SELF_AVAILABILITY_CLOSED.includes(aggregate.technician.status)
        ) {
          throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
        }
        return toAvailabilityResponse(aggregate);
      }),

    serviceAreaOfTechnician: (technicianId) =>
      read(async (tx) => {
        const { technician } = await technicianOrThrow(tx, technicianId);
        const { contractorId } = technician;
        const own = await runtime.zones.listZones(tx, {
          contractorId,
          technicianId: technician.id,
        });
        const company = await runtime.zones.listZones(tx, { contractorId, technicianId: null });
        return toTechnicianServiceArea([...own, ...company]);
      }),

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

    ...createReviewerReads(runtime, database),

    listTrades: () =>
      read(async (tx) => toTradesResponse(await runtime.reference.listActiveTrades(tx))),

    listHeldRetiredTrades: (contractorId) =>
      read(async (tx) =>
        toTradesResponse(await runtime.reference.listRetiredTradesInZones(tx, contractorId)),
      ),

    listTradesWithSkills: () =>
      read(async (tx) => {
        const trades = await runtime.reference.listTrades(tx);
        const views = [];
        for (const trade of trades) {
          views.push(toTradeView(trade, await runtime.reference.listSkills(tx, trade.id)));
        }
        return Object.freeze({ trades: Object.freeze(views) });
      }),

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
        const own = await runtime.credentials.listCredentialsForTechnician(
          tx,
          aggregate.technician.id,
        );
        return toEligibilityResponse(
          aggregate.technician.id,
          await eligibilityOf(tx, aggregate, own),
        );
      }),

    getMyCredentialStatus: (technicianId, userId) =>
      read(async (tx) => {
        const aggregate = await technicianOrThrow(tx, technicianId);
        const { technician } = aggregate;
        if (technician.userId === null || technician.userId !== userId) {
          throw new AppError(SUPPLY_TECHNICIAN_NOT_FOUND);
        }
        // the technician's own credentials only (D-3); the company's count in the eligibility answer
        const own = await runtime.credentials.listCredentialsForTechnician(tx, technician.id);
        return toMyCredentialStatusResponse(
          technician.id,
          technician.status,
          own,
          await eligibilityOf(tx, aggregate, own),
        );
      }),

    contractorOfTechnician: (technicianId) =>
      read((tx) => runtime.app.contractorIdOfTechnician(tx, technicianId)),

    contractorOfOwnTechnician: (technicianId, userId) =>
      read(async (tx) => {
        if (!isUuid(technicianId) || !isUuid(userId)) return undefined;
        const aggregate = await runtime.technicians.loadTechnician(tx, technicianId);
        if (aggregate?.technician.userId !== userId) return undefined;
        // FIX-SUP-006 review m1: a terminal record is nobody's to declare availability on
        if (SELF_AVAILABILITY_CLOSED.includes(aggregate.technician.status)) return undefined;
        return aggregate.technician.contractorId;
      }),

    contractorOfOwnTechnicianRecord: (technicianId, userId) =>
      read(async (tx) => {
        if (!isUuid(technicianId) || !isUuid(userId)) return undefined;
        const aggregate = await runtime.technicians.loadTechnician(tx, technicianId);
        if (aggregate?.technician.userId !== userId) return undefined;
        return aggregate.technician.contractorId;
      }),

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

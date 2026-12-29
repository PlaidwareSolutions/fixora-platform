import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import {
  type EligibilityInput,
  type EligibilityReason,
  evaluateEligibility,
} from '../../domain/state-machines/eligibility.js';
import {
  type AreaCoverage,
  type CoverageArea,
  coverageOfArea,
} from '../../domain/state-machines/service-area-coverage.js';
import { isUuid } from '../../domain/value-objects/checks.js';
import { contractorRepository } from '../../infrastructure/repositories/contractor-repository.js';
import { credentialRepository } from '../../infrastructure/repositories/credential-repository.js';
import { referenceRepository } from '../../infrastructure/repositories/reference-repository.js';
import { serviceZoneRepository } from '../../infrastructure/repositories/service-zone-repository.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';

/**
 * The cross-domain facade of Marketplace Supply (`contracts/public.ts`; ADR-0011 T2, R1), added by
 * FIX-ID-007 for the one fact Customer & Identity's route needs: does this contractor company
 * exist? A contractor is the organization of ADR-0012 R8 (its R9 amendment of 2026-11-07,
 * OD-SUP-001-02). Each call reads on its own transaction of the handle it is given, and nothing here
 * accepts or returns a caller's transaction. A failed read rejects with the database's own error: it
 * is never read as "no such contractor" (ADR-0011 S6). FIX-SUP-002 replaces this single query with
 * `GetContractor` and the rest of the section 8 queries; the contractor has no status yet (FIX-SUP-001
 * D-2), so a closed contractor cannot be told apart and the existence of the row is the whole fact.
 */
/**
 * What Fulfillment's composition-root adapter needs to decide one technician's eligibility for one
 * request (FIX-FUL-002; lead ruling 2026-11-10): plain facts of Supply's own rows, no judgement. The
 * adapter assembles the finding from these facts, Supply's pure check and the other domains' own
 * facades, each at depth 1; this facade calls no other domain (ADR-0011 P2).
 */
export interface TechnicianEligibilityFacts {
  readonly technicianId: string;
  readonly contractorId: string;
  readonly status: string;
  readonly skillIds: readonly string[];
  /** The technician's own and the contractor's credentials. */
  readonly credentials: readonly {
    readonly credentialCode: string;
    readonly status: string;
    readonly expiresAt: Date | null;
  }[];
  /** The technician's own zones and the contractor-wide ones. */
  readonly zones: readonly {
    readonly tradeId: string | null;
    readonly serviceRegionId: string | null;
    readonly postalCode: string | null;
  }[];
  /** The windows the technician set (OD-W4-11 A); none means nobody is available. */
  readonly availability: readonly { readonly startsAt: Date; readonly endsAt: Date }[];
}

export interface TradeCandidates {
  readonly tradeId: string;
  readonly skillIds: readonly string[];
  readonly technicianIds: readonly string[];
}

/**
 * What Fulfillment's one eligibility assembly reads of a technician for one area (FIX-FUL-009 review M3):
 * ids, the skills and the declared availability, and Supply's own coverage answer for the area
 * (`coverageOfArea`). No status, credential or zone crosses: Supply's rule judges those itself.
 */
export interface TechnicianMatchingFacts {
  readonly technicianId: string;
  readonly contractorId: string;
  /** The technician's own user, `null` while they are invited and have none. */
  readonly userId: string | null;
  readonly skillIds: readonly string[];
  readonly availability: readonly { readonly startsAt: Date; readonly endsAt: Date }[];
  readonly coverage: AreaCoverage;
}

/** The inputs from outside Supply that its eligibility rule needs (the caller reads them itself). */
export type OutsideEligibilityInputs = Pick<
  EligibilityInput,
  'requirements' | 'blockState' | 'serviceArea' | 'now'
>;

/** The technicians Supply can name for one trade and area (`techniciansForArea`). */
export interface AreaTechnicians {
  /** The one who has been with Fixora longest first. */
  readonly technicians: readonly { readonly technicianId: string; readonly companyName: string }[];
  /** There may be more: a limit was reached. */
  readonly more: boolean;
}

/** The most technicians of a trade one `techniciansForArea` looks at (an engineering bound). */
const AREA_SCAN_LIMIT = 1000;

export interface MarketplaceSupplyFacade {
  /**
   * FIX-FUL-009 review M3: the technician's ids, skills, availability and Supply's coverage answer for
   * the area; `null` for an unknown technician or a malformed id. A failed read rejects.
   */
  technicianMatchingFacts(
    technicianId: string,
    area: CoverageArea,
  ): Promise<TechnicianMatchingFacts | null>;
  /**
   * FIX-FUL-009 review M3: Supply's own eligibility rule (`evaluateEligibility`) over the technician's
   * own rows (status, credentials, skills) and the outside inputs the caller read; the reasons are
   * Supply's vocabulary. `null` for an unknown technician. A failed read rejects.
   */
  evaluateTechnicianEligibility(
    technicianId: string,
    outside: OutsideEligibilityInputs,
  ): Promise<{ readonly eligible: boolean; readonly reasons: readonly EligibilityReason[] } | null>;
  /**
   * `ListTrades` for another domain's port (FIX-DIAG-010: Diagnosis checks a reviewer's bookable
   * trade): every **active** trade code Supply holds, in code order, codes only. A retired trade
   * (FIX-SUP-007, OD-W8-23 A) is not in the answer, so it is refused for new results. A failed read
   * rejects and is never read as "no trades" (ADR-0011 S6).
   */
  listTradeCodes(): Promise<readonly string[]>;
  /**
   * C-10: the id of a trade by its code, a retired one included, because a booked job keeps its trade;
   * `null` for a code Supply does not hold. A failed read rejects (ADR-0011 S6).
   */
  tradeIdOfCode(tradeCode: string): Promise<string | null>;
  /** C-10: whether the id is a trade that may be chosen for something new: one that is not retired. */
  activeTradeExists(tradeId: string): Promise<boolean>;
  /**
   * The candidate list for a trade code: `null` for a trade Supply does not hold. A superset source.
   * A retired trade and its skills still match (FIX-SUP-007 D-7 d): a published result keeps its trade.
   */
  techniciansForTrade(tradeCode: string, limit: number): Promise<TradeCandidates | null>;
  /**
   * The `ACTIVE` technicians of a trade whose zones cover the area by Supply's own rule
   * (`coverageOfArea`), with the legal name of their company, for Fulfillment's staff list: at most
   * `limit`. It decides no eligibility and names no person. `null` for a trade Supply does not hold; a
   * failed read rejects and is never read as "none" (ADR-0011 S6).
   */
  techniciansForArea(
    area: {
      readonly tradeCode: string;
      readonly serviceRegionId: string | null;
      readonly postalCode: string | null;
    },
    limit: number,
  ): Promise<AreaTechnicians | null>;
  /** The eligibility facts of one technician; `null` for an unknown technician or a malformed id. */
  technicianEligibilityFacts(technicianId: string): Promise<TechnicianEligibilityFacts | null>;
  /** True when a contractor with this id exists; false for an id that is not a uuid. */
  contractorExists(contractorId: string): Promise<boolean>;
  /**
   * FIX-CON-009 (plan D-2): the ids of every technician row of the contractor, in any status, in id
   * order; none for an unknown contractor or an id that is not a uuid. Ids only. A failed read
   * rejects and is never read as "no technicians" (ADR-0011 S6).
   */
  technicianIdsOfContractor(contractorId: string): Promise<readonly string[]>;
  /**
   * G-FUL-002-1: which of these technician rows are exactly `ACTIVE`, for Fulfillment's staff list. A
   * suspended, a deactivated and an unknown row are all absent. A failed read rejects and is never read
   * as "none" (ADR-0011 S6).
   */
  activeTechniciansAmong(technicianIds: readonly string[]): Promise<readonly string[]>;
  /**
   * Whose technician this is (FIX-RISK-012 D-7): the contractor they belong to and their own user,
   * `null` while they are invited and have none; `null` as a whole for an unknown technician or an id
   * that is not a uuid. Ids only, no status and no personal data. A failed read rejects and is never
   * read as "no such technician" (ADR-0011 S6): Trust & Risk's override route fails closed on both.
   */
  /**
   * Whether this user is a technician of this contractor (FIX-RISK-012 SEC-1; the G-3 colleague test,
   * `isTechnicianOf`): technicians are Supply rows, not necessarily Identity members. False for an id
   * that is not a uuid; a failed read rejects and is never read as false (ADR-0011 S6).
   */
  isTechnicianOfContractor(contractorId: string, userId: string): Promise<boolean>;
  /**
   * Every working technician row of the user (FIX-FUL-002 Part B; ids and status only): `ACTIVE` or
   * `SUSPENDED` rows, none for a user who is no technician or an id that is not a uuid. A user in two
   * companies has two rows; the caller resolves identity per resource and never collapses them. A
   * failed read rejects and is never read as "no technician" (ADR-0011 S6).
   */
  techniciansOfUser(userId: string): Promise<
    readonly {
      readonly technicianId: string;
      readonly contractorId: string;
      readonly status: string;
    }[]
  >;
  technicianAffiliation(technicianId: string): Promise<{
    readonly contractorId: string;
    readonly userId: string | null;
  } | null>;
}

export function createMarketplaceSupplyFacade(options: {
  readonly database: Database;
}): MarketplaceSupplyFacade {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createMarketplaceSupplyFacade: options.database must be a Database');
  }
  const { database } = options;
  if (typeof database.transaction !== 'function') {
    throw new TypeError('createMarketplaceSupplyFacade: options.database must be a Database');
  }
  return Object.freeze({
    async technicianMatchingFacts(technicianId: string, area: CoverageArea) {
      if (!isUuid(technicianId)) return null;
      return database.transaction(async (tx) => {
        const aggregate = await technicianRepository.loadTechnician(tx, technicianId);
        if (aggregate === undefined) return null;
        const { technician } = aggregate;
        const zones = [
          ...(await serviceZoneRepository.listZones(tx, {
            contractorId: technician.contractorId,
            technicianId: technician.id,
          })),
          ...(await serviceZoneRepository.listZones(tx, {
            contractorId: technician.contractorId,
            technicianId: null,
          })),
        ];
        return Object.freeze({
          technicianId: technician.id,
          contractorId: technician.contractorId,
          userId: technician.userId,
          skillIds: aggregate.skillIds,
          availability: Object.freeze(
            aggregate.availability.map((w) =>
              Object.freeze({ startsAt: w.startsAt, endsAt: w.endsAt }),
            ),
          ),
          coverage: coverageOfArea(zones, area),
        });
      });
    },
    async evaluateTechnicianEligibility(technicianId: string, outside: OutsideEligibilityInputs) {
      if (!isUuid(technicianId)) return null;
      return database.transaction(async (tx) => {
        const aggregate = await technicianRepository.loadTechnician(tx, technicianId);
        if (aggregate === undefined) return null;
        const { technician } = aggregate;
        const own = await credentialRepository.listCredentialsForTechnician(tx, technician.id);
        const held = await credentialRepository.listCredentialsForContractor(
          tx,
          technician.contractorId,
        );
        const result = evaluateEligibility(technician.status, {
          credentials: [...own, ...held],
          skillIds: aggregate.skillIds,
          requirements: outside.requirements,
          blockState: outside.blockState,
          serviceArea: outside.serviceArea,
          now: outside.now,
        });
        return Object.freeze({ eligible: result.eligible, reasons: result.reasons });
      });
    },
    async listTradeCodes() {
      return database.transaction(async (tx) =>
        // FIX-SUP-007 (FIX-DIAG-010 H-3): active codes only, so a new result naming a retired trade
        // is refused by Diagnosis's own port; a published result keeps its code (immutable)
        Object.freeze(
          (await referenceRepository.listActiveTrades(tx)).map((trade) => trade.tradeCode),
        ),
      );
    },
    async tradeIdOfCode(tradeCode: string) {
      return database.transaction(
        async (tx) =>
          (await referenceRepository.listTrades(tx)).find((trade) => trade.tradeCode === tradeCode)
            ?.id ?? null,
      );
    },
    async activeTradeExists(tradeId: string) {
      return database.transaction(async (tx) =>
        (await referenceRepository.listActiveTrades(tx)).some((trade) => trade.id === tradeId),
      );
    },
    async techniciansForTrade(tradeCode: string, limit: number) {
      return database.transaction(async (tx) => {
        const trade = (await referenceRepository.listTrades(tx)).find(
          (candidate) => candidate.tradeCode === tradeCode,
        );
        if (trade === undefined) return null;
        const skillIds = (await referenceRepository.listSkills(tx, trade.id)).map(
          (skill) => skill.id,
        );
        const technicianIds = await technicianRepository.listActiveTechnicianIdsWithSkills(
          tx,
          skillIds,
          limit,
        );
        return Object.freeze({
          tradeId: trade.id,
          skillIds: Object.freeze(skillIds),
          technicianIds,
        });
      });
    },
    async techniciansForArea(
      area: Parameters<MarketplaceSupplyFacade['techniciansForArea']>[0],
      limit: number,
    ) {
      return database.transaction(async (tx) => {
        const trade = (await referenceRepository.listTrades(tx)).find(
          (candidate) => candidate.tradeCode === area.tradeCode,
        );
        if (trade === undefined) return null;
        const skills = await referenceRepository.listSkills(tx, trade.id);
        const scanned = await technicianRepository.listActiveTechniciansWithZones(
          tx,
          skills.map((skill) => skill.id),
          AREA_SCAN_LIMIT,
        );
        const inArea = scanned.filter(
          (technician) =>
            coverageOfArea(technician.zones, {
              tradeId: trade.id,
              serviceRegionId: area.serviceRegionId,
              postalCode: area.postalCode,
            }) !== 'NONE',
        );
        return Object.freeze({
          technicians: Object.freeze(
            inArea
              .slice(0, limit)
              .map(({ technicianId, companyName }) => Object.freeze({ technicianId, companyName })),
          ),
          more: inArea.length > limit || scanned.length === AREA_SCAN_LIMIT,
        });
      });
    },
    async technicianIdsOfContractor(contractorId: string) {
      if (!isUuid(contractorId)) return Object.freeze([]);
      return database.transaction((tx) =>
        technicianRepository.listTechnicianIdsOfContractor(tx, contractorId),
      );
    },
    async activeTechniciansAmong(technicianIds: readonly string[]) {
      return database.transaction((tx) =>
        technicianRepository.listActiveTechnicianIdsAmong(tx, technicianIds),
      );
    },
    async technicianEligibilityFacts(technicianId: string) {
      if (!isUuid(technicianId)) return null;
      return database.transaction(async (tx) => {
        const aggregate = await technicianRepository.loadTechnician(tx, technicianId);
        if (aggregate === undefined) return null;
        const { technician } = aggregate;
        const own = await credentialRepository.listCredentialsForTechnician(tx, technician.id);
        const held = await credentialRepository.listCredentialsForContractor(
          tx,
          technician.contractorId,
        );
        const zones = [
          ...(await serviceZoneRepository.listZones(tx, {
            contractorId: technician.contractorId,
            technicianId: technician.id,
          })),
          ...(await serviceZoneRepository.listZones(tx, {
            contractorId: technician.contractorId,
            technicianId: null,
          })),
        ];
        return Object.freeze({
          technicianId: technician.id,
          contractorId: technician.contractorId,
          status: technician.status,
          skillIds: aggregate.skillIds,
          credentials: Object.freeze(
            [...own, ...held].map((c) =>
              Object.freeze({
                credentialCode: c.credentialCode,
                status: c.status,
                expiresAt: c.expiresAt,
              }),
            ),
          ),
          zones: Object.freeze(
            zones.map((z) =>
              Object.freeze({
                tradeId: z.tradeId,
                serviceRegionId: z.serviceRegionId,
                postalCode: z.postalCode,
              }),
            ),
          ),
          availability: Object.freeze(
            aggregate.availability.map((w) =>
              Object.freeze({ startsAt: w.startsAt, endsAt: w.endsAt }),
            ),
          ),
        });
      });
    },
    async contractorExists(contractorId: string): Promise<boolean> {
      if (!isUuid(contractorId)) return false;
      const found = await database.transaction((tx) =>
        contractorRepository.loadContractor(tx, contractorId),
      );
      return found !== undefined;
    },
    async isTechnicianOfContractor(contractorId: string, userId: string): Promise<boolean> {
      if (!isUuid(contractorId) || !isUuid(userId)) return false;
      return database.transaction((tx) =>
        technicianRepository.isTechnicianOf(tx, contractorId, userId),
      );
    },
    async techniciansOfUser(userId: string) {
      if (!isUuid(userId)) return Object.freeze([]);
      const rows = await database.transaction((tx) =>
        technicianRepository.findWorkingTechniciansOfUser(tx, userId),
      );
      return Object.freeze(
        rows.map((r) =>
          Object.freeze({ technicianId: r.id, contractorId: r.contractorId, status: r.status }),
        ),
      );
    },
    async technicianAffiliation(technicianId: string) {
      if (!isUuid(technicianId)) return null;
      const found = await database.transaction((tx) =>
        technicianRepository.loadTechnician(tx, technicianId),
      );
      if (found === undefined) return null;
      return Object.freeze({
        contractorId: found.technician.contractorId,
        userId: found.technician.userId,
      });
    },
  });
}

import { DIAGNOSIS_APPLICATION_ERRORS } from '@fixora/domain-diagnosis-ai/application';
import { type ErrorDefinition, isAppError } from '@fixora/platform-errors';

import type {
  BriefEquipmentList,
  BriefMediaResult,
  BriefPropertyContext,
  BriefResult,
  TechnicianBriefReaders,
} from '../routes/technician-brief-types.js';

/** The facade queries this composition calls, by shape: it imports one domain only (ARCH_ROUTE_SINGLE_APPLICATION). */
export interface BriefDiagnosisQueries {
  getTechnicianDiagnosticBrief(caseId: string): Promise<BriefResult>;
  getTechnicianBriefMedia(input: {
    readonly caseId: string;
    readonly actor: { readonly type: 'user'; readonly userId: string };
    readonly serviceRequestId: string;
  }): Promise<BriefMediaResult>;
}
export interface BriefHomeQueries {
  getPropertyContextForTechnician(
    propertyId: string,
    equipmentId: string | null,
  ): Promise<BriefPropertyContext>;
  /** FIX-SVC-008 D-11: `ListEquipmentForTechnician`. */
  listEquipmentForTechnician(
    propertyId: string,
    caseEquipmentId: string | null,
  ): Promise<BriefEquipmentList>;
}

/** The equipment list, `undefined` for an unknown or archived property; every other failure propagates. */
async function equipmentListOf(
  home: { readonly queries: BriefHomeQueries },
  propertyId: string,
  caseEquipmentId: string | null,
): Promise<BriefEquipmentList | undefined> {
  try {
    return await home.queries.listEquipmentForTechnician(propertyId, caseEquipmentId);
  } catch (error) {
    if (isAppError(error) && error.code === 'HOME_PROPERTY_NOT_FOUND') return undefined;
    throw error;
  }
}

/**
 * FIX-SVC-008 D-2 (ADR-0011 S4): the equipment ids of a property, for the Service Execution route
 * that checks the equipment a part names; none for an unknown or archived property.
 */
export async function equipmentIdsOf(
  home: { readonly queries: BriefHomeQueries },
  propertyId: string,
): Promise<readonly string[]> {
  // ids only: no category is needed for the check
  const list = await equipmentListOf(home, propertyId, null);
  return Object.freeze((list?.equipment ?? []).map((item) => item.equipment_id));
}

/**
 * The technician diagnostic brief composition (FIX-TECH-006 D1; ADR-0011 R1, S4, P2): the three
 * owner-domain reads behind the Fulfillment-owned route, each a closure over one facade at depth 1,
 * on that domain's own connection. This module, with the bootstrap, is the only place the Diagnosis
 * and Home Intelligence applications meet for the brief. An unknown case or an unarchived-or-missing
 * property is `undefined`; the route turns it into the one refusal of a non-assigned request. Every
 * other failure propagates (S6: a failing read fails closed, no partial body).
 */
const DECLARED = ['DIAGNOSIS_RESULT_NOT_READY', 'DIAGNOSIS_STORAGE_UNAVAILABLE'] as const;

export function composeTechnicianBrief(deps: {
  readonly diagnosis: { readonly queries: BriefDiagnosisQueries };
  readonly home: { readonly queries: BriefHomeQueries };
}): TechnicianBriefReaders {
  const errors: ErrorDefinition[] = DECLARED.map((code) => {
    const found = DIAGNOSIS_APPLICATION_ERRORS.find((definition) => definition.code === code);
    if (found === undefined) throw new TypeError(`composeTechnicianBrief: no error ${code}`);
    return found;
  });
  const readers: TechnicianBriefReaders = {
    errors: Object.freeze(errors),
    brief: async (caseId) => {
      try {
        return await deps.diagnosis.queries.getTechnicianDiagnosticBrief(caseId);
      } catch (error) {
        if (isAppError(error) && error.code === 'DIAGNOSIS_CASE_NOT_FOUND') return undefined;
        throw error;
      }
    },
    media: (input) =>
      deps.diagnosis.queries.getTechnicianBriefMedia({
        caseId: input.caseId,
        actor: { type: 'user', userId: input.userId },
        serviceRequestId: input.requestId,
      }),
    propertyContext: async (propertyId, equipmentId) => {
      try {
        return await deps.home.queries.getPropertyContextForTechnician(propertyId, equipmentId);
      } catch (error) {
        if (isAppError(error) && error.code === 'HOME_PROPERTY_NOT_FOUND') return undefined;
        throw error;
      }
    },
    equipment: (propertyId, caseEquipmentId) =>
      equipmentListOf(deps.home, propertyId, caseEquipmentId),
  };
  return Object.freeze(readers);
}

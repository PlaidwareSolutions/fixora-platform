import type { DiagnosisApplication } from '@fixora/domain-diagnosis-ai/application';
import { DIAGNOSIS_APPLICATION_ERRORS } from '@fixora/domain-diagnosis-ai/application';
import type { HomeIntelligenceApplication } from '@fixora/domain-home-intelligence/application';
import { type ErrorDefinition, isAppError } from '@fixora/platform-errors';

import type { TechnicianBriefReaders } from '../routes/fulfillment.js';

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
  readonly diagnosis: Pick<DiagnosisApplication, 'queries'>;
  readonly home: Pick<HomeIntelligenceApplication, 'queries'>;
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
  };
  return Object.freeze(readers);
}

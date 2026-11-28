import { AppError, type ErrorDefinition } from '@fixora/platform-errors';
import type { JsonValue } from '@fixora/shared-types';

import {
  CONTRACTOR_JOB_REPORT_READ,
  SUPPLY_APPLICATION_ERRORS,
  SUPPLY_ERRORS,
} from '@fixora/domain-marketplace-supply/application';

import type { ContractorJobReport } from '../composition/contractor-job-report.js';
import { API_PREFIX, type ApiRequest, type RouteDefinition, defineRoute } from '../http/router.js';

/**
 * The contractor job report route (FIX-CON-009 plan D-4 to D-7; OD-W5-15 option A; ADR-0012 R9). The
 * organization is the contractor of the path, confirmed through Supply before the permission is
 * decided, so an unknown company and one the caller does not belong to both answer 403. The key
 * `contractor.job-report.read` is held by `contractor_admin` only (migration
 * `identity-contractor-job-report-permission`): a technician, a homeowner, another company's
 * members and staff are each refused with the one `AUTH_FORBIDDEN`. The answer is counts only, read
 * by each owning domain behind its own entry (the composition module); the route opens no
 * transaction and writes nothing.
 */

export interface ContractorJobReportRoutesOptions {
  /** Supply's confirmation that the contractor exists (the organization of the path, R9). */
  readonly contractorExists: (contractorId: string) => Promise<boolean>;
  /** The composed report; it rejects when any owner's read fails (no partial report, D-7). */
  readonly readJobReport: (contractorId: string) => Promise<ContractorJobReport>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function supplyError(code: string): ErrorDefinition {
  const definition = [...SUPPLY_ERRORS, ...SUPPLY_APPLICATION_ERRORS].find((d) => d.code === code);
  if (definition === undefined) throw new TypeError(`contractorJobReportRoutes: no error ${code}`);
  return definition;
}

const REQUEST_INVALID = supplyError('SUPPLY_REQUEST_INVALID');

function contractorIdOf(request: ApiRequest): string {
  const value = request.params.contractorId;
  if (value === undefined || !UUID.test(value)) {
    throw new AppError(REQUEST_INVALID, { details: { fields: ['contractor_id'] } });
  }
  return value;
}

export function contractorJobReportRoutes(
  options: ContractorJobReportRoutesOptions,
): RouteDefinition[] {
  return [
    defineRoute({
      method: 'GET',
      path: `${API_PREFIX}/contractors/:contractorId/job-report`,
      operationId: 'getContractorJobReport',
      auth: 'authenticated',
      access: Object.freeze({
        permission: CONTRACTOR_JOB_REPORT_READ.permission,
        organization: async (request: ApiRequest) => {
          const id = contractorIdOf(request);
          return (await options.contractorExists(id)) ? id : undefined;
        },
      }),
      errors: [REQUEST_INVALID],
      handle: async (request) => ({
        status: 200,
        data: (await options.readJobReport(contractorIdOf(request))) as unknown as JsonValue,
      }),
    }),
  ];
}

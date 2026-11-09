import {
  type ApiClient,
  type ApiResult,
  type ContractorResponse,
  type TechnicianResponse,
  classifyFailure,
} from '@fixora/api-client';

/**
 * The technician context (FIX-TECH-001 D4): who the signed-in person is as a technician, derived
 * from the server and nothing else. The only operations used are the three below; the client never
 * calls an administrator route (the technician role does not hold those keys, and a refusal would
 * be noise), and it never decides from a role key which organization is a technician one
 * (ADR-0012 R10): it asks the server's self read in each organization and the server answers.
 */
export const CONTEXT_OPERATIONS = Object.freeze([
  'getOrganizationMemberships',
  'getMyTechnician',
  'getContractor',
] as const);

export interface TechnicianProfile {
  readonly technician: TechnicianResponse;
  /** The company's legal name as the server returned it; absent when that read did not succeed. */
  readonly contractorName: string | undefined;
}

export type TechnicianContext =
  | { readonly kind: 'profiles'; readonly profiles: readonly TechnicianProfile[] }
  /** The person is signed in and registered but no technician record is theirs in any organization. */
  | { readonly kind: 'none' };

type Reader = Pick<ApiClient, 'call'>;

/** A refused or missing self read means "no profile in that organization", nothing else does. */
function isNoProfile(answer: ApiResult<unknown>): boolean {
  if (answer.ok) return false;
  const state = classifyFailure(answer.failure);
  return state === 'forbidden' || state === 'not_found';
}

export async function loadTechnicianContext(
  api: Reader,
  correlationId: string,
): Promise<ApiResult<TechnicianContext>> {
  const memberships = await api.call('getOrganizationMemberships', { correlationId });
  if (!memberships.ok) return memberships;
  const profiles: TechnicianProfile[] = [];
  for (const membership of memberships.data.memberships) {
    const contractorId = membership.organization_id;
    const mine = await api.call('getMyTechnician', { params: { contractorId }, correlationId });
    if (!mine.ok) {
      if (isNoProfile(mine)) continue;
      return mine; // an outage, a timeout or an expired session is never "no profile"
    }
    const company: ApiResult<ContractorResponse> = await api.call('getContractor', {
      params: { contractorId },
      correlationId,
    });
    profiles.push({
      technician: mine.data,
      contractorName: company.ok ? company.data.legal_name : undefined,
    });
  }
  return {
    ok: true,
    status: 200,
    replayed: false,
    correlationId,
    data: profiles.length === 0 ? { kind: 'none' } : { kind: 'profiles', profiles },
  };
}

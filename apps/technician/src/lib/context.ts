import {
  type ApiClient,
  type ApiResult,
  type ContractorResponse,
  type TechnicianResponse,
  classifyFailure,
} from '@fixora/api-client';

import { accountRefusalOf } from './refusal';

/**
 * The technician context (FIX-TECH-001 D4): who the signed-in person is as a technician, derived
 * from the server and nothing else. The only operations used are the four below; the client never
 * calls an administrator route (the technician role does not hold those keys, and a refusal would
 * be noise), and it never decides from a role key which organization is a technician one
 * (ADR-0012 R10): it asks the server's self read in each organization and the server answers.
 */
export const CONTEXT_OPERATIONS = Object.freeze([
  'getOrganizationMemberships',
  'getMyTechnician',
  'getContractor',
  // FIX-VS-003 section 7.5: the open slots of a company where the person has no record yet
  'listClaimableTechnicians',
] as const);

export interface TechnicianProfile {
  readonly technician: TechnicianResponse;
  /** The company's legal name as the server returned it; absent when that read did not succeed. */
  readonly contractorName: string | undefined;
}

/**
 * A company where the person has no technician record but the server lists an open slot they could
 * claim (FIX-SUP-002 D8). The server answers only the oldest slot: it is the one the screen claims.
 */
export interface ClaimableProfile {
  readonly contractorId: string;
  readonly contractorName: string | undefined;
  readonly slot: { readonly id: string; readonly version: number };
}

export type TechnicianContext =
  | {
      readonly kind: 'profiles';
      /** The signed-in person as the server names them (FIX-TECH-007 review M1: the owner of device data). */
      readonly userId?: string;
      readonly profiles: readonly TechnicianProfile[];
      /** Present only when the caller asked for claimable slots. */
      readonly claimable?: readonly ClaimableProfile[];
    }
  /** The person is signed in and registered but no technician record is theirs in any organization. */
  | {
      readonly kind: 'none';
      readonly userId?: string;
      readonly claimable?: readonly ClaimableProfile[];
    };

export interface ContextOptions {
  /**
   * Also ask, in each organization that answered "no record" (404), which open slots the person
   * could claim. Only the home screen asks; the other screens keep their three reads.
   */
  readonly claimable?: boolean;
}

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
  options: ContextOptions = {},
): Promise<ApiResult<TechnicianContext>> {
  const memberships = await api.call('getOrganizationMemberships', { correlationId });
  if (!memberships.ok) return memberships;
  const profiles: TechnicianProfile[] = [];
  const claimable: ClaimableProfile[] = [];
  /** The company's name, when it can be read; only a refusal of the account stops the whole read. */
  const nameOf = async (
    contractorId: string,
  ): Promise<
    | { readonly ok: true; readonly name: string | undefined }
    | Extract<ApiResult<never>, { ok: false }>
  > => {
    const company: ApiResult<ContractorResponse> = await api.call('getContractor', {
      params: { contractorId },
      correlationId,
    });
    if (!company.ok && accountRefusalOf(company) !== undefined) return company;
    return { ok: true, name: company.ok ? company.data.legal_name : undefined };
  };
  for (const membership of memberships.data.memberships) {
    const contractorId = membership.organization_id;
    const mine = await api.call('getMyTechnician', { params: { contractorId }, correlationId });
    if (!mine.ok) {
      if (!isNoProfile(mine)) return mine; // an outage, a timeout or an expired session is never "no profile"
      // only a 404 (a technician there with no record) can have a slot to claim; a 403 cannot
      if (options.claimable !== true || classifyFailure(mine.failure) !== 'not_found') continue;
      const open = await api.call('listClaimableTechnicians', {
        params: { contractorId },
        correlationId,
      });
      if (!open.ok) {
        if (isNoProfile(open)) continue;
        return open;
      }
      const oldest = open.data.technicians[0];
      if (oldest === undefined) continue;
      const company = await nameOf(contractorId);
      if (!company.ok) return company;
      claimable.push({
        contractorId,
        contractorName: company.name,
        slot: { id: oldest.id, version: oldest.version },
      });
      continue;
    }
    const company = await nameOf(contractorId);
    if (!company.ok) return company;
    profiles.push({ technician: mine.data, contractorName: company.name });
  }
  const extra = options.claimable === true ? { claimable } : {};
  return {
    ok: true,
    status: 200,
    replayed: false,
    correlationId,
    data:
      profiles.length === 0
        ? { kind: 'none', userId: memberships.data.user_id, ...extra }
        : { kind: 'profiles', userId: memberships.data.user_id, profiles, ...extra },
  };
}

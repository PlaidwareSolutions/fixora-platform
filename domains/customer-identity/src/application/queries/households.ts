import type { Database } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';

import { declareIdentityPermission } from '../commands/permission.js';
import { readQueryPathId } from './query-support.js';
import { IDENTITY_HOUSEHOLD_NOT_FOUND } from '../../domain/errors/identity-errors.js';
import { householdRepository } from '../../infrastructure/repositories/household-repository.js';

/**
 * `GetHousehold` and `ListHouseholdMembers` (FIX-ID-002 decision D2; OD-ID-005-01): authorised at
 * the route against the household (`household.read`, `household-member.list`, resource type
 * `household`; owners and members view). Only active memberships are listed, in the R20 promotion
 * order (start, then id). Household roles cross as opaque strings (ADR-0012 R10). An unknown
 * household is `IDENTITY_HOUSEHOLD_NOT_FOUND`; hiding a resource as 404 is FIX-ID-005's.
 */

export const HOUSEHOLD_READ = declareIdentityPermission({
  key: 'household.read',
  resourceType: 'household',
  description: 'Read a household one belongs to (GetHousehold).',
});

export const HOUSEHOLD_MEMBER_LIST = declareIdentityPermission({
  key: 'household-member.list',
  resourceType: 'household',
  description: 'List the members of a household one belongs to (ListHouseholdMembers).',
});

export interface HouseholdDto {
  readonly household_id: string;
  readonly version: number;
  readonly created_at: string;
  readonly active_member_count: number;
}

export interface HouseholdMemberDto {
  readonly household_member_id: string;
  readonly user_id: string;
  readonly household_role: string;
  readonly started_at: string;
}

export interface HouseholdMembersDto {
  readonly household_id: string;
  readonly members: readonly HouseholdMemberDto[];
}

async function loadHousehold(database: Database, householdId: unknown) {
  const id = readQueryPathId(householdId, 'household_id');
  const aggregate = await database.transaction((tx) => householdRepository.loadHousehold(tx, id));
  if (aggregate === undefined) throw new AppError(IDENTITY_HOUSEHOLD_NOT_FOUND);
  return aggregate;
}

export async function getHousehold(database: Database, householdId: string): Promise<HouseholdDto> {
  const { household, members } = await loadHousehold(database, householdId);
  return Object.freeze({
    household_id: household.id,
    version: household.version,
    created_at: household.createdAt.toISOString(),
    active_member_count: members.filter((member) => member.endedAt === null).length,
  });
}

export async function listHouseholdMembers(
  database: Database,
  householdId: string,
): Promise<HouseholdMembersDto> {
  const { household, members } = await loadHousehold(database, householdId);
  return Object.freeze({
    household_id: household.id,
    members: Object.freeze(
      members
        .filter((member) => member.endedAt === null)
        .map((member) =>
          Object.freeze({
            household_member_id: member.id,
            user_id: member.userId,
            household_role: member.householdRole,
            started_at: member.startedAt.toISOString(),
          }),
        ),
    ),
  });
}

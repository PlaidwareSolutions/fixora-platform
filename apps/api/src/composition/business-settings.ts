import { relaxesProductionRules } from '@fixora/domain-trust-risk';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  type SettingStaffGrants,
  createSettingCommands,
  createSettingReads,
  createSupportContactSource,
} from '@fixora/platform-business-settings';

import {
  BUSINESS_SETTING_DECIDE,
  BUSINESS_SETTING_DRAFT,
  type BusinessSettingRoutesOptions,
} from '../routes/business-settings.js';
import type { StaffGrantChecks } from './feature-flags.js';

/**
 * The business settings of `fixora-api` (FIX-MGMT-008 Part 2, ADR-0024). The lists read on the pool
 * they are given; the commands run in the request transaction. A placeholder counts only where the
 * Production rules are relaxed (Development and Staging; anything else is Production).
 */
export function composeSettingStaffGrants(staffGrants: StaffGrantChecks): SettingStaffGrants {
  return Object.freeze({
    lockDeciderGrant: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, BUSINESS_SETTING_DECIDE),
    drafterStillEligible: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, BUSINESS_SETTING_DRAFT),
  });
}

export function composeBusinessSettingRoutes(options: {
  readonly database: Database;
  readonly staffGrants: StaffGrantChecks;
  readonly environment: unknown;
  /** How long the public contact is kept; the package's own time by default. For tests. */
  readonly contactTtlMs?: number;
}): BusinessSettingRoutesOptions {
  const { database } = options;
  const placeholdersPermitted = relaxesProductionRules(options.environment);
  const contact = createSupportContactSource({
    database,
    placeholdersPermitted,
    ...(options.contactTtlMs === undefined ? {} : { ttlMs: options.contactTtlMs }),
  });
  return Object.freeze({
    list: createSettingReads({ database, placeholdersPermitted }).list,
    supportContact: contact.read,
    commands: createSettingCommands({
      staffGrants: composeSettingStaffGrants(options.staffGrants),
      placeholdersPermitted,
    }),
  });
}

import {
  type FlagCatalog,
  type FlagDefinition,
  type FlagSource,
  createFlagCatalog,
} from '@fixora/platform-feature-flags';
import {
  type FlagStaffGrants,
  createFlagCommands,
  createFlagReads,
  createPostgresFlagSource,
} from '@fixora/platform-feature-flags/store';
import type { Database, Transaction } from '@fixora/platform-database';
import type { PermissionDefinition } from '@fixora/platform-auth';

import {
  FEATURE_FLAG_DECIDE,
  FEATURE_FLAG_PROPOSE,
  type FeatureFlagRoutesOptions,
} from '../routes/feature-flags.js';

/**
 * The feature flag composition of `fixora-api` (FIX-PLAT-010 D-4, D-5, D-12). The catalog is built
 * once from the declarations the process carries, before anything opens, so a duplicate or a
 * non-`defineFlag` entry refuses the start. The PostgreSQL source reads on the decision pool (a
 * handler that resolves a flag may hold a request transaction, ADR-0011 P1) with cached reads, and
 * is off when the store cannot be read. The routes' list reads on the request pool in its own
 * transaction; the commands run in the request transaction the pipeline opens.
 */

export function composeFlagCatalog(definitions: readonly FlagDefinition[]): FlagCatalog {
  return createFlagCatalog(definitions);
}

export function composeFlagSource(options: {
  readonly decisionDatabase: Database;
  readonly catalog: FlagCatalog;
}): FlagSource {
  return createPostgresFlagSource({
    database: options.decisionDatabase,
    catalog: options.catalog,
  });
}

/**
 * The Customer & Identity staff-grant check (`application.staffGrants`, FIX-PLAT-010 D-16), bound
 * here to the two flag permissions: the flag package reads no identity table (ADR-0012 R11).
 */
export interface StaffGrantChecks {
  readonly lockActiveStaffGrant: (
    tx: Transaction,
    userId: string,
    permission: PermissionDefinition,
  ) => Promise<boolean>;
}

/**
 * The flag store's `FlagStaffGrants` port over Customer & Identity's check: the approver's grant of
 * `feature-flag.decide`, the proposer's of `feature-flag.propose` (D-16).
 */
export function composeFlagStaffGrants(staffGrants: StaffGrantChecks): FlagStaffGrants {
  return Object.freeze({
    lockApproverGrant: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, FEATURE_FLAG_DECIDE),
    proposerStillEligible: (tx: Transaction, userId: string) =>
      staffGrants.lockActiveStaffGrant(tx, userId, FEATURE_FLAG_PROPOSE),
  });
}

export function composeFeatureFlagRoutes(options: {
  readonly database: Database;
  readonly catalog: FlagCatalog;
  readonly staffGrants: StaffGrantChecks;
}): FeatureFlagRoutesOptions {
  const reads = createFlagReads({ database: options.database, catalog: options.catalog });
  return Object.freeze({
    listFeatureFlags: () => reads.listFeatureFlags(),
    commands: createFlagCommands({
      catalog: options.catalog,
      staffGrants: composeFlagStaffGrants(options.staffGrants),
    }),
  });
}

import {
  type FlagCatalog,
  type FlagDefinition,
  type FlagSource,
  createFlagCatalog,
} from '@fixora/platform-feature-flags';
import {
  createFlagCommands,
  createFlagReads,
  createPostgresFlagSource,
} from '@fixora/platform-feature-flags/store';
import type { Database } from '@fixora/platform-database';

import type { FeatureFlagRoutesOptions } from '../routes/feature-flags.js';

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

export function composeFeatureFlagRoutes(options: {
  readonly database: Database;
  readonly catalog: FlagCatalog;
}): FeatureFlagRoutesOptions {
  const reads = createFlagReads({ database: options.database, catalog: options.catalog });
  return Object.freeze({
    listFeatureFlags: () => reads.listFeatureFlags(),
    commands: createFlagCommands({ catalog: options.catalog }),
  });
}

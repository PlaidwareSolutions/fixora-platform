import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import type { LogSink } from '@fixora/platform-observability';

import { connectTestDatabase } from '../infrastructure/repositories/diagnosis.test-support.js';

/**
 * The suite lifecycle of the FIX-DIAG-001 integration tests. It lives under `src/test-support/`,
 * the repository's place for test helpers that import a `/testing` entry (the lint rule exempts it).
 */
export interface TestHandle {
  readonly database: Database;
  readonly admin: DatabaseTestAdmin;
}

/** The marker-guarded reset every suite starts with: bundled migrations applied to an empty database. */
export async function openTestDatabase(sink?: LogSink): Promise<TestHandle> {
  const database = connectTestDatabase(sink);
  const admin = createDatabaseTestAdmin(database, {
    applyBundledMigrations: true,
    tables: BUNDLED_MIGRATION_TABLES,
    functions: BUNDLED_MIGRATION_FUNCTIONS,
  });
  await admin.assertDedicated();
  await admin.tearDown();
  await admin.setUp();
  return { database, admin };
}

export async function closeTestDatabase(handle: TestHandle | undefined): Promise<void> {
  try {
    await handle?.admin.tearDown();
  } finally {
    await handle?.database.close();
  }
}

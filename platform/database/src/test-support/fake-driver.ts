import type { Driver, DriverConnection, DriverResult } from '../driver.js';

/**
 * A driver fake for the unit tests: no I/O. It understands the statements this package issues
 * (the schema baseline, verification, ping, and since FIX-DATA-002 the advisory lock, the ledger
 * and the migration files themselves) and keeps schema, ledger and lock state with transaction
 * semantics (BEGIN / COMMIT / ROLLBACK), recording every statement, so provisioning, migration
 * ordering, rollback, drift and locking are proven without a server. Any other statement is
 * recorded and succeeds, standing in for a migration's SQL. Never exported from the package
 * (FIX-DATA-001 S-6, FIX-DATA-002 S-18).
 */
export interface FakeLedgerRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export interface FakeDriverOptions {
  /** Schemas that already exist. */
  readonly schemas?: readonly string[];
  /** Whether the ledger table already exists; implied by `ledger`. */
  readonly ledgerExists?: boolean;
  /** Ledger rows that already exist. */
  readonly ledger?: readonly FakeLedgerRow[];
  /** Another session holds the advisory lock: `pg_try_advisory_lock` returns false. */
  readonly lockHeld?: boolean;
  /** `pg_advisory_unlock` reports false (the lock was not held by this session). */
  readonly unlockReportsFalse?: boolean;
  /** Thrown by `connect()`. */
  readonly connectError?: Error;
  /** Thrown by `query()` for a matching statement: the n-th match (1-based, default 1) or every match. */
  readonly failOn?: {
    readonly statement: RegExp;
    readonly occurrence?: number | 'every';
    readonly error: Error;
  };
  /** Thrown by `end()`. */
  readonly endError?: Error;
}

export interface FakeDriver extends Driver {
  readonly statements: string[];
  readonly parameters: (readonly unknown[] | undefined)[];
  readonly schemas: Set<string>;
  /** Committed ledger rows, in insertion order. */
  readonly ledger: FakeLedgerRow[];
  /** Committed free-text statements (migration SQL), in execution order. */
  readonly applied: string[];
  readonly releases: boolean[];
  ledgerExists: boolean;
  /** Whether this fake's session holds the advisory lock right now. */
  lockHeldBySession: boolean;
  ended: number;
  connections: number;
}

const CREATE_SCHEMA = /^CREATE SCHEMA IF NOT EXISTS "([a-z_]+)"$/;
const SELECT_SCHEMATA =
  /^SELECT schema_name FROM information_schema\.schemata WHERE schema_name = ANY\(\$1::text\[\]\)$/;
const TRY_LOCK = /^SELECT pg_try_advisory_lock\(\$1, \$2\) AS locked$/;
const UNLOCK = /^SELECT pg_advisory_unlock\(\$1, \$2\) AS unlocked$/;
const LEDGER_EXISTS = /^SELECT to_regclass\('platform\.schema_versions'\) IS NOT NULL AS present$/;
const CREATE_LEDGER = 'CREATE TABLE IF NOT EXISTS "platform"."schema_versions" (';
const SELECT_LEDGER =
  /^SELECT version, name, checksum FROM "platform"\."schema_versions" ORDER BY version$/;
const INSERT_LEDGER =
  /^INSERT INTO "platform"\."schema_versions" \(version, name, checksum\) VALUES \(\$1, \$2, \$3\)$/;

export function createFakeDriver(options: FakeDriverOptions = {}): FakeDriver {
  const schemas = new Set(options.schemas ?? []);
  const ledger: FakeLedgerRow[] = [...(options.ledger ?? [])];
  const applied: string[] = [];
  const statements: string[] = [];
  const parameters: (readonly unknown[] | undefined)[] = [];
  const releases: boolean[] = [];
  let pending: {
    schemas: Set<string>;
    ledger: FakeLedgerRow[];
    applied: string[];
    ledgerExists: boolean;
  } | null = null;
  let matched = 0;

  const driver: FakeDriver = {
    statements,
    parameters,
    schemas,
    ledger,
    applied,
    releases,
    ledgerExists:
      options.ledgerExists ?? (options.ledger !== undefined && options.ledger.length > 0),
    lockHeldBySession: false,
    ended: 0,
    connections: 0,
    async connect(): Promise<DriverConnection> {
      if (options.connectError !== undefined) throw options.connectError;
      driver.connections += 1;
      await Promise.resolve();
      return {
        async query(text, values) {
          await Promise.resolve();
          return run(text, values);
        },
        release(discard) {
          releases.push(discard === true);
        },
      };
    },
    async end(): Promise<void> {
      await Promise.resolve();
      if (options.endError !== undefined) throw options.endError;
      driver.ended += 1;
    },
  };

  const view = () => pending ?? { schemas, ledger, applied, ledgerExists: driver.ledgerExists };

  const run = (text: string, values?: readonly unknown[]): DriverResult => {
    statements.push(text);
    parameters.push(values);
    const { failOn } = options;
    if (failOn?.statement.test(text)) {
      matched += 1;
      const occurrence = failOn.occurrence ?? 1;
      if (occurrence === 'every' || matched === occurrence) throw failOn.error;
    }
    if (text === 'BEGIN') {
      pending = {
        schemas: new Set(schemas),
        ledger: [...ledger],
        applied: [...applied],
        ledgerExists: driver.ledgerExists,
      };
      return { rows: [] };
    }
    if (text === 'COMMIT') {
      if (pending) {
        for (const name of pending.schemas) schemas.add(name);
        ledger.splice(0, ledger.length, ...pending.ledger);
        applied.splice(0, applied.length, ...pending.applied);
        driver.ledgerExists = pending.ledgerExists;
      }
      pending = null;
      return { rows: [] };
    }
    if (text === 'ROLLBACK') {
      pending = null;
      return { rows: [] };
    }
    if (text === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
    if (TRY_LOCK.test(text)) {
      if (options.lockHeld === true) return { rows: [{ locked: false }] };
      driver.lockHeldBySession = true;
      return { rows: [{ locked: true }] };
    }
    if (UNLOCK.test(text)) {
      const held = driver.lockHeldBySession;
      driver.lockHeldBySession = false;
      return { rows: [{ unlocked: options.unlockReportsFalse === true ? false : held }] };
    }
    const create = CREATE_SCHEMA.exec(text);
    if (create?.[1] !== undefined) {
      view().schemas.add(create[1]);
      return { rows: [] };
    }
    if (SELECT_SCHEMATA.test(text)) {
      const wanted = values?.[0];
      const names = Array.isArray(wanted) ? (wanted as unknown[]) : [];
      const visible = view().schemas;
      return {
        rows: names
          .filter((name): name is string => typeof name === 'string' && visible.has(name))
          .map((name) => ({ schema_name: name })),
      };
    }
    if (LEDGER_EXISTS.test(text)) return { rows: [{ present: view().ledgerExists }] };
    if (text.startsWith(CREATE_LEDGER)) {
      if (pending) pending.ledgerExists = true;
      else driver.ledgerExists = true;
      return { rows: [] };
    }
    if (SELECT_LEDGER.test(text)) {
      if (!view().ledgerExists)
        throw new Error('relation "platform.schema_versions" does not exist');
      return {
        rows: [...view().ledger]
          .sort((a, b) => a.version - b.version)
          .map((row) => ({ version: row.version, name: row.name, checksum: row.checksum })),
      };
    }
    if (INSERT_LEDGER.test(text)) {
      const current = view();
      if (!current.ledgerExists)
        throw new Error('relation "platform.schema_versions" does not exist');
      const [version, name, checksum] = values ?? [];
      if (typeof version !== 'number' || typeof name !== 'string' || typeof checksum !== 'string') {
        throw new Error('fake driver: ledger insert parameters have the wrong shape');
      }
      if (current.ledger.some((row) => row.version === version)) {
        throw new Error('duplicate key value violates unique constraint "schema_versions_pkey"');
      }
      current.ledger.push({ version, name, checksum });
      return { rows: [] };
    }
    view().applied.push(text);
    return { rows: [] };
  };

  return driver;
}

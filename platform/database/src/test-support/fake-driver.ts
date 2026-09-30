import type { Driver, DriverConnection, DriverResult } from '../driver.js';

/**
 * A driver fake for the unit tests: no I/O. It understands exactly the statements this package
 * issues, keeps a schema set with transaction semantics (BEGIN / COMMIT / ROLLBACK) and records
 * every statement, so provisioning, idempotency, rollback and verification are proven without a
 * server. Never exported from the package (FIX-DATA-001 S-6).
 */
export interface FakeDriverOptions {
  /** Schemas that already exist. */
  readonly schemas?: readonly string[];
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
  readonly releases: boolean[];
  ended: number;
  connections: number;
}

const CREATE_SCHEMA = /^CREATE SCHEMA IF NOT EXISTS "([a-z_]+)"$/;
const SELECT_SCHEMATA =
  /^SELECT schema_name FROM information_schema\.schemata WHERE schema_name = ANY\(\$1::text\[\]\)$/;

export function createFakeDriver(options: FakeDriverOptions = {}): FakeDriver {
  const schemas = new Set(options.schemas ?? []);
  const statements: string[] = [];
  const parameters: (readonly unknown[] | undefined)[] = [];
  const releases: boolean[] = [];
  let pending: Set<string> | null = null;
  let matched = 0;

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
      pending = new Set(schemas);
      return { rows: [] };
    }
    if (text === 'COMMIT') {
      if (pending) for (const name of pending) schemas.add(name);
      pending = null;
      return { rows: [] };
    }
    if (text === 'ROLLBACK') {
      pending = null;
      return { rows: [] };
    }
    if (text === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
    const create = CREATE_SCHEMA.exec(text);
    if (create?.[1] !== undefined) {
      (pending ?? schemas).add(create[1]);
      return { rows: [] };
    }
    if (SELECT_SCHEMATA.test(text)) {
      const wanted = values?.[0];
      const names = Array.isArray(wanted) ? (wanted as unknown[]) : [];
      const visible = pending ?? schemas;
      return {
        rows: names
          .filter((name): name is string => typeof name === 'string' && visible.has(name))
          .map((name) => ({ schema_name: name })),
      };
    }
    throw new Error(`fake driver does not understand: ${text}`);
  };

  const driver: FakeDriver = {
    statements,
    parameters,
    schemas,
    releases,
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
  return driver;
}

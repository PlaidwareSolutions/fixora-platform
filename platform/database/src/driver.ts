/**
 * The internal seam between this package and the PostgreSQL driver. Not exported from the package:
 * it exists so the schema baseline can be exercised without a server (`test-support/`) and so the
 * driver stays replaceable behind `platform/database`. It is deliberately not a general query
 * abstraction; typed access, transactions and repositories are FIX-DATA-003's.
 */
export type DriverRow = Readonly<Record<string, unknown>>;

export interface DriverResult {
  readonly rows: readonly DriverRow[];
}

/** One checked-out connection; statements issued through it run in order on that connection. */
export interface DriverConnection {
  query(text: string, values?: readonly unknown[]): Promise<DriverResult>;
  /** Returns the connection to the pool; `discard` destroys it instead (its state is unknown). */
  release(discard?: boolean): void;
}

export interface Driver {
  /** Checks out a connection; connects lazily on first use. */
  connect(): Promise<DriverConnection>;
  /** Closes every connection. */
  end(): Promise<void>;
}

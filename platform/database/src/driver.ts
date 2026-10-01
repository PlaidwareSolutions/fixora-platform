/**
 * The internal seam between this package and the PostgreSQL driver. Not exported from the package:
 * it exists so the schema baseline, the migration runner and the transaction foundation can be
 * exercised without a server (`test-support/`) and so the driver stays replaceable behind
 * `platform/database`. It is deliberately not a general query abstraction: the public transaction
 * API of FIX-DATA-003 (`src/transaction/`) is built over it and hides it completely.
 */
export type DriverRow = Readonly<Record<string, unknown>>;

export interface DriverResult {
  readonly rows: readonly DriverRow[];
  /**
   * Rows affected by `INSERT`, `UPDATE` or `DELETE`, or returned by `SELECT` (FIX-DATA-003 S-7);
   * the `pg` adapter always reports it, absent or `0` means the driver knows no count. The
   * expected-version primitive of FIX-API-004 reads it. Optional so that the seam extension
   * stays compatible with every earlier caller and test of the seam.
   */
  readonly rowCount?: number;
  /** The command tag PostgreSQL reported (`COMMIT`, `ROLLBACK`, `INSERT`, ...), when known. */
  readonly command?: string;
}

/** One checked-out connection; statements issued through it run in order on that connection. */
export interface DriverConnection {
  /**
   * Runs one statement. A rejection from a real driver is always a `DriverQueryError` (the `pg`
   * adapter translates every failure); a fake may reject with anything a test configures.
   */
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

/**
 * How a statement failed, as far as the seam can tell: `connection` when the transport failed or
 * PostgreSQL reported a connection-class condition (the session is unusable and, during `COMMIT`,
 * the outcome is unknown); `statement` when PostgreSQL rejected the statement itself and the
 * session is intact.
 */
export type DriverFailureKind = 'connection' | 'statement';

export interface DriverQueryErrorOptions {
  readonly kind: DriverFailureKind;
  /** The five-character SQLSTATE PostgreSQL reported, when it reported one. */
  readonly sqlstate?: string | undefined;
  /** Identifiers PostgreSQL attached to the condition (a constraint violation names them). */
  readonly constraint?: string | undefined;
  readonly schema?: string | undefined;
  readonly table?: string | undefined;
  /** The original driver error, kept for the server-side diagnostic path only. */
  readonly cause: unknown;
}

const FIXED_MESSAGE: Readonly<Record<DriverFailureKind, string>> = Object.freeze({
  connection: 'the database connection failed while a statement was running',
  statement: 'the database rejected a statement',
});

/**
 * The driver-neutral failure of one statement (FIX-DATA-003 approved decision S-7). It retains
 * the classification and PostgreSQL's identifiers internally, for the transaction foundation's
 * error normalisation and for a server-side diagnostic path no requirement owns yet; the original
 * error stays on `cause`. Its message is fixed text and never provider text, so it is safe
 * wherever an error message might be read. Nothing here ever reaches `AppError.details`, a log
 * line or a client: PostgreSQL's `detail` and `hint`, which can carry key values, are not retained
 * at all.
 */
export class DriverQueryError extends Error {
  override readonly name = 'DriverQueryError';
  readonly kind: DriverFailureKind;
  readonly sqlstate: string | undefined;
  readonly constraint: string | undefined;
  readonly schema: string | undefined;
  readonly table: string | undefined;

  constructor(options: DriverQueryErrorOptions) {
    super(FIXED_MESSAGE[options.kind], { cause: options.cause });
    this.kind = options.kind;
    this.sqlstate = options.sqlstate;
    this.constraint = options.constraint;
    this.schema = options.schema;
    this.table = options.table;
  }
}

export function isDriverQueryError(value: unknown): value is DriverQueryError {
  return value instanceof DriverQueryError;
}

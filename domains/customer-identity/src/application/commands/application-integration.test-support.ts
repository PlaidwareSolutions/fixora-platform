import { randomUUID } from 'node:crypto';

import type { AuthIdentity } from '@fixora/platform-auth';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  type MemorySink,
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { createOutbox } from '@fixora/platform-outbox';

import { IDENTITY, TEST_SYSTEM_ACTORS, TEST_SYSTEM_ACTOR_ID } from './application.test-support.js';
import {
  type CustomerIdentityApplication,
  type PrivacyExportRuntime,
  createCustomerIdentityApplication,
} from '../../contracts/application.js';

/**
 * Shared support of the FIX-ID-002 application integration suites (decisions D6, D10, D15): the
 * application composed over the recording database of `@fixora/platform-database/testing` with the
 * test system actor, a command runner that returns what the transaction wrote, and helpers that
 * bring a fresh user to a status through the commands themselves. Test-only: excluded from the
 * build; it imports no `/testing` entry, so each suite keeps its own lifecycle (the FIX-ID-001
 * pattern) and passes the recording database in.
 */

/** What a suite's `recordTransactionWrites` wrapper offers; structural, so no `/testing` import. */
export interface WriteRecorder extends Database {
  readonly writes: readonly {
    readonly tables: readonly string[];
    readonly schemas: readonly string[];
  }[];
  clearWrites(): void;
}

export interface Harness {
  readonly app: CustomerIdentityApplication;
  readonly sink: MemorySink;
  /**
   * Runs `fn` in one recorded transaction under a request context and returns its value with the
   * tables that transaction wrote; a rejection is returned as `error` with the writes of the
   * attempt (none commit).
   */
  readonly run: <T>(fn: (tx: Transaction) => Promise<T>) => Promise<Ran<T>>;
}

export type Ran<T> =
  | { readonly ok: true; readonly value: T; readonly tables: readonly string[] }
  | { readonly ok: false; readonly error: unknown; readonly tables: readonly string[] };

const repositoryRoot = findRepositoryRoot(process.cwd());
if (repositoryRoot === undefined) throw new Error('the repository root was not found');
/** The loaded event contracts, once per suite (FIX-ID-004 D6). */
export const EVENT_CONTRACTS = loadEventContracts({ repositoryRoot });

export interface HarnessOptions {
  /** FIX-ID-007: the test-only organization invitation lifetime (OD-W3-08 has no value in code). */
  readonly organizationInvitationLifetimeMs?: number;
  /** A controllable clock for expiry. */
  readonly clock?: () => Date;
  /** FIX-ID-006 Part C: the export storage; absent, the export is unavailable (the production default). */
  readonly privacyExport?: PrivacyExportRuntime;
  /** FIX-ID-010: a test wording for `voice_input`; absent, it is not offered (the shipped state). */
  readonly voiceInputWordingVersion?: string;
}

export function createHarness(recording: WriteRecorder, options: HarnessOptions = {}): Harness {
  const sink = createMemorySink();
  const app = createCustomerIdentityApplication({
    database: recording,
    logger: createLogger({ identity: IDENTITY, sink, level: 'debug' }),
    telemetry: NOOP_TELEMETRY,
    // the real outbox over the repository's contracts, with the suites' registry (D6)
    outbox: createOutbox({ contracts: EVENT_CONTRACTS, registry: TEST_SYSTEM_ACTORS.registry }),
    systemActors: TEST_SYSTEM_ACTORS,
    ...(options.organizationInvitationLifetimeMs === undefined
      ? {}
      : { organizationInvitationLifetimeMs: options.organizationInvitationLifetimeMs }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.privacyExport === undefined ? {} : { privacyExport: options.privacyExport }),
    ...(options.voiceInputWordingVersion === undefined
      ? {}
      : { voiceInputWordingVersion: options.voiceInputWordingVersion }),
  });
  return {
    app,
    sink,
    async run<T>(fn: (tx: Transaction) => Promise<T>): Promise<Ran<T>> {
      recording.clearWrites();
      try {
        const value = await runWithContext(
          { correlation_id: randomUUID(), request_id: `request-${randomUUID()}` },
          () => recording.transaction(fn),
        );
        return { ok: true, value, tables: recording.writes.at(-1)?.tables ?? [] };
      } catch (error) {
        return { ok: false, error, tables: recording.writes.at(-1)?.tables ?? [] };
      }
    },
  };
}

/** The value of a run that must succeed. */
export function valueOf<T>(ran: Ran<T>): T {
  if (!ran.ok) throw new Error('expected the command to succeed', { cause: ran.error });
  return ran.value;
}

/** A fresh verified identity of the test provider. */
export function newIdentity(): AuthIdentity {
  return Object.freeze({ provider: 'test-provider', subject: `subject-${randomUUID()}` });
}

export const TEST_SYSTEM = Object.freeze({ type: 'system' as const, id: TEST_SYSTEM_ACTOR_ID });

export type ReachableStatus = 'PENDING_VERIFICATION' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';

/**
 * A fresh user brought to `status` through the commands: registered, verified by the test system
 * actor, suspended or closed by `admin` (an `ACTIVE` user acting as the privileged operator; the
 * route's authorisation is not under test here). Returns its id, identity and current version.
 */
export async function userAt(
  harness: Harness,
  status: ReachableStatus,
  admin?: string,
): Promise<{ readonly userId: string; readonly identity: AuthIdentity; readonly version: number }> {
  const { app, run } = harness;
  const identity = newIdentity();
  const registered = valueOf(await run((tx) => app.commands.registerUser(tx, { identity })));
  const userId = registered.data.user_id;
  let version = registered.data.version;
  if (status === 'PENDING_VERIFICATION') return { userId, identity, version };
  version = valueOf(
    await run((tx) =>
      app.commands.verifyUser(tx, { actor: TEST_SYSTEM, userId, expectedVersion: version }),
    ),
  ).data.version;
  if (status === 'ACTIVE') return { userId, identity, version };
  if (status === 'CLOSED') {
    version = valueOf(
      await run((tx) =>
        app.commands.closeOwnAccount(tx, {
          actor: { type: 'user', userId },
          body: { expected_version: version },
        }),
      ),
    ).data.version;
    return { userId, identity, version };
  }
  if (admin === undefined) throw new Error('userAt: SUSPENDED needs an admin');
  version = valueOf(
    await run((tx) =>
      app.commands.suspendUser(tx, {
        actor: { type: 'user', userId: admin },
        userId,
        body: { expected_version: version, reason: 'Fixture suspension' },
      }),
    ),
  ).data.version;
  return { userId, identity, version };
}

/** The `AppError` code of a failed run. */
export function codeOf(ran: Ran<unknown>): string | undefined {
  if (ran.ok) return undefined;
  const error = ran.error as { readonly code?: unknown };
  return typeof error.code === 'string' ? error.code : undefined;
}

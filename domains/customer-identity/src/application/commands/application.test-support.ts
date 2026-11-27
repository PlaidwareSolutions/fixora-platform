import { INSERT_AUDIT_EVENT_SQL } from '@fixora/platform-audit';
import type { QueryParam, QueryResult, QueryRow, Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, type SystemActorRegistry } from '@fixora/platform-events';
import {
  type MemorySink,
  type TelemetryRecord,
  createLogger,
  createMemorySink,
  createTelemetry,
} from '@fixora/platform-observability';
import type { Outbox, OutboxEventInput } from '@fixora/platform-outbox';

import {
  type CommandRuntime,
  type SystemActorsOverride,
  createCommandRuntime,
} from './command-support.js';
import type { IdentityStore } from './store.js';
import type { User, UserStatus } from '../../domain/aggregates/user-account.js';

/**
 * Shared support of the FIX-ID-002 application unit suites (decision D6): a fake `IdentityStore`
 * that records which members a command called and refuses any member a test did not provide, a
 * fake transaction that answers the audit insert, and a command runtime over a memory log sink and
 * a recording telemetry exporter. Test-only: excluded from the build by `tsconfig.build.json`.
 */

export const IDENTITY = Object.freeze({
  service_name: 'fixora-api',
  service_version: 'test',
  environment: 'development' as const,
});

export const AUDIT_ID = '00000000-0000-4000-8000-0000000a0d17';
export const USER_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
export const OTHER_USER_ID = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';
export const HOUSEHOLD_ID = '2c5f39cb-3fb2-42e3-994f-0127e4ddb538';
export const GRANT_ID = '3d6f4adc-4fc3-43f4-aa5f-0238f5eec649';
export const PROPERTY_ID = '4e7f5bed-5fd4-44f5-bb6f-0349f6ffd75a';
export const ROLE_ID = '5f8f6cfe-6fe5-45f6-8c7f-045af7ffe86b';
export const CONTEXT = Object.freeze({ correlation_id: 'fixture-command-correlation' });

/**
 * A test system actor, registered only in `TEST_REGISTRY` (never in `SYSTEM_ACTORS`). Since
 * FIX-ID-005 (D8) the test registry is the production registry plus this fixture, at the
 * production version, so the registration actor `customer-identity.registration` validates under
 * it and `retention-expiry` stays a registered actor no identity operation names.
 */
export const TEST_SYSTEM_ACTOR_ID = '7a9f8d0f-7ff6-46f7-9d8f-056b08fff97c';
export const TEST_REGISTRY: SystemActorRegistry = Object.freeze({
  version: SYSTEM_ACTORS.version,
  entries: Object.freeze([
    ...SYSTEM_ACTORS.entries,
    Object.freeze({
      key: 'fixture-identity-system',
      actor_id: TEST_SYSTEM_ACTOR_ID,
      kind: 'job' as const,
      owner: 'FIX-ID-002',
      since: 1,
      description: 'A test-only system actor of the FIX-ID-002 suites.',
    }),
  ]),
});

export const TEST_SYSTEM_ACTORS: SystemActorsOverride = Object.freeze({
  registry: TEST_REGISTRY,
  keys: Object.freeze({
    VerifyUser: Object.freeze(['fixture-identity-system']),
    GrantPropertyAccess: Object.freeze(['fixture-identity-system']),
    // FIX-ID-008: no production verifier exists (OD-ID-008-01); the suites verify as the fixture
    VerifyContactAddress: Object.freeze(['fixture-identity-system']),
  }),
});

export function userAt(status: UserStatus, version = 3, id = USER_ID): User {
  const at = new Date('2026-11-02T10:00:00.000Z');
  return Object.freeze({
    id,
    status,
    statusChangedAt: at,
    erasedAt: null,
    version,
    createdAt: at,
    updatedAt: at,
  });
}

interface Call {
  readonly sql: string;
  readonly params: readonly QueryParam[] | undefined;
}

/** A transaction that records every statement and answers each with one `audit_id` row. */
export function fakeTransaction() {
  const calls: Call[] = [];
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string, params?: readonly QueryParam[]) {
      calls.push({ sql, params });
      return Promise.resolve({
        rows: [{ audit_id: AUDIT_ID }],
        rowCount: 1,
      } as unknown as QueryResult<Row>);
    },
  };
  /** The audit inserts, each as its bind parameters in column order. */
  const audits = (): (readonly QueryParam[])[] =>
    calls.filter((call) => call.sql === INSERT_AUDIT_EVENT_SQL).map((call) => call.params ?? []);
  return { tx, calls, audits };
}

/** The serialised text of a JSON audit summary parameter. */
export function summary(param: QueryParam | undefined): unknown {
  const text = (param as unknown as { readonly text: string } | null)?.text;
  return text === undefined ? null : JSON.parse(text);
}

type StoreMember = keyof IdentityStore;

/**
 * A fake store: each member a test provides is recorded and run; any other member throws, so a
 * command that touches the store unexpectedly fails its test.
 */
export function fakeStore(provided: Partial<Record<StoreMember, (...args: never[]) => unknown>>) {
  const calls: { readonly member: StoreMember; readonly args: readonly unknown[] }[] = [];
  const names: readonly StoreMember[] = [
    'runVerifyUser',
    'runSuspendUser',
    'runReinstateUser',
    'runCloseAccount',
    'runCreateHousehold',
    'runGrantConsent',
    'runWithdrawConsent',
    'runAcceptTerms',
    'runSetCommunicationPreference',
    'runSetContactAddress',
    'runVerifyContactAddress',
    'runAssignRole',
    'runRevokeRole',
    'runCreateOrganizationInvitation',
    'runAcceptOrganizationInvitation',
    'runRevokeOrganizationInvitation',
    'runRemoveOrganizationMember',
    'runChangeOrganizationMemberRoles',
    'runExpireOrganizationInvitation',
    'listExpirableOrganizationInvitations',
    'runGrantPropertyAccess',
    'runRevokePropertyAccess',
    'lockRegistration',
    'findUserIdByIdentity',
    'createAccount',
    'addIdentityReference',
    'loadAccount',
    'findRoleByKey',
    'loadGrant',
    'findActiveGrant',
    'loadAssignmentFacts',
    'erasePersonalData',
    'forgetHttpRecordsOf',
    'listClosedUnerasedUsers',
    'recordDeletionRequest',
    'findOpenDeletionRequest',
    'findLatestDeletionRequest',
    'cancelDeletionRequest',
    'markDeletionRequestDue',
    'listDueDeletionRequests',
    'lockUserForDeletionRequest',
    'recordExportRequest',
    'findLatestReadyExport',
    'loadHousehold',
    'lockUsersForShare',
    'actorRefusal',
    'subjectRefusal',
  ];
  const store = Object.fromEntries(
    names.map((member) => [
      member,
      (...args: never[]) => {
        calls.push({ member, args });
        const implementation = provided[member];
        if (implementation === undefined) throw new Error(`unexpected store call ${member}`);
        return implementation(...args);
      },
    ]),
  ) as unknown as IdentityStore;
  return { store, calls, members: () => calls.map((call) => call.member) };
}

/**
 * A recording `Outbox` (FIX-ID-004 D6): the unit harness's fake transaction accepts only the audit
 * statement and its correlation is not a uuid, so a real outbox cannot run here; the inputs are
 * recorded in order instead and validated by the contract suite.
 */
export interface RecordingOutbox extends Outbox {
  readonly appended: OutboxEventInput[];
}

export function createRecordingOutbox(): RecordingOutbox {
  const appended: OutboxEventInput[] = [];
  return {
    appended,
    append(_tx, input) {
      appended.push(input);
      return Promise.resolve({} as never);
    },
  };
}

export interface TestRuntime {
  readonly runtime: CommandRuntime;
  readonly sink: MemorySink;
  readonly metrics: TelemetryRecord[];
  /** The events the commands appended (FIX-ID-004 D6). */
  readonly outbox: RecordingOutbox;
}

export function testRuntime(
  store: IdentityStore,
  systemActors?: SystemActorsOverride,
): TestRuntime {
  const sink = createMemorySink();
  const metrics: TelemetryRecord[] = [];
  const outbox = createRecordingOutbox();
  const runtime = createCommandRuntime({
    store,
    outbox,
    clock: () => new Date('2026-11-05T09:15:00.000Z'),
    logger: createLogger({ identity: IDENTITY, sink, level: 'debug' }),
    telemetry: createTelemetry({
      identity: IDENTITY,
      exporter: { export: (record) => metrics.push(record) },
    }),
    ...(systemActors === undefined ? {} : { systemActors }),
  });
  return { runtime, sink, metrics, outbox };
}

/** The domain log lines a runtime wrote. */
export function commandLines(sink: MemorySink) {
  return sink.records.filter((record) => record.message === 'identity command');
}

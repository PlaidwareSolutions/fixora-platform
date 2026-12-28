import {
  type ForwardedOperation,
  type StaffSessionLayer,
  createRedisSessionStore,
  createStaffSessionLayer,
} from '@fixora/platform-auth/staff-session';
import { defineSection, field, loadServerConfig } from '@fixora/platform-config';
import {
  createLogExporter,
  createLogger,
  createStdoutSink,
  createTelemetry,
} from '@fixora/platform-observability';
import {
  type RedisConfig,
  createRedisStore,
  redisKey,
  redisSection,
} from '@fixora/platform-queues/redis';
import {
  type StaffEdgeAccessGuard,
  createMisconfigurationLog,
  createRefusalLog,
  createStaffEdgeAccessGuard,
  heldStaffEdgeAccessGuard,
  staffEdgeAccessMisconfigured,
  staffEdgeAccessSection,
  staffEdgeAccessSettingsFrom,
} from '@fixora/platform-security/edge-access';

import { type StytchConfig, stytchSection, stytchSettingsFrom } from './config.js';
import { createStytchServerSignInProvider } from './sign-in.js';

/**
 * `@fixora/platform-auth-stytch/staff-app` (FIX-SEC-005 Part 2, P2-D1; OD-W8-28 A): the one server
 * composition of the staff backend-for-frontend that both staff applications (`operations-web`,
 * `management-web`) use, so neither keeps a copy. It holds the server-only configuration section, the
 * rule that keeps the provider-host override off every deployed service, the check of the provider's
 * keys, the composition of this vendor's server adapter with the vendor-neutral layer of
 * `@fixora/platform-auth/staff-session`, and the process-wide holder per application. Server-only;
 * logs only failed provider calls and session-store faults, by code; a misconfiguration throws naming keys, never values.
 */

const OWNER = 'FIX-SEC-005';

/** The server-only keys of a staff application's backend-for-frontend (D7, M10). Never browser-bound. */
export const staffAppSessionSection = defineSection('staff_session', {
  STAFF_APP_ORIGIN: field
    .string({
      description:
        'The exact public origin of this staff application (https; http only on loopback in development), for the CSRF origin check and the API base the browser calls',
      owner: OWNER,
    })
    .optional(),
  STAFF_PROVIDER_API_ORIGIN: field
    .string({
      description:
        "A local machine and the browser suite only: a loopback http origin that replaces the identity provider's API host; refused unless APP_ENV is development and the process is not on the hosting platform (no RAILWAY_ variable). Never set on a deployed service, Development included",
      owner: OWNER,
    })
    .optional(),
});

/**
 * The hosting platform's own runtime marker (review MINOR-1). Railway sets variables named
 * `RAILWAY_*` in every deployed service's environment (the manifests already rely on one,
 * `RAILWAY_GIT_COMMIT_SHA`, in every start command). The Development environment's deployed services
 * run with `APP_ENV=development`, so `APP_ENV` alone cannot tell a deployed process from a local one:
 * any non-empty `RAILWAY_*` variable marks the process as deployed. What it covers: every service on
 * the hosting platform the manifests describe. What it does not: a process on any other host with
 * `APP_ENV=development` and no `RAILWAY_*` variable is taken for a local one, so this check fails OPEN
 * there (re-review F2). The backstop is the adapter, which accepts the override only as `http` on a
 * loopback address, so the project secret can still only reach the vendor's hosts or the same machine.
 */
export const HOSTING_PLATFORM_MARKER_PREFIX = 'RAILWAY_';

export function runsOnHostingPlatform(source: Record<string, string | undefined>): boolean {
  return Object.entries(source).some(
    ([key, value]) =>
      key.startsWith(HOSTING_PLATFORM_MARKER_PREFIX) && value !== undefined && value !== '',
  );
}

export type StaffAppEnvironment = 'development' | 'staging' | 'production';

/** The section's two keys as loaded from a source. */
export interface StaffAppKeys {
  readonly STAFF_APP_ORIGIN?: string | undefined;
  readonly STAFF_PROVIDER_API_ORIGIN?: string | undefined;
}

/** Loads the section's keys; the caller validates `STAFF_APP_ORIGIN` with its other settings. */
export function loadStaffAppKeys(source: Record<string, string | undefined>): StaffAppKeys {
  return loadServerConfig({ source, sections: [staffAppSessionSection] }).config.staff_session;
}

/**
 * Refuses the provider-host override on any deployed service and outside `APP_ENV=development`
 * (M10, review MINOR-1). Called on every load, provider selected or not, so a deployed process that
 * carries the key refuses to start whatever else it is configured with.
 */
export function assertProviderOverrideAllowed(
  source: Record<string, string | undefined>,
  appEnv: StaffAppEnvironment,
  providerApiOrigin: string | undefined,
): void {
  if (
    providerApiOrigin !== undefined &&
    (appEnv !== 'development' || runsOnHostingPlatform(source))
  ) {
    throw new Error(
      'STAFF_PROVIDER_API_ORIGIN is refused on a deployed service and outside APP_ENV=development',
    );
  }
}

/** What a staff application's server needs to hold staff sessions (never sent to the browser). */
export interface StaffAppServerSettings {
  readonly appEnv: StaffAppEnvironment;
  /** This application's exact public origin (D6, D7). */
  readonly origin: string;
  /** The API origin the server calls. */
  readonly apiOrigin: string;
  readonly stytch: StytchConfig;
  readonly providerApiOrigin?: string;
  /**
   * The Redis the sessions live in (FIX-SEC-005 Part 3c, ADR-0022), present only when `REDIS_URL` is
   * set. Without it the sessions live in the process memory and a restart signs everyone out.
   */
  readonly redis?: RedisConfig;
}

export interface StaffAppServerSettingsInput {
  readonly source: Record<string, string | undefined>;
  readonly appEnv: StaffAppEnvironment;
  /** The application origin, already validated by the application's own settings. */
  readonly origin: string;
  /** The API origin, already validated by the application's own settings. */
  readonly apiOrigin: string;
  readonly providerApiOrigin?: string | undefined;
}

/**
 * The server settings with the identity provider selected: the override rule again, then the three
 * Stytch keys required together (a missing one names its key, never a value).
 */
export function staffAppServerSettings(input: StaffAppServerSettingsInput): StaffAppServerSettings {
  assertProviderOverrideAllowed(input.source, input.appEnv, input.providerApiOrigin);
  const stytch = loadServerConfig({ source: input.source, sections: [stytchSection] }).config
    .stytch;
  stytchSettingsFrom({ ...stytch, AUTH_PROVIDER: 'stytch' }, input.appEnv);
  // a blank value is no value (the platform's rule); a malformed one is refused here, naming the key
  const redisUrl = input.source.REDIS_URL;
  const redis =
    redisUrl === undefined || redisUrl.trim() === ''
      ? undefined
      : loadServerConfig({ source: input.source, sections: [redisSection] }).config.redis;
  return Object.freeze({
    appEnv: input.appEnv,
    origin: input.origin,
    apiOrigin: new URL(input.apiOrigin).origin,
    stytch,
    ...(input.providerApiOrigin === undefined
      ? {}
      : { providerApiOrigin: input.providerApiOrigin }),
    ...(redis === undefined ? {} : { redis }),
  });
}

/** An engineering bound, not policy: a session command waits this long before the layer answers 503. */
const REDIS_COMMAND_TIMEOUT_MS = 2000;

export interface StaffAppLayerInput {
  readonly settings: StaffAppServerSettings;
  /** The application's name (`operations-web`): the Redis key entity of its sessions. */
  readonly appName: string;
  /** The application's own `__Host-` cookie (D5). */
  readonly cookieName: string;
  /** The operations this application calls (D8). */
  readonly operations: readonly ForwardedOperation[];
  /** Test seam: one fetch for the provider and the API. */
  readonly fetch?: typeof fetch;
}

/** The vendor's server adapter composed with the vendor-neutral layer. */
export function createStaffAppLayer(input: StaffAppLayerInput): StaffSessionLayer {
  const { settings } = input;
  const identity = {
    service_name: input.appName,
    service_version: '0.0.0',
    environment: settings.appEnv,
  };
  const logger = createLogger({ identity, sink: createStdoutSink() });
  const provider = createStytchServerSignInProvider({
    logger,
    telemetry: createTelemetry({ identity, exporter: createLogExporter(logger) }),
    config: settings.stytch,
    appEnv: settings.appEnv,
    ...(settings.providerApiOrigin === undefined ? {} : { apiOrigin: settings.providerApiOrigin }),
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
  const store =
    settings.redis === undefined
      ? undefined
      : createRedisSessionStore({
          kv: createRedisStore({
            config: settings.redis,
            // the connection's failures are logged by code and description only, never the URL
            logger,
            commandTimeoutMs: REDIS_COMMAND_TIMEOUT_MS,
          }),
          keyFor: (id) =>
            redisKey(settings.appEnv, { purpose: 'session', entity: input.appName, id }),
        });
  return createStaffSessionLayer({
    ...(store === undefined ? {} : { store }),
    provider,
    origin: settings.origin,
    cookieName: input.cookieName,
    apiOrigin: settings.apiOrigin,
    operations: input.operations,
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
}

interface Held {
  readonly layer: StaffSessionLayer | undefined;
}

const APP_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * The process-wide layer of one application (M7): every route bundle of the process shares one
 * layer and so one session store, kept on `globalThis` under a key per application and built on first
 * use. A build that throws is not kept, so the next request tries again (and answers misconfigured).
 */
export function heldStaffAppLayer(
  appName: string,
  build: () => StaffSessionLayer | undefined,
): StaffSessionLayer | undefined {
  if (!APP_NAME.test(appName))
    throw new TypeError('heldStaffAppLayer: appName must be a short name');
  const key = Symbol.for(`fixora.${appName}.staff-session`);
  const holder = globalThis as unknown as Record<symbol, Held | undefined>;
  const held = holder[key] ?? { layer: build() };
  holder[key] = held;
  return held.layer;
}

/** The answer of a session or forwarder route when the layer is absent or misconfigured. */
export function staffAppLayerUnavailable(misconfigured: boolean): Response {
  return Response.json(misconfigured ? { status: 'misconfigured' } : { status: 'not_available' }, {
    status: misconfigured ? 503 : 404,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

/** Runs a layer step, answering for an absent or misconfigured layer without any detail. */
export async function withStaffAppLayer(
  layer: () => StaffSessionLayer | undefined,
  step: (layer: StaffSessionLayer) => Promise<Response>,
): Promise<Response> {
  let held: StaffSessionLayer | undefined;
  try {
    held = layer();
  } catch {
    return staffAppLayerUnavailable(true);
  }
  return held === undefined ? staffAppLayerUnavailable(false) : step(held);
}

/** Test seam of the staff applications' request hook tests: forgets an application's held guard. */
export { dropHeldStaffEdgeAccessGuard } from '@fixora/platform-security/edge-access';

const misconfigurationLogs = new Map<string, (error: unknown) => void>();
function misconfigurationLogOf(appName: string): (error: unknown) => void {
  let log = misconfigurationLogs.get(appName);
  if (log === undefined) {
    log = createMisconfigurationLog(appName, (line) => {
      process.stderr.write(`${line}\n`);
    });
    misconfigurationLogs.set(appName, log);
  }
  return log;
}

/**
 * The edge check of a staff application (FIX-SEC-005 Part 3; ADR-0015 decision 2), for its request
 * hook to run first on every request: the two `STAFF_EDGE_ACCESS_*` keys, the rule that a deployed
 * service without them answers nobody (the hosting platform's marker again, and every environment
 * but Development), and one guard per application for the process. A misconfiguration answers
 * closed, with no detail in the answer and one bounded error line in the log (keys, never values),
 * and is tried again on the next request.
 */
export function staffAppEdgeAccess(
  appName: string,
  headers: Headers,
  source: Record<string, string | undefined> = process.env,
): Promise<Response | undefined> {
  let guard: StaffEdgeAccessGuard;
  try {
    guard = heldStaffEdgeAccessGuard(appName, () => {
      const { config } = loadServerConfig({ source, sections: [staffEdgeAccessSection] });
      const settings = staffEdgeAccessSettingsFrom(config.staff_edge_access, {
        appEnv: config.runtime.APP_ENV,
        deployed: runsOnHostingPlatform(source),
      });
      return createStaffEdgeAccessGuard(settings, {
        onRefused: createRefusalLog(appName, (line) => {
          process.stderr.write(`${line}\n`);
        }),
      });
    });
  } catch (error) {
    misconfigurationLogOf(appName)(error);
    return Promise.resolve(staffEdgeAccessMisconfigured());
  }
  return guard(headers);
}

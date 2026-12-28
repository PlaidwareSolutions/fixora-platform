/**
 * The build identity of the technician app (FIX-TECH-015 D9, the FIX-HO-018 D9 copy; Client Experience Standard section 11):
 * app name, version, build id, deploy time and the API contract range this build was generated
 * against. Pure; the server derives it (`server-identity.ts`) and the browser receives it in the
 * settings. None of it is secret: the version and build id already travel on every API request.
 * Every field is constant for a build: nothing here moves when the process restarts (review M1, m3).
 */

export const APP_NAME = 'technician-web';

/**
 * The contract range this client speaks: every operation of `@fixora/api-client` is under `/api/v1`
 * and `contracts/api/openapi.yaml` is version 1.x (pinned by `identity.test.ts`). A breaking
 * contract is a new major and a new range.
 */
export const SUPPORTED_API_CONTRACT_RANGE = '>=1.0.0 <2.0.0';

/**
 * The service worker switch (FIX-TECH-015 D10, the ops fallback of FIX-HO-018 D10). `false` and a deploy: `/sw.js`
 * serves a worker that takes over at once (it skips waiting, unlike a normal build), deletes this
 * app's caches, intercepts nothing and unregisters itself. That happens on the browser's own update
 * check (any navigation), so it works even when a broken worker stops the page's scripts from
 * running; a page that does run also unregisters any registration it finds. Never a runtime flag
 * (no flag store, owner 2026-11-02). Switch off with the newest build only, never an older one: a page
 * load removes stored work its build does not know (`local-state.ts`; plan 9.9).
 */
export const SERVICE_WORKER_ENABLED = true;

export interface BuildIdentity {
  readonly appName: string;
  readonly appVersion: string;
  readonly buildId: string;
  /**
   * ISO-8601: when this build was made (`next build`, which runs in the deployment on Railway).
   * Constant for the build; never the process start time (review m3).
   */
  readonly deployedAt: string;
  readonly supportedApiContractRange: string;
}

const TOKEN = /^[A-Za-z0-9._:+/-]{1,128}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * The API's grammar for `x-fixora-client-version` and `x-fixora-build-id`
 * (`VERSION_TOKEN` in `apps/api/src/http/client-headers.ts`; an app cannot import another app, so
 * it is repeated here and `identity.test.ts` fails when the two differ).
 */
export const API_VERSION_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

const NEXT_BUILD_ID = /^[A-Za-z0-9_-]{1,63}$/;

/**
 * The build id this app reports (review m4): `b` followed by Next's build id. Next's id is a
 * nanoid that may start with `_` or `-`, which the API's header grammar refuses (it would silently
 * drop the build id from its logs); the prefix makes every id start with a letter. The same value
 * is used for the API header, `/version` and the worker, so they always agree. Undefined when
 * there is no build id (tests, `next dev` before a build) or it is not Next's shape.
 */
export function reportedBuildId(nextBuildId: string | undefined): string | undefined {
  return nextBuildId !== undefined && NEXT_BUILD_ID.test(nextBuildId)
    ? `b${nextBuildId}`
    : undefined;
}

/** A header-safe token or `unknown`: the identity never carries free text. */
export function safeToken(value: string | undefined): string {
  return value !== undefined && TOKEN.test(value) ? value : 'unknown';
}

export function buildIdentityFrom(input: {
  readonly version: string | undefined;
  readonly buildId: string | undefined;
  readonly deployedAt: string | undefined;
}): BuildIdentity {
  return Object.freeze({
    appName: APP_NAME,
    appVersion: safeToken(input.version),
    buildId: safeToken(reportedBuildId(input.buildId)),
    deployedAt:
      input.deployedAt !== undefined && ISO.test(input.deployedAt) ? input.deployedAt : 'unknown',
    supportedApiContractRange: SUPPORTED_API_CONTRACT_RANGE,
  });
}

/** The identity the browser settings carry (`ClientSettings.client` and `.release`). */
export function identityOfSettings(settings: {
  readonly client: { readonly app: string; readonly version: string; readonly buildId: string };
  readonly release: { readonly deployedAt: string; readonly apiContractRange: string };
}): BuildIdentity {
  return Object.freeze({
    appName: settings.client.app,
    appVersion: settings.client.version,
    buildId: settings.client.buildId,
    deployedAt: settings.release.deployedAt,
    supportedApiContractRange: settings.release.apiContractRange,
  });
}

/**
 * What the worker script embeds (review M1): the build only. A restart of the same build serves
 * byte-identical bytes, so the browser sees no update; a new build or version always differs.
 */
export function workerIdentityDocument(identity: BuildIdentity): Readonly<Record<string, string>> {
  return Object.freeze({
    app_name: identity.appName,
    app_version: identity.appVersion,
    build_id: identity.buildId,
  });
}

/** The wire names of section 11, for `/version`. */
export function identityDocument(identity: BuildIdentity): Readonly<Record<string, string>> {
  return Object.freeze({
    app_name: identity.appName,
    app_version: identity.appVersion,
    build_id: identity.buildId,
    deployed_at: identity.deployedAt,
    supported_api_contract_range: identity.supportedApiContractRange,
  });
}

/**
 * The build identity of the homeowner app (FIX-HO-018 D9; Client Experience Standard section 11):
 * app name, version, build id, deploy time and the API contract range this build was generated
 * against. Pure; the server derives it (`server-identity.ts`) and the browser receives it in the
 * settings. None of it is secret: the version and build id already travel on every API request.
 */

export const APP_NAME = 'homeowner-web';

/**
 * The contract range this client speaks: every operation of `@fixora/api-client` is under `/api/v1`
 * and `contracts/api/openapi.yaml` is version 1.x (pinned by `identity.test.ts`). A breaking
 * contract is a new major and a new range.
 */
export const SUPPORTED_API_CONTRACT_RANGE = '>=1.0.0 <2.0.0';

/**
 * The service worker switch (FIX-HO-018 D10, the ops fallback). `false` and a deploy: `/sw.js`
 * serves a worker that deletes this app's caches and unregisters itself, and the page unregisters
 * any registration it finds. Never a runtime flag (no flag store, owner 2026-11-02).
 */
export const SERVICE_WORKER_ENABLED = true;

export interface BuildIdentity {
  readonly appName: string;
  readonly appVersion: string;
  readonly buildId: string;
  /** ISO-8601: when this server instance started serving the build (the deployment's start on Railway). */
  readonly deployedAt: string;
  readonly supportedApiContractRange: string;
}

const TOKEN = /^[A-Za-z0-9._:+/-]{1,128}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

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
    buildId: safeToken(input.buildId),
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

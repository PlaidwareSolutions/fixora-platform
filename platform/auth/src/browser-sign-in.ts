/**
 * G-PROD-006-4: what an app says when a sign-in step fails between the browser and the identity
 * provider. Three words from closed lists and nothing else: anybody can send them, so they are a hint
 * for staff, never a fact about a person, and nothing is decided by them.
 */
export const BROWSER_SIGN_IN_APPS = Object.freeze([
  'homeowner',
  'contractor',
  'technician',
] as const);
export const BROWSER_SIGN_IN_STEPS = Object.freeze([
  'code_send',
  'code_confirm',
  'password',
  'passkey',
  'resume',
] as const);
/**
 * A wrong or expired code, a wrong or weak password and a cancelled passkey are ordinary and have no
 * word here. `send_refused` is a refusal when a code is asked for, before anybody has typed one.
 */
export const BROWSER_SIGN_IN_FAILURES = Object.freeze([
  'unavailable',
  'not_supported',
  'rate_limited',
  'send_refused',
] as const);

export type BrowserSignInApp = (typeof BROWSER_SIGN_IN_APPS)[number];
export type BrowserSignInStep = (typeof BROWSER_SIGN_IN_STEPS)[number];
export type BrowserSignInFailure = (typeof BROWSER_SIGN_IN_FAILURES)[number];

export interface BrowserSignInReport {
  readonly app: BrowserSignInApp;
  readonly step: BrowserSignInStep;
  readonly kind: BrowserSignInFailure;
}

const FIELDS = 3;

const wordOf = <W extends string>(words: readonly W[], value: unknown): W | undefined =>
  words.find((word) => word === value);

/** The report, or `undefined` for anything that is not exactly the three listed words. */
export function readBrowserSignInReport(body: unknown): BrowserSignInReport | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  if (Object.keys(body).length !== FIELDS) return undefined;
  const sent = body as Record<string, unknown>;
  const app = wordOf(BROWSER_SIGN_IN_APPS, sent.app);
  const step = wordOf(BROWSER_SIGN_IN_STEPS, sent.step);
  const kind = wordOf(BROWSER_SIGN_IN_FAILURES, sent.kind);
  if (app === undefined || step === undefined || kind === undefined) return undefined;
  if (kind === 'send_refused' && step !== 'code_send') return undefined;
  return Object.freeze({ app, step, kind });
}

export interface BrowserSignInAlert {
  readonly jobType: string;
  readonly jobId: string;
  readonly code: string;
}

const alertOf = (app: BrowserSignInApp, last: string): BrowserSignInAlert =>
  Object.freeze({
    jobType: `browser-sign-in-${app}`,
    jobId: `00000000-0000-4000-8000-0000000000${last}`,
    code: 'BROWSER_SIGN_IN_FAILURES_REPORTED',
  });

/**
 * One record per app on the list of failed jobs, which staff read in the Operations app. `fixora-api`
 * opens it and `fixora-worker` closes it, so its names stand here. The list shows only a uuid as a
 * record's id.
 */
export const BROWSER_SIGN_IN_ALERTS: Readonly<Record<BrowserSignInApp, BrowserSignInAlert>> =
  Object.freeze({
    homeowner: alertOf('homeowner', '71'),
    contractor: alertOf('contractor', '72'),
    technician: alertOf('technician', '73'),
  });

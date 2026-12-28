import { ACCEPT_PATH } from '../invitation';
import {
  ROUTES,
  briefPath,
  completePath,
  evidencePath,
  findingsPath,
  partsPath,
  tasksPath,
  scopeChangePath,
  scopePath,
  visitTimePath,
} from '../routes';

/**
 * The critical workflows of the technician app (FIX-TECH-015 D6, the FIX-HO-018 D6 pattern): the
 * pages where a reload would lose work the person has not sent (typed words, a price, photos in
 * memory until uploaded, an in-place confirmation), or interrupt a ceremony or a live-validated
 * step (sign-in, an invitation's one-time secret, arrival, accepting an offer). On these pages no
 * update is offered, an update is never applied, and a reload the person already asked for waits
 * until they leave.
 *
 * Built from the route table (FIX-HO-018 review m7), so a renamed route cannot silently drop out.
 * Every page under `src/app` must be classified either here or in `NON_CRITICAL_PAGES` with a
 * reason; `critical.test.ts` walks `src/app` and fails on a page in neither list (or in both), so a
 * new page forces a decision (FIX-TECH-017's `/sync` included: plan hand-off H-3).
 */

/** A placeholder for a dynamic segment. */
const SEGMENT = '__segment__';
/** A UUID-shaped stand-in, because the job path builders draw no link for anything else. */
const SAMPLE = '00000000-0000-4000-8000-000000000000';

function jobPage(build: (requestId: string) => string | undefined): string {
  const path = build(SAMPLE);
  if (path === undefined) throw new Error('a job path builder refused the sample id');
  return path.replace(SAMPLE, SEGMENT);
}

export const CRITICAL_PAGES: Readonly<Record<string, string>> = Object.freeze({
  // FIX-TECH-001, FIX-TECH-000: the sign-in ceremony and the invitation's one-time secret
  [ROUTES.signIn]: 'code entry and sign-in ceremony',
  [ACCEPT_PATH]: 'one-time invitation secret in memory',
  // FIX-TECH-001: the profile onboarding form on the landing screen
  [ROUTES.home]: 'profile onboarding form',
  // FIX-TECH-004: typed availability
  [ROUTES.availability]: 'availability being entered',
  [ROUTES.sync]: 'Sync Center: words Fixora did not save, in memory, and in-place confirmations',
  // FIX-TECH-005: arrival, reschedule and cancel ("arrival where policy requires current assignment")
  [`${ROUTES.schedule}/${SEGMENT}`]: 'arrival, reschedule or cancel in progress',
  // FIX-TECH-003: accept or decline with an in-place confirmation ("job acceptance if offer may change")
  [`${ROUTES.offers}/${SEGMENT}`]: 'offer response being confirmed',
  // FIX-TECH-007 to 012, FIX-TECH-020, FIX-TECH-021: the job's forms
  [jobPage(findingsPath)]: 'finding words being typed or queued',
  [jobPage(scopePath)]: 'scope words and price being confirmed',
  [jobPage(scopeChangePath)]: 'scope change words and price being proposed',
  [jobPage(evidencePath)]: 'photos in memory until uploaded',
  [jobPage(partsPath)]: 'parts being entered',
  // FIX-TECH-022: the task words being typed
  [jobPage(tasksPath)]: 'task being entered',
  [jobPage(completePath)]: 'completion being confirmed',
  [jobPage(visitTimePath)]: 'visit time being chosen',
});

/** Every other page, each with the reason it may show an update (nothing typed is held in memory). */
export const NON_CRITICAL_PAGES: Readonly<Record<string, string>> = Object.freeze({
  [ROUTES.entry]: 'entry screen, no form',
  [ROUTES.offers]: 'read only list',
  [ROUTES.jobs]: 'read only list',
  [ROUTES.schedule]: 'read only list',
  [ROUTES.calendar]: 'read only; a calendar copy is made at once and nothing is held',
  [ROUTES.credentials]: 'read only',
  // FIX-TECH-013: the payout status of the technician's own jobs, read only and never cached
  [ROUTES.earnings]: 'read only',
  [ROUTES.notifications]: 'a list; marking a notice read is one tap and nothing is typed',
  [ROUTES.welcome]: 'three pages of text, no form',
  // FIX-TECH-006: the brief is read only and never cached (amendment 2026-11-15)
  [jobPage(briefPath)]: 'read only',
});

function matcher(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(SEGMENT, '[^/]+');
  return new RegExp(`^${escaped}/?$`);
}

const CRITICAL_MATCHERS = Object.keys(CRITICAL_PAGES).map(matcher);

export function isCriticalPath(pathname: string): boolean {
  return CRITICAL_MATCHERS.some((pattern) => pattern.test(pathname));
}

/** A route pattern in the form the test compares with `src/app` (`[name]` and the placeholder become `*`). */
export function normalisePattern(pattern: string): string {
  return pattern.replaceAll(SEGMENT, '*').replace(/\[[^\]]+\]/g, '*');
}

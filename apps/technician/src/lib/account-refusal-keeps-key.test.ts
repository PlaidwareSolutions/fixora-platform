import { type ApiFailure, classifyFailure } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import * as visit from './appointment-actions';
import { resolvesSave, settleSave } from './availability';
import { retriesSameKey, settleCompletion } from './completion';
import { FINAL, problemOf } from './evidence';
import { resolvesAccept, resolvesFinding, settleAccept, settleFinding } from './findings';
import * as offer from './offer-actions';
import { resolvesPart, settlePart } from './parts';
import { resolvesStep, settleStep } from './profile-onboarding';
import { resolvesScope, settleConfirm, settleStart } from './scope';
import { resolvesChange, settlePath, settleRequest } from './scope-change';
import { resolvesTask, settleTask } from './tasks';
import { resolvesSchedule, settleSchedule } from './visit-time';

/**
 * An answer given before the command was looked at says nothing of an earlier try of the same key,
 * which may have been taken without an answer. Whatever the screen shows, the stored send and its key
 * stay, so the next try is the same command and never a second one.
 */
const answered = (status: number, code: string) => {
  const failure: ApiFailure = {
    kind: 'api',
    status,
    code,
    message: '',
    retryable: false,
    details: {},
    correlationId: 'ref-1',
  };
  return { ok: false as const, state: classifyFailure(failure), failure, attempts: 1 } as never;
};

/** Every send of the app: whether its key is given up after this answer. */
const SENDS: Readonly<Record<string, (outcome: never) => boolean>> = {
  'accept an offer': (o) => offer.resolvesIntent(offer.settleAccept(o)),
  'decline an offer': (o) => offer.resolvesIntent(offer.settleDecline(o)),
  'reschedule a visit': (o) => visit.resolvesIntent(visit.settleReschedule(o)),
  'cancel a visit': (o) => visit.resolvesIntent(visit.settleCancel(o)),
  'on my way': (o) => visit.resolvesIntent(visit.settleEnRoute(o)),
  arrived: (o) => visit.resolvesIntent(visit.settleArrived(o)),
  'visit time': (o) => resolvesSchedule(settleSchedule(o)),
  availability: (o) => resolvesSave(settleSave(o)),
  'profile step': (o) => resolvesStep(settleStep(o)),
  finding: (o) => resolvesFinding(settleFinding(o)),
  'accept a job': (o) => resolvesAccept(settleAccept(o)),
  task: (o) => resolvesTask(settleTask(o)),
  part: (o) => resolvesPart(settlePart(o)),
  'confirm a scope': (o) => resolvesScope(settleConfirm(o)),
  'start work': (o) => resolvesScope(settleStart(o)),
  'request a change': (o) => resolvesChange(settleRequest(o)),
  'rejection path': (o) => resolvesChange(settlePath(o)),
  completion: (o) => !retriesSameKey(settleCompletion(o, 'w')),
};

const ACCOUNT_ANSWERS: readonly [number, string][] = [
  [403, 'IDENTITY_ACCOUNT_RESTRICTED'],
  [403, 'IDENTITY_USER_ERASED'],
  [403, 'API_ACTOR_NOT_REGISTERED'],
  [503, 'AUTH_PROVIDER_UNAVAILABLE'],
];

describe.each(Object.keys(SENDS))('%s', (name) => {
  const gives = SENDS[name] as (outcome: never) => boolean;

  it.each(ACCOUNT_ANSWERS)('%s %s keeps the send and its key', (status, code) => {
    expect(gives(answered(status, code))).toBe(false);
  });

  it('a refusal of the send itself still ends it', () => {
    expect(gives(answered(403, 'AUTH_FORBIDDEN'))).toBe(true);
  });
});

/**
 * A photo keeps no key: each "Try again" is a new upload (FIX-TECH-010 plan, F2). What an
 * account answer must not do is end the photo, so "Try again" stays.
 */
describe('photo: can be tried again', () => {
  const ended = (status: number, code: string): boolean =>
    FINAL.has(problemOf(answered(status, code))?.problem ?? 'unknown');

  it.each(ACCOUNT_ANSWERS)('after %s %s', (status, code) => {
    expect(ended(status, code)).toBe(false);
  });

  it('but not after a refusal of the photo itself', () => {
    expect(ended(403, 'AUTH_FORBIDDEN')).toBe(true);
  });
});

import type { Transaction } from '@fixora/platform-database';
import { isAppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import { IDENTITY_USER_NOT_FOUND } from '../../domain/errors/identity-errors.js';

import type {
  ConsentKey,
  ConsentRecord,
  TermsAcceptance,
} from '../../domain/aggregates/consent-ledger.js';
import {
  assertMarketingAllowed,
  marketingConsentKey,
} from '../../domain/aggregates/user-account-invariants.js';
import type {
  CommunicationPreference,
  CommunicationPreferenceInput,
  LockedUser,
} from '../../domain/aggregates/user-account.js';
import type { IdentityActor } from '../../domain/state-machines/account.js';
import { type ConsentOperation, transitionConsent } from '../../domain/state-machines/consent.js';
import type { Refused, TransitionResult } from '../../domain/state-machines/transition.js';
import { changed } from '../../domain/state-machines/transition.js';
import { consentLedgerRepository } from './consent-ledger-repository.js';
import { assertUuid } from './sql.js';
import {
  actorRefusal,
  assertActor,
  assertNotErased,
  involvedUsers,
  lockUsersForChange,
  lockUsersForShare,
  subjectRefusal,
} from './transition-support.js';
import { userAccountRepository } from './user-account-repository.js';

/**
 * The Consent and preference runners (FIX-ID-003 D7 and D8). Each takes the user-row lock
 * `FOR NO KEY UPDATE` first, so two identical grants serialise and the second sees `GRANTED`
 * (AC-11), and a preference write cannot race a withdrawal (invariant 4) or a suspension
 * (invariant 5). A grant after a withdrawal appends a new record (AC-04). Withdrawing marketing
 * consent disables every marketing preference in the same transaction, the runner first and the
 * `0012` trigger as backstop (AC-05). Accepting terms appends a terms acceptance and no consent
 * (invariant 3). Besides the actor rule, each applies the subject rule to the user it writes for
 * (AC-02): a `CLOSED` account is refused a grant, a terms acceptance and an enabled channel by any
 * actor, `system` included; a withdrawal and a disable still pass.
 */

export interface ConsentTransitionInput {
  readonly actor: IdentityActor;
  readonly key: ConsentKey;
  readonly policyOrTermsVersion?: string;
  readonly effectiveAt?: Date;
}

export interface ConsentChangeState {
  readonly record: ConsentRecord;
  /** The marketing preferences a marketing withdrawal disabled; empty otherwise. */
  readonly disabledPreferences: readonly CommunicationPreference[];
}

async function runConsent(
  tx: Transaction,
  input: ConsentTransitionInput,
  operation: ConsentOperation,
): Promise<TransitionResult<ConsentChangeState>> {
  if (!isRecord(input) || !isRecord(input.key)) {
    throw new TypeError(`${operation}: input must be { actor, key, ... }`);
  }
  const actor = assertActor(input.actor, operation);
  const userId = assertUuid(input.key.userId, operation, 'input.key.userId');
  const locked = await lockUsersForChange(tx, involvedUsers(actor, userId));
  assertNotErased(locked, userId);
  // status and wording version of one row, read under the lock, so two grants cannot both renew
  const effective = await consentLedgerRepository.readEffectiveConsentRecord(tx, input.key);
  const result = transitionConsent(effective, operation, {
    key: input.key,
    ...(input.policyOrTermsVersion === undefined
      ? {}
      : { policyOrTermsVersion: input.policyOrTermsVersion }),
    ...(input.effectiveAt === undefined ? {} : { effectiveAt: input.effectiveAt }),
  });
  if (result.outcome === 'refused') return result;
  const refusedAccount =
    actorRefusal(locked, actor, operation, userId) ?? subjectRefusal(locked, userId, operation);
  if (refusedAccount !== undefined) return refusedAccount;
  const disabledPreferences =
    operation === 'WithdrawConsent' && input.key.consentType === 'marketing'
      ? await userAccountRepository.disableMarketingPreferences(tx, userId)
      : Object.freeze([]);
  const record = await consentLedgerRepository.appendConsent(tx, result.state);
  return changed(
    Object.freeze({ record, disabledPreferences }),
    result.audit.before,
    result.audit.after,
  );
}

/**
 * `RecordMarketingOptOut` (FIX-ENG-007 hand-off H-4 item 3): under the user-row lock, disables every
 * enabled marketing preference the person had not changed after `occurredAt` (the instant they used
 * an unsubscribe link) and returns those it disabled. Nothing to disable, an unknown user and an
 * erased one all answer an empty list: the opt-out is already true, and a replay changes nothing.
 * Disabling needs no consent and no account status: it only ever narrows contact.
 */
export async function runRecordMarketingOptOut(
  tx: Transaction,
  input: { readonly userId: string; readonly occurredAt: Date },
): Promise<readonly CommunicationPreference[]> {
  const operation = 'RecordMarketingOptOut';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const userId = assertUuid(input.userId, operation, 'input.userId');
  let locked;
  try {
    locked = await lockUsersForChange(tx, [userId]);
  } catch (error) {
    if (isAppError(error) && error.code === IDENTITY_USER_NOT_FOUND.code) return Object.freeze([]);
    throw error;
  }
  if (locked.some((user) => user.id === userId && user.erased)) return Object.freeze([]);
  return userAccountRepository.disableMarketingPreferences(tx, userId, input.occurredAt);
}

export function runGrantConsent(
  tx: Transaction,
  input: ConsentTransitionInput,
): Promise<TransitionResult<ConsentChangeState>> {
  return runConsent(tx, input, 'GrantConsent');
}

export function runWithdrawConsent(
  tx: Transaction,
  input: ConsentTransitionInput,
): Promise<TransitionResult<ConsentChangeState>> {
  return runConsent(tx, input, 'WithdrawConsent');
}

export interface AcceptTermsInput {
  readonly actor: IdentityActor;
  readonly userId: string;
  /** Which document is accepted, a snake_case key (FIX-ID-002 D12). */
  readonly documentType: string;
  readonly termsVersion: string;
  readonly acceptedAt?: Date;
}

/** `AcceptTerms`: one terms acceptance, never a consent (invariant 3; AC-03). */
export async function runAcceptTerms(
  tx: Transaction,
  input: AcceptTermsInput,
): Promise<TransitionResult<TermsAcceptance>> {
  const operation = 'AcceptTerms';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const userId = assertUuid(input.userId, operation, 'input.userId');
  const locked = await lockUsersForShare(tx, involvedUsers(actor, userId));
  assertNotErased(locked, userId);
  const refusedAccount =
    actorRefusal(locked, actor, operation, userId) ?? subjectRefusal(locked, userId, operation);
  if (refusedAccount !== undefined) return refusedAccount;
  const acceptance = await consentLedgerRepository.appendTermsAcceptance(tx, {
    userId,
    documentType: input.documentType,
    termsVersion: input.termsVersion,
    ...(input.acceptedAt === undefined ? {} : { acceptedAt: input.acceptedAt }),
  });
  return changed(
    acceptance,
    { user_id: userId, document_type: null, terms_version: null },
    {
      user_id: userId,
      document_type: acceptance.documentType,
      terms_version: acceptance.termsVersion,
    },
  );
}

/**
 * The guards of `UpdateCommunicationPreference` after the lock and the erasure check, in the
 * command's order (FIX-HO-017 Part 2, plan D-16 steps 4 to 6): the actor rule, the subject rule
 * (`EnableCommunicationPreference` or `DisableCommunicationPreference` by the value stored), then,
 * when enabling, the marketing guard over the account marketing consent. The runner below calls it
 * under the user-row lock; `GetCommunicationPreferences` calls the same function, unlocked, to state
 * `can_enable`, so the statement and the command cannot drift. `undefined` when allowed.
 */
export async function preferenceChangeRefusal(
  tx: Transaction,
  locked: readonly LockedUser[],
  actor: IdentityActor,
  userId: string,
  choice: { readonly channel: string; readonly topic: string; readonly enabled: boolean },
): Promise<Refused | undefined> {
  const operation = 'UpdateCommunicationPreference';
  const refusedAccount =
    actorRefusal(locked, actor, operation, userId) ??
    subjectRefusal(
      locked,
      userId,
      choice.enabled ? 'EnableCommunicationPreference' : 'DisableCommunicationPreference',
    );
  if (refusedAccount !== undefined) return refusedAccount;
  if (!choice.enabled) return undefined;
  const marketing = await consentLedgerRepository.readEffectiveConsent(
    tx,
    marketingConsentKey(userId),
  );
  return assertMarketingAllowed(choice, marketing);
}

export interface PreferenceInput extends CommunicationPreferenceInput {
  readonly actor: IdentityActor;
  readonly userId: string;
}

/**
 * `UpdateCommunicationPreference` (invariant 4; AC-05): enabling a marketing channel needs the
 * account marketing consent `GRANTED`, read under the user-row lock; disabling always passes.
 */
export async function runSetCommunicationPreference(
  tx: Transaction,
  input: PreferenceInput,
): Promise<TransitionResult<CommunicationPreference>> {
  const operation = 'UpdateCommunicationPreference';
  if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
  const actor = assertActor(input.actor, operation);
  const userId = assertUuid(input.userId, operation, 'input.userId');
  const locked = await lockUsersForChange(tx, involvedUsers(actor, userId));
  assertNotErased(locked, userId);
  const choice = { channel: input.channel, topic: input.topic, enabled: input.enabled };
  const refused = await preferenceChangeRefusal(tx, locked, actor, userId, choice);
  if (refused !== undefined) return refused;
  const preference = await userAccountRepository.setCommunicationPreference(tx, userId, choice);
  const summary = (enabled: string | null) => ({
    user_id: userId,
    channel: preference.channel,
    topic: preference.topic,
    enabled,
  });
  return changed(preference, summary(null), summary(String(preference.enabled)));
}

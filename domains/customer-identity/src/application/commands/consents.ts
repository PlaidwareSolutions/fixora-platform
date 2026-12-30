import type { Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type ConsentKey,
  type ConsentType,
  isConsentType,
  isWordingBound,
} from '../../domain/aggregates/consent-ledger.js';
import {
  IDENTITY_CONSENT_NOT_OFFERED,
  IDENTITY_CONSENT_WORDING_NOT_CURRENT,
} from '../../domain/errors/identity-errors.js';
import type { ConsentOperation } from '../../domain/state-machines/consent.js';
import { isVersionIdentifier } from '../../domain/value-objects/identifiers.js';
import {
  type CommandResult,
  type CommandRuntime,
  type UserActor,
  assertUserActor,
  audit,
  iso,
  observe,
  readBody,
  requestInvalid,
} from './command-support.js';
import { declareIdentityPermission } from './permission.js';
import { appendCommandEvents } from './identity-events.js';

/**
 * `GrantConsent` and `WithdrawConsent` (FIX-ID-002 decisions D6 and D11; FD-14 statement 1;
 * AC-06): one of the FD-14 consent types per call, on the acting user's own account at scope
 * `homeowner_account` with no household (scoped consents arrive with their flows), with an optional
 * `policy_or_terms_version` identifier stored as data (FD-14 F-1, OD-ID-001-01). A repeat (granting
 * an effective consent, withdrawing a withdrawn one) is the only no-op of this domain (D6): the
 * FIX-ID-003 actor and subject rules are re-checked first, so a closed or suspended account is
 * refused a repeat as it is refused the first request, and then the current state is returned with
 * no new record and no audit row. Withdrawing marketing consent disables every marketing preference
 * in the same transaction (invariant 4), and the audit summary lists them.
 *
 * **`voice_input`** (FIX-ID-010 D-4 to D-6) is bound to its wording: a grant is refused while the
 * composition names no current wording, and must name exactly the current one. A grant of a newer
 * wording over an older one is a change, decided by the state machine under the user-row lock. Its
 * withdrawal is always open: a version the client sends with it is ignored, whatever it is, and the
 * record names the wording of the grant that is withdrawn.
 */

export const ACCOUNT_CONSENT_SCOPE = 'homeowner_account';

export const CONSENT_GRANT = declareIdentityPermission({
  key: 'consent.grant',
  description: "Grant one consent on one's own account (GrantConsent).",
});

export const CONSENT_WITHDRAW = declareIdentityPermission({
  key: 'consent.withdraw',
  recoveryAllowed: true,
  description:
    "Withdraw one consent on one's own account (WithdrawConsent). Carries the ADR-0012 R18 mark: open to a suspended account.",
});

export interface ConsentCommandInput {
  readonly actor: UserActor;
  /** The path parameter: one of the FD-14 consent types. */
  readonly consentType: string;
  /** `{ policy_or_terms_version? }`. */
  readonly body?: unknown;
}

export interface ConsentStateDto {
  readonly consent_type: string;
  readonly scope: string;
  /** `GRANTED` or `WITHDRAWN`. */
  readonly status: string;
}

function consentCommand(
  runtime: CommandRuntime,
  tx: Transaction,
  input: ConsentCommandInput,
  operation: ConsentOperation,
): Promise<CommandResult<ConsentStateDto>> {
  const consentType =
    isRecord(input) && isConsentType(input.consentType) ? input.consentType : undefined;
  return observe(
    runtime,
    {
      operation,
      aggregateType: 'consent',
      ...(consentType === undefined ? {} : { consentType }),
    },
    async () => {
      if (!isRecord(input)) throw new TypeError(`${operation}: input must be an object`);
      const actor = assertUserActor(input.actor, operation);
      const body = readBody(input.body, ['policy_or_terms_version']);
      const invalid: string[] = [];
      if (consentType === undefined) invalid.push('consent_type');
      const bound = consentType !== undefined && isWordingBound(consentType);
      // never refuse a withdrawal over the wording it names (D-5)
      const version =
        bound && operation === 'WithdrawConsent' ? undefined : body.policy_or_terms_version;
      if (version !== undefined && !isVersionIdentifier(version)) {
        invalid.push('policy_or_terms_version');
      }
      if (invalid.length > 0 || consentType === undefined) throw requestInvalid(invalid);
      if (bound && operation === 'GrantConsent') {
        if (runtime.voiceInputWordingVersion === undefined) {
          throw new AppError(IDENTITY_CONSENT_NOT_OFFERED);
        }
        if (version !== runtime.voiceInputWordingVersion) {
          throw new AppError(IDENTITY_CONSENT_WORDING_NOT_CURRENT);
        }
      }
      const key: ConsentKey = Object.freeze({
        userId: actor.userId,
        consentType: consentType satisfies ConsentType,
        scope: ACCOUNT_CONSENT_SCOPE,
        householdId: null,
      });
      const run =
        operation === 'GrantConsent'
          ? runtime.store.runGrantConsent
          : runtime.store.runWithdrawConsent;
      const result = await run(tx, {
        actor,
        key,
        ...(typeof version === 'string' ? { policyOrTermsVersion: version } : {}),
      });
      const target = operation === 'GrantConsent' ? 'GRANTED' : 'WITHDRAWN';
      const state: ConsentStateDto = Object.freeze({
        consent_type: consentType,
        scope: ACCOUNT_CONSENT_SCOPE,
        status: target,
      });
      if (result.outcome === 'refused') {
        if (!result.alreadyInState) throw result.error;
        // D6: a repeat is a no-op only for an account the actor and subject rules still allow
        const locked = await runtime.store.lockUsersForShare(tx, [actor.userId]);
        const refusedAccount =
          runtime.store.actorRefusal(locked, actor, operation, actor.userId) ??
          runtime.store.subjectRefusal(locked, actor.userId, operation);
        if (refusedAccount !== undefined) throw refusedAccount.error;
        return { outcome: 'unchanged', aggregateId: actor.userId, data: state, event: null };
      }
      const { record, disabledPreferences } = result.state;
      const disabled = disabledPreferences.map((preference) =>
        Object.freeze({ channel: preference.channel, topic: preference.topic }),
      );
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action:
          operation === 'GrantConsent' ? 'identity.consent.grant' : 'identity.consent.withdraw',
        resource: { type: 'consent', id: record.id },
        before: { ...result.audit.before },
        after: {
          ...result.audit.after,
          ...(disabled.length === 0 ? {} : { disabled_preferences: disabled }),
        },
      });
      const eventActor = { type: 'user' as const, id: actor.userId };
      return appendCommandEvents(
        runtime,
        tx,
        eventActor,
        {
          outcome: 'changed',
          aggregateId: actor.userId,
          data: state,
          // D1: each preference the withdrawal disabled (invariant 4) is its own state change
          additionalEvents: disabledPreferences.map((preference) => ({
            eventType: 'COMMUNICATION_PREFERENCE_CHANGED',
            aggregateType: 'communication_preference',
            aggregateId: preference.id,
            facts: {
              user_id: actor.userId,
              channel: preference.channel,
              topic: preference.topic,
              enabled: preference.enabled,
            },
          })),
          event: {
            eventType: operation === 'GrantConsent' ? 'CONSENT_GRANTED' : 'CONSENT_WITHDRAWN',
            aggregateType: 'consent',
            aggregateId: record.id,
            facts: {
              consent_id: record.id,
              user_id: actor.userId,
              consent_type: record.consentType,
              scope: record.scope,
              household_id: record.householdId,
              status: record.status,
              policy_or_terms_version: record.policyOrTermsVersion,
              effective_at: iso(record.effectiveAt),
              recorded_at: iso(record.recordedAt),
              disabled_preferences: disabled,
            },
          },
        },
        eventActor,
      );
    },
  );
}

export function grantConsent(
  runtime: CommandRuntime,
  tx: Transaction,
  input: ConsentCommandInput,
): Promise<CommandResult<ConsentStateDto>> {
  return consentCommand(runtime, tx, input, 'GrantConsent');
}

export function withdrawConsent(
  runtime: CommandRuntime,
  tx: Transaction,
  input: ConsentCommandInput,
): Promise<CommandResult<ConsentStateDto>> {
  return consentCommand(runtime, tx, input, 'WithdrawConsent');
}

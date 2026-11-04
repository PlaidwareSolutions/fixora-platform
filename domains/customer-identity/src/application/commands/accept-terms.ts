import type { Transaction } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isSnakeKey, isVersionIdentifier } from '../../domain/value-objects/identifiers.js';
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
 * `AcceptTerms` (FIX-ID-002 decisions D11 and D12; invariant 3): records which document the acting
 * user accepted and its version, both supplied as identifiers. There is no closed list of documents
 * or versions (OD-ID-001-01): `document_type` is a snake_case token and `version` an identifier,
 * never text. A terms acceptance never grants a consent (FD-14 statement 1).
 */

export const TERMS_ACCEPT = declareIdentityPermission({
  key: 'terms.accept',
  description: "Record one's acceptance of a terms document version (AcceptTerms).",
});

export interface AcceptTermsCommandInput {
  readonly actor: UserActor;
  /** `{ document_type, version }`. */
  readonly body: unknown;
}

export interface TermsAcceptanceDto {
  readonly terms_acceptance_id: string;
  readonly document_type: string;
  readonly version: string;
  readonly accepted_at: string;
}

export function acceptTerms(
  runtime: CommandRuntime,
  tx: Transaction,
  input: AcceptTermsCommandInput,
): Promise<CommandResult<TermsAcceptanceDto>> {
  return observe(
    runtime,
    { operation: 'AcceptTerms', aggregateType: 'terms_acceptance' },
    async () => {
      if (!isRecord(input)) throw new TypeError('AcceptTerms: input must be an object');
      const actor = assertUserActor(input.actor, 'AcceptTerms');
      const body = readBody(input.body, ['document_type', 'version']);
      const invalid: string[] = [];
      if (!isSnakeKey(body.document_type)) invalid.push('document_type');
      if (!isVersionIdentifier(body.version)) invalid.push('version');
      if (invalid.length > 0) throw requestInvalid(invalid);
      const result = await runtime.store.runAcceptTerms(tx, {
        actor,
        userId: actor.userId,
        documentType: body.document_type as string,
        termsVersion: body.version as string,
      });
      if (result.outcome === 'refused') throw result.error;
      const acceptance = result.state;
      await audit(runtime, tx, {
        actor: { type: 'user', id: actor.userId },
        action: 'identity.terms.accept',
        resource: { type: 'terms_acceptance', id: acceptance.id },
        before: { ...result.audit.before },
        after: { ...result.audit.after },
      });
      const data: TermsAcceptanceDto = Object.freeze({
        terms_acceptance_id: acceptance.id,
        document_type: acceptance.documentType,
        version: acceptance.termsVersion,
        accepted_at: iso(acceptance.acceptedAt),
      });
      return appendCommandEvents(
        runtime,
        tx,
        { type: 'user', id: actor.userId },
        {
          outcome: 'created',
          aggregateId: acceptance.id,
          data,
          event: {
            eventType: 'TERMS_ACCEPTED',
            aggregateType: 'terms_acceptance',
            aggregateId: acceptance.id,
            facts: { ...data, user_id: actor.userId },
          },
        },
      );
    },
  );
}

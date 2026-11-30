import type { ApiClient, CommandOutcome } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { submitCommand } from './commands';
import { type Transport, putObject } from './uploader';

/**
 * One document for one credential (FIX-CON-005), as one user action: request a private upload link,
 * send the file to it, then ask the server to confirm what it stored. G-CMD-RETRY-PERSON-1: the
 * action is bound once to the person who chose the file, so the request and the confirm go out for
 * that person only; after a person change or a sign-out (the PUT is the long wait) nothing more is
 * sent and the action ends as `gone`. The link lives in this function only for the attempt.
 */
export type EvidenceUpload =
  | { readonly kind: 'received' }
  | { readonly kind: 'refused'; readonly outcome: Extract<CommandOutcome<unknown>, { ok: false }> }
  | { readonly kind: 'not_stored'; readonly expired: boolean }
  /** The person may have changed: nothing more was sent; the screen has started afresh. */
  | { readonly kind: 'gone' };

export interface EvidenceUploadDeps {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: Pick<SessionController, 'withRenewal' | 'bind'>;
  readonly transport: Transport;
  readonly now: () => number;
}

export async function uploadEvidence(
  deps: EvidenceUploadDeps,
  credentialId: string,
  file: Blob,
): Promise<EvidenceUpload> {
  const bound = deps.session.bind();
  const asked = await submitCommand({
    session: bound,
    send: (intent) =>
      deps.api.call('requestCredentialEvidenceUpload', {
        params: { credentialId },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
        body: { content_type: file.type, size_bytes: file.size },
      }),
  });
  if (!asked.ok)
    return asked.state === 'aborted' ? { kind: 'gone' } : { kind: 'refused', outcome: asked };
  const sent = await putObject({
    link: {
      url: asked.data.upload_url,
      method: asked.data.method,
      headers: asked.data.required_headers,
      expiresAt: new Date(asked.data.expires_at),
    },
    body: file,
    transport: deps.transport,
    now: deps.now,
  });
  // the PUT is the long wait: if the person changed during it, nothing is confirmed for anyone
  if (!bound.current()) return { kind: 'gone' };
  // an earlier attempt of this same object landed (the store refuses to overwrite): confirm it
  if (sent.kind !== 'stored' && sent.kind !== 'exists') {
    return { kind: 'not_stored', expired: sent.kind === 'expired' };
  }
  const confirmed = await submitCommand({
    session: bound,
    send: (intent) =>
      deps.api.call('confirmCredentialEvidenceUpload', {
        params: { credentialId, evidenceId: asked.data.evidence_id },
        idempotencyKey: intent.idempotencyKey,
        correlationId: intent.correlationId,
      }),
  });
  if (!confirmed.ok) {
    return confirmed.state === 'aborted'
      ? { kind: 'gone' }
      : { kind: 'refused', outcome: confirmed };
  }
  return { kind: 'received' };
}

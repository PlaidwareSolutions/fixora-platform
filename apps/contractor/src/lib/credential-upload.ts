import {
  type ApiClient,
  type CommandOutcome,
  type Intent,
  createIntent,
  isOutcomeUnknown,
  photoCopy,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { submitCommand } from './commands';
import { type Transport, putObject } from './uploader';

/**
 * One document for one credential (FIX-CON-005), as one user action: request a private upload link,
 * send the file to it, then ask the server to confirm what it stored. G-CMD-RETRY-PERSON-1: the
 * action is bound once to the person who chose the file, so the request and the confirm go out for
 * that person only; after a person change or a sign-out (the PUT is the long wait) nothing more is
 * sent and the action ends as `gone`. The link lives in this function only for the attempt.
 *
 * A document that is a photo goes out as its clean copy (`photoCopy`), or not at all; any other
 * document goes as it is.
 *
 * An action without a clear answer hands back its attempt. Sending the same file again resumes it:
 * the server is first asked about the document it may already hold, under the same key, and only when
 * it says that nothing arrived is the file sent again. So one document never becomes two records.
 */
export interface UploadAttempt {
  readonly file: Blob;
  readonly request: Intent;
  readonly confirm: Intent;
  /** The document record whose file was sent, or may have been. */
  readonly sent?: string;
}

type Refused = Extract<CommandOutcome<unknown>, { ok: false }>;

export type EvidenceUpload =
  | { readonly kind: 'received' }
  | { readonly kind: 'refused'; readonly outcome: Refused; readonly attempt?: UploadAttempt }
  /** No clear answer: Fixora may hold the document. */
  | { readonly kind: 'unconfirmed'; readonly outcome: Refused; readonly attempt: UploadAttempt }
  | {
      readonly kind: 'not_stored';
      readonly expired: boolean;
      readonly attempt?: UploadAttempt;
    }
  /** The phone's own details could not be taken out of the photo: nothing was sent. */
  | { readonly kind: 'not_clean' }
  /** The person may have changed: nothing more was sent; the screen has started afresh. */
  | { readonly kind: 'gone' };

export interface EvidenceUploadDeps {
  readonly api: Pick<ApiClient, 'call'>;
  readonly session: Pick<SessionController, 'withRenewal' | 'bind'>;
  readonly transport: Transport;
  readonly now: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** A picture that has to be drawn again becomes one of these (the server names its list only when asked). */
const PHOTO_TYPES = ['image/jpeg'];

const attemptOf = (file: Blob): UploadAttempt => ({
  file,
  request: createIntent(),
  confirm: createIntent(),
});

/** Whether the person chose the very file of the earlier attempt (its bytes are not compared). */
function isSameFile(a: Blob, b: Blob): boolean {
  if (a === b) return true;
  return (
    a instanceof File &&
    b instanceof File &&
    a.name === b.name &&
    a.size === b.size &&
    a.type === b.type &&
    a.lastModified === b.lastModified
  );
}

/** The end of an action whose command did not succeed; the attempt is kept unless it was refused. */
function ended(outcome: Refused, attempt: UploadAttempt): EvidenceUpload {
  if (outcome.state === 'aborted') return { kind: 'gone' };
  if (isOutcomeUnknown(outcome.failure)) return { kind: 'unconfirmed', outcome, attempt };
  // turned away before the request was looked at: this says nothing of the attempt
  const unread = outcome.state === 'session_expired' || outcome.state === 'rate_limited';
  return { kind: 'refused', outcome, ...(unread ? { attempt } : {}) };
}

const isNotUploaded = ({ failure }: Refused): boolean =>
  failure.kind === 'api' && failure.code === 'SUPPLY_EVIDENCE_NOT_UPLOADED';

export async function uploadEvidence(
  deps: EvidenceUploadDeps,
  credentialId: string,
  chosen: Blob,
  earlier?: UploadAttempt,
): Promise<EvidenceUpload> {
  const bound = deps.session.bind();
  const file = await photoCopy(chosen, PHOTO_TYPES);
  if (!bound.current()) return { kind: 'gone' };
  if (file === undefined) return { kind: 'not_clean' };
  const wait = deps.sleep === undefined ? {} : { sleep: deps.sleep };
  let resumed = earlier !== undefined && isSameFile(earlier.file, file);
  let attempt = earlier !== undefined && resumed ? earlier : attemptOf(file);

  const confirm = (evidenceId: string) =>
    submitCommand({
      session: bound,
      intent: attempt.confirm,
      ...wait,
      send: (intent) =>
        deps.api.call('confirmCredentialEvidenceUpload', {
          params: { credentialId, evidenceId },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
        }),
    });

  if (attempt.sent !== undefined) {
    const known = await confirm(attempt.sent);
    if (known.ok) return { kind: 'received' };
    if (!isNotUploaded(known)) return ended(known, attempt);
    // nothing arrived: the file is sent again, to the same record while its link lasts
    attempt = { file, request: attempt.request, confirm: createIntent() };
  }

  for (;;) {
    const asked = await submitCommand({
      session: bound,
      intent: attempt.request,
      ...wait,
      send: (intent) =>
        deps.api.call('requestCredentialEvidenceUpload', {
          params: { credentialId },
          idempotencyKey: intent.idempotencyKey,
          correlationId: intent.correlationId,
          body: { content_type: file.type, size_bytes: file.size },
        }),
    });
    if (!asked.ok) return ended(asked, attempt);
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
    if (sent.kind === 'expired' && resumed) {
      // the repeated request answers with its first link, which has ended: a new record, once
      resumed = false;
      attempt = attemptOf(file);
      continue;
    }
    attempt = { ...attempt, sent: asked.data.evidence_id };
    // an earlier attempt of this same object landed (the store refuses to overwrite): confirm it
    if (sent.kind !== 'stored' && sent.kind !== 'exists') {
      return {
        kind: 'not_stored',
        expired: sent.kind === 'expired',
        // the connection broke: the file may have arrived all the same
        ...(sent.kind === 'network' ? { attempt } : {}),
      };
    }
    const confirmed = await confirm(asked.data.evidence_id);
    return confirmed.ok ? { kind: 'received' } : ended(confirmed, attempt);
  }
}

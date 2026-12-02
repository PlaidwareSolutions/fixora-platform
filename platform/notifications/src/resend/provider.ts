import {
  PROVIDER_INVALID_RESPONSE,
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_REJECTED,
  PROVIDER_UNAVAILABLE,
  type ProviderCallContext,
  providerFailure,
} from '@fixora/platform-adapters';
import type { SecretValue } from '@fixora/platform-config';
import type { AppError, ErrorDefinition } from '@fixora/platform-errors';
import { isRecord } from '@fixora/shared-types';

import {
  type EmailMessage,
  type EmailProvider,
  type EmailSendReceipt,
  isEmailStreamValid,
  isEmailToken,
} from '../email.js';

/**
 * The Resend `EmailProvider` (ADR-0020; FIX-ENG-006 plan D-3, D-6, D-13): the one module that
 * names the vendor's sending API. Plain `fetch`, no SDK (the ADR-0016 and auth-stytch precedent):
 * `POST /emails` with a bearer key, a JSON body `{ from, to, subject, text }` and the
 * `Idempotency-Key` header the evidence table records (criterion 5: kept 24 hours; the same key and
 * payload sends nothing again). Text only: no HTML, no tags, no tracking.
 *
 * - **Test environments.** Outside production a recipient that is not exactly one of the vendor's
 *   four simulator addresses is refused before any call (`PROVIDER_REJECTED`): the vendor has no
 *   test mode that blocks real recipients (criterion 9 PARTIAL), so this guard is Fixora's.
 * - **Answers.** `200` with an id: the receipt. `429`: `PROVIDER_UNAVAILABLE` (refused before
 *   acting). A `409` (the key was used with another payload, or a request with it is still being
 *   processed: the first request may still deliver; review m-2): `PROVIDER_OUTCOME_UNKNOWN`. Another
 *   `4xx`: `PROVIDER_REJECTED` (a definite refusal). A `5xx`, a timeout, a lost connection and an
 *   unreadable `200`: `PROVIDER_OUTCOME_UNKNOWN` or `PROVIDER_INVALID_RESPONSE`, because the vendor
 *   may have sent it: never a success, never retried blindly.
 * - **Nothing leaks.** The key is revealed only into the header; no address, subject, body, key or
 *   answer is put in an error (static labels, no cause) and nothing is logged here.
 */

export const RESEND_PROVIDER_NAME = 'resend';
export const RESEND_EMAILS_URL = 'https://api.resend.com/emails';

/** The vendor's simulator addresses (evidence table, criterion 9): the only recipients outside production. */
export const RESEND_SIMULATOR_ADDRESSES = Object.freeze([
  'delivered@resend.dev',
  'bounced@resend.dev',
  'complained@resend.dev',
  'suppressed@resend.dev',
] as const);

/** The adapter's own deadline for one call: an engineering bound, not a business value. */
export const RESEND_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_SUBJECT_LENGTH = 998;
const MAX_TEXT_LENGTH = 100_000;

const LABELS = Object.freeze({ provider: RESEND_PROVIDER_NAME, operation: 'email.send' });
const failure = (definition: ErrorDefinition): AppError => providerFailure(definition, LABELS);

export interface ResendEmailProviderOptions {
  readonly apiKey: SecretValue;
  /** The sender on the separate Fixora sending domain (checked by `emailSenderSelectionFrom`). */
  readonly from: string;
  /**
   * FIX-ENG-007 H-7 (OD-W9-23): the separate marketing sender; absent, a `MARKETING` message is
   * refused `PROVIDER_REJECTED` before any call.
   */
  readonly marketingFrom?: string | null;
  /** `APP_ENV`: anything but `production` allows only the simulator addresses. */
  readonly appEnv: string;
  /** Test seam: the HTTP boundary. No test reaches the network. */
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

function assertMessage(message: unknown): asserts message is EmailMessage {
  if (
    !isRecord(message) ||
    typeof message.to !== 'string' ||
    message.to === '' ||
    typeof message.subject !== 'string' ||
    message.subject.trim() === '' ||
    message.subject.length > MAX_SUBJECT_LENGTH ||
    /[\r\n]/.test(message.subject) ||
    typeof message.text !== 'string' ||
    message.text.trim() === '' ||
    message.text.length > MAX_TEXT_LENGTH ||
    !isEmailToken(message.idempotencyKey) ||
    !isEmailStreamValid(message)
  ) {
    // never quotes the message: a TypeError is the caller's programming fault
    throw new TypeError('resend email provider: the message is malformed');
  }
}

export function createResendEmailProvider(options: ResendEmailProviderOptions): EmailProvider {
  if (
    !isRecord(options) ||
    typeof options.from !== 'string' ||
    typeof options.appEnv !== 'string'
  ) {
    throw new TypeError('createResendEmailProvider: options need apiKey, from and appEnv');
  }
  if (options.fetch !== undefined && typeof options.fetch !== 'function') {
    throw new TypeError('createResendEmailProvider: fetch, when given, must be a function');
  }
  const timeoutMs = options.timeoutMs ?? RESEND_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError('createResendEmailProvider: timeoutMs must be an integer from 1 to 60000');
  }
  const { apiKey, from, appEnv } = options;
  const marketingFrom = options.marketingFrom ?? null;
  if (marketingFrom !== null && (typeof marketingFrom !== 'string' || marketingFrom === '')) {
    throw new TypeError('createResendEmailProvider: marketingFrom, when given, must be an address');
  }
  const http = options.fetch ?? fetch;
  const simulatorOnly = appEnv !== 'production';

  async function send(
    message: EmailMessage,
    context: ProviderCallContext,
  ): Promise<EmailSendReceipt> {
    assertMessage(message);
    if (simulatorOnly && !(RESEND_SIMULATOR_ADDRESSES as readonly string[]).includes(message.to)) {
      // plan D-13: no real recipient outside production, whatever the vendor would accept
      throw failure(PROVIDER_REJECTED);
    }
    const marketing = message.stream === 'MARKETING';
    // no marketing sender: nothing is sent on the service stream instead
    if (marketing && marketingFrom === null) throw failure(PROVIDER_REJECTED);
    if (context.cancellation.aborted) throw failure(PROVIDER_UNAVAILABLE);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    let status: number;
    let text: string;
    try {
      let response: Response;
      try {
        response = await http(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${apiKey.reveal()}`,
            'content-type': 'application/json',
            'idempotency-key': message.idempotencyKey,
          },
          body: JSON.stringify({
            from: marketing ? marketingFrom : from,
            to: [message.to],
            subject: message.subject,
            text: message.text,
            ...(message.listUnsubscribe === undefined
              ? {}
              : {
                  // RFC 8058 one-click: the POST endpoint and the token, nothing else
                  headers: {
                    'List-Unsubscribe': `<${message.listUnsubscribe.url}>`,
                    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                  },
                }),
          }),
          redirect: 'error',
          signal: controller.signal,
        });
      } catch {
        // dispatched or not, the vendor may have acted: unknown, never a failure we can retry
        throw failure(PROVIDER_OUTCOME_UNKNOWN);
      }
      status = response.status;
      if (status === 429) throw failure(PROVIDER_UNAVAILABLE);
      // review m-2: a 409 does not prove nothing was sent; the request under that key may deliver
      if (status === 409) throw failure(PROVIDER_OUTCOME_UNKNOWN);
      if (status >= 400 && status < 500) throw failure(PROVIDER_REJECTED);
      if (status !== 200) throw failure(PROVIDER_OUTCOME_UNKNOWN);
      try {
        text = await response.text();
      } catch {
        throw failure(PROVIDER_OUTCOME_UNKNOWN);
      }
    } finally {
      clearTimeout(timer);
    }
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      throw failure(PROVIDER_INVALID_RESPONSE);
    }
    const id = isRecord(answer) ? answer.id : undefined;
    if (!isEmailToken(id)) throw failure(PROVIDER_INVALID_RESPONSE);
    return Object.freeze({ providerMessageId: id });
  }

  return Object.freeze({ name: RESEND_PROVIDER_NAME, send });
}

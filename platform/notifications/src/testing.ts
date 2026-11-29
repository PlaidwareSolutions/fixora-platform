import type { ProviderCallContext } from '@fixora/platform-adapters';

import type { EmailMessage, EmailProvider, EmailSendReceipt } from './email.js';

/**
 * TEST-ONLY (`@fixora/platform-notifications/testing`; the lint rule refuses it outside test files):
 * an `EmailProvider` that never delivers anything (FIX-ENG-006 plan D-4). It keeps the messages it
 * was given, in memory, so a test can count calls and read what would have been sent; it answers
 * `answer(message, n)`, by default a receipt `test-message-<n>`, or the error `answer` throws.
 * No deployable composes it (OD-W7-15 placeholder).
 */
export interface TestEmailProvider extends EmailProvider {
  readonly calls: readonly EmailMessage[];
  readonly contexts: readonly ProviderCallContext[];
}

export function createTestEmailProvider(
  options: {
    readonly answer?: (message: EmailMessage, n: number) => Promise<EmailSendReceipt>;
  } = {},
): TestEmailProvider {
  const calls: EmailMessage[] = [];
  const contexts: ProviderCallContext[] = [];
  const answer =
    options.answer ??
    ((_message: EmailMessage, n: number) =>
      Promise.resolve({ providerMessageId: `test-message-${String(n)}` }));
  return Object.freeze({
    name: 'test-double',
    calls,
    contexts,
    send(message: EmailMessage, context: ProviderCallContext): Promise<EmailSendReceipt> {
      calls.push(Object.freeze({ ...message }));
      contexts.push(context);
      try {
        return answer(message, calls.length);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    },
  });
}

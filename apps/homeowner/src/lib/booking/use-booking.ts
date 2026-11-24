'use client';

import { useCallback, useRef, useState } from 'react';

import type { ApiFailure, CommandOutcome, ServiceRequestCommandResponse } from '@fixora/api-client';

import { useServices } from '../app-context';
import { createGuard } from '../diagnose/guard';
import { submitCommand } from '../commands';
import { createIntentBook } from '../onboarding-property/intent-book';
import { FIRST_TASK_EVENTS } from '../reporting';
import type { BookingOffer, AllowedWindow } from './offer';
import { signatureOf } from './offer';
import { settleIntent } from './refusal';

export type SendState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'sending' }
  | { readonly phase: 'failed'; readonly outcome: Extract<CommandOutcome<never>, { ok: false }> };

/**
 * Sends one `createServiceRequest` (FIX-HO-008 D5). One `Idempotency-Key` per submission, kept across
 * retries of the same case and windows (the intent book); one call at a time (the guard); nothing
 * is reported as created until the server answers. Trade and urgency are the offer's, unchanged.
 */
export function useSend(caseId: string, offer: BookingOffer) {
  const { api, session, reporter } = useServices();
  const book = useRef(createIntentBook());
  const guard = useRef(createGuard());
  const [state, setState] = useState<SendState>({ phase: 'idle' });

  const send = useCallback(
    async (
      windows: readonly AllowedWindow[],
    ): Promise<ServiceRequestCommandResponse | undefined> => {
      const ran = await guard.current.run(async () => {
        setState({ phase: 'sending' });
        const signature = signatureOf(caseId, offer, windows);
        const known = book.current.intentFor('create', signature);
        const outcome = await submitCommand({
          session,
          ...(known === undefined ? {} : { intent: known }),
          send: (intent) =>
            api.call('createServiceRequest', {
              body: {
                property_id: offer.propertyId,
                diagnostic_case_id: caseId,
                trade_code: offer.tradeCode,
                urgency: offer.urgency,
                availability_windows: windows.map((w) => ({
                  starts_at: w.startsAt,
                  ends_at: w.endsAt,
                })),
              },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
        });
        settleIntent(book.current, 'create', signature, outcome);
        if (outcome.ok) {
          reporter.report({
            kind: 'funnel',
            name: FIRST_TASK_EVENTS.serviceRequestSent,
            route: window.location.pathname,
            state: 'sent',
          });
          return outcome.data;
        }
        setState({ phase: 'failed', outcome });
        return undefined;
      });
      return ran;
    },
    [api, session, reporter, caseId, offer],
  );
  return {
    state,
    send,
    reset: () => {
      setState({ phase: 'idle' });
    },
  };
}

export type { ApiFailure };

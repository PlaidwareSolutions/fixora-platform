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
 * `known`: the open requests the person was shown and wants another one beside; the server refuses a
 * booking while an open one is not named.
 */
export function useSend(caseId: string, offer: BookingOffer) {
  const { api, session, reporter } = useServices();
  const book = useRef(createIntentBook());
  // the last try: what was unclear then stays so when the very same one is sent again
  const last = useRef<CommandOutcome<unknown> | undefined>(undefined);
  // G-CMD-RETRY-PERSON-1: the commands of this mounted screen go out for the person it was mounted
  // for (a person change remounts it under `Protected`); a multi-step action or a kept intent never
  // goes out for someone else, and after a sign-out this mount sends nothing more
  const [owner] = useState(() => session.bind());
  const guard = useRef(createGuard());
  const [state, setState] = useState<SendState>({ phase: 'idle' });

  const send = useCallback(
    async (
      windows: readonly AllowedWindow[],
      known: readonly string[] = [],
    ): Promise<ServiceRequestCommandResponse | undefined> => {
      const ran = await guard.current.run(async () => {
        setState({ phase: 'sending' });
        const signature = `${signatureOf(caseId, offer, windows)}|${known.join()}`;
        const kept = book.current.intentFor('create', signature);
        const outcome = await submitCommand({
          session: owner,
          ...(kept === undefined ? {} : { intent: kept }),
          earlier: last.current,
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
                ...(known.length === 0 ? {} : { known_request_ids: [...known] }),
              },
              idempotencyKey: intent.idempotencyKey,
              correlationId: intent.correlationId,
            }),
        });
        last.current = outcome;
        settleIntent(book.current, 'create', signature, outcome);
        if (outcome.ok) {
          reporter.report({
            kind: 'funnel',
            name: FIRST_TASK_EVENTS.serviceRequestSent,
            route: window.location.pathname,
            state: 'sent',
            correlationId: outcome.intent.correlationId,
          });
          return outcome.data;
        }
        setState({ phase: 'failed', outcome });
        return undefined;
      });
      return ran;
    },
    [api, owner, reporter, caseId, offer],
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

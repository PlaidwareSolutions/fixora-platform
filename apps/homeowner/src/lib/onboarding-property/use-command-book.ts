'use client';

import type { ApiResult, CommandOutcome, Intent } from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { submitCommand } from '../commands';
import { createIntentBook } from './intent-book';

/**
 * Runs the named steps of an onboarding action, each with its own `Idempotency-Key` kept across
 * retries of an unchanged payload (see `intent-book.ts`). Renewal and conflict handling are those of
 * `submitCommand`.
 */
export function useCommandBook(refetch?: () => void) {
  const { session } = useServices();
  const book = useRef(createIntentBook());
  const reload = useRef(refetch);
  useEffect(() => {
    reload.current = refetch;
  });
  const [pending, setPending] = useState<string | undefined>(undefined);
  const run = useCallback(
    async <T>(
      step: string,
      payload: string,
      send: (intent: Intent) => Promise<ApiResult<T>>,
    ): Promise<CommandOutcome<T>> => {
      setPending(step);
      const known = book.current.intentFor(step, payload);
      const outcome = await submitCommand({
        session,
        send,
        ...(known === undefined ? {} : { intent: known }),
        refetch: () => {
          reload.current?.();
        },
      });
      book.current.record(step, payload, outcome);
      setPending(undefined);
      return outcome;
    },
    [session],
  );
  return { pending, run };
}

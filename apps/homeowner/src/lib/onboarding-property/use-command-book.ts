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
  // G-CMD-RETRY-PERSON-1: the commands of this mounted screen go out for the person it was mounted
  // for (a person change remounts it under `Protected`); a multi-step action or a kept intent never
  // goes out for someone else, and after a sign-out this mount sends nothing more
  const [owner] = useState(() => session.bind());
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
        session: owner,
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
    [owner],
  );
  /** Drops the kept key of these steps (see `IntentBook.forget`). */
  const forget = useCallback((...steps: readonly string[]): void => {
    for (const step of steps) book.current.forget(step);
  }, []);
  return { pending, run, forget };
}

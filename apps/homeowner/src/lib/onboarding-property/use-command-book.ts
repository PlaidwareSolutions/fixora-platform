'use client';

import type { ApiResult, CommandOutcome, Intent } from '@fixora/api-client';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../app-context';
import { submitCommand } from '../commands';
import { createIntentBook } from './intent-book';
import { type PressOutcome, runPress } from './press';

/**
 * Runs the named steps of an onboarding action, each with its own `Idempotency-Key` kept across
 * retries of an unchanged payload (see `intent-book.ts`). Renewal and conflict handling are those of
 * `submitCommand`; a `refetch` that answers a promise keeps the step pending until it is settled, and
 * `rereading` names the step meanwhile, so that the form can say why it waits.
 */
export function useCommandBook(refetch?: () => unknown) {
  const { session } = useServices();
  const book = useRef(createIntentBook());
  // the last outcome of each step: with the same key, what was unclear then stays so
  const last = useRef(
    new Map<string, { readonly payload: string; readonly outcome: CommandOutcome<unknown> }>(),
  );
  // G-CMD-RETRY-PERSON-1: the commands of this mounted screen go out for the person it was mounted
  // for (a person change remounts it under `Protected`); a multi-step action or a kept intent never
  // goes out for someone else, and after a sign-out this mount sends nothing more
  const [owner] = useState(() => session.bind());
  const reload = useRef(refetch);
  useEffect(() => {
    reload.current = refetch;
  });
  const [pending, setPending] = useState<string | undefined>(undefined);
  const [rereading, setRereading] = useState<string | undefined>(undefined);
  const run = useCallback(
    async <T>(
      step: string,
      payload: string,
      send: (intent: Intent) => Promise<ApiResult<T>>,
    ): Promise<PressOutcome<T>> => {
      setPending(step);
      const outcome = await runPress(book.current, step, payload, send, (options) =>
        submitCommand({
          session: owner,
          ...options,
          earlier: last.current.get(step)?.outcome,
          refetch: async () => {
            const read = reload.current?.();
            if (!(read instanceof Promise)) return;
            setRereading(step);
            await read;
          },
        }),
      );
      last.current.set(step, { payload, outcome });
      // another step may have started, or be read again, meanwhile: only this step's own end is said
      setPending((now) => (now === step ? undefined : now));
      setRereading((now) => (now === step ? undefined : now));
      return outcome;
    },
    [owner],
  );
  /** Drops the kept key of these steps (see `IntentBook.forget`). */
  const forget = useCallback((...steps: readonly string[]): void => {
    for (const step of steps) book.current.forget(step);
  }, []);
  /** The last press of a step and how it ended. */
  const lastOf = useCallback((step: string) => last.current.get(step), []);
  return { pending, rereading, run, forget, last: lastOf };
}

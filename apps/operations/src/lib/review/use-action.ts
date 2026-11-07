'use client';

import { useCallback, useState } from 'react';

import { useServices } from '../app-context';
import type { Refusal } from './refusals';
import type { ReviewResult } from './review-api';

/**
 * One reviewer action in flight (FIX-OPSW-005 D5, D16): `confirming` is the step that states what
 * the action will change, `busy` blocks a second click, `refusal` is the server's last refusal. The
 * outcome is reported by closed names only (`<action>:<ok|refused|failed>`), never an id, a code or
 * a note.
 */
export interface ActionState {
  readonly confirming: boolean;
  readonly busy: boolean;
  readonly refusal: Refusal | undefined;
  readonly setConfirming: (value: boolean) => void;
  readonly clearRefusal: () => void;
  readonly run: <T>(
    action: string,
    send: () => Promise<ReviewResult<T>>,
    handlers: {
      readonly onOk: (data: T, replayed: boolean) => void;
      readonly onRefusal: (refusal: Refusal) => void;
    },
  ) => Promise<void>;
}

export function useAction(): ActionState {
  const { reporter } = useServices();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined);

  const clearRefusal = useCallback(() => {
    setRefusal(undefined);
  }, []);

  const run: ActionState['run'] = useCallback(
    async (action, send, handlers) => {
      setBusy(true);
      setRefusal(undefined);
      const result = await send();
      setBusy(false);
      if (result.ok) {
        reporter.report({
          kind: 'funnel',
          name: 'review_action',
          route: '/ops',
          state: `${action}:ok`,
        });
        setConfirming(false);
        handlers.onOk(result.data, result.replayed);
        return;
      }
      reporter.report({
        kind: 'error',
        name: 'review_action',
        route: '/ops',
        state: `${action}:${result.refusal.effect === 'retry' ? 'failed' : 'refused'}`,
        correlationId: result.refusal.reference,
      });
      setConfirming(false);
      setRefusal(result.refusal);
      handlers.onRefusal(result.refusal);
    },
    [reporter],
  );

  return { confirming, busy, refusal, setConfirming, clearRefusal, run };
}

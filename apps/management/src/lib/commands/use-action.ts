'use client';

import { useCallback, useState } from 'react';

import { useServices } from '../app-context';
import type { CommandResult } from './command-api';
import type { Refusal } from './refusals';

/**
 * One action in flight (FIX-MGMT-002 D-5; the Operations `useAction`, FIX-OPSW-005 D5): `confirming`
 * is the step that states what the action will change, `busy` blocks a second click, `refusal` is the
 * server's last refusal. The outcome is reported by closed names only (`<action>:<ok|refused|failed>`),
 * never an id, a code or typed text (OD-W8-26 A).
 */

export interface ActionReportNames {
  /** The section 15 success name. */
  readonly ok: string;
  /** The error name. */
  readonly failed: string;
  readonly route: string;
}

export interface ActionState<R extends Refusal<string>> {
  readonly confirming: boolean;
  readonly busy: boolean;
  readonly refusal: R | undefined;
  readonly setConfirming: (value: boolean) => void;
  readonly clearRefusal: () => void;
  readonly run: <T>(
    action: string,
    send: () => Promise<CommandResult<T, R>>,
    handlers: {
      readonly onOk: (data: T, replayed: boolean) => void;
      readonly onRefusal: (refusal: R) => void;
    },
  ) => Promise<void>;
}

export function useAction<R extends Refusal<string>>(names: ActionReportNames): ActionState<R> {
  const { reporter } = useServices();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<R | undefined>(undefined);

  const clearRefusal = useCallback(() => {
    setRefusal(undefined);
  }, []);

  const run: ActionState<R>['run'] = useCallback(
    async (action, send, handlers) => {
      setBusy(true);
      setRefusal(undefined);
      const result = await send();
      setBusy(false);
      setConfirming(false);
      if (result.ok) {
        reporter.report({
          kind: 'funnel',
          name: names.ok,
          route: names.route,
          state: `${action}:ok`,
        });
        handlers.onOk(result.data, result.replayed);
        return;
      }
      reporter.report({
        kind: 'error',
        name: names.failed,
        route: names.route,
        state: `${action}:${result.refusal.effect === 'retry' ? 'failed' : 'refused'}`,
        correlationId: result.refusal.reference,
      });
      setRefusal(result.refusal);
      handlers.onRefusal(result.refusal);
    },
    [reporter, names],
  );

  return { confirming, busy, refusal, setConfirming, clearRefusal, run };
}

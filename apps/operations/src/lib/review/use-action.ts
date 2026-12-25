'use client';

import { useCallback, useState } from 'react';

import { useServices } from '../app-context';
import type { Refusal } from './refusals';

/**
 * One reviewer action in flight (FIX-OPSW-005 D5, D16): `confirming` is the step that states what
 * the action will change, `busy` blocks a second click, `refusal` is the server's last refusal. The
 * outcome is reported by closed names only (`<action>:<ok|refused|failed>`), never an id, a code or
 * a note. FIX-OPSW-007 reuses it with its own refusal type and report names (D-11).
 */

/** The fields of a refusal the runner reads; each screen has its own closed ids. */
export interface ActionRefusal {
  readonly effect: string;
  readonly reference: string;
}

/** The answer of one call: a success or a refusal. */
export type ActionResult<T, R extends ActionRefusal = Refusal> =
  | { readonly ok: true; readonly data: T; readonly replayed: boolean }
  | { readonly ok: false; readonly refusal: R };

export interface ActionState<R extends ActionRefusal = Refusal> {
  readonly confirming: boolean;
  readonly busy: boolean;
  readonly refusal: R | undefined;
  readonly setConfirming: (value: boolean) => void;
  readonly clearRefusal: () => void;
  readonly run: <T>(
    action: string,
    send: () => Promise<ActionResult<T, R>>,
    handlers: {
      readonly onOk: (data: T, replayed: boolean) => void;
      readonly onRefusal: (refusal: R) => void;
    },
  ) => Promise<void>;
}

/** The report names of one screen: the success (funnel) name, the failure (error) name and the route. */
export interface ActionReportNames {
  readonly ok: string;
  readonly failed: string;
  readonly route: string;
}

const REVIEW_REPORTS: ActionReportNames = Object.freeze({
  ok: 'review_action',
  failed: 'review_action',
  route: '/ops/ai-review',
});

/** The section 15 name of an action that ends the review; the state says which one. */
export const REVIEW_COMPLETED_REPORTS: ActionReportNames = Object.freeze({
  ok: 'ai_review_completed',
  failed: 'review_action',
  route: '/ops/ai-review',
});

export function useAction<R extends ActionRefusal = Refusal>(
  names: ActionReportNames = REVIEW_REPORTS,
): ActionState<R> {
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
      if (result.ok) {
        reporter.report({
          kind: 'funnel',
          name: names.ok,
          route: names.route,
          state: `${action}:ok`,
        });
        setConfirming(false);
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
      setConfirming(false);
      setRefusal(result.refusal);
      handlers.onRefusal(result.refusal);
    },
    [reporter, names],
  );

  return { confirming, busy, refusal, setConfirming, clearRefusal, run };
}

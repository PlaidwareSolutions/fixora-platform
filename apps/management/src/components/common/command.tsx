'use client';

import { CARRIED_OUT_BEFORE } from '@fixora/staff-shell';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import { type CommandDeps, type CommandResult, REPEATABLE } from '../../lib/commands/command-api';
import type { Refusal } from '../../lib/commands/refusals';
import { type ManagementOperation, isPowerAction } from '../../lib/commands/power-actions';
import { type ActionReportNames, useAction } from '../../lib/commands/use-action';
import type { OnePanel } from '../../lib/use-open';
import { ActionPanel } from './action-panel';

/**
 * One confirmed command of a Management screen (FIX-MGMT-002 D-5; FIX-MGMT-003 D-4): the panel, the
 * statement, the fields and what the answer does to the screen. A success shows the server's answer
 * and reads the screen again; a refusal is shown, and its effect is applied: `refetch` reads again
 * (nothing is resent), `second_factor` replaces the screen, `step_up` (a power action without a
 * sign-in from the last 15 minutes; FIX-MGMT-001 D10) raises the notice and marks the session
 * expired, so the gate shows the sign-in form in place while what was typed stays in the draft store
 * above it, and the same request (the same key) is confirmed again after.
 *
 * Every Management mutation is one of these (FIX-MGMT-014 D-1): `operation` and `reason` are
 * required, so the shared confirmation states the reason recorded (or that none is) and, for the
 * server's power actions, the sign-in rule, on every screen alike.
 */

/** What a screen shows after a command: the server's answer, or its refusal. */
export type Outcome<R> =
  | { readonly kind: 'done'; readonly title: string; readonly detail: ReactNode }
  | { readonly kind: 'refused'; readonly refusal: R };

export interface FormContext<R> {
  readonly deps: CommandDeps;
  /** The screen's own reason to switch actions off. */
  readonly blocked: 'stale' | 'reading' | undefined;
  readonly onOutcome: (outcome: Outcome<R>) => void;
  /** Read the screen again (after a success and after a refusal that says the record changed). */
  readonly refresh: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: R) => void;
}

export const applied = (replayed: boolean): string =>
  replayed ? ' This request had already been applied; nothing was applied twice.' : '';

export function Command<T, R extends Refusal<string>>({
  context,
  reports,
  id,
  reportAs,
  operation,
  reason,
  title,
  statement,
  valid,
  blockedBy,
  level,
  one,
  send,
  done,
  children,
}: {
  readonly context: FormContext<R>;
  /** The screen's report names (OD-W8-26 A). */
  readonly reports: ActionReportNames;
  readonly id: string;
  /** The closed action name reported; never an id. */
  readonly reportAs: string;
  /** The contract operation `send` calls: whether it is a power action is the server's list. */
  readonly operation: ManagementOperation;
  /** The reason the command records, or `null` when it takes none (FIX-MGMT-014 D-4). */
  readonly reason: string | null;
  readonly title: string;
  readonly statement: ReactNode;
  readonly valid: boolean;
  /** Why the action cannot be done at all, whatever is typed; the caller shows it. */
  readonly blockedBy?: string | undefined;
  readonly level?: 2 | 3 | 4 | 5 | undefined;
  /** Given by a screen that keeps at most one panel open. */
  readonly one?: OnePanel | undefined;
  readonly send: () => Promise<CommandResult<T, R>>;
  /** The server's answer on screen; runs once, then the screen is read again. */
  readonly done: (
    data: T,
    replayed: boolean,
  ) => Omit<Extract<Outcome<R>, { kind: 'done' }>, 'kind'>;
  readonly children?: ReactNode;
}) {
  const action = useAction<R>(reports);
  const { session, notices } = useServices();
  return (
    <ActionPanel
      id={id}
      title={title}
      statement={statement}
      reason={reason}
      power={isPowerAction(operation)}
      valid={valid}
      blockedBy={blockedBy}
      level={level}
      one={one}
      blocked={context.blocked}
      action={action}
      onConfirm={() => {
        void action.run(reportAs, send, {
          onOk: (data, replayed) => {
            const said = done(data, replayed);
            context.onOutcome({
              kind: 'done',
              ...(replayed && REPEATABLE.has(operation)
                ? { title: 'Already carried out', detail: CARRIED_OUT_BEFORE }
                : said),
            });
            context.refresh();
          },
          onRefusal: (refusal) => {
            context.onOutcome({ kind: 'refused', refusal });
            if (refusal.effect === 'second_factor') context.onBlock(refusal);
            else if (refusal.effect === 'refetch') context.refresh();
            else if (refusal.effect === 'step_up') {
              notices.raise('recent_sign_in_required');
              session.markExpired('recent_sign_in');
            }
            // the answer did not arrive: what holds now is read, not guessed
            else if (
              refusal.earlierUnknown === true ||
              (refusal.effect === 'retry' && REPEATABLE.has(operation))
            )
              context.refresh();
          },
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

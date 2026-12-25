'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { type ReadState, useCredentialDeps } from '../../lib/credentials/use-credential-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { NotForRealData } from '../review/not-for-real-data';
import { CredentialNotice } from './credential-notice';
import type { DecisionContext } from './decision-forms';

/** What a record's page hands its body. */
export interface RecordBody<T> {
  readonly data: T;
  readonly context: DecisionContext;
  readonly userId: string | undefined;
  readonly onBlock: (refusal: CredentialRefusal) => void;
  readonly notice: CredentialRefusal | undefined;
}

/**
 * The frame of one record's page, a technician's or a company's (FIX-OPSW-007 D-3, D-8): the notice
 * of rule R-1, Refresh, offline and failed reads, the outcome of the last action, and the second
 * factor in place of the page. Actions wait for a failed re-read, a lost connection and a read in
 * flight.
 */
export function RecordScreen<T>({
  title,
  noun,
  scope,
  valid,
  reading,
  children,
}: {
  readonly title: string;
  /** What the page is about, in its own sentences: "technician" or "company". */
  readonly noun: string;
  readonly scope: string;
  /** The identifier in the address is one; without it nothing is read. */
  readonly valid: boolean;
  readonly reading: ReadState<T>;
  readonly children: (body: RecordBody<T>) => ReactNode;
}) {
  const { state, refresh, busy, offline } = reading;
  const deps = useCredentialDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<CredentialRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<CredentialRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/credentials' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (listRefusal?.effect === 'second_factor' ? listRefusal : undefined);
  if (secondFactor !== undefined) {
    return (
      <>
        <StateView state="second_factor_required" reference={secondFactor.reference} />
        {shell.retryAccess === undefined ? null : (
          <button type="button" onClick={shell.retryAccess}>
            Enter the code
          </button>
        )}
      </>
    );
  }

  const context: DecisionContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope,
          onDone: (message) => {
            setDone(message);
            refresh();
          },
          onRefetch: refresh,
          onBlock: setBlocked,
          onNotice: (refusal) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal);
          },
        };
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <h1>{title}</h1>
      <NotForRealData />
      <p>
        <Link href="/ops/credentials">Back to the queue</Link>
      </p>
      <p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            shell.retryAccess?.();
            refresh();
          }}
        >
          Refresh
        </button>
      </p>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the record is read again when you are back
          online. What you typed is kept.
        </p>
      ) : null}
      {done === undefined ? null : (
        <p role="status" data-testid="done">
          {done}
        </p>
      )}
      {!valid ? (
        <p role="status" data-testid="not-found">
          That is not a {noun} identifier.
        </p>
      ) : null}
      {valid && state.phase === 'loading' ? <p role="status">Reading the {noun}.</p> : null}
      {valid && state.phase === 'failed' ? <CredentialNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <CredentialNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          {children({
            data: state.data,
            context,
            userId: shell.userId,
            onBlock: setBlocked,
            notice,
          })}
        </ShellContext.Provider>
      ) : null}
    </>
  );
}

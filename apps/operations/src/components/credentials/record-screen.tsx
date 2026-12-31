'use client';

import { type ReactNode, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import { type ReadState, useCredentialDeps } from '../../lib/credentials/use-credential-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { CredentialNotice } from './credential-notice';
import type { DecisionContext } from './decision-forms';
import { DoneHere, type DoneMessage, Empty, Loading } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead, RefreshButton } from '../page-head';
import { useSecondFactor } from '../use-second-factor';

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
  name,
  lead,
  chip,
  reference,
  noun,
  scope,
  valid,
  reading,
  children,
}: {
  /** The kind of record and its short code: the page's title until the record is read. */
  readonly title: string;
  /** What the record is called, once it is read; `undefined` keeps `title`. */
  readonly name: (data: T) => string | undefined;
  /** The code behind that name. */
  readonly reference: string;
  /** One sentence about the page. */
  readonly lead: string;
  /** The record's state in the head, once it is read. */
  readonly chip?: (data: T) => string;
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
  const [notice, setNotice] = useState<CredentialRefusal | undefined>(undefined);
  const [done, setDone] = useState<DoneMessage | undefined>(undefined);
  const code = useSecondFactor(refresh, setNotice);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/credentials' });
  }, [reporter]);

  const listRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const codeNeeded = code.needed(listRefusal);
  if (codeNeeded !== undefined) return codeNeeded;

  const context: DecisionContext | undefined =
    deps === undefined
      ? undefined
      : {
          deps,
          scope,
          onDone: (message) => {
            setDone({ text: message });
            refresh();
          },
          onRefetch: refresh,
          onBlock: code.onBlock,
          onNotice: (refusal) => {
            if (refusal !== undefined) setDone(undefined);
            setNotice(refusal);
          },
        };
  // actions wait for a failed re-read, a lost connection and a read in flight (D-3)
  const named = valid && state.phase === 'ready' ? name(state.data) : undefined;
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;

  return (
    <>
      <PageHead
        title={named ?? title}
        reference={named === undefined ? undefined : reference}
        tab={title}
        lead={lead}
        state={state.phase === 'ready' ? chip?.(state.data) : undefined}
        back={{ href: '/ops/credentials', label: 'Back to the queue' }}
      >
        <RefreshButton
          busy={busy}
          failed={listRefusal !== undefined}
          onRefresh={() => {
            shell.retryAccess?.();
            refresh();
          }}
        />
      </PageHead>
      {offline ? (
        <OfflineNotice>
          Actions are switched off; the record is read again when you are back online. What you
          typed is kept.
        </OfflineNotice>
      ) : null}
      {done === undefined ? null : <DoneHere message={done} settled={!busy} />}
      {!valid ? (
        <Empty icon="search" testId="not-found" announced>
          That is not a {noun} reference.
        </Empty>
      ) : null}
      {valid && state.phase === 'loading' ? <Loading>Reading the {noun}.</Loading> : null}
      {valid && state.phase === 'failed' ? (
        <CredentialNotice refusal={state.refusal} reads="unsaid" />
      ) : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <CredentialNotice refusal={state.stale} reads="unsaid" />
      ) : null}
      {valid && state.phase === 'ready' && context !== undefined ? (
        <ShellContext.Provider
          value={{
            ...shell,
            staleLists: actionsOff,
            readFailed: state.stale !== undefined,
            readingAgain: busy,
          }}
        >
          {children({
            data: state.data,
            context,
            userId: shell.userId,
            onBlock: code.onBlock,
            notice,
          })}
        </ShellContext.Provider>
      ) : null}
    </>
  );
}

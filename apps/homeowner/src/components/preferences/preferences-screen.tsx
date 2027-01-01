'use client';

import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { createInFlight } from '../../lib/notifications/actions';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { changeOnce } from '../../lib/preferences/actions';
import {
  type Change,
  changePayload,
  changeStep,
  pressChange,
  rereads,
  sendChange,
} from '../../lib/preferences/change';
import { type Confirming, confirmHolds } from '../../lib/preferences/confirm';
import { type FocusTarget, PREFERENCES_HEADING_ID, applyFocus } from '../../lib/preferences/focus';
import { loadChoices } from '../../lib/preferences/load';
import { choiceKey } from '../../lib/preferences/read';
import { PREFERENCE_WORDS } from '../../lib/preferences/words';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import {
  type ItemFailure,
  PreferenceLinks,
  PreferenceList,
  type PreferenceNotice,
  PreferenceNoticeRegion,
  PreferencesUnreadable,
} from './preferences-view';

/**
 * `/account/preferences` (FIX-HO-017 Part 2): the communication-preference choices exactly as the
 * server states them (G-HO-017-1 option A), re-read on return to the tab, `online`, retry and after
 * every answer (D-22). A change is chosen, confirmed in place for the choice it names (D-20), then
 * sent once per intent (D-21); the outcome is shown only from the server's answer, and a conflict
 * or refusal re-reads. Nothing is stored on the device.
 */
function PreferencesScreen() {
  const { api } = useServices();
  const { state, retry, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadChoices(api, correlationId, signal),
    'account:preferences',
  );
  const commands = useCommandBook(retry);
  // one send per choice at a time, guarded outside React state (the inbox's guard)
  const guard = useRef(createInFlight());
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<Confirming | undefined>(undefined);
  const [notice, setNotice] = useState<PreferenceNotice>(undefined);
  const [failures, setFailures] = useState<ReadonlyMap<string, ItemFailure>>(new Map());
  const focus = useRef<FocusTarget>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (focus.current !== undefined && applyFocus(focus.current, document)) {
      focus.current = undefined;
    }
  });

  const choices =
    state.phase === 'success' && state.data.kind === 'choices' ? state.data.choices : undefined;
  // D-20: a re-read that no longer shows the confirmed change closes the confirm state, said so;
  // derived, so no change can be sent for a choice the page no longer offers
  const closed =
    confirming !== undefined &&
    state.phase === 'success' &&
    sending.size === 0 &&
    !confirmHolds(confirming, choices);
  const open = closed ? undefined : confirming;
  // review MINOR-3: once closed, the confirm state is dropped for good (a later read that shows the
  // old value again never reopens it) and the page keeps saying why, adjusted during this render
  if (closed) {
    setConfirming(undefined);
    setNotice({ kind: 'confirm_closed', key: choiceKey(confirming) });
  }
  // and focus moves to the heading of the choice it named
  const closedKey = notice?.kind === 'confirm_closed' ? notice.key : undefined;
  useEffect(() => {
    if (closedKey !== undefined) applyFocus({ kind: 'choice', key: closedKey }, document);
  }, [closedKey]);

  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  if (state.data.kind === 'unreadable') return <PreferencesUnreadable onRetry={retry} />;
  const shown = state.data.choices;

  const setFailure = (key: string, failure: ItemFailure | undefined): void => {
    setFailures((current) => {
      const next = new Map(current);
      if (failure === undefined) next.delete(key);
      else next.set(key, failure);
      return next;
    });
  };

  function choose(change: Change): void {
    setNotice(undefined);
    setFailure(choiceKey(change), undefined);
    setConfirming(change);
    focus.current = { kind: 'confirm' };
  }

  function back(): void {
    if (confirming !== undefined) focus.current = { kind: 'control', key: choiceKey(confirming) };
    setConfirming(undefined);
  }

  function confirm(): Promise<boolean> {
    const change = open;
    // never a change the page no longer offers
    if (change === undefined || !confirmHolds(change, shown)) return Promise.resolve(false);
    return changeOnce(
      guard.current,
      {
        send: (target) =>
          pressChange(
            () =>
              commands.run(changeStep(target), changePayload(target), (intent) =>
                sendChange(api, target, intent),
              ),
            target,
          ),
        alive: () => alive.current,
        sending: setSending,
        begin: (target) => {
          setNotice(undefined);
          setFailure(choiceKey(target), undefined);
        },
        settled: (target, result) => {
          setConfirming(undefined);
          focus.current = { kind: 'choice', key: choiceKey(target) };
          if (result.kind === 'recorded') {
            setNotice({
              kind: 'recorded',
              topic: result.answer.topic,
              enabled: result.answer.enabled,
            });
          } else if (result.kind === 'conflict') {
            setNotice({ kind: 'conflict' });
          } else if (result.kind === 'refused') {
            setNotice({ kind: 'refused' });
          } else if (result.kind === 'unreadable') {
            setNotice({ kind: 'unreadable_answer' });
          } else if (result.kind === 'unconfirmed') {
            setNotice({ kind: 'unconfirmed' });
          } else {
            setFailure(choiceKey(target), {
              state: result.state,
              ...(result.reference === undefined ? {} : { reference: result.reference }),
            });
          }
          // D-21: every answer of the server is followed by a fresh read (a conflict was already
          // re-read by the command book; one more read is harmless and keeps the rule simple)
          if (rereads(result)) retry();
        },
      },
      change,
    );
  }

  return (
    <>
      <PreferenceNoticeRegion notice={notice} reads={{ failed: state.stale, running: reading }} />
      <PreferenceList
        choices={shown}
        stale={state.stale}
        confirming={open}
        sending={sending}
        failures={failures}
        onChoose={choose}
        onConfirm={() => {
          void confirm();
        }}
        onBack={back}
        onReadAgain={() => {
          // the note goes once the read answers, and the button with it
          document.getElementById(PREFERENCES_HEADING_ID)?.focus();
          return retry();
        }}
      />
    </>
  );
}

export function PreferencesPage() {
  return (
    <Protected>
      <h1 id={PREFERENCES_HEADING_ID} tabIndex={-1}>
        {PREFERENCE_WORDS.heading}
      </h1>
      <p>{PREFERENCE_WORDS.intro}</p>
      <PreferencesScreen />
      <PreferenceLinks />
    </Protected>
  );
}

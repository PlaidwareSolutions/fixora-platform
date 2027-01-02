'use client';

import { type ClientState, classifyFailure, createCorrelation } from '@fixora/api-client';
import { SKIPPED_TIME } from '@fixora/shared-types';
import { type Ref, useCallback, useEffect, useRef, useState } from 'react';

import {
  type ActionIntent,
  type ActionIntentStore,
  deviceActionIntentStore,
} from '../lib/action-intents';
import { useMountBinding, useServices } from '../lib/app-context';
import {
  type AvailabilityView,
  type DraftRow,
  type SaveSettled,
  MAX_WINDOWS,
  bodyOf,
  buildSave,
  draftOf,
  inZoneNow,
  instantOf,
  isDirty,
  loadAvailability,
  resolvesSave,
  rowOf,
  sendAvailability,
  settleSave,
} from '../lib/availability';
import { type TechnicianProfile, loadTechnicianContext } from '../lib/context';
import { type OwnerRefusal, ownerAllows } from '../lib/owner';
import { type AccountRefusal, accountRefusalOf, isAccountRefusal } from '../lib/refusal';
import { isExpiredAnswer, useLoad } from '../lib/use-load';
import { keptSend } from '../lib/kept-sends';
import { stillStored } from '../lib/shown-send';
import { type Zone, deviceZone } from '../lib/zoned-time';
import type { AbandonStage } from '../lib/telemetry/abandonment';
import { useHoldsUnsent } from '../lib/telemetry/use-holds-unsent';
import { StateView } from './state-view';
import { useSendNotice } from './send-notice';
import { TimeRange } from './time-range';
import { TypedTimeNote } from './typed-time-note';

/** What the last save attempt came to; the screen never claims more than the code proves. */
export type Notice =
  | { readonly kind: 'saved' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'not_accepted' }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'problem'; readonly text: string }
  | { readonly kind: 'failed'; readonly state: ClientState; readonly reference: string };

export type Editor =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string }
  | { readonly phase: 'ready'; readonly notice?: Notice }
  | { readonly phase: 'sending' }
  /** `initial`: shown from a stored intent on first load, so it does not take focus. */
  | {
      readonly phase: 'unconfirmed';
      /** The key of the send this screen shows: Check means that one, never another stored since. */
      readonly sendKey: string;
      readonly initial?: boolean;
    };

export interface EditorHandlers {
  readonly edit: (index: number, field: 'start' | 'end', value: string) => void;
  readonly add: () => void;
  readonly remove: (index: number) => void;
  readonly discard: () => void;
  readonly save: () => void;
  readonly check: () => void;
  readonly reload: () => void;
}

const ZONE_MOVED_AT_SAVE =
  'The time zone of this device has changed, so nothing was sent. Check the times below, then save.';

const NOTICE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  saved: 'Saved. Fixora confirmed it. The windows below are what Fixora now holds.',
  conflict:
    'Your availability was changed somewhere else since you opened this page, so nothing was saved. The windows below are what Fixora holds now.',
  not_accepted:
    'Fixora did not accept that save, and does not say why. Your changes are still below.',
  forbidden: 'The server did not allow this. Nothing was saved.',
  invalid: 'The server did not accept those windows. Nothing was saved.',
  blocked:
    'An earlier save has not been confirmed yet on this device. Reload the page to check it.',
});

/** What the persistent live region says for a state; empty while nothing has changed yet. */
export function announcementOf(editor: Editor): string {
  switch (editor.phase) {
    case 'sending':
      return 'Saving your availability. It is not confirmed yet.';
    case 'unconfirmed':
      return 'We could not confirm your availability. It is not final.';
    case 'ready':
      if (editor.notice === undefined) return '';
      if (editor.notice.kind === 'problem') return editor.notice.text;
      if (editor.notice.kind === 'failed')
        return 'Fixora could not answer. See the message on the page.';
      return Object.hasOwn(NOTICE_TEXT, editor.notice.kind)
        ? (NOTICE_TEXT[editor.notice.kind] ?? '')
        : '';
    default:
      return '';
  }
}

/** Whether a state replaced the controls and so should take focus. */
export function takesFocus(editor: Editor): boolean {
  if (editor.phase === 'unconfirmed') return editor.initial !== true;
  return editor.phase === 'sending' || (editor.phase === 'ready' && editor.notice !== undefined);
}

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

function NoticeView({
  notice,
  focusRef,
}: {
  readonly notice: Notice;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  if (notice.kind === 'failed') {
    return (
      <section tabIndex={-1} ref={focusRef} data-state="save_failed">
        <StateView state={notice.state} reference={notice.reference} />
      </section>
    );
  }
  const text =
    notice.kind === 'problem'
      ? notice.text
      : Object.hasOwn(NOTICE_TEXT, notice.kind)
        ? (NOTICE_TEXT[notice.kind] ?? '')
        : '';
  return (
    <section
      className="notice"
      data-state={notice.kind}
      data-testid="save-notice"
      tabIndex={-1}
      ref={focusRef}
    >
      <p>{text}</p>
    </section>
  );
}

/** The presentational body of one editor (static-markup testable). */
export function EditorBody(props: {
  readonly editor: Editor;
  readonly view: AvailabilityView | undefined;
  readonly draft: readonly DraftRow[];
  /** The zone the texts of `draft` are in. */
  readonly zone?: Zone;
  /** The device changed its zone while the form was open. */
  readonly zoneMoved?: boolean;
  readonly handlers: EditorHandlers;
  readonly focusRef?: Ref<HTMLElement> | undefined;
}) {
  const { editor, view, draft, handlers, focusRef, zone = deviceZone(), zoneMoved = false } = props;
  const live = (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="live-region"
      style={VISUALLY_HIDDEN}
    >
      {announcementOf(editor)}
    </div>
  );
  if (editor.phase === 'loading')
    return (
      <>
        {live}
        <StateView state="loading" />
      </>
    );
  if (editor.phase === 'error' || view === undefined) {
    return (
      <>
        {live}
        <StateView
          state={editor.phase === 'error' ? editor.state : 'unexpected'}
          {...(editor.phase === 'error' ? { reference: editor.reference } : {})}
          onRetry={handlers.reload}
          alwaysRetry
        />
      </>
    );
  }
  const busy = editor.phase === 'sending';
  const dirty = isDirty(draft, view);
  return (
    <>
      {live}
      <section aria-labelledby="held-heading" data-testid="held">
        <h3 id="held-heading">What Fixora holds for you now</h3>
        {view.windows.length === 0 ? (
          <div className="empty">
            <span className="icon-chip" data-icon="history" aria-hidden="true" />
            <p data-testid="held-empty">Fixora holds no availability windows for you.</p>
          </div>
        ) : (
          <ul className="rows" data-testid="held-list">
            {view.windows.map((w) => (
              <li key={`${w.startsAt}|${w.endsAt}`} data-testid="held-window">
                <span className="icon-chip" data-icon="history" aria-hidden="true" />
                <div className="row-text">
                  <p className="row-title">
                    <TimeRange startsAt={w.startsAt} endsAt={w.endsAt} zone={zone} />
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {editor.phase === 'sending' ? (
        <section
          className="state"
          data-state="sending"
          data-icon="sync"
          tabIndex={-1}
          ref={focusRef}
        >
          <h3>Saving your availability</h3>
          <p>It is not confirmed yet. Wait for Fixora to answer.</p>
        </section>
      ) : null}
      {editor.phase === 'unconfirmed' ? (
        <section
          className="state"
          data-state="unconfirmed"
          data-icon="alert"
          tabIndex={-1}
          ref={focusRef}
        >
          <h3>We could not confirm your availability</h3>
          <p>
            It is not final. Fixora may or may not have received it. Check with Fixora to find out;
            this cannot save it twice.
          </p>
          <p>
            <button type="button" onClick={handlers.check} data-testid="check">
              Check with Fixora
            </button>
          </p>
        </section>
      ) : null}
      {editor.phase === 'ready' && editor.notice !== undefined ? (
        <NoticeView notice={editor.notice} focusRef={focusRef} />
      ) : null}
      {editor.phase !== 'unconfirmed' ? (
        <form
          aria-labelledby="edit-heading"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            handlers.save();
          }}
        >
          <h3 id="edit-heading">Your windows</h3>
          <p className="help">
            All times here are in <span data-testid="device-zone">{zone.label}</span>, the time zone
            of this device. Saving replaces the whole list.
          </p>
          <p role="status" data-testid="zone-moved">
            {zoneMoved
              ? `The time zone of this device has changed. The times below are now in ${zone.label}. Check the ones you typed.`
              : ''}
          </p>
          <ul className="plain windows" data-testid="draft-list">
            {draft.map((row, index) => (
              <li key={index} data-testid="draft-row">
                <div>
                  <label htmlFor={`start-${String(index)}`}>Window {index + 1} starts</label>
                  <input
                    id={`start-${String(index)}`}
                    type="datetime-local"
                    value={row.start}
                    disabled={busy}
                    onChange={(e) => {
                      handlers.edit(index, 'start', e.target.value);
                    }}
                    aria-describedby={`start-note-${String(index)}`}
                  />
                  <TypedTimeNote
                    id={`start-note-${String(index)}`}
                    text={row.start}
                    iso={instantOf(row.start, row.givenStart)}
                  />
                </div>
                <div>
                  <label htmlFor={`end-${String(index)}`}>Window {index + 1} ends</label>
                  <input
                    id={`end-${String(index)}`}
                    type="datetime-local"
                    value={row.end}
                    disabled={busy}
                    onChange={(e) => {
                      handlers.edit(index, 'end', e.target.value);
                    }}
                    aria-describedby={`end-note-${String(index)}`}
                  />
                  <TypedTimeNote
                    id={`end-note-${String(index)}`}
                    text={row.end}
                    iso={instantOf(row.end, row.givenEnd)}
                  />
                </div>
                <p>
                  <button
                    type="button"
                    className="quiet"
                    disabled={busy}
                    onClick={() => {
                      handlers.remove(index);
                    }}
                  >
                    Remove window {index + 1}
                  </button>
                </p>
              </li>
            ))}
          </ul>
          <p>
            <button
              type="button"
              className="quiet"
              onClick={handlers.add}
              disabled={busy || draft.length >= MAX_WINDOWS}
              data-testid="add-window"
            >
              Add a window
            </button>
          </p>
          <p className="actions">
            <button type="submit" disabled={busy || !dirty} data-testid="save">
              Save availability
            </button>{' '}
            <button
              type="button"
              className="quiet"
              onClick={handlers.discard}
              disabled={busy || !dirty}
            >
              Discard changes
            </button>
          </p>
        </form>
      ) : null}
    </>
  );
}

/**
 * FIX-TECH-OWNER-BIND review: what the editor does when the owner check stops a stored save. Another
 * person: the context is read again (`onOwnerChanged`); no answer: the ordinary error. Nothing is sent.
 */
export function saveRefusal(
  show: (next: Editor) => void,
  onOwnerChanged: () => void,
): OwnerRefusal {
  return {
    failed: (failure) => {
      show({ phase: 'error', state: classifyFailure(failure), reference: failure.correlationId });
    },
    other: () => {
      show({ phase: 'loading' });
      onOwnerChanged();
    },
  };
}

/**
 * FIX-TECH-019 Part 2 D-4: what the availability screen holds unsent: windows that differ from what
 * Fixora holds, while the editor is ready (a save in flight or waiting for an answer was sent).
 */
export function unsentStage(
  editor: Editor,
  view: AvailabilityView | undefined,
  draft: readonly DraftRow[],
): AbandonStage | undefined {
  if (editor.phase !== 'ready' || view === undefined) return undefined;
  const held = draftOf(view);
  const same =
    held.length === draft.length &&
    held.every((row, i) => {
      const other: DraftRow | undefined = draft[i];
      return row.start === other?.start && row.end === other.end;
    });
  return same ? undefined : 'entry_unsent';
}

/** The windows of a kept save, as the editor shows them. */
const rowsOf = (payload: ActionIntent['payload']): readonly DraftRow[] =>
  (bodyOf(payload)?.windows ?? []).map((w) => rowOf(w.starts_at, w.ends_at));

/** One technician's editor: read, edit, send with a stored key, pending until the server confirms. */
export function AvailabilityEditor({
  technicianId,
  ownerId,
  onOwnerChanged = () => undefined,
  onRefused,
}: {
  readonly technicianId: string;
  /** FIX-TECH-OWNER-BIND: the signed-in person as the server named them; the owner of the stored save. */
  readonly ownerId: string | undefined;
  /** Review MINOR-1: the server now names someone else; the context is read again, nothing is sent. */
  readonly onOwnerChanged?: () => void;
  /** The account is refused, by a read or a save: no company's times are shown any more. */
  readonly onRefused?: (refusal: AccountRefusal) => void;
}) {
  const { api, session, reporter } = useServices();
  // G-CMD-RETRY-PERSON-1: the screen's ONE binding, taken at mount (plan section 0)
  const bound = useMountBinding();
  const [editor, setEditor] = useState<Editor>({ phase: 'loading' });
  const [view, setView] = useState<AvailabilityView | undefined>(undefined);
  const [draft, setDraft] = useState<readonly DraftRow[]>([]);
  const [store] = useState<ActionIntentStore>(() => deviceActionIntentStore());
  const [attempt, setAttempt] = useState(0);
  /** The zone the texts of the draft are in; `followZone` moves it. */
  const [zone, setZone] = useState<Zone>(() => deviceZone());
  const live = useRef(true);
  const sendingRef = useRef(false);
  const viewRef = useRef<AvailabilityView | undefined>(undefined);
  const focusRef = useRef<HTMLElement>(null);
  const { node: sendNotice, say, clear: clearNotice } = useSendNotice();
  /**
   * The windows of a save forgotten in another tab: typed here, so they stay on the page after the
   * re-read, with the zone they were written in.
   */
  const droppedRef = useRef<{ readonly rows: readonly DraftRow[]; readonly zone: string }>(
    undefined,
  );
  /** The save the page shows as not confirmed: its instants, whatever zone the device moves to. */
  const shownSave = useRef<ActionIntent>(undefined);
  /** A save that is gone from the device: its windows are typed again from the instants that were sent. */
  const dropSave = useCallback((intent: ActionIntent) => {
    droppedRef.current = { rows: rowsOf(intent.payload), zone: deviceZone().id };
  }, []);
  const route = '/availability';
  // FIX-TECH-019 Part 2: the screen's one holdsUnsent signal
  useHoldsUnsent(route, unsentStage(editor, view, draft));

  const [zoneMoved, setZoneMoved] = useState(false);
  const zoneRef = useRef(zone);

  /** The rows of a read or of a stored save, written in the zone the device has now. */
  const write = useCallback((rows: readonly DraftRow[]) => {
    zoneRef.current = deviceZone();
    setZone(zoneRef.current);
    setZoneMoved(false);
    setDraft(rows);
  }, []);

  /**
   * The device may change its zone while the form is open. The form follows: times nobody changed are
   * written anew, and the form asks to check the typed ones, without taking the focus. True when it had changed.
   */
  const followZone = useCallback((): boolean => {
    const now = deviceZone();
    if (now.id === zoneRef.current.id) return false;
    zoneRef.current = now;
    setZone(now);
    setDraft(inZoneNow);
    setZoneMoved(true);
    return true;
  }, []);
  useEffect(() => {
    const back = (): void => {
      followZone();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [followZone]);

  const adopt = useCallback(
    (next: AvailabilityView) => {
      viewRef.current = next;
      setView(next);
      write(draftOf(next));
    },
    [write],
  );

  const show = useCallback((next: Editor) => {
    if (live.current) setEditor(next);
  }, []);

  // the account is refused, whichever read or save heard it: the whole page says so, not this editor
  useEffect(() => {
    if (editor.phase === 'error' && isAccountRefusal(editor.state)) {
      onRefused?.({ state: editor.state, reference: editor.reference });
    }
  }, [editor, onRefused]);

  /** Sends the stored intent; afterwards the server's own list is read and shown. */
  const run = useCallback(
    async (intent: ActionIntent) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      try {
        // review MINOR-1: the person signed in is read again right before the stored key goes out
        const gate = await ownerAllows(
          api,
          bound,
          intent.ownerId,
          createCorrelation().correlationId,
          saveRefusal(show, onOwnerChanged),
          keptSend(
            () => store.standing(intent.ownerId, intent.idempotencyKey),
            (why) => {
              dropSave(intent);
              say(why);
              setAttempt((n) => n + 1);
            },
          ),
        );
        if (gate === undefined) return;
        clearNotice();
        show({ phase: 'sending' });
        const outcome = await sendAvailability(api, gate.session, technicianId, intent);
        const settled: SaveSettled = settleSave(outcome);
        // G-OWNER-BIND-1: a retry dropped after a renewal to someone else: nothing more is done here
        if (gate.stopped()) return;
        if (resolvesSave(settled)) store.resolve(technicianId, ownerId, intent.idempotencyKey);
        const refusal = accountRefusalOf(outcome);
        if (refusal !== undefined) {
          show({ phase: 'error', ...refusal });
          return;
        }
        if (settled.kind === 'unconfirmed') {
          shownSave.current = intent;
          show({ phase: 'unconfirmed', sendKey: intent.idempotencyKey });
          return;
        }
        if (settled.kind === 'saved' || settled.kind === 'conflict') {
          // the answer to show is the server's own list, read again
          const again = await loadAvailability(
            api,
            technicianId,
            createCorrelation().correlationId,
          );
          // G-CMD-RETRY-PERSON-1: the person may have changed during the re-read: nothing is applied
          if (!live.current || !gate.current()) return;
          if (again.ok) {
            adopt(again.data);
            if (settled.kind === 'saved') {
              reporter.report({ kind: 'funnel', name: 'availability_saved', route });
            }
            show({ phase: 'ready', notice: { kind: settled.kind } });
          } else {
            show({
              phase: 'error',
              state: classifyFailure(again.failure),
              reference: again.failure.correlationId,
            });
          }
          return;
        }
        // a refusal keeps the person's draft so nothing typed is lost
        show({
          phase: 'ready',
          notice:
            settled.kind === 'failed'
              ? {
                  kind: 'failed',
                  state: settled.state as ClientState,
                  reference: settled.reference,
                }
              : { kind: settled.kind },
        });
      } finally {
        sendingRef.current = false;
      }
    },
    [
      api,
      bound,
      reporter,
      show,
      store,
      technicianId,
      ownerId,
      adopt,
      dropSave,
      onOwnerChanged,
      say,
      clearNotice,
    ],
  );

  useEffect(() => {
    live.current = true;
    const { correlationId } = createCorrelation();
    void (async () => {
      const answer = await session.withRenewal(
        () => loadAvailability(api, technicianId, correlationId),
        isExpiredAnswer,
      );
      if (!live.current) return;
      if (!answer.ok) {
        const state = classifyFailure(answer.failure);
        reporter.report({ kind: 'error', name: 'load_failed', route, state, correlationId });
        show({ phase: 'error', state, reference: answer.failure.correlationId });
        return;
      }
      adopt(answer.data);
      // a stored unresolved save is shown as "not confirmed" and never resent by itself (D7)
      const stored = store.get(technicianId, ownerId);
      const body = stored?.action === 'availability' ? bodyOf(stored.payload) : undefined;
      const dropped = droppedRef.current;
      droppedRef.current = undefined;
      if (stored !== undefined && body !== undefined) {
        shownSave.current = stored;
        write(rowsOf(stored.payload));
        show({ phase: 'unconfirmed', sendKey: stored.idempotencyKey, initial: true });
      } else {
        if (stored !== undefined) store.resolve(technicianId, ownerId, stored.idempotencyKey);
        if (dropped !== undefined) {
          write(inZoneNow(dropped.rows));
          // the device changed its zone before the re-read: the form says so, as `followZone` does
          setZoneMoved(dropped.zone !== zoneRef.current.id);
        }
        show({ phase: 'ready' });
      }
    })();
    return () => {
      live.current = false;
    };
  }, [api, session, reporter, technicianId, ownerId, attempt, show, store, adopt, write]);

  const focusKey = takesFocus(editor)
    ? `${editor.phase}:${editor.phase === 'ready' ? (editor.notice?.kind ?? '') : ''}`
    : '';
  useEffect(() => {
    if (focusKey !== '') focusRef.current?.focus();
  }, [focusKey]);

  const handlers: EditorHandlers = {
    edit: (index, field, value) => {
      setDraft((rows) => rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
    },
    add: () => {
      setDraft((rows) => [...rows, { start: '', end: '' }]);
    },
    remove: (index) => {
      setDraft((rows) => rows.filter((_, i) => i !== index));
    },
    discard: () => {
      if (viewRef.current !== undefined) write(draftOf(viewRef.current));
      show({ phase: 'ready' });
    },
    save: () => {
      const current = viewRef.current;
      if (current === undefined || sendingRef.current) return;
      // never sends a time that is not the one the person was looking at
      if (followZone()) {
        show({ phase: 'ready', notice: { kind: 'problem', text: ZONE_MOVED_AT_SAVE } });
        return;
      }
      const built = buildSave(draft, current.version);
      if (!built.ok) {
        const where = built.row === undefined ? '' : ` Check window ${String(built.row)}.`;
        const text =
          built.problem === 'too_many'
            ? `At most ${String(MAX_WINDOWS)} windows can be saved.`
            : built.problem === 'order'
              ? `A window must end after it starts.${where}`
              : built.problem === 'skipped'
                ? `${SKIPPED_TIME}${where}`
                : `Enter a real start and end for every window, or remove it.${where}`;
        show({ phase: 'ready', notice: { kind: 'problem', text } });
        return;
      }
      const begun = store.begin(technicianId, ownerId, 'availability', built.payload);
      if (begun.kind === 'unreadable') {
        say('unchecked');
        return;
      }
      if (begun.kind === 'blocked') {
        show({ phase: 'ready', notice: { kind: 'blocked' } });
        return;
      }
      void run(begun.intent);
    },
    // "Check with Fixora": the same stored key and body, so the server returns the prior result
    check: () => {
      const shownKey = editor.phase === 'unconfirmed' ? editor.sendKey : undefined;
      const stored = stillStored(store.peek(technicianId, ownerId), shownKey);
      if (stored?.action === 'availability') {
        store.takeBack(stored.ownerId, stored.idempotencyKey);
        void run(stored);
      } else {
        if (shownKey !== undefined) {
          // what was typed is back in the editor after the re-read. Never the texts of the draft: they
          // may have been typed in another zone, and nobody saw the form since
          if (shownSave.current?.idempotencyKey === shownKey) dropSave(shownSave.current);
          say('elsewhere');
        }
        setAttempt((n) => n + 1);
      }
    },
    reload: () => {
      show({ phase: 'loading' });
      setAttempt((n) => n + 1);
    },
  };

  return (
    <>
      {sendNotice}
      <EditorBody
        editor={editor}
        view={view}
        draft={draft}
        zone={zone}
        zoneMoved={zoneMoved}
        handlers={handlers}
        focusRef={focusRef}
      />
    </>
  );
}

/** `/availability`: who the server says I am as a technician, then one editor per technician record. */
export function AvailabilityScreen() {
  const { api } = useServices();
  const { result, retry } = useLoad(
    (correlationId) => loadTechnicianContext(api, correlationId),
    'availability-context',
  );
  const [refused, setRefused] = useState<AccountRefusal>();
  if (refused !== undefined) {
    return (
      <StateView
        state={refused.state}
        reference={refused.reference}
        onRetry={() => {
          setRefused(undefined);
          retry();
        }}
        alwaysRetry
      />
    );
  }
  if (result.phase === 'loading') return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        alwaysRetry
      />
    );
  }
  if (result.data.kind === 'none') {
    return (
      <section
        className="state"
        data-state="no_technician_profile"
        data-icon="account"
        aria-labelledby="no-profile"
      >
        <h2 id="no-profile">No technician profile</h2>
        <p>There is no technician profile for your account, so there is no availability to set.</p>
      </section>
    );
  }
  return (
    <>
      <section className="notice" data-testid="availability-intent-note">
        <p>
          Availability is your own intent to work. It does not assign you a job and does not create
          an appointment: Fixora decides what, if anything, to offer you.
        </p>
      </section>
      {result.data.profiles.map((profile: TechnicianProfile) => (
        <section
          className="profile"
          key={profile.technician.id}
          aria-labelledby={`avail-${profile.technician.id}`}
        >
          <h2 id={`avail-${profile.technician.id}`}>{profile.contractorName ?? 'Your company'}</h2>
          <AvailabilityEditor
            technicianId={profile.technician.id}
            ownerId={result.data.userId}
            onOwnerChanged={retry}
            onRefused={setRefused}
          />
        </section>
      ))}
    </>
  );
}

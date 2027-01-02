'use client';

import { type ApiFailure, classifyFailure, createCorrelation } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { createInFlight, markReadOnce, openOnce } from '../../lib/notifications/actions';
import { type FocusTarget, INBOX_HEADING_ID, applyFocus } from '../../lib/notifications/focus';
import { inboxSignal } from '../../lib/notifications/inbox-signal';
import { recordTarget } from '../../lib/notifications/links';
import { type Resolved, loadInboxPage, resolveTarget } from '../../lib/notifications/load';
import {
  markReadPayload,
  markReadStep,
  sendMarkRead,
  settleMarkRead,
} from '../../lib/notifications/mark-read';
import { type InboxItem, type ReadAnswer, shownItems } from '../../lib/notifications/read';
import { serviceUpdatesOff } from '../../lib/notifications/service-updates';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { loadChoices } from '../../lib/preferences/load';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { POLL } from '../../lib/status/polling';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import {
  INBOX_WORDS,
  InboxList,
  type InboxNotice,
  InboxNoticeRegion,
  InboxUnreadable,
  type ItemFailure,
  ServiceUpdatesOff,
} from './inbox-view';

interface Older {
  readonly items: readonly InboxItem[];
  readonly nextAfter: string | null;
}

/**
 * Mounted only under an empty inbox, so the choices are read only there, once and on return to the
 * page (never on the inbox's timer). Until they are read, or when they cannot be, nothing is said.
 */
function UpdatesOffNote() {
  const { api } = useServices();
  const { state } = useRevalidatingLoad(
    (correlationId, signal) => loadChoices(api, correlationId, signal),
    'notifications:choices',
  );
  return state.phase === 'success' && serviceUpdatesOff(state.data) ? <ServiceUpdatesOff /> : null;
}

/**
 * `/notifications` (FIX-HO-017 Part 1): the caller's delivered in-app notices from the server, page
 * one re-read on return, `online`, retry and every `POLL.ceilingMs` while visible and no older page
 * is shown (D-8); older pages appended on request and dropped whenever page one is re-read. A notice
 * is marked read only through the server, one intent per notice and version (D-6).
 */
function InboxScreen() {
  const { api, session } = useServices();
  const router = useRouter();
  const { state, retry, reread, revision, reading } = useRevalidatingLoad(
    (correlationId, signal) => loadInboxPage(api, null, correlationId, signal),
    'notifications:inbox',
  );
  const commands = useCommandBook(reread);
  // review n1, n3: one send or open per notice at a time, guarded outside React state
  const sendGuard = useRef(createInFlight());
  const openGuard = useRef(createInFlight());
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  // review m1: where focus goes after the render that shows an action's result
  const focus = useRef<FocusTarget>(undefined);
  // review n2: the older-page and record reads are aborted when the screen is left
  const reads = useRef(new AbortController());
  const [answers, setAnswers] = useState<ReadonlyMap<string, ReadAnswer>>(new Map());
  const [older, setOlder] = useState<{ readonly revision: number; readonly pages: Older }>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailure, setOlderFailure] = useState<ItemFailure | undefined>(undefined);
  const [failures, setFailures] = useState<ReadonlyMap<string, ItemFailure>>(new Map());
  const [notice, setNotice] = useState<InboxNotice>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    reads.current = new AbortController();
    const controller = reads.current;
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, []);

  // review m1: focus follows the action, after the render that shows its result
  useEffect(() => {
    if (focus.current !== undefined && applyFocus(focus.current, document)) {
      focus.current = undefined;
    }
  });

  // older pages belong to the page one they followed: a re-read of page one drops them (D-8)
  const olderShown = older?.revision === revision ? older.pages : undefined;

  const timed = state.phase === 'success' && olderShown === undefined;
  useEffect(() => {
    if (!timed) return;
    const loop = createRefreshLoop({
      delayMs: POLL.ceilingMs,
      isVisible: () => document.visibilityState === 'visible',
      refresh: retry,
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (handle) => {
        window.clearTimeout(handle as number);
      },
    });
    loop.start();
    return () => {
      loop.stop();
    };
  }, [timed, retry]);

  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  if (state.data.kind === 'unreadable') return <InboxUnreadable onRetry={retry} />;
  const pageOne = state.data.page;
  const items = shownItems(pageOne.items, olderShown?.items ?? [], answers);
  const nextAfter = olderShown === undefined ? pageOne.nextAfter : olderShown.nextAfter;

  const setFailure = (id: string, failure: ItemFailure | undefined): void => {
    setFailures((current) => {
      const next = new Map(current);
      if (failure === undefined) next.delete(id);
      else next.set(id, failure);
      return next;
    });
  };

  /** A read through the session's renewal (review n2), as page one's. */
  const renewed = <T extends { readonly ok: boolean; readonly failure?: ApiFailure }>(
    read: () => Promise<T>,
  ): Promise<T> =>
    session.withRenewal(
      read,
      (answer) =>
        !answer.ok &&
        answer.failure !== undefined &&
        classifyFailure(answer.failure) === 'session_expired',
    );

  function markRead(item: InboxItem): Promise<boolean> {
    return markReadOnce(
      sendGuard.current,
      {
        send: async (target) =>
          settleMarkRead(
            await commands.run(markReadStep(target), markReadPayload(target), (intent) =>
              sendMarkRead(api, target, intent),
            ),
            target,
          ),
        badge: () => {
          inboxSignal.changed();
        },
        alive: () => alive.current,
        sending: setSending,
        begin: (target) => {
          setNotice(undefined);
          setFailure(target.id, undefined);
        },
        settled: (target, result) => {
          if (result.kind === 'read') {
            setAnswers((current) => new Map(current).set(target.id.toLowerCase(), result.answer));
            setNotice({ kind: 'read', id: target.id });
            focus.current = { kind: 'notice', id: target.id };
            return;
          }
          // the pressed button was switched off while it was sent: the focus is not lost with it
          focus.current = { kind: 'mark_read', id: target.id };
          if (result.kind === 'conflict') {
            // the command book already re-read page one (never an overwrite)
            setNotice({ kind: 'conflict' });
          } else if (result.kind === 'unreadable') {
            setNotice({ kind: 'unreadable_answer' });
            retry();
          } else {
            setFailure(target.id, {
              state: result.state,
              change: true,
              ...(result.reference === undefined ? {} : { reference: result.reference }),
            });
          }
        },
      },
      item,
    );
  }

  function open(item: InboxItem): Promise<boolean> {
    return openOnce<Resolved>(
      openGuard.current,
      {
        resolve: (target) => {
          const { correlationId } = createCorrelation();
          const signal = reads.current.signal;
          return renewed(() =>
            resolveTarget(api, recordTarget(target.related), correlationId, signal),
          );
        },
        alive: () => alive.current,
        opening: setOpening,
        begin: (target) => {
          setNotice(undefined);
          setFailure(target.id, undefined);
        },
        settled: (target, answer) => {
          if (!answer.ok) {
            setFailure(target.id, {
              state: classifyFailure(answer.failure),
              reference: answer.failure.correlationId,
            });
            return;
          }
          if (answer.data === undefined) {
            setNotice({ kind: 'open_nowhere', id: target.id });
            return;
          }
          router.push(answer.data);
        },
      },
      item,
    );
  }

  async function showOlder(): Promise<void> {
    if (nextAfter === null || loadingOlder) return;
    const base = revision;
    setLoadingOlder(true);
    setOlderFailure(undefined);
    const { correlationId } = createCorrelation();
    const after = nextAfter;
    const signal = reads.current.signal;
    const answer = await session.withRenewal(
      () => loadInboxPage(api, after, correlationId, signal),
      (read) =>
        read !== 'pending' && !read.ok && classifyFailure(read.failure) === 'session_expired',
    );
    if (!alive.current) return;
    setLoadingOlder(false);
    if (answer === 'pending') return;
    if (!answer.ok) {
      setOlderFailure({
        state: classifyFailure(answer.failure),
        reference: answer.failure.correlationId,
      });
      return;
    }
    if (answer.data.kind === 'unreadable') {
      setOlderFailure({ state: 'unexpected' });
      return;
    }
    const page = answer.data.page;
    // stored under the page one it followed: if page one was re-read meanwhile it is never shown
    setOlder((current) => {
      const previous = current?.revision === base ? current.pages.items : [];
      return {
        revision: base,
        pages: { items: [...previous, ...page.items], nextAfter: page.nextAfter },
      };
    });
  }

  return (
    <>
      <InboxNoticeRegion
        notice={notice}
        rereading={commands.rereading !== undefined}
        reads={{ failed: state.stale, running: reading }}
      />
      <InboxList
        items={items}
        whenEmpty={<UpdatesOffNote />}
        hasOlder={nextAfter !== null}
        olderShown={olderShown !== undefined}
        stale={state.stale}
        sending={sending}
        opening={opening}
        loadingOlder={loadingOlder}
        failures={failures}
        olderFailure={olderFailure}
        onMarkRead={(item) => {
          void markRead(item);
        }}
        onOpen={(item) => {
          void open(item);
        }}
        onOlder={() => {
          void showOlder();
        }}
        onReadAgain={() => {
          // the note goes once the read answers, and the button with it
          document.getElementById(INBOX_HEADING_ID)?.focus();
          return retry();
        }}
        onCheckNew={() => {
          focus.current = { kind: 'heading' };
          retry();
        }}
      />
    </>
  );
}

export function InboxPage() {
  return (
    <Protected>
      <div className="page-head">
        <div>
          <h1 id={INBOX_HEADING_ID} tabIndex={-1}>
            {INBOX_WORDS.heading}
          </h1>
          <p className="lead">{INBOX_WORDS.intro}</p>
        </div>
        {/* FIX-HO-017 Part 2 (plan D-18): the choices are on their own page */}
        <p className="actions">
          <Link
            href={ROUTES.accountPreferences}
            className="button secondary"
            data-testid="inbox-preferences-link"
          >
            {INBOX_WORDS.preferences}
          </Link>
        </p>
      </div>
      <InboxScreen />
    </Protected>
  );
}

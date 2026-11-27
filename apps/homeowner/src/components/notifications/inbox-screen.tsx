'use client';

import { classifyFailure, createCorrelation } from '@fixora/api-client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { inboxSignal } from '../../lib/notifications/inbox-signal';
import { recordTarget } from '../../lib/notifications/links';
import { loadInboxPage, resolveTarget } from '../../lib/notifications/load';
import {
  markReadPayload,
  markReadStep,
  sendMarkRead,
  settleMarkRead,
} from '../../lib/notifications/mark-read';
import { type InboxItem, type ReadAnswer, shownItems } from '../../lib/notifications/read';
import { useCommandBook } from '../../lib/onboarding-property/use-command-book';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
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
} from './inbox-view';

interface Older {
  readonly items: readonly InboxItem[];
  readonly nextAfter: string | null;
}

/**
 * `/notifications` (FIX-HO-017 Part 1): the caller's delivered in-app notices from the server, page
 * one re-read on return, `online`, retry and every `POLL.ceilingMs` while visible and no older page
 * is shown (D-8); older pages appended on request and dropped whenever page one is re-read. A notice
 * is marked read only through the server, one intent per notice and version (D-6).
 */
function InboxScreen() {
  const { api } = useServices();
  const router = useRouter();
  const { state, retry, revision } = useRevalidatingLoad(
    (correlationId, signal) => loadInboxPage(api, null, correlationId, signal),
    'notifications:inbox',
  );
  const commands = useCommandBook(retry);
  const sendingRef = useRef(new Set<string>());
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [answers, setAnswers] = useState<ReadonlyMap<string, ReadAnswer>>(new Map());
  const [older, setOlder] = useState<{ readonly revision: number; readonly pages: Older }>();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailure, setOlderFailure] = useState<ItemFailure | undefined>(undefined);
  const [failures, setFailures] = useState<ReadonlyMap<string, ItemFailure>>(new Map());
  const [notice, setNotice] = useState<InboxNotice>(undefined);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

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

  async function markRead(item: InboxItem): Promise<void> {
    // D-6: a second tap in the same tick, or while this notice's send is in flight, sends nothing
    if (sendingRef.current.has(item.id)) return;
    sendingRef.current.add(item.id);
    setSending(new Set(sendingRef.current));
    setNotice(undefined);
    setFailure(item.id, undefined);
    const outcome = await commands.run(markReadStep(item), markReadPayload(item), (intent) =>
      sendMarkRead(api, item, intent),
    );
    const result = settleMarkRead(outcome, item);
    sendingRef.current.delete(item.id);
    if (!alive.current) return;
    setSending(new Set(sendingRef.current));
    if (result.kind === 'read') {
      setAnswers((current) => new Map(current).set(item.id.toLowerCase(), result.answer));
      setNotice({ kind: 'read', id: item.id });
      inboxSignal.changed();
    } else if (result.kind === 'conflict') {
      // the command book already re-read page one (never an overwrite)
      setNotice({ kind: 'conflict' });
      inboxSignal.changed();
    } else if (result.kind === 'unreadable') {
      setNotice({ kind: 'unreadable_answer' });
      retry();
      inboxSignal.changed();
    } else {
      setFailure(item.id, {
        state: result.state,
        ...(result.reference === undefined ? {} : { reference: result.reference }),
      });
    }
  }

  async function open(item: InboxItem): Promise<void> {
    setNotice(undefined);
    setFailure(item.id, undefined);
    const { correlationId } = createCorrelation();
    const answer = await resolveTarget(api, recordTarget(item.related), correlationId);
    if (!alive.current) return;
    if (!answer.ok) {
      setFailure(item.id, {
        state: classifyFailure(answer.failure),
        reference: answer.failure.correlationId,
      });
      return;
    }
    if (answer.data === undefined) {
      setNotice({ kind: 'open_nowhere', id: item.id });
      return;
    }
    router.push(answer.data);
  }

  async function showOlder(): Promise<void> {
    if (nextAfter === null || loadingOlder) return;
    const base = revision;
    setLoadingOlder(true);
    setOlderFailure(undefined);
    const { correlationId } = createCorrelation();
    const answer = await loadInboxPage(api, nextAfter, correlationId);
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
      <InboxNoticeRegion notice={notice} />
      <InboxList
        items={items}
        hasOlder={nextAfter !== null}
        olderShown={olderShown !== undefined}
        stale={state.stale}
        sending={sending}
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
        onCheckNew={retry}
      />
    </>
  );
}

export function InboxPage() {
  return (
    <Protected>
      <h1>{INBOX_WORDS.heading}</h1>
      <p>{INBOX_WORDS.intro}</p>
      <InboxScreen />
    </Protected>
  );
}

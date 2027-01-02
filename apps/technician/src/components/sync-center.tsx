'use client';

import { createCorrelation, classifyFailure } from '@fixora/api-client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type Ref, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../lib/app-context';
import { isOnline } from '../lib/connectivity';
import { loadFindings } from '../lib/findings';
import type { Standing } from '../lib/kept-sends';
import { FORGET_NOT_DONE, ONLY_BY_TAP } from '../lib/offline-findings';
import type { OfflineOperation } from '../lib/offline-queue';
import type { LoggedAnswer, Replayer } from '../lib/offline-replay';
import type { ClientReporter } from '../lib/reporting';
import { ROUTES, findingsPath } from '../lib/routes';
import {
  type CurrentState,
  type SyncStores,
  type UnconfirmedList,
  type WaitingList,
  SUPPORT_PATH,
  announcementText,
  createLatestReads,
  createReturnGate,
  readRecords,
  restartRecords,
  roundOfSendNow,
  deviceSyncStores,
  forgetUnconfirmed,
  lastTryWords,
  reviewOf,
  toReview,
  listsAreWhole,
  unconfirmedOf,
  waitingOf,
} from '../lib/sync-center';
import { whenHere } from '../lib/time';
import { isExpiredAnswer } from '../lib/use-load';

/**
 * The Sync Center (`/sync`, FIX-TECH-017 plan S-1 to S-9). It lists what this device has not had
 * confirmed by Fixora and the answers this tab received, keeps a conflict's words on screen, shows
 * Fixora's record of the job now, and offers a person to ask. It sends nothing but the FIX-TECH-016
 * replay on "Send now"; opening it sends nothing.
 */

const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const ROUTE = '/sync';

/** Who the lists belong to: the server's word, the one remembered in this session, or nobody. */
export type OwnerState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'server'; readonly id: string }
  | { readonly kind: 'memory'; readonly id: string; readonly reference: string }
  | { readonly kind: 'unknown'; readonly reference: string };

export interface SyncSnapshot {
  readonly waiting: WaitingList;
  readonly unconfirmed: UnconfirmedList;
  readonly answers: readonly LoggedAnswer[];
  /** The device cannot say now what it keeps: the lists may not be all there is. */
  readonly unread?: boolean;
}

/**
 * The result of the person's last action on this page. `not_sent`: Send now ran but sent nothing (no
 * owner could be read, or the session changed), review MINOR-3. `removed`: an answer was removed.
 * `forgotten`: a kept send was dropped from this device.
 */
export type SendState =
  | 'offline'
  | 'sending'
  | 'done'
  | 'some_done'
  | 'no_answer'
  | 'nothing_left'
  | 'not_sent'
  | 'unchecked'
  | 'unconfirmed'
  | 'removed'
  | 'forgotten'
  /** The device refused the removal: the send is still kept. */
  | 'not_forgotten'
  /** Whether the removal worked could not be checked. */
  | 'forget_unchecked'
  | undefined;

export interface SyncHandlers {
  readonly sendNow: () => void;
  readonly reapply: (answer: LoggedAnswer) => void;
  readonly askRemove: (operationId: string) => void;
  readonly cancelRemove: () => void;
  readonly remove: (operationId: string) => void;
  /** Drops one kept send from this device (its list key); nothing is undone at Fixora. */
  readonly forget: (key: string) => void;
  readonly checkAgain: () => void;
}

export interface SyncViewProps {
  readonly owner: OwnerState;
  readonly snapshot: SyncSnapshot;
  readonly current: Readonly<Record<string, CurrentState>>;
  readonly lastTry: (operationId: string) => ReturnType<typeof lastTryWords>;
  /** What stands of a waiting finding on the device; unset, it waits like any other. */
  readonly stands?: ((operation: OfflineOperation) => Standing) | undefined;
  readonly told: SendState;
  readonly confirming: string | undefined;
  readonly handlers: SyncHandlers;
  /** Review MINOR-5: the result line, focused after an action replaces the control. */
  readonly resultRef?: Ref<HTMLParagraphElement> | undefined;
  /** Review MINOR-5: the in-place confirmation, focused when it opens. */
  readonly confirmRef?: Ref<HTMLDivElement> | undefined;
}

const when = (iso: string): string => whenHere(iso);
/** The control that asks before it removes one entry: focus goes back to it after "Keep it". */
const askId = (key: string): string => `sync-ask-${key}`;
const whenMs = (ms: number): string => whenHere(new Date(ms).toISOString());

function JobLink({ subjectId, text }: { readonly subjectId: string; readonly text: string }) {
  const href = findingsPath(subjectId);
  return href === undefined ? null : (
    <Link className="pill" href={href} data-testid="sync-job-link">
      {text}
    </Link>
  );
}

function Waiting({
  operations,
  stands,
  lastTry,
  told,
  onSend,
}: {
  readonly operations: readonly OfflineOperation[];
  readonly stands: NonNullable<SyncViewProps['stands']>;
  readonly lastTry: SyncViewProps['lastTry'];
  readonly told: SendState;
  readonly onSend: () => void;
}) {
  return (
    <section aria-labelledby="sync-waiting" data-testid="sync-waiting">
      <h2 id="sync-waiting">Not sent to Fixora yet</h2>
      <p>
        You saved these while this device was offline. They are not findings until Fixora confirms
        them. The app sends them when the connection is back, or now with Send now.
        {operations.some((op) => ['provisional', 'suspended'].includes(stands(op)))
          ? ' One that says so below goes only when you press Send now.'
          : ''}
      </p>
      <ul className="plain">
        {operations.map((op) => {
          const tried = lastTry(op.operation_id);
          return (
            <li key={op.operation_id} className="card" data-testid="sync-waiting-item">
              <p>
                <strong>
                  {op.payload.supersedes_finding_id === null
                    ? 'A finding'
                    : 'A correction of a finding'}
                </strong>
                , {stands(op) === 'memory' ? 'kept on this page only' : 'kept on this device'} at{' '}
                {when(op.created_at)}
              </p>
              <p className="finding-text quoted" data-testid="sync-waiting-text">
                {op.payload.description}
              </p>
              {stands(op) === 'provisional' ? (
                <p data-testid="sync-waiting-by-tap">
                  {ONLY_BY_TAP} Press Send now to send it, or open the job’s findings to forget it.
                </p>
              ) : null}
              {stands(op) === 'suspended' ? (
                <p data-testid="sync-waiting-forget-not-done">{FORGET_NOT_DONE}</p>
              ) : stands(op) === 'memory' ? (
                <p data-testid="sync-waiting-page-only">
                  This device did not let the app store it, so it is lost if you close this page
                  before it is sent.
                </p>
              ) : null}
              {tried === undefined ? null : <p data-testid="sync-waiting-last-try">{tried}</p>}
              <JobLink subjectId={op.subject_id} text="Open the job’s findings" />
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={onSend} data-testid="sync-send-now">
        Send now
      </button>
      {told === 'offline' ? (
        <p className="notice" data-testid="sync-send-offline">
          This device is offline, so nothing was sent. The app sends them when the connection is
          back.
        </p>
      ) : null}
    </section>
  );
}

function Unconfirmed({
  list,
  confirming,
  handlers,
  confirmRef,
}: {
  readonly list: UnconfirmedList;
  readonly confirming: string | undefined;
  readonly handlers: Pick<SyncHandlers, 'askRemove' | 'cancelRemove' | 'forget'>;
  readonly confirmRef?: Ref<HTMLDivElement> | undefined;
}) {
  return (
    <section aria-labelledby="sync-unconfirmed" data-testid="sync-unconfirmed">
      <h2 id="sync-unconfirmed">Sent, but not confirmed by Fixora</h2>
      <p>
        Fixora may or may not have these. The app never sends them again by itself: open each one
        and use Check with Fixora, which sends the same request again and cannot do it twice. If its
        screen has nothing left to check, you can forget it here.
      </p>
      <ul className="rows">
        {list.items.map((item) => (
          <li
            key={item.key}
            data-testid="sync-unconfirmed-item"
            data-store={item.store}
            data-action={item.action}
          >
            <span className="row-text">
              <strong>{item.label}</strong>, tapped at {whenMs(item.createdAt)}
            </span>
            {item.href === undefined ? null : (
              <>
                {' '}
                <Link className="pill" href={item.href} data-testid="sync-unconfirmed-link">
                  Open it to check with Fixora
                </Link>
              </>
            )}{' '}
            {confirming === item.key ? (
              <div data-testid="sync-forget-confirm" tabIndex={-1} ref={confirmRef}>
                <p>
                  Forget it? This removes it from this device only. If Fixora already took it, it
                  stays done. If you tapped it a moment ago, it may still be on its way: look at its
                  screen again in a few minutes before you do it again.
                </p>
                <div className="actions">
                  <button
                    type="button"
                    onClick={() => {
                      handlers.forget(item.key);
                    }}
                    data-testid="sync-forget-yes"
                  >
                    Forget it
                  </button>
                  <button
                    type="button"
                    className="quiet"
                    onClick={handlers.cancelRemove}
                    data-testid="sync-forget-no"
                  >
                    Keep it
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="quiet"
                id={askId(item.key)}
                aria-label={`Forget it on this device: ${item.label}`}
                onClick={() => {
                  handlers.askRemove(item.key);
                }}
                data-testid="sync-forget"
              >
                Forget it on this device
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function CurrentRecord({ state }: { readonly state: CurrentState | undefined }) {
  if (state === undefined || state.kind === 'loading') {
    return (
      <p data-testid="sync-current" data-current="loading">
        Checking Fixora’s record of this job.
      </p>
    );
  }
  if (state.kind === 'error') {
    return (
      <p data-testid="sync-current" data-current="error">
        We could not read Fixora’s record of this job right now. Use Check again. Reference:{' '}
        <code>{state.reference}</code>
      </p>
    );
  }
  const { answer } = state;
  if (answer.kind === 'refused') {
    return (
      <p data-testid="sync-current" data-current="refused">
        Fixora does not show you this job now.
      </p>
    );
  }
  if (answer.kind === 'unreadable') {
    return (
      <p data-testid="sync-current" data-current="unreadable">
        This app could not read Fixora’s record of this job.
      </p>
    );
  }
  const { view } = answer;
  return (
    <div data-testid="sync-current" data-current="findings">
      <p>Fixora’s record of this job now:</p>
      {view.findings.length === 0 ? (
        <p>Fixora holds no finding of yours on this job.</p>
      ) : (
        <ul className="plain quoted" aria-label="Findings Fixora holds now">
          {view.findings.map((f) => (
            <li key={f.id} className="finding-text" data-testid="sync-current-finding">
              {f.text}
            </li>
          ))}
        </ul>
      )}
      <p data-testid="sync-current-takes" data-takes={view.canRecord ? 'true' : 'false'}>
        {view.canRecord
          ? 'Fixora takes a new finding on this job now.'
          : 'Fixora does not take a finding on this job now.'}
      </p>
    </div>
  );
}

function ReviewItem({
  answer,
  current,
  confirming,
  handlers,
  confirmRef,
}: {
  readonly answer: LoggedAnswer;
  readonly current: CurrentState | undefined;
  readonly confirming: boolean;
  readonly handlers: SyncHandlers;
  readonly confirmRef?: Ref<HTMLDivElement> | undefined;
}) {
  const review = reviewOf(answer, current ?? { kind: 'loading' });
  return (
    <li
      className="card"
      data-testid="sync-review-item"
      data-answer={answer.settled.kind}
      data-reapply={review.reapply ? 'true' : 'false'}
    >
      <h3>{review.title}</h3>
      <p>
        {review.body} You kept it on this device at {when(answer.queuedAt)}.
      </p>
      {answer.words === null ? null : (
        <>
          <p data-testid="sync-words-memory-only">
            Your words are below. This device no longer keeps them: copy them before you sign out,
            reload or close this app.
            {answer.words.correcting === null
              ? ''
              : ' They were a correction of an earlier finding.'}
          </p>
          <p className="finding-text quoted" data-testid="sync-review-text">
            {answer.words.text}
          </p>
        </>
      )}
      <CurrentRecord state={current} />
      {review.reapply ? (
        <>
          <p>
            Saving them again is a new request that Fixora checks again. If what changed concerns
            the scope, the money or who is assigned to the job, ask your company or Fixora support
            before you save again.
          </p>
          <button
            type="button"
            onClick={() => {
              handlers.reapply(answer);
            }}
            data-testid="sync-reapply"
          >
            Put my words back on the job’s screen
          </button>
        </>
      ) : null}
      {review.pending ? (
        <p data-testid="sync-escalate" data-escalate="pending">
          Checking Fixora’s record of this job before saying what you can do. Reference:{' '}
          <code>{answer.correlationId}</code>
        </p>
      ) : review.personOnly ? (
        <p className="notice" data-testid="sync-escalate" data-escalate="person">
          A person needs to look at this. {SUPPORT_PATH}, and give them this reference:{' '}
          <code>{answer.correlationId}</code>
        </p>
      ) : (
        <p data-testid="sync-escalate" data-escalate="help">
          Need help? {SUPPORT_PATH}. Reference: <code>{answer.correlationId}</code>
        </p>
      )}
      <div className="actions">
        <JobLink subjectId={answer.subjectId} text="Open the job’s findings" />
        {confirming ? (
          <div data-testid="sync-remove-confirm" tabIndex={-1} ref={confirmRef}>
            <p>Remove it from this list? Your words are kept nowhere else, so they will be gone.</p>
            <div className="actions">
              <button
                type="button"
                onClick={() => {
                  handlers.remove(answer.operationId);
                }}
                data-testid="sync-remove-yes"
              >
                Remove
              </button>
              <button
                type="button"
                className="quiet"
                onClick={handlers.cancelRemove}
                data-testid="sync-remove-no"
              >
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="quiet"
            id={askId(answer.operationId)}
            onClick={() => {
              handlers.askRemove(answer.operationId);
            }}
            data-testid="sync-remove"
          >
            Remove from this list
          </button>
        )}
      </div>
    </li>
  );
}

function Confirmed({
  answers,
  onRemove,
}: {
  readonly answers: readonly LoggedAnswer[];
  readonly onRemove: (operationId: string) => void;
}) {
  return (
    <section aria-labelledby="sync-confirmed" data-testid="sync-confirmed">
      <h2 id="sync-confirmed">Confirmed by Fixora</h2>
      <ul className="rows">
        {answers.map((a) => (
          <li key={a.operationId} data-testid="sync-confirmed-item">
            <span className="row-text">
              Finding saved. Fixora confirmed it. You kept it on this device at {when(a.queuedAt)}.
            </span>{' '}
            <JobLink subjectId={a.subjectId} text="Open the job’s findings" />{' '}
            <button
              type="button"
              className="quiet"
              onClick={() => {
                onRemove(a.operationId);
              }}
              data-testid="sync-confirmed-remove"
            >
              Remove from this list
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The page body for a given owner and snapshot (pure; the screen supplies the state). */
export function SyncCenterView(props: SyncViewProps) {
  const { owner, snapshot, current, lastTry, told, confirming, handlers, resultRef, confirmRef } =
    props;
  const stands = props.stands ?? (() => 'stored' as const);
  if (owner.kind === 'loading') {
    return (
      <section className="state" data-state="loading" data-icon="sync" role="status">
        <p>Checking what this device holds.</p>
      </section>
    );
  }
  const review = snapshot.answers.filter((a) => a.replay !== 'COMMITTED');
  const confirmed = snapshot.answers.filter((a) => a.replay === 'COMMITTED');
  const hidden = snapshot.waiting.hidden || snapshot.unconfirmed.hidden;
  const others = !hidden && (snapshot.waiting.others || snapshot.unconfirmed.others);
  const empty =
    snapshot.unread !== true &&
    !hidden &&
    !others &&
    snapshot.waiting.operations.length === 0 &&
    snapshot.unconfirmed.items.length === 0 &&
    snapshot.answers.length === 0;
  return (
    <div data-testid="sync-center" data-owner={owner.kind}>
      {owner.kind === 'memory' ? (
        <p className="notice" data-testid="sync-owner-memory">
          Fixora could not be reached, so this is what this device holds now. Nothing was sent.
          Reference: <code>{owner.reference}</code>
        </p>
      ) : null}
      {snapshot.unread === true ? (
        <p className="notice" data-testid="sync-unread">
          This device cannot read what it keeps right now, so this page may not show everything that
          is waiting. Nothing was sent or removed. Use Check again in a moment. If this goes on,
          close the app and open it again.
        </p>
      ) : null}
      {hidden ? (
        <p className="notice" data-testid="sync-hidden">
          This device holds work that Fixora has not confirmed, but this page cannot show it until
          Fixora can say who is signed in. Nothing was sent or removed. When you are connected, use
          Check again.
          {owner.kind === 'unknown' ? (
            <>
              {' '}
              Reference: <code>{owner.reference}</code>
            </>
          ) : null}
        </p>
      ) : null}
      {others ? (
        <p className="notice" data-testid="sync-others">
          This device also holds work kept under another sign-in. It is not shown here and is not
          sent while you are signed in.
        </p>
      ) : null}
      {resultText(told) === '' ? null : (
        <p
          tabIndex={-1}
          ref={resultRef}
          className="notice"
          data-testid="sync-result"
          data-result={told}
        >
          {resultText(told)}
        </p>
      )}
      {empty ? (
        <section className="state" data-state="empty" data-icon="check" data-testid="sync-empty">
          <h2>All caught up</h2>
          <p>Nothing on this device is waiting to be sent or confirmed.</p>
        </section>
      ) : null}
      {review.length === 0 ? null : (
        <section aria-labelledby="sync-review" data-testid="sync-review">
          <h2 id="sync-review">Needs your review</h2>
          <ul className="plain">
            {review.map((a) => (
              <ReviewItem
                key={a.operationId}
                answer={a}
                current={current[a.operationId]}
                confirming={confirming === a.operationId}
                handlers={handlers}
                confirmRef={confirming === a.operationId ? confirmRef : undefined}
              />
            ))}
          </ul>
        </section>
      )}
      {snapshot.waiting.operations.length === 0 ? null : (
        <Waiting
          operations={snapshot.waiting.operations}
          lastTry={lastTry}
          stands={stands}
          told={told}
          onSend={handlers.sendNow}
        />
      )}
      {snapshot.unconfirmed.items.length === 0 ? null : (
        <Unconfirmed
          list={snapshot.unconfirmed}
          confirming={confirming}
          handlers={handlers}
          confirmRef={confirmRef}
        />
      )}
      {confirmed.length === 0 ? null : <Confirmed answers={confirmed} onRemove={handlers.remove} />}
      <button
        type="button"
        className="quiet"
        onClick={handlers.checkAgain}
        data-testid="sync-check-again"
      >
        Check again
      </button>
    </div>
  );
}

/** What the page's live region says after the person's own action. */
export function toldText(told: SendState): string {
  if (told === 'sending') return 'Sending what was waiting. It is not confirmed yet.';
  if (told === 'done') return 'Sending finished. Fixora’s answers are shown on this page.';
  if (
    told === 'not_sent' ||
    told === 'no_answer' ||
    told === 'nothing_left' ||
    told === 'some_done' ||
    told === 'unchecked' ||
    told === 'unconfirmed'
  )
    return resultText(told);
  if (told === 'offline') return 'This device is offline, so nothing was sent.';
  if (
    told === 'removed' ||
    told === 'forgotten' ||
    told === 'not_forgotten' ||
    told === 'forget_unchecked'
  )
    return resultText(told);
  return '';
}

/** The visible result line after an action (focused, review MINOR-5); empty while none. */
export function resultText(told: SendState): string {
  if (told === 'done') return 'Sending finished. Fixora’s answers are shown on this page.';
  if (told === 'some_done')
    return 'Fixora answered part of what was waiting. The rest is still kept on this device and is shown below.';
  if (told === 'no_answer')
    return 'Fixora gave no definite answer, so nothing new was confirmed. What was waiting is still kept on this device; its last try is shown below.';
  if (told === 'nothing_left')
    return 'Nothing was waiting any more, so nothing was sent. It may have been sent from another tab; any answer it got is shown on this page.';
  if (told === 'not_sent')
    return 'Nothing was sent. The app could not check with Fixora who is signed in. Use Check again when you are connected.';
  if (told === 'unchecked')
    return 'This device cannot read what it keeps right now, so nothing was sent or removed just now. Anything already kept stays kept. Try again in a moment.';
  if (told === 'unconfirmed')
    return 'We could not confirm this. Fixora may or may not have received it. Anything this device still keeps is shown below. Check it again in a moment.';
  if (told === 'removed') return 'Removed from this list.';
  if (told === 'forgotten')
    return 'Forgotten on this device. If Fixora already took it, it stays done.';
  if (told === 'not_forgotten')
    return 'This device did not let the app remove it, so it is still kept here. Nothing was sent. Try again, or free some space on this device first.';
  if (told === 'forget_unchecked')
    return 'This device could not show right then whether it was removed. If it is still listed below, forget it again in a moment.';
  return '';
}

export interface OpenSyncDeps {
  readonly api: { call: ReturnType<typeof useServices>['api']['call'] };
  readonly session: Pick<ReturnType<typeof useServices>['session'], 'withRenewal'>;
  readonly reporter: Pick<ClientReporter, 'report'>;
  /** Only what opening the page may use: it never sends (review MINOR-6). */
  readonly replayer: Pick<Replayer, 'rememberOwner' | 'knownOwner'>;
  readonly correlationId: string;
}

/**
 * Opening the page (S-5): the owner is the server's word; when it cannot be read, the one read in
 * this session. Reads only; nothing is sent (the replayer it is given cannot send).
 */
export async function openSync(deps: OpenSyncDeps): Promise<OwnerState> {
  const { api, session, reporter, replayer, correlationId } = deps;
  const answer = await session.withRenewal(
    () => api.call('getOrganizationMemberships', { correlationId }),
    isExpiredAnswer,
  );
  const id: unknown = answer.ok ? answer.data.user_id : undefined;
  if (typeof id === 'string' && id !== '') {
    replayer.rememberOwner(id);
    return { kind: 'server', id };
  }
  const reference = answer.ok ? correlationId : answer.failure.correlationId;
  if (!answer.ok) {
    reporter.report({
      kind: 'error',
      name: 'load_failed',
      route: ROUTE,
      state: classifyFailure(answer.failure),
      correlationId,
    });
  }
  const known = replayer.knownOwner();
  return known === undefined
    ? { kind: 'unknown', reference }
    : { kind: 'memory', id: known, reference };
}

/** The snapshot of the device and this tab's answers, for an owner (or none). */
export function snapshotOf(
  stores: SyncStores,
  queue: Parameters<typeof waitingOf>[0] & Parameters<typeof listsAreWhole>[1],
  answers: readonly LoggedAnswer[],
  ownerId: string | undefined,
): SyncSnapshot {
  const whole = listsAreWhole(stores, queue);
  return {
    waiting: waitingOf(queue, ownerId),
    unconfirmed: unconfirmedOf(stores, ownerId),
    // the log is this session's (cleared at every sign-out); filtered to the owner when known
    answers: ownerId === undefined ? answers : answers.filter((a) => a.ownerId === ownerId),
    unread: !whole || !listsAreWhole(stores, queue),
  };
}

const EMPTY: SyncSnapshot = Object.freeze({
  waiting: { operations: [], hidden: false, others: false },
  unconfirmed: { items: [], hidden: false, others: false },
  answers: [],
});

export function SyncCenterScreen() {
  const { api, session, reporter, offline } = useServices();
  const router = useRouter();
  const [stores] = useState<SyncStores>(() => deviceSyncStores());
  const [owner, setOwner] = useState<OwnerState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<SyncSnapshot>(EMPTY);
  const [current, setCurrent] = useState<Readonly<Record<string, CurrentState>>>({});
  const [told, setTold] = useState<SendState>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  /** The entry the person chose to keep, a new object each time. */
  const [keptKey, setKeptKey] = useState<{ readonly key: string } | undefined>(undefined);
  /** Counts the person's actions, so focus moves to each new result (review MINOR-5). */
  const [acted, setActed] = useState(0);
  const [readTick, setReadTick] = useState(0);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  /** Second review MINOR-3: one token per read of each answer's record; only the newest applies. */
  const reads = useRef(createLatestReads());
  const returned = useRef(createReturnGate());
  /** The owner the lists are drawn for: undefined while unknown, `null` while still loading. */
  const ownerRef = useRef<string | undefined | null>(null);

  /** Draws the lists again from the device and this tab's answers (called from callbacks only). */
  const refresh = useCallback(() => {
    const ownerId = ownerRef.current;
    if (!mounted.current || ownerId === null) return;
    const answers = offline.replayer.answers();
    const next = snapshotOf(stores, offline.queue, answers, ownerId);
    setSnapshot(next);
    // the confirm state closes when what it names is gone
    setConfirming((c) =>
      c !== undefined &&
      !answers.some((a) => a.operationId === c) &&
      !next.unconfirmed.items.some((item) => item.key === c)
        ? undefined
        : c,
    );
  }, [offline, stores]);

  useEffect(() => {
    mounted.current = true;
    reporter.report({ kind: 'funnel', name: 'sync_center_viewed', route: ROUTE });
    return () => {
      mounted.current = false;
    };
  }, [reporter]);

  // S-5: opening the page reads the owner and nothing else (openSync sends nothing)
  useEffect(() => {
    const run = { alive: true };
    const { correlationId } = createCorrelation();
    const { replayer } = offline;
    void openSync({ api, session, reporter, replayer, correlationId }).then((found) => {
      if (!run.alive) return;
      ownerRef.current = found.kind === 'server' || found.kind === 'memory' ? found.id : undefined;
      setOwner(found);
      refresh();
    });
    return () => {
      run.alive = false;
    };
  }, [api, session, reporter, offline, attempt, refresh]);

  // the lists follow the queue, the replayer's answers and the other tabs' writes
  useEffect(() => {
    const stopQueue = offline.queue.subscribe(refresh);
    const stopLog = offline.replayer.onChange(refresh);
    window.addEventListener('storage', refresh);
    // review MINOR-4: Fixora's record is read again when the page comes back into view
    // second review MINOR-3: focus and visibilitychange both fire on return; one re-read
    const leave = (): void => {
      returned.current.away();
    };
    const reread = (): void => {
      if (!mounted.current) return;
      if (document.visibilityState === 'hidden') {
        returned.current.away();
        return;
      }
      if (!returned.current.back()) return;
      // final review MINOR-3: this return's read only; nothing read before is judged again
      restartRecords({
        reads: reads.current,
        clear: () => {
          setCurrent({});
        },
      });
      setReadTick((t) => t + 1);
    };
    window.addEventListener('blur', leave);
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', reread);
    return () => {
      stopQueue();
      stopLog();
      window.removeEventListener('storage', refresh);
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', reread);
    };
  }, [offline, refresh]);

  // review MINOR-5: focus follows the result of the person's action, and the confirmation when it opens
  useEffect(() => {
    if (acted > 0) resultRef.current?.focus();
  }, [acted]);
  useEffect(() => {
    if (confirming !== undefined) confirmRef.current?.focus();
  }, [confirming]);
  useEffect(() => {
    if (keptKey !== undefined) document.getElementById(askId(keptKey.key))?.focus();
  }, [keptKey]);

  // S-7: Fixora's record of each job under review, read fresh (never compared or merged)
  useEffect(() => {
    const byId = new Map(snapshot.answers.map((a) => [a.operationId, a]));
    // an older read, or one started before Check again or a return, is never applied over a newer one
    readRecords({
      answers: snapshot.answers,
      reads: reads.current,
      alive: () => mounted.current,
      load: async (operationId) => {
        const { correlationId } = createCorrelation();
        const entityId = byId.get(operationId)?.entityId ?? '';
        const read = await session.withRenewal(
          () => loadFindings(api, entityId, correlationId),
          isExpiredAnswer,
        );
        return read.ok
          ? { kind: 'read', answer: read.data }
          : { kind: 'error', reference: read.failure.correlationId };
      },
      apply: (operationId, state) => {
        setCurrent((was) => ({ ...was, [operationId]: state }));
      },
    });
  }, [snapshot, api, session, readTick]);

  const lastTry = useCallback(
    (operationId: string) => lastTryWords(offline.replayer.lastTry(operationId)),
    [offline],
  );

  const handlers: SyncHandlers = {
    sendNow: () => {
      // the device's word is a hint, read at the tap: offline, nothing is sent
      if (!isOnline()) {
        setTold('offline');
        return;
      }
      reporter.report({ kind: 'funnel', name: 'sync_send_now', route: ROUTE });
      setTold('sending');
      // final review MINOR-1 (c): what still waits is counted for the person the round was sent for
      // the tap is for the findings listed on the page, never for one kept since (section 10)
      const listed = snapshot.waiting.operations.map((op) => op.operation_id);
      // and takes an earlier "Forget it" of them back, before anything is waited for
      for (const op of snapshot.waiting.operations)
        offline.queue.takeBack(op.owner_id, op.operation_id);
      void roundOfSendNow({
        ownerNow: () => ownerRef.current,
        run: () => offline.replayer.replay(listed),
        waitingFor: (ownerId) =>
          offline.queue.list(ownerId).filter((op) => listed.includes(op.operation_id)).length,
        canRead: () => offline.queue.canRead(),
        wentOut: () => listed.some((id) => offline.replayer.wentOut(id)),
      }).then((outcome) => {
        if (!mounted.current) return;
        setTold(outcome);
        setActed((n) => n + 1);
      });
    },
    reapply: (answer) => {
      const href = findingsPath(answer.subjectId);
      if (href === undefined || !offline.replayer.restore(answer.operationId)) return;
      reporter.report({ kind: 'funnel', name: 'sync_review_reapply', route: ROUTE });
      router.push(href);
    },
    askRemove: (operationId) => {
      setConfirming(operationId);
    },
    cancelRemove: () => {
      if (confirming !== undefined) setKeptKey({ key: confirming });
      setConfirming(undefined);
    },
    remove: (operationId) => {
      setConfirming(undefined);
      offline.replayer.dismiss(operationId);
      reporter.report({ kind: 'funnel', name: 'sync_answer_removed', route: ROUTE });
      setTold('removed');
      setActed((n) => n + 1);
    },
    forget: (key) => {
      setConfirming(undefined);
      const ownerId = ownerRef.current;
      const now = typeof ownerId === 'string' ? forgetUnconfirmed(stores, ownerId, key) : 'kept';
      if (now === 'forgotten')
        reporter.report({ kind: 'funnel', name: 'sync_unconfirmed_forgotten', route: ROUTE });
      // `gone`: another tab had already got its answer; either way this device keeps it no more
      setTold(
        now === 'kept' ? 'not_forgotten' : now === 'unchecked' ? 'forget_unchecked' : 'forgotten',
      );
      setActed((n) => n + 1);
      refresh();
    },
    checkAgain: () => {
      restartRecords({
        reads: reads.current,
        clear: () => {
          setCurrent({});
        },
      });
      setTold(undefined);
      setAttempt((a) => a + 1);
    },
  };

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="sync-live"
        style={VISUALLY_HIDDEN}
      >
        {toldText(told)}
      </div>
      <SyncCenterView
        owner={owner}
        snapshot={snapshot}
        current={current}
        lastTry={lastTry}
        stands={(op) => offline.queue.standing(op.owner_id, op.operation_id)}
        told={told}
        confirming={confirming}
        handlers={handlers}
        resultRef={resultRef}
        confirmRef={confirmRef}
      />
    </>
  );
}

/**
 * The navigation item (S-6): "Sync", with the count of answers that need review, and a polite live
 * region that announces each new answer on whatever screen is open. Memory only.
 */
export function SyncNavLink() {
  const { offline } = useServices();
  const [shown, setShown] = useState<{ readonly review: number; readonly said: string }>({
    review: 0,
    said: '',
  });
  useEffect(() => {
    const seen = new Set(offline.replayer.answers().map((a) => a.operationId));
    let announced = 0;
    const update = (): void => {
      const answers = offline.replayer.answers();
      const fresh = answers.filter((a) => !seen.has(a.operationId));
      for (const a of fresh) seen.add(a.operationId);
      if (fresh.length > 0) announced += 1;
      const said = fresh.length === 0 ? undefined : announcementText(fresh, announced);
      setShown((was) => ({ review: toReview(answers), said: said ?? was.said }));
    };
    update();
    return offline.replayer.onChange(update);
  }, [offline]);
  return (
    <>
      <Link href={ROUTES.sync} data-testid="nav-sync" data-review={String(shown.review)}>
        {shown.review === 0 ? 'Sync' : `Sync (${String(shown.review)} to review)`}
      </Link>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="nav-sync-live"
        style={VISUALLY_HIDDEN}
      >
        {shown.said}
      </span>
    </>
  );
}

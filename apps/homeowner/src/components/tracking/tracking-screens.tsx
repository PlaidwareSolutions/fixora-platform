'use client';

import { isUuid } from '@fixora/api-client';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { isActive, loadServiceWork } from '../../lib/service-work/load';
import { STARTED_MEMORY, refreshesWork, startedFor } from '../../lib/service-work/work-memory';
import { signoffWordingShown } from '../../lib/service-work/completion-actions';
import { type CurrentWorkOrder, type WorkStart, workStartOf } from '../../lib/service-work/read';
import { type WorkOutcome, workCompleted } from '../../lib/service-work/work-status';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { changes, readRequest } from '../../lib/booking/request-view';
import type { DataState } from '../../lib/property-dashboard/revalidating-load';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { POLL } from '../../lib/status/polling';
import { actionRefusalOf } from '../../lib/tracking/action-refusal';
import {
  type AppointmentView,
  canChange,
  readAppointment,
} from '../../lib/tracking/appointment-view';
import { readTechnician } from '../../lib/tracking/technician';
import { type VisitRead, type WorkStage, visitStageOf } from '../../lib/tracking/visit-stage';
import { stateToSay } from '../../lib/commands';
import {
  afterAction,
  isStillOpen,
  isUnclearOutcome,
  statementOf,
} from '../../lib/tracking/after-action';
import { loadReportedHome, loadReportedWords } from '../../lib/tracking/reported';
import { requestSteps } from '../../lib/tracking/request-steps';
import { useAppointmentAction } from '../../lib/tracking/use-appointment-action';
import { RequestFootLinks, RequestOutcomeView } from '../booking/booking-views';
import { Protected } from '../protected';
import { PaymentAskCard, PaymentWay, usePaymentAsk } from '../payment/payment-ask';
import { WorkStatusCard, WorkUnavailable } from '../service-work/work-status';
import { StateView } from '../state-view';
import { type Began, type CancelNone, CancelRequest, WorkBegan } from './cancel-request';
import { KeepLooking } from './keep-looking';
import { ReportedProblem } from './reported-problem';
import { RequestSteps } from './request-steps';
import {
  ActionRefusalView,
  AppointmentPanelView,
  type Mode,
  TechnicianCard,
} from './tracking-views';

/**
 * Whether the visit alone can be cancelled, as last read; `unknown`: it could not be read, so neither
 * "yes" nor "no" may be said. A change that is being sent, or was refused, does not take the last answer
 * back: the button must not change under a finger.
 */
interface VisitCancel {
  readonly appointmentId: string;
  readonly offer: 'offered' | 'no' | 'unknown';
  /** A change of the visit is being sent: another one waits. */
  readonly busy: boolean;
}

/**
 * The appointment of one request (FIX-HO-009 D3 to D5). Everything shown is read from the server
 * again after every change; a command's answer is never what the screen speaks from.
 */
function AppointmentPanel({
  requestId,
  appointmentId,
  tick,
  onChanged,
  yields,
  onForm,
  onOutcome,
  cancelBelow,
  cancelAsked,
  onCancelOffer,
}: {
  readonly requestId: string;
  readonly appointmentId: string;
  readonly tick: number;
  /** Read the request again after a change was sent. */
  readonly onChanged: () => void;
  /** The form for the whole request was opened: a form of this card closes. */
  readonly yields: boolean;
  readonly onForm: (open: boolean) => void;
  /**
   * The visit as read, with its id: the page's own words must agree with this card. Undefined once it
   * was refused or could not be read at all; `current` is false while the card only shows older data.
   */
  readonly onOutcome: (read: VisitRead | undefined, current: boolean) => void;
  /** The page's one "Cancel" stands for this card's own button. */
  readonly cancelBelow: boolean;
  /** Counts each time the person chose there to cancel this visit only: the form opens. */
  readonly cancelAsked: number;
  readonly onCancelOffer: (read: VisitCancel) => void;
}) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad<{
    readonly model: AppointmentView | undefined;
    readonly technician: ReturnType<typeof readTechnician>;
  }>(async (correlationId) => {
    const answer = await api.call('getAppointment', { params: { appointmentId }, correlationId });
    if (!answer.ok) return answer;
    return {
      ok: true,
      data: {
        model: readAppointment(answer.data, requestId),
        technician: readTechnician(answer.data),
      },
    } as const;
  }, `appointment:${appointmentId}`);
  const {
    state: action,
    acted,
    reschedule,
    cancel,
    reset,
    forget,
  } = useAppointmentAction(appointmentId);
  /** The visit whose refusal the person left: only its own card takes the focus, once, never that of a new visit. */
  const [backTo, setBackTo] = useState<string | undefined>(undefined);
  const [mode, setMode] = useState<Mode>('view');
  const [asked, setAsked] = useState(cancelAsked);
  if (asked !== cancelAsked) {
    setAsked(cancelAsked);
    forget();
    setMode('cancel');
  }
  // a change that is being sent finishes first
  if (yields && mode !== 'view' && action.phase !== 'sending') setMode('view');
  useEffect(() => {
    if (tick > 0 && action.phase !== 'sending') retry();
    // a poll tick only: the action state is read, not a trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  const shown = state.phase === 'success' ? state.data.model : undefined;
  const [readId, read] = [shown?.id, shown?.outcome];
  const answered = state.phase === 'success' || state.phase === 'error';
  const current = state.phase === 'success' && !state.stale;
  useEffect(() => {
    if (readId !== undefined && read !== undefined)
      onOutcome({ appointmentId: readId, outcome: read }, current);
    else if (answered) onOutcome(undefined, false);
  }, [readId, read, answered, current, onOutcome]);
  const offer =
    shown === undefined
      ? 'unknown'
      : canChange(shown.outcome) && shown.allowance.cancel.length > 0
        ? 'offered'
        : 'no';
  const busy = action.phase === 'sending';
  useEffect(() => {
    if (answered) onCancelOffer({ appointmentId, offer, busy });
  }, [answered, appointmentId, offer, busy, onCancelOffer]);
  /** Shows the visit or one of its forms, and says so to the page. */
  const show = (next: Mode): void => {
    setMode(next);
    onForm(next !== 'view');
  };
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  const { model, technician } = state.data;
  if (model === undefined) {
    return (
      <AppointmentPanelView
        model={{
          id: appointmentId,
          outcome: 'neutral',
          window: undefined,
          allowance: { reschedule: [], cancel: [] },
        }}
        stale={state.stale}
        mode="view"
        sending={false}
        statement={undefined}
        onMode={() => undefined}
        onReschedule={() => undefined}
        onCancel={() => undefined}
        onRetry={retry}
      />
    );
  }
  const stillOpen = acted !== undefined && isStillOpen(acted, model);
  const unclear = action.phase === 'failed' && isUnclearOutcome(action.outcome);
  // after an unclear answer the visit read again may show that it moved on: then it speaks, not the failure
  if (action.phase === 'failed' && (!unclear || stillOpen)) {
    if (unclear) {
      return (
        <StateView
          state={stateToSay(action.outcome)}
          change
          reference={action.outcome.failure.correlationId}
          alwaysRetry
          onRetry={reset}
          retryAfterMs={action.outcome.retryAfterMs}
        />
      );
    }
    return (
      <ActionRefusalView
        kind={actionRefusalOf(action.outcome.failure) ?? 'other'}
        reference={action.outcome.failure.correlationId}
        onBack={() => {
          setBackTo(appointmentId);
          reset();
          show('view');
          retry();
        }}
      />
    );
  }
  const readAgain = (result: 'answered' | 'unclear' | undefined): void => {
    afterAction(result, { setMode: show, retryAppointment: retry, retryRequest: onChanged });
  };
  return (
    <>
      <TechnicianCard rows={technician} />
      <AppointmentPanelView
        model={model}
        stale={state.stale}
        mode={acted === undefined || stillOpen ? mode : 'view'}
        sending={action.phase === 'sending'}
        statement={statementOf(acted, model)}
        onMode={(next) => {
          forget();
          show(next);
        }}
        focusOnMount={backTo === appointmentId}
        onFocusTaken={() => {
          setBackTo(undefined);
        }}
        yields={yields}
        cancelBelow={cancelBelow}
        onReschedule={(w) => {
          void reschedule(w).then(readAgain);
        }}
        onCancel={(code) => {
          void cancel(code).then(readAgain);
        }}
        onRetry={retry}
      />
    </>
  );
}

/**
 * While the work goes on the card of the visit is gone. Only the visit itself says whether the work is done
 * on it, or whether it is another visit that is still to come: read until it says "arrived".
 */
function VisitOfWork({
  requestId,
  appointmentId,
  tick,
  onOutcome,
}: {
  readonly requestId: string;
  readonly appointmentId: string;
  readonly tick: number;
  readonly onOutcome: (read: VisitRead | undefined, current: boolean) => void;
}) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(async (correlationId) => {
    const answer = await api.call('getAppointment', { params: { appointmentId }, correlationId });
    return answer.ok
      ? ({ ok: true, data: { outcome: readAppointment(answer.data, requestId)?.outcome } } as const)
      : answer;
  }, `visit-of-work:${appointmentId}`);
  const outcome = state.phase === 'success' ? state.data.outcome : undefined;
  const readAt = useRef(tick);
  useEffect(() => {
    if (tick !== readAt.current && outcome !== 'arrived') retry();
    readAt.current = tick;
    // a poll tick only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  useEffect(() => {
    if (outcome !== undefined) onOutcome({ appointmentId, outcome }, true);
  }, [appointmentId, outcome, onOutcome]);
  return null;
}

/**
 * Whether work was ever started, as the read of the work says now. `unread`: the read failed or was refused.
 * Undefined while it loads, and for a "never" that is only the last one read; a start is never undone, so
 * "begun" stands.
 */
type StartRead = WorkStart | 'unread' | undefined;
type OnStart = (start: StartRead) => void;

/** Tells the page; once the part that reads is gone nothing is known. */
function useWorkStart(state: DataState<CurrentWorkOrder>, onStart: OnStart): void {
  const read = state.phase === 'success' ? workStartOf(state.data) : undefined;
  const start =
    state.phase === 'error'
      ? 'unread'
      : state.phase === 'success' && state.stale && read === 'never'
        ? undefined
        : read;
  useEffect(() => {
    onStart(start);
    return () => {
      onStart(undefined);
    };
  }, [start, onStart]);
}

interface WorkRead {
  readonly stage: WorkStage;
  /** Only what the server says now: `none` without a work order, absent while it is not known. */
  readonly outcome: WorkOutcome | 'none' | undefined;
}

/**
 * The work on the request's current work order (FIX-HO-011 D-1, D-2; OD-W5-10 option A): one read
 * per refresh (the work-order list). `children` renders the appointment panel and is told whether
 * work has started: the arrived card is kept until then. While the read loads, fails or reads an
 * unknown state, and when no work order exists, the Wave 4 view stands (fail closed).
 */
function ServiceWork({
  requestId,
  tick,
  onWork,
  onStart,
  steps,
  children,
}: {
  readonly requestId: string;
  readonly tick: number;
  readonly onWork: (work: WorkRead) => void;
  readonly onStart: OnStart;
  /** The usual steps: after the work, so that what waits for the household comes first. */
  readonly steps: ReactNode;
  readonly children: (started: boolean) => ReactNode;
}) {
  const { api, session } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceWork(api, requestId, correlationId, signal),
    `service-work:${requestId}`,
  );
  useWorkStart(state, onStart);
  const work = state.phase === 'success' ? state.data : undefined;
  const ask = usePaymentAsk(work?.kind === 'work' ? work : undefined, tick);
  useEffect(() => {
    // review m3: a closed or cancelled work order is not asked for again on a poll tick
    if (tick > 0 && refreshesWork(work)) retry();
    // a poll tick only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  // review m4: the remembered answer is the memory of this tab only, cleared at sign-out
  useEffect(
    () =>
      session.subscribe((next) => {
        if (next.status === 'signed_out') STARTED_MEMORY.clear();
      }),
    [session],
  );
  const started = startedFor(STARTED_MEMORY, requestId, work);
  const stage: WorkStage =
    work?.kind !== 'work' || work.outcome === 'neutral'
      ? started
        ? 'started'
        : 'none'
      : work.outcome === 'cancelled'
        ? 'cancelled'
        : workCompleted(work.outcome)
          ? 'done'
          : started
            ? 'in_progress'
            : 'none';
  const outcome =
    state.phase !== 'success' || state.stale || work === undefined || work.kind === 'unreadable'
      ? undefined
      : work.kind === 'none'
        ? 'none'
        : work.outcome;
  useEffect(() => {
    onWork({ stage, outcome });
  }, [stage, outcome, onWork]);
  return (
    <>
      {children(started)}
      {state.phase === 'error' ? <WorkUnavailable onRetry={retry} /> : null}
      {work?.kind === 'unreadable' ? <WorkUnavailable onRetry={retry} /> : null}
      {work?.kind === 'work' ? (
        <WorkStatusCard
          outcome={work.outcome}
          stale={state.phase === 'success' && state.stale}
          onRetry={retry}
          scopeHref={ROUTES.serviceScope(requestId)}
          changeHref={ROUTES.serviceScopeChange(requestId)}
          completeHref={ROUTES.serviceComplete(requestId)}
        />
      ) : null}
      <PaymentAskCard requestId={requestId} ask={ask} />
      {steps}
      {work?.kind === 'work' ? <PaymentWay requestId={requestId} ask={ask} /> : null}
    </>
  );
}

/**
 * FIX-COM-005 box 4: nobody is on the request now, but its work may have ended after it was started, and
 * then the payment page says what was charged. The way there is shown where a work order existed, and not to a
 * reader the server refuses there.
 */
function EndedWorkPayment({
  requestId,
  tick,
  onStart,
}: {
  readonly requestId: string;
  /** Moves when the work is to be read again; 0: not by itself. */
  readonly tick: number;
  readonly onStart: OnStart;
}) {
  const { api } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceWork(api, requestId, correlationId, signal),
    `service-work:${requestId}`,
  );
  const work = state.phase === 'success' && state.data.kind === 'work' ? state.data : undefined;
  // mounting reads by itself
  const readAt = useRef(tick);
  useEffect(() => {
    if (tick > 0 && tick !== readAt.current) retry();
    readAt.current = tick;
    // a poll tick only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  useWorkStart(state, onStart);
  // nobody is on the request, so the payment page takes no card, whatever the work order still says
  const ask = usePaymentAsk(work && { id: work.id, outcome: 'cancelled' });
  return work === undefined ? null : <PaymentWay requestId={requestId} ask={ask} />;
}

/**
 * `/diagnose/request?request=<uuid>`: the server's state of one request, polled only while it can
 * change. The appointment card is the one the request names as current (FIX-FUL-007 D-6, D-9), never
 * one taken from the address.
 */
function RequestScreen({ requestId }: { readonly requestId: string }) {
  const { api, reporter, settings } = useServices();
  const { state, retry, reading } = useRevalidatingLoad(async (correlationId) => {
    const answer = await api.call('getServiceRequest', {
      params: { requestId },
      correlationId,
    });
    if (!answer.ok) return answer;
    // the allowlist: only the id, the state's outcome and the current appointment id leave this function
    const view = readRequest(answer.data);
    return {
      ok: true,
      data: view ?? {
        id: requestId,
        state: '',
        outcome: 'neutral' as const,
        tradeCode: undefined,
        propertyId: undefined,
        caseId: undefined,
        currentAppointmentId: undefined,
        noAppointment: false,
        timesPassed: false,
        cancelReasons: [],
        closedByFixora: undefined,
        questionId: undefined,
      },
    } as const;
  }, `request:${requestId}`);
  const [tick, setTick] = useState(0);
  const [cancelSent, setCancelSent] = useState(false);
  const [left, setLeft] = useState(0);
  /** "No, cancel my request" to the question from Fixora opens the one form that cancels. */
  const [requestCancelAsked, setRequestCancelAsked] = useState(0);
  // one form at a time: the visit's own, or the one for the whole request
  const [form, setForm] = useState<'visit' | 'request' | undefined>(undefined);
  /** A form says that it closed: only its own turn ends, never that of the other one. */
  const onForm = (which: 'visit' | 'request', open: boolean): void => {
    setForm((now) => (open ? which : now === which ? undefined : now));
  };
  const [visit, setVisit] = useState<VisitRead | undefined>(undefined);
  /** Whether `visit` is what the server says now, not only the last that was read. */
  const [visitCurrent, setVisitCurrent] = useState(false);
  const onQuestionGone = useCallback(() => {
    setLeft((n) => n + 1);
  }, []);
  const onVisit = useCallback((read: VisitRead | undefined, current: boolean): void => {
    setVisit(read);
    setVisitCurrent(current);
  }, []);
  const [visitCancel, setVisitCancel] = useState<VisitCancel | undefined>(undefined);
  const [cancelAsked, setCancelAsked] = useState(0);
  const [work, setWork] = useState<WorkRead>({ stage: 'none', outcome: undefined });
  /** Known now, from the read of the work, whoever is on the request. */
  const [start, setStart] = useState<StartRead>(undefined);
  const reported = useRef<string | undefined>(undefined);
  const { propertyId, caseId } =
    state.phase === 'success' ? state.data : { propertyId: undefined, caseId: undefined };
  const home = useRevalidatingLoad(
    (correlationId) => loadReportedHome(api, propertyId, correlationId),
    `request-home:${propertyId ?? ''}`,
  );
  const words = useRevalidatingLoad(
    (correlationId) => loadReportedWords(api, caseId, correlationId),
    `request-words:${caseId ?? ''}`,
  );
  const outcome = state.phase === 'success' ? state.data.outcome : undefined;
  useEffect(() => {
    if (outcome === undefined || state.phase !== 'success' || state.stale) return;
    if (reported.current === outcome) return;
    reported.current = outcome;
    reporter.report({
      kind: 'funnel',
      name: 'booking_outcome_viewed',
      route: window.location.pathname,
      state: outcome,
    });
  }, [outcome, state, reporter]);
  useEffect(() => {
    // refresh only while the outcome can still change
    if (outcome === undefined || !changes(outcome)) return;
    const loop = createRefreshLoop({
      delayMs: POLL.ceilingMs,
      isVisible: () => document.visibilityState === 'visible',
      refresh: () => {
        retry();
        setTick((n) => n + 1);
      },
      setTimer: (run, ms) => window.setTimeout(run, ms),
      clearTimer: (handle) => {
        window.clearTimeout(handle as number);
      },
    });
    const onVisible = (): void => {
      loop.onVisibilityChange();
    };
    document.addEventListener('visibilitychange', onVisible);
    loop.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      loop.stop();
    };
  }, [outcome, state, retry]);
  if (state.phase === 'loading' || state.phase === 'pending') return <StateView state="loading" />;
  if (state.phase === 'error') {
    return (
      <StateView
        state={state.state}
        reference={state.failure.correlationId}
        onRetry={retry}
        pageHeading="Your request"
      />
    );
  }
  const appointmentId = state.data.currentAppointmentId;
  const { stage: visitStage, underWay } = visitStageOf({
    request: state.data.outcome,
    currentAppointmentId: appointmentId,
    visit,
    work: work.stage,
  });
  const { cancelReasons } = state.data;
  const waits = state.data.outcome === 'manual';
  const notStarted = start === 'never';
  const began = start === 'begun';
  // A request can come back to a person, or go to a second technician, after its work began, or was even
  // done: "cancel it and send a new one" would be wrong then. While it waits the times are not spoken of
  // unless it is known that no work was started; with a technician the note leaves that advice out.
  const timesPassed = state.data.timesPassed && (!waits || notStarted);
  /** The visit's own card is on the page: work has not started. */
  const hasCard =
    isActive(state.data.outcome) && appointmentId !== undefined && work.stage === 'none';
  const visitOffer =
    hasCard && visitCancel?.appointmentId === appointmentId ? visitCancel.offer : undefined;
  /** The work goes on at the visit the request names now, as both were read. */
  const workIsLive =
    state.data.outcome === 'scheduled' &&
    work.stage === 'in_progress' &&
    visit?.appointmentId === appointmentId &&
    visit?.outcome === 'arrived';
  const beganAs: Began | undefined =
    began && visitStage !== 'done' ? (workIsLive ? 'live' : 'before') : undefined;
  /** Neither can be cancelled here, as the server says now; nothing is said while a part is not known. */
  const cancelNone = ((): CancelNone | undefined => {
    const { outcome: at } = state.data;
    if (state.stale || cancelReasons.length > 0) return undefined;
    if (isActive(at) ? work.outcome === undefined : waits && start === undefined) return undefined;
    if (underWay && work.stage !== 'in_progress') return visitCurrent ? 'under_way' : undefined;
    if (!['matching', 'manual', 'assigned', 'scheduled'].includes(at) || visitStage === 'done')
      return undefined;
    if (began) {
      // the card of the visit says first whether that visit can be cancelled, or is under way
      if (hasCard && visitOffer === undefined) return undefined;
      if (visitOffer === 'offered') return 'work_began_visit';
      return workIsLive ? 'work_started' : 'work_began';
    }
    if (visitStage === 'begun') return undefined;
    const notKnown = at !== 'matching' && !notStarted;
    if (isActive(at) && appointmentId !== undefined && !(visitCurrent && visitOffer === 'no'))
      return notKnown && visitOffer === 'offered' ? 'start_not_known_visit' : undefined;
    return notKnown ? 'start_not_known' : 'not_here';
  })();
  // nothing is said to come next from a request that is only the last one read
  const steps = state.stale ? null : (
    <RequestSteps
      steps={requestSteps(
        {
          request: state.data.outcome,
          currentAppointmentId: appointmentId,
          visit: visitCurrent ? visit : undefined,
          work: work.outcome,
          stage: work.stage,
          timesPassed,
        },
        signoffWordingShown(settings.appEnv),
      )}
    />
  );
  return (
    <>
      <RequestOutcomeView
        outcome={state.data.outcome}
        closedByFixora={state.data.closedByFixora}
        tradeCode={state.data.tradeCode}
        home={home.state.phase === 'success' ? home.state.data : undefined}
        noVisit={state.data.noAppointment}
        timesPassed={
          timesPassed ? { mayCancel: cancelReasons.length > 0, caseId, notStarted } : undefined
        }
        visitStage={visitStage}
        stale={state.stale}
        onRetry={retry}
        focusStep={
          // also when somebody else cancelled it while the person had a form open
          (cancelSent || form !== undefined) && state.data.outcome === 'cancelled'
            ? 'cancelled'
            : `read:${String(left)}`
        }
      />
      {waits && began ? <WorkBegan /> : null}
      <KeepLooking
        requestId={requestId}
        questionId={state.data.questionId}
        waits={waits}
        // the note says that no visit can be set: looking further cannot help, and it names the way on
        silent={waits && timesPassed}
        mayCancel={cancelReasons.length > 0}
        reads={{ failed: state.stale, running: reading }}
        onNo={() => {
          setRequestCancelAsked((n) => n + 1);
          onForm('request', true);
        }}
        onGone={onQuestionGone}
        onReadAgain={retry}
      />
      {isActive(state.data.outcome) ? (
        <ServiceWork
          requestId={requestId}
          tick={tick}
          onWork={setWork}
          onStart={setStart}
          steps={steps}
        >
          {(workStarted) => (
            <>
              {appointmentId !== undefined && work.stage === 'in_progress' ? (
                <VisitOfWork
                  requestId={requestId}
                  appointmentId={appointmentId}
                  tick={tick}
                  onOutcome={onVisit}
                />
              ) : null}
              {appointmentId === undefined || workStarted ? null : (
                <AppointmentPanel
                  requestId={requestId}
                  appointmentId={appointmentId}
                  tick={tick}
                  onChanged={retry}
                  yields={form === 'request'}
                  onForm={(open) => {
                    onForm('visit', open);
                  }}
                  onOutcome={onVisit}
                  cancelBelow={hasCard && cancelReasons.length > 0}
                  cancelAsked={cancelAsked}
                  onCancelOffer={setVisitCancel}
                />
              )}
            </>
          )}
        </ServiceWork>
      ) : (
        <>
          {steps}
          <EndedWorkPayment
            requestId={requestId}
            // without a reason to cancel the page has to say why: read until the start is known to it
            tick={
              waits && (state.data.timesPassed || (cancelReasons.length === 0 && !began)) ? tick : 0
            }
            onStart={setStart}
          />
        </>
      )}
      <ReportedProblem home={home} words={words} />
      {/* in every other state, not only where it is offered: a refusal is read after the request moved on */}
      {state.data.outcome === 'cancelled' ? null : (
        <CancelRequest
          requestId={requestId}
          ends={
            state.data.outcome === 'scheduled' && visitStage !== 'cancelled'
              ? 'visit'
              : isActive(state.data.outcome)
                ? 'assignment'
                : 'request'
          }
          reasons={cancelReasons}
          visitToo={visitOffer === 'offered'}
          visitBusy={visitCancel?.busy === true}
          ready={!hasCard || visitCancel !== undefined}
          none={cancelNone}
          onVisit={() => {
            setCancelAsked((n) => n + 1);
            onForm('visit', true);
          }}
          underWay={underWay}
          began={beganAs}
          reads={{ failed: state.stale, running: reading }}
          yields={form === 'visit'}
          asked={requestCancelAsked}
          onForm={(open) => {
            onForm('request', open);
          }}
          onSent={() => {
            setCancelSent(true);
          }}
          onLeft={() => {
            setCancelSent(false);
            setLeft((n) => n + 1);
          }}
          onReadAgain={() => {
            // the visit too: a refusal says that it is under way, so its card must not say otherwise
            retry();
            setTick((n) => n + 1);
          }}
        />
      )}
      <RequestFootLinks />
    </>
  );
}

function RequestEntry() {
  const params = useSearchParams();
  const requestId = params.get('request');
  if (requestId === null || !isUuid(requestId))
    return <StateView state="not_found" pageHeading="Your request" />;
  return <RequestScreen requestId={requestId} />;
}

export function RequestPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <RequestEntry />
      </Suspense>
    </Protected>
  );
}

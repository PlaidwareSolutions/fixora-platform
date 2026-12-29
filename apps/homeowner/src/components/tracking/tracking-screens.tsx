'use client';

import { isUuid } from '@fixora/api-client';
import { useSearchParams } from 'next/navigation';
import { type ReactNode, Suspense, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { ROUTES } from '../../lib/routes';
import { isActive, loadServiceWork } from '../../lib/service-work/load';
import { STARTED_MEMORY, refreshesWork, startedFor } from '../../lib/service-work/work-memory';
import { workCompleted } from '../../lib/service-work/work-status';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { changes, readRequest } from '../../lib/booking/request-view';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { POLL } from '../../lib/status/polling';
import { actionRefusalOf } from '../../lib/tracking/action-refusal';
import {
  type AppointmentOutcome,
  type AppointmentView,
  isUnderway,
  readAppointment,
} from '../../lib/tracking/appointment-view';
import { readTechnician } from '../../lib/tracking/technician';
import { afterAction, isStillOpen, isUnclear, statementOf } from '../../lib/tracking/after-action';
import { useAppointmentAction } from '../../lib/tracking/use-appointment-action';
import { RequestOutcomeView, type VisitStage } from '../booking/booking-views';
import { Protected } from '../protected';
import { PaymentLink } from '../payment/payment-link';
import { WorkStatusCard, WorkUnavailable } from '../service-work/work-status';
import { StateView } from '../state-view';
import { CancelRequest } from './cancel-request';
import {
  ActionRefusalView,
  AppointmentPanelView,
  type Mode,
  TechnicianCard,
} from './tracking-views';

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
}: {
  readonly requestId: string;
  readonly appointmentId: string;
  readonly tick: number;
  /** Read the request again after a change was sent. */
  readonly onChanged: () => void;
  /** The form for the whole request was opened: a form of this card closes. */
  readonly yields: boolean;
  readonly onForm: (open: boolean) => void;
  /** The visit as read: the page's own words must agree with this card. */
  readonly onOutcome: (outcome: AppointmentOutcome) => void;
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
  const [refocus, setRefocus] = useState(false);
  const [mode, setMode] = useState<Mode>('view');
  // a change that is being sent finishes first
  if (yields && mode !== 'view' && action.phase !== 'sending') setMode('view');
  useEffect(() => {
    if (tick > 0 && action.phase !== 'sending') retry();
    // a poll tick only: the action state is read, not a trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  const read = state.phase === 'success' ? state.data.model?.outcome : undefined;
  useEffect(() => {
    if (read !== undefined) onOutcome(read);
  }, [read, onOutcome]);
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
  const unclear = action.phase === 'failed' && isUnclear(action.outcome.failure);
  // after an unclear answer the visit read again may show that it moved on: then it speaks, not the failure
  if (action.phase === 'failed' && (!unclear || stillOpen)) {
    if (unclear) {
      return (
        <StateView
          state={action.outcome.state}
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
          setRefocus(true);
          reset();
          setMode('view');
          retry();
        }}
      />
    );
  }
  const readAgain = (result: 'answered' | 'unclear' | undefined): void => {
    afterAction(result, { setMode, retryAppointment: retry, retryRequest: onChanged });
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
          setMode(next);
          onForm(next !== 'view');
        }}
        focusOnMount={refocus}
        yields={yields}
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
 * The work on the request's current work order (FIX-HO-011 D-1, D-2; OD-W5-10 option A): one read
 * per refresh (the work-order list). `children` renders the appointment panel and is told whether
 * work has started: the arrived card is kept until then. While the read loads, fails or reads an
 * unknown state, and when no work order exists, the Wave 4 view stands (fail closed).
 */
function ServiceWork({
  requestId,
  tick,
  onWork,
  children,
}: {
  readonly requestId: string;
  readonly tick: number;
  readonly onWork: (work: 'none' | 'started' | 'done') => void;
  readonly children: (started: boolean) => ReactNode;
}) {
  const { api, session } = useServices();
  const { state, retry } = useRevalidatingLoad(
    (correlationId, signal) => loadServiceWork(api, requestId, correlationId, signal),
    `service-work:${requestId}`,
  );
  const work = state.phase === 'success' ? state.data : undefined;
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
  const stage =
    work?.kind === 'work' && workCompleted(work.outcome) ? 'done' : started ? 'started' : 'none';
  useEffect(() => {
    onWork(stage);
  }, [stage, onWork]);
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
      {work?.kind === 'work' ? <PaymentLink requestId={requestId} /> : null}
    </>
  );
}

/**
 * `/diagnose/request?request=<uuid>`: the server's state of one request, polled only while it can
 * change. The appointment card is the one the request names as current (FIX-FUL-007 D-6, D-9), never
 * one taken from the address.
 */
function RequestScreen({ requestId }: { readonly requestId: string }) {
  const { api, reporter } = useServices();
  const { state, retry } = useRevalidatingLoad(async (correlationId) => {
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
        currentAppointmentId: undefined,
        noAppointment: false,
        cancelReasons: [],
      },
    } as const;
  }, `request:${requestId}`);
  const [tick, setTick] = useState(0);
  const [cancelSent, setCancelSent] = useState(false);
  const [left, setLeft] = useState(0);
  // one form at a time: the visit's own, or the one for the whole request
  const [form, setForm] = useState<'visit' | 'request' | undefined>(undefined);
  const [visit, setVisit] = useState<AppointmentOutcome | undefined>(undefined);
  const [work, setWork] = useState<'none' | 'started' | 'done'>('none');
  const reported = useRef<string | undefined>(undefined);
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
  const visitStage: VisitStage =
    state.data.outcome !== 'scheduled'
      ? 'planned'
      : work === 'done'
        ? 'done'
        : work === 'started' || (visit !== undefined && (isUnderway(visit) || visit === 'closed'))
          ? 'begun'
          : visit === 'cancelled'
            ? 'cancelled'
            : 'planned';
  return (
    <>
      <RequestOutcomeView
        outcome={state.data.outcome}
        noVisit={state.data.noAppointment}
        visitStage={visitStage}
        stale={state.stale}
        onRetry={retry}
        focusStep={
          // also when somebody else cancelled it while the person had the form open
          (cancelSent || form === 'request') && state.data.outcome === 'cancelled'
            ? 'cancelled'
            : `read:${String(left)}`
        }
      />
      {isActive(state.data.outcome) ? (
        <ServiceWork requestId={requestId} tick={tick} onWork={setWork}>
          {(workStarted) =>
            appointmentId === undefined || workStarted ? null : (
              <AppointmentPanel
                requestId={requestId}
                appointmentId={appointmentId}
                tick={tick}
                onChanged={retry}
                yields={form === 'request'}
                onForm={(open) => {
                  setForm(open ? 'visit' : undefined);
                }}
                onOutcome={setVisit}
              />
            )
          }
        </ServiceWork>
      ) : null}
      {/* in every other state, not only where it is offered: a refusal is read after the request moved on */}
      {state.data.outcome === 'cancelled' ? null : (
        <CancelRequest
          requestId={requestId}
          ends={
            state.data.outcome === 'scheduled'
              ? 'visit'
              : state.data.outcome === 'assigned'
                ? 'assignment'
                : 'request'
          }
          reasons={state.data.cancelReasons}
          visitBegun={visitStage === 'begun' || visitStage === 'done'}
          yields={form === 'visit'}
          onForm={(open) => {
            setForm(open ? 'request' : undefined);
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

'use client';

import { isUuid } from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { isDefinitiveRefusal } from '../../lib/booking/refusal';
import { createRefreshLoop } from '../../lib/booking/refresh-loop';
import { changes, readRequest } from '../../lib/booking/request-view';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { POLL } from '../../lib/status/polling';
import { actionRefusalOf } from '../../lib/tracking/action-refusal';
import { type AppointmentView, readAppointment } from '../../lib/tracking/appointment-view';
import { readTechnician } from '../../lib/tracking/technician';
import { afterCancel, afterReschedule } from '../../lib/tracking/after-action';
import { useAppointmentAction } from '../../lib/tracking/use-appointment-action';
import { RequestOutcomeView } from '../booking/booking-views';
import { Protected } from '../protected';
import { StateView } from '../state-view';
import {
  ActionRefusalView,
  AppointmentPanelView,
  type Mode,
  TechnicianCard,
} from './tracking-views';

/**
 * The appointment of one request (FIX-HO-009 D3 to D5). Everything shown is read from the server
 * again after every change: a command's answer only names the appointment to read.
 */
function AppointmentPanel({
  requestId,
  appointmentId,
  tick,
  onChanged,
}: {
  readonly requestId: string;
  readonly appointmentId: string;
  readonly tick: number;
  /** Read the request again after a change the server confirmed. */
  readonly onChanged: () => void;
}) {
  const { api } = useServices();
  const router = useRouter();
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
  const { state: action, reschedule, cancel, reset } = useAppointmentAction(appointmentId);
  const [refocus, setRefocus] = useState(false);
  const [mode, setMode] = useState<Mode>('view');
  const [confirmed, setConfirmed] = useState<'rescheduled' | 'cancelled' | undefined>(undefined);
  useEffect(() => {
    if (tick > 0 && action.phase !== 'sending') retry();
    // a poll tick only: the action state is read, not a trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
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
        confirmed={undefined}
        onMode={() => undefined}
        onReschedule={() => undefined}
        onCancel={() => undefined}
        onRetry={retry}
      />
    );
  }
  if (action.phase === 'failed') {
    const kind =
      actionRefusalOf(action.outcome.failure) ??
      (isDefinitiveRefusal(action.outcome.failure) ? 'other' : undefined);
    if (kind === undefined) {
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
        kind={kind}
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
  return (
    <>
      <TechnicianCard rows={technician} />
      <AppointmentPanelView
        model={model}
        stale={state.stale}
        mode={mode}
        sending={action.phase === 'sending'}
        confirmed={confirmed}
        onMode={(next) => {
          setConfirmed(undefined);
          setMode(next);
        }}
        focusOnMount={refocus}
        onReschedule={(w) => {
          void reschedule(w).then((replacement) => {
            afterReschedule(
              replacement,
              { requestId, appointmentId },
              {
                setMode,
                setConfirmed,
                retryAppointment: retry,
                retryRequest: onChanged,
                replaceTo: (href) => {
                  router.replace(href);
                },
              },
            );
          });
        }}
        onCancel={(code) => {
          void cancel(code).then((done) => {
            afterCancel(done, {
              setMode,
              setConfirmed,
              retryAppointment: retry,
              retryRequest: onChanged,
              replaceTo: (href) => {
                router.replace(href);
              },
            });
          });
        }}
        onRetry={retry}
      />
    </>
  );
}

/** `/diagnose/request?request=<uuid>[&appointment=<uuid>]`: the server's state of one request, polled only while it can change. */
function RequestScreen({
  requestId,
  appointmentId,
}: {
  readonly requestId: string;
  readonly appointmentId: string | undefined;
}) {
  const { api, reporter } = useServices();
  const { state, retry } = useRevalidatingLoad(async (correlationId) => {
    const answer = await api.call('getServiceRequest', {
      params: { requestId },
      correlationId,
    });
    if (!answer.ok) return answer;
    // the allowlist: only the id and the state's outcome leave this function
    const view = readRequest(answer.data);
    return {
      ok: true,
      data: view ?? { id: requestId, state: '', outcome: 'neutral' as const },
    } as const;
  }, `request:${requestId}`);
  const [tick, setTick] = useState(0);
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
      <StateView state={state.state} reference={state.failure.correlationId} onRetry={retry} />
    );
  }
  const showAppointment =
    appointmentId !== undefined &&
    (state.data.outcome === 'assigned' || state.data.outcome === 'scheduled');
  return (
    <>
      <RequestOutcomeView outcome={state.data.outcome} stale={state.stale} onRetry={retry} />
      {showAppointment ? (
        <AppointmentPanel
          requestId={requestId}
          appointmentId={appointmentId}
          tick={tick}
          onChanged={retry}
        />
      ) : null}
    </>
  );
}

function RequestEntry() {
  const params = useSearchParams();
  const requestId = params.get('request');
  const appointment = params.get('appointment');
  if (requestId === null || !isUuid(requestId)) return <StateView state="not_found" />;
  // a malformed appointment id is no appointment: the request still shows
  const appointmentId = appointment !== null && isUuid(appointment) ? appointment : undefined;
  return <RequestScreen requestId={requestId} appointmentId={appointmentId} />;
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

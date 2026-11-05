'use client';

import {
  type ApiFailure,
  type DiagnosticCaseResponse,
  type ClientState,
  isUuid,
} from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';

import { useServices } from '../../lib/app-context';
import {
  SECTION_ORDER,
  type Section,
  type Values,
  changesOf,
  currentValue,
  missingRequired,
  savedValues,
} from '../../lib/diagnose/answers';
import { createIntakeFlow, intakeUrl } from '../../lib/diagnose/flow';
import { type OutcomeView, caseStatusLabel } from '../../lib/diagnose/outcome';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { pickerItems } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { Protected } from '../protected';
import { StateView, type ViewState } from '../state-view';
import {
  CapturePlaceholder,
  OutcomeScreen,
  PlaceholderMarker,
  QuestionsView,
  SentView,
  StartView,
} from './diagnose-views';

/** The diagnostic intake screens (FIX-HO-004 D5 to D9): thin glue over the flow and the views. */

/**
 * A failure keeps no closure. "Try again" runs the screen's action of the render that shows it, so
 * a retry never replays a stale version or a stale draft (a conflict dismisses instead: the case
 * was reloaded and the person looks before sending again).
 */
interface Failure {
  readonly state: ViewState;
  readonly failure: ApiFailure;
  readonly mode: 'again' | 'dismiss';
  readonly retryAfterMs?: number | undefined;
}

function FailureView({
  failure,
  onAgain,
  onDismiss,
}: {
  readonly failure: Failure | undefined;
  readonly onAgain: () => void;
  readonly onDismiss: () => void;
}) {
  if (failure === undefined) return null;
  return (
    <StateView
      state={failure.state}
      reference={failure.failure.correlationId}
      onRetry={failure.mode === 'again' ? onAgain : onDismiss}
      retryAfterMs={failure.retryAfterMs}
    />
  );
}

function useFlow() {
  const { api, session, reporter } = useServices();
  return useMemo(
    () => createIntakeFlow({ api, session, reporter }, () => window.location.pathname),
    [api, session, reporter],
  );
}

function StartScreen() {
  const { api } = useServices();
  const router = useRouter();
  const alive = useAlive();
  const flow = useFlow();
  const preselected = useSearchParams().get('property');
  const linked = preselected !== null && isUuid(preselected) ? preselected : '';
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const { result, retry } = useLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'properties',
  );
  const properties = result.phase === 'success' ? result.data.properties : undefined;
  const none = properties?.length === 0 && linked === '';
  useEffect(() => {
    // a homeowner with no home is sent to onboarding (Alternative Flows)
    if (none) router.replace(ROUTES.propertyOnboarding);
  }, [none, router]);

  if (result.phase === 'loading' || none) return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView state={result.state} reference={result.failure.correlationId} onRetry={retry} />
    );
  }
  const items = pickerItems(properties ?? []);
  // an id from a link is always asked of the server, whether or not the list holds it (HO-003 D2)
  const shown =
    linked !== '' && !items.some((item) => item.propertyId === linked)
      ? [...items, { propertyId: linked, address: 'The home from your link', status: 'Not listed' }]
      : items;
  const selected = chosen ?? (linked !== '' ? linked : (items[0]?.propertyId ?? ''));

  const start = async (): Promise<void> => {
    setFailure(undefined);
    setBusy(true);
    const outcome = await flow.createCase(selected);
    if (!alive()) return;
    setBusy(false);
    if (outcome.ok) {
      router.push(intakeUrl(outcome.data.diagnostic_case_id));
      return;
    }
    setFailure({
      state: outcome.state,
      failure: outcome.failure,
      mode: 'again',
      retryAfterMs: outcome.retryAfterMs,
    });
  };

  return (
    <>
      <StartView
        items={shown}
        selected={selected}
        onSelect={setChosen}
        onStart={() => {
          void start();
        }}
        busy={busy}
      />
      <FailureView
        failure={failure}
        onAgain={() => {
          void start();
        }}
        onDismiss={() => {
          setFailure(undefined);
        }}
      />
    </>
  );
}

function IntakeScreen({ caseId }: { readonly caseId: string }) {
  const { api } = useServices();
  const router = useRouter();
  const alive = useAlive();
  const flow = useFlow();
  const loadedCase = useLoad(
    (correlationId) =>
      api.call('getDiagnosticCase', { params: { diagnosticId: caseId }, correlationId }),
    `case:${caseId}`,
  );
  const loadedQuestions = useLoad(
    (correlationId) =>
      api.call('getIntakeQuestions', { params: { diagnosticId: caseId }, correlationId }),
    `questions:${caseId}`,
  );
  const [draft, setDraft] = useState<Values>({});
  const [step, setStep] = useState<Section>('intake');
  const [missing, setMissing] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const [latest, setLatest] = useState<DiagnosticCaseResponse | undefined>(undefined);
  const [outcome, setOutcome] = useState<OutcomeView | undefined>(undefined);

  if (loadedCase.result.phase === 'loading' || loadedQuestions.result.phase === 'loading') {
    return <StateView state="loading" />;
  }
  for (const part of [loadedCase, loadedQuestions]) {
    if (part.result.phase === 'error') {
      return (
        <StateView
          state={part.result.state}
          reference={part.result.failure.correlationId}
          onRetry={() => {
            loadedCase.retry();
            loadedQuestions.retry();
          }}
        />
      );
    }
  }
  if (loadedCase.result.phase !== 'success' || loadedQuestions.result.phase !== 'success') {
    return <StateView state="loading" />;
  }
  const set = loadedQuestions.result.data;
  const serverCase = loadedCase.result.data;
  const current =
    latest !== undefined && latest.version >= serverCase.version ? latest : serverCase;

  if (outcome !== undefined) return <OutcomeScreen view={outcome} />;
  if (current.status !== 'DRAFT') return <SentView statusLabel={caseStatusLabel(current.status)} />;

  const saved = savedValues(set.questions, current.intake_answers);
  const index = SECTION_ORDER.indexOf(step);
  const last = index === SECTION_ORDER.length - 1;
  const sectionQuestions = set.questions.filter((question) => question.section === step);
  const values: Values = Object.fromEntries(
    sectionQuestions.map((question) => [
      question.question_key,
      currentValue(question, draft, saved),
    ]),
  );

  const fail = (state: ClientState, cause: ApiFailure, retryAfterMs?: number): void => {
    if (state === 'conflict') {
      // the case changed in the meantime: reload it, keep what was typed, never overwrite (AC-10)
      setLatest(undefined);
      loadedCase.retry();
      setFailure({ state, failure: cause, mode: 'dismiss' });
      return;
    }
    setFailure({ state, failure: cause, mode: 'again', retryAfterMs });
  };

  const proceed = async (): Promise<void> => {
    setFailure(undefined);
    const lacking = missingRequired(set.questions, step, draft, saved);
    setMissing(lacking);
    if (lacking.length > 0) return;
    setBusy(true);
    const changes = changesOf(set.questions, step, draft, saved);
    const result = await flow.saveAnswers(caseId, current.version, changes);
    if (!alive()) return;
    if (result.case !== undefined) setLatest(result.case);
    if (!result.ok) {
      setBusy(false);
      fail(result.outcome.state, result.outcome.failure, result.outcome.retryAfterMs);
      return;
    }
    // what is saved is now the server's; the draft of those keys is dropped
    setDraft((previous) =>
      Object.fromEntries(
        Object.entries(previous).filter(
          ([key]) => !changes.some((change) => change.question.question_key === key),
        ),
      ),
    );
    if (!last) {
      setBusy(false);
      setStep(SECTION_ORDER[index + 1] ?? 'safety');
      return;
    }
    const sent = await flow.submit(caseId, result.version, set.outcome_notices);
    if (!alive()) return;
    setBusy(false);
    if (!sent.ok) {
      fail(sent.outcome.state, sent.outcome.failure, sent.outcome.retryAfterMs);
      return;
    }
    if (sent.view.kind === 'proceed') {
      router.push(ROUTES.diagnoseCapture(caseId));
      return;
    }
    setOutcome(sent.view);
  };

  return (
    <>
      <PlaceholderMarker status={set.release_status} />
      <QuestionsView
        heading={step === 'intake' ? 'Tell us about the problem' : 'Safety questions'}
        step={index + 1}
        steps={SECTION_ORDER.length}
        questions={sectionQuestions}
        values={values}
        missing={missing}
        onChange={(key, value) => {
          setDraft((previous) => ({ ...previous, [key]: value }));
          setMissing((previous) => previous.filter((item) => item !== key));
        }}
        onSave={() => {
          void proceed();
        }}
        busy={busy}
        actionLabel={last ? 'Save and send' : 'Save and continue'}
      />
      <FailureView
        failure={failure}
        onAgain={() => {
          void proceed();
        }}
        onDismiss={() => {
          setFailure(undefined);
        }}
      />
    </>
  );
}

function IntakeEntry() {
  const caseId = useSearchParams().get('case');
  if (caseId === null || !isUuid(caseId)) return <StateView state="not_found" />;
  return <IntakeScreen caseId={caseId} />;
}

export function StartPage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <StartScreen />
      </Suspense>
    </Protected>
  );
}

export function IntakePage() {
  return (
    <Protected>
      <Suspense fallback={<StateView state="loading" />}>
        <IntakeEntry />
      </Suspense>
    </Protected>
  );
}

export function CapturePage() {
  return (
    <Protected>
      <CapturePlaceholder />
    </Protected>
  );
}

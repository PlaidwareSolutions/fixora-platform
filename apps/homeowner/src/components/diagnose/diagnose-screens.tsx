'use client';

import {
  type ApiFailure,
  type DiagnosticCaseResponse,
  type ClientState,
  isUuid,
} from '@fixora/api-client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { stateToSay } from '../../lib/commands';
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
import { createGuard } from '../../lib/diagnose/guard';
import { type OutcomeView, caseStatusLabel } from '../../lib/diagnose/outcome';
import { useAlive } from '../../lib/onboarding-property/use-alive';
import { openHomes, pickerItems } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { useLoad } from '../../lib/use-server';
import { Protected } from '../protected';
import { ResumeCases } from '../status/resume-cases';
import { StateView, type ViewState } from '../state-view';
import { OutcomeScreen, QuestionsView, SentView, StartView, focusQuestion } from './diagnose-views';
import { CaseState } from './case-state';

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
  /** What "Try again" runs: saving the answers, the safety check, or (start screen) the create. */
  readonly action: 'proceed' | 'check' | 'create';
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
      change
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
  const guard = useRef(createGuard());
  const preselected = useSearchParams().get('property');
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const { result, retry } = useLoad(
    (correlationId) => api.call('listProperties', { correlationId }),
    'properties',
  );
  const every = result.phase === 'success' ? result.data.properties : undefined;
  const properties = every === undefined ? undefined : openHomes(every);
  const archived =
    every?.some((one) => one.property_id === preselected && one.status === 'ARCHIVED') === true;
  const linked = preselected !== null && isUuid(preselected) && !archived ? preselected : '';
  const none = properties?.length === 0 && linked === '';
  useEffect(() => {
    // a homeowner with no home is sent to onboarding (Alternative Flows)
    if (none) router.replace(ROUTES.propertyOnboardingFirst);
  }, [none, router]);

  if (result.phase === 'loading' || none) return <StateView state="loading" />;
  if (result.phase === 'error') {
    return (
      <StateView
        state={result.state}
        reference={result.failure.correlationId}
        onRetry={retry}
        pageHeading="Start a diagnosis"
      />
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
    await guard.current.run(async () => {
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
        state: stateToSay(outcome),
        failure: outcome.failure,
        mode: 'again',
        action: 'create',
        retryAfterMs: outcome.retryAfterMs,
      });
    });
  };

  return (
    <div className="split">
      <div>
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
      </div>
      {selected === '' ? null : (
        <ResumeCases
          key={selected}
          propertyId={selected}
          zone={properties?.find((one) => one.property_id === selected)?.geography.time_zone}
        />
      )}
    </div>
  );
}

function IntakeScreen({ caseId }: { readonly caseId: string }) {
  const { api } = useServices();
  const alive = useAlive();
  const flow = useFlow();
  const guard = useRef(createGuard());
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
  const [step, setStep] = useState<Section | undefined>(undefined);
  const [missing, setMissing] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | undefined>(undefined);
  const [latest, setLatest] = useState<DiagnosticCaseResponse | undefined>(undefined);
  const [outcome, setOutcome] = useState<OutcomeView | undefined>(undefined);
  const resumed = useRef(false);
  // the person went on from here: what takes the form's place has the focus (not on a page load)
  const [moved, setMoved] = useState(false);

  const set = loadedQuestions.result.phase === 'success' ? loadedQuestions.result.data : undefined;
  const serverCase = loadedCase.result.phase === 'success' ? loadedCase.result.data : undefined;
  const current =
    serverCase !== undefined && latest !== undefined && latest.version >= serverCase.version
      ? latest
      : serverCase;

  const fail = (
    state: ClientState,
    cause: ApiFailure,
    action: Failure['action'],
    retryAfterMs?: number,
  ): void => {
    if (state === 'conflict') {
      // the case changed in the meantime: reload it, keep what was typed, never overwrite (AC-10)
      setLatest(undefined);
      loadedCase.retry();
      setFailure({ state, failure: cause, mode: 'dismiss', action });
      return;
    }
    setFailure({ state, failure: cause, mode: 'again', action, retryAfterMs });
  };

  /**
   * The server's safety check; the one place a stop can come from (A-18). It takes no guard itself:
   * `proceed` calls it while holding the guard, and a second `run` there would skip the check.
   */
  const check = async (notices: NonNullable<typeof set>['outcome_notices']): Promise<void> => {
    setFailure(undefined);
    setBusy(true);
    const checked = await flow.checkSafety(caseId, notices);
    if (!alive()) return;
    setBusy(false);
    if (!checked.ok) {
      fail(
        stateToSay(checked.outcome),
        checked.outcome.failure,
        'check',
        checked.outcome.retryAfterMs,
      );
      return;
    }
    setOutcome(checked.view);
  };
  const runCheck = async (notices: NonNullable<typeof set>['outcome_notices']): Promise<void> => {
    await guard.current.run(() => check(notices));
  };

  // Reloading a draft whose required answers are all saved re-runs the check, so a stop that was
  // shown is shown again (the stop is the server's, every time). Once per page load.
  const complete =
    set !== undefined &&
    current?.status === 'DRAFT' &&
    SECTION_ORDER.every(
      (section) =>
        missingRequired(
          set.questions,
          section,
          {},
          savedValues(set.questions, current.intake_answers),
        ).length === 0,
    );
  useEffect(() => {
    if (resumed.current || set === undefined || !complete) return;
    resumed.current = true;
    void runCheck(set.outcome_notices);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per load, on the first complete read
  }, [complete, set]);

  if (loadedCase.result.phase === 'loading' || loadedQuestions.result.phase === 'loading') {
    return <StateView state="loading" />;
  }
  for (const part of [loadedCase, loadedQuestions]) {
    if (part.result.phase === 'error') {
      return (
        <CaseState
          state={part.result.state}
          reference={part.result.failure.correlationId}
          onRetry={() => {
            loadedCase.retry();
            loadedQuestions.retry();
          }}
          pageHeading="Answer a few questions"
        />
      );
    }
  }
  if (set === undefined || current === undefined) return <StateView state="loading" />;

  if (current.status !== 'DRAFT') return <SentView statusLabel={caseStatusLabel(current.status)} />;
  if (outcome !== undefined) {
    return (
      <>
        <OutcomeScreen
          view={outcome}
          focusOnMount={moved}
          captureHref={outcome.kind === 'stop' ? undefined : ROUTES.diagnoseCapture(caseId)}
          {...(outcome.kind === 'stop' || outcome.kind === 'neutral'
            ? {}
            : {
                onEdit: () => {
                  setMoved(true);
                  setOutcome(undefined);
                  setStep('intake');
                },
              })}
        />
      </>
    );
  }

  const saved = savedValues(set.questions, current.intake_answers);
  // resume at the first section that still lacks a required answer
  const resumeAt =
    SECTION_ORDER.find(
      (section) => missingRequired(set.questions, section, {}, saved).length > 0,
    ) ?? 'intake';
  const shown: Section = step ?? resumeAt;
  const index = SECTION_ORDER.indexOf(shown);
  const last = index === SECTION_ORDER.length - 1;
  const sectionQuestions = set.questions.filter((question) => question.section === shown);
  const values: Values = Object.fromEntries(
    sectionQuestions.map((question) => [
      question.question_key,
      currentValue(question, draft, saved),
    ]),
  );

  const proceed = async (): Promise<void> => {
    await guard.current.run(async () => {
      setFailure(undefined);
      const lacking = missingRequired(set.questions, shown, draft, saved);
      setMissing(lacking);
      if (lacking.length > 0) {
        focusQuestion(lacking[0]);
        return;
      }
      setMoved(true);
      setBusy(true);
      const changes = changesOf(set.questions, shown, draft, saved);
      const result = await flow.saveAnswers(caseId, current.version, changes);
      if (!alive()) return;
      if (result.case !== undefined) setLatest(result.case);
      if (!result.ok) {
        setBusy(false);
        fail(
          stateToSay(result.outcome),
          result.outcome.failure,
          'proceed',
          result.outcome.retryAfterMs,
        );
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
      setBusy(false);
      if (!last) {
        setStep(SECTION_ORDER[index + 1] ?? 'safety');
        return;
      }
      await check(set.outcome_notices);
    });
  };

  return (
    <>
      <QuestionsView
        heading={shown === 'intake' ? 'Tell us about the problem' : 'Safety questions'}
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
        focusOnMount={moved}
        actionLabel="Save and continue"
        onBack={
          index === 0
            ? undefined
            : () => {
                setStep(SECTION_ORDER[index - 1] ?? 'intake');
              }
        }
      />
      <FailureView
        failure={failure}
        onAgain={() => {
          if (failure?.action === 'check') void runCheck(set.outcome_notices);
          else void proceed();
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
  if (caseId === null || !isUuid(caseId))
    return <CaseState state="not_found" pageHeading="Answer a few questions" />;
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

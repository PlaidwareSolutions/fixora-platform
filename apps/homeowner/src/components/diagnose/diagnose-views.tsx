import type { IntakeQuestionSetResponse } from '@fixora/api-client';
import Link from 'next/link';

import { type Question, type Values, isStatement } from '../../lib/diagnose/answers';
import type { OutcomeView } from '../../lib/diagnose/outcome';
import type { PickerItem } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';
import { useStepFocus } from '../booking/booking-views';
import { StepsBar } from '../steps-bar';

/**
 * Presentational views of the diagnostic intake (FIX-HO-004). They hold no state and call nothing;
 * the glue passes values and handlers. Every question, prompt and outcome sentence is the server's
 * (`GetIntakeQuestions`); the words here are labels of controls. A text that is
 * not final yet says so itself (OD-W2-03, OD-W2-04, OD-W2-07); nothing is added beside it.
 */

export function StartView({
  items,
  selected,
  onSelect,
  onStart,
  busy,
}: {
  readonly items: readonly PickerItem[];
  readonly selected: string;
  readonly onSelect: (propertyId: string) => void;
  readonly onStart: () => void;
  readonly busy: boolean;
}) {
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        onStart();
      }}
    >
      <h1>Start a diagnosis</h1>
      <p className="lead">Choose the home this is about. You will answer a few questions next.</p>
      <fieldset className="pick">
        <legend>Your homes</legend>
        {items.map((item) => (
          <p key={item.propertyId}>
            <label>
              <input
                type="radio"
                name="property"
                value={item.propertyId}
                checked={item.propertyId === selected}
                onChange={() => {
                  onSelect(item.propertyId);
                }}
              />{' '}
              <span className="pick-text">{item.address}</span>
            </label>
          </p>
        ))}
      </fieldset>
      <button type="submit" disabled={busy || selected === ''}>
        {busy ? 'Starting' : 'Start'}
      </button>
    </form>
  );
}

function QuestionField({
  question,
  value,
  error,
  onChange,
}: {
  readonly question: Question;
  readonly value: string;
  readonly error: boolean;
  readonly onChange: (value: string) => void;
}) {
  const id = `q-${question.question_key}`;
  const errorId = `${id}-error`;
  const described = error ? errorId : undefined;
  const requiredNote = question.required ? ' (required)' : ' (optional)';
  return (
    <div className="field">
      {question.answer_type === 'yes_no' ? (
        <fieldset
          className="yes-no"
          aria-describedby={described}
          aria-invalid={error ? true : undefined}
        >
          <legend>
            {question.prompt}
            {requiredNote}
          </legend>
          {(['yes', 'no'] as const).map((choice) => (
            <label key={choice}>
              <input
                type="radio"
                name={id}
                value={choice}
                checked={value === choice}
                onChange={() => {
                  onChange(choice);
                }}
              />{' '}
              {choice === 'yes' ? 'Yes' : 'No'}{' '}
            </label>
          ))}
        </fieldset>
      ) : (
        <>
          <label htmlFor={id}>
            {question.prompt}
            {requiredNote}
          </label>
          <textarea
            id={id}
            name={id}
            rows={3}
            value={value}
            aria-describedby={described}
            aria-invalid={error ? true : undefined}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          />
        </>
      )}
      {error ? (
        <p id={errorId} role="alert" data-testid="field-error" className="field-error">
          {isStatement(question) && value === 'no'
            ? 'Please read this again. You can go on when you answer Yes.'
            : 'This question needs an answer.'}
        </p>
      ) : null}
    </div>
  );
}

export function QuestionsView({
  heading,
  step,
  steps,
  questions,
  values,
  missing,
  onChange,
  onSave,
  busy,
  actionLabel,
  onBack,
  focusOnMount = false,
}: {
  readonly heading: string;
  readonly step: number;
  readonly steps: number;
  readonly questions: readonly Question[];
  readonly values: Values;
  readonly missing: readonly string[];
  readonly onChange: (key: string, value: string) => void;
  readonly onSave: () => void;
  readonly busy: boolean;
  readonly actionLabel: string;
  readonly onBack?: (() => void) | undefined;
  /** True when the person came here from another step of this page, whose button is gone. */
  readonly focusOnMount?: boolean;
}) {
  // the next step takes the place of the pressed button: its heading has the focus and is in view
  const title = useStepFocus(String(step), focusOnMount);
  return (
    <form
      className="card form-page"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
      noValidate
    >
      <StepsBar now={step} of={steps} />
      <h1 ref={title} tabIndex={-1}>
        {heading}
      </h1>
      <p className="lead">
        Step {step} of {steps}. Your answers are saved when you continue. Text you have not saved is
        lost if you reload this page.
      </p>
      {questions.map((question) => (
        <QuestionField
          key={question.question_key}
          question={question}
          value={values[question.question_key] ?? ''}
          error={missing.includes(question.question_key)}
          onChange={(value) => {
            onChange(question.question_key, value);
          }}
        />
      ))}
      <div className="actions">
        <button type="submit" disabled={busy}>
          {busy ? 'Saving' : actionLabel}
        </button>
        {onBack === undefined ? null : (
          <button type="button" className="secondary" onClick={onBack} disabled={busy}>
            Back to the previous step
          </button>
        )}
      </div>
    </form>
  );
}

/** The field of a question that was not answered: its text box, or the chosen or first answer. */
export function focusQuestion(key: string | undefined): void {
  if (key === undefined) return;
  const fields = [...document.getElementsByName(`q-${key}`)];
  const chosen = fields.find((field) => field instanceof HTMLInputElement && field.checked);
  (chosen ?? fields[0])?.focus();
}

/**
 * The result of the server's safety check, as the server stated it; the client adds no verdict
 * (AC-04). A stop shows the server's sentence only (no raw outcome code in view; it stays in
 * `data-outcome` for tests). An outcome that is not a stop offers the way on to capture and a way
 * back to the answers.
 */
export function OutcomeScreen({
  view,
  captureHref,
  onEdit,
  focusOnMount = false,
}: {
  readonly view: OutcomeView;
  readonly captureHref?: string | undefined;
  readonly onEdit?: () => void;
  /** True when it answers what the person just sent from this page, whose button is gone. */
  readonly focusOnMount?: boolean;
}) {
  const title = useStepFocus('outcome', focusOnMount);
  if (view.kind === 'neutral') {
    return (
      <section className="card narrow" data-testid="outcome-neutral" role="status">
        <span className="icon-chip" data-icon="help" aria-hidden="true" />
        <h1 ref={title} tabIndex={-1}>
          We could not show a result
        </h1>
        <p>This step could not be completed on this page. Please contact support.</p>
        <p>
          <Link href={ROUTES.support}>Contact support</Link>
        </p>
      </section>
    );
  }
  const stop = view.kind === 'stop';
  return (
    <section
      className={stop ? 'card narrow stop' : 'card narrow'}
      data-testid={`outcome-${view.kind}`}
      data-outcome={view.outcome}
      role={stop ? 'alert' : 'status'}
    >
      {/* never a shield or a tick: a case that is held or goes on is not said to be safe */}
      <span className="icon-chip" data-icon={stop ? 'alert' : 'message'} aria-hidden="true" />
      <h1 ref={title} tabIndex={-1}>
        Please read this
      </h1>
      <p className="words" data-testid="outcome-notice">
        {view.notice}
      </p>
      {!stop && captureHref !== undefined ? (
        <p>
          {/* a plain link on purpose: the camera is allowed by the response headers of the loaded
              document, so the way into the capture page is a hard navigation (FIX-HO-005 N-1) */}
          <a href={captureHref} className="button">
            Continue to add photos or video
          </a>
        </p>
      ) : null}
      {!stop && onEdit !== undefined ? (
        <p>
          <button type="button" className="secondary" onClick={onEdit}>
            Change my answers
          </button>
        </p>
      ) : null}
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

export function SentView({ statusLabel }: { readonly statusLabel: string }) {
  return (
    <section className="card narrow" data-testid="case-sent" role="status">
      <span className="icon-chip" data-icon="file" aria-hidden="true" />
      <h1>Your answers can no longer be changed here</h1>
      <p>
        Status:{' '}
        <span className="chip" data-testid="case-status">
          {statusLabel}
        </span>
      </p>
      <p>
        <Link href={ROUTES.services}>See your open services</Link>
      </p>
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

export type { IntakeQuestionSetResponse };

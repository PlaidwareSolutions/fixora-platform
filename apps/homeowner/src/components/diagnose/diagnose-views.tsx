import type { IntakeQuestionSetResponse } from '@fixora/api-client';
import Link from 'next/link';

import type { Question, Values } from '../../lib/diagnose/answers';
import type { OutcomeView } from '../../lib/diagnose/outcome';
import type { PickerItem } from '../../lib/property-dashboard/views';
import { ROUTES } from '../../lib/routes';

/**
 * Presentational views of the diagnostic intake (FIX-HO-004). They hold no state and call nothing;
 * the glue passes values and handlers. Every question, prompt and outcome sentence is the server's
 * (`GetIntakeQuestions`); the words here are labels of controls. A set the server marks
 * `NOT_FOR_RELEASE` carries a visible marker (OD-W2-03, OD-W2-04, OD-W2-07).
 */

export function PlaceholderMarker({ status }: { readonly status: string }) {
  if (status !== 'NOT_FOR_RELEASE') return null;
  return (
    <p data-testid="not-for-release" className="state" role="note">
      The questions and sentences on this page are placeholders and are not for release. The real
      content is decided by Fixora and its counsel.
    </p>
  );
}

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
      onSubmit={(event) => {
        event.preventDefault();
        onStart();
      }}
    >
      <h1>Start a diagnosis</h1>
      <p>Choose the home this is about. You will answer a few questions next.</p>
      <fieldset>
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
              {item.address} ({item.status})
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
        <fieldset aria-describedby={described} aria-invalid={error ? true : undefined}>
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
        <p id={errorId} role="alert" data-testid="field-error">
          This question needs an answer.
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
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
      noValidate
    >
      <h1>{heading}</h1>
      <p>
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
      <button type="submit" disabled={busy}>
        {busy ? 'Saving' : actionLabel}
      </button>
      {onBack === undefined ? null : (
        <button type="button" onClick={onBack} disabled={busy}>
          Back to the previous step
        </button>
      )}
    </form>
  );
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
}: {
  readonly view: OutcomeView;
  readonly captureHref?: string | undefined;
  readonly onEdit?: () => void;
}) {
  if (view.kind === 'neutral') {
    return (
      <section data-testid="outcome-neutral" role="status">
        <h1>We could not show a result</h1>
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
      data-testid={`outcome-${view.kind}`}
      data-outcome={view.outcome}
      role={stop ? 'alert' : 'status'}
    >
      <h1>Safety check result</h1>
      {stop ? null : (
        <p>
          Outcome from the server: <code data-testid="outcome-code">{view.outcome}</code>
        </p>
      )}
      <p data-testid="outcome-notice">{view.notice}</p>
      {!stop && captureHref !== undefined ? (
        <p>
          <Link href={captureHref}>Continue to add photos or video</Link>
        </p>
      ) : null}
      {!stop && onEdit !== undefined ? (
        <p>
          <button type="button" onClick={onEdit}>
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
    <section data-testid="case-sent" role="status">
      <h1>This case is not open for answers</h1>
      <p>
        Status: <span data-testid="case-status">{statusLabel}</span>
      </p>
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

/** FIX-HO-005 builds the capture step; this page only says so (D5). */
export function CapturePlaceholder() {
  return (
    <section data-testid="capture-placeholder">
      <h1>Add photos or video</h1>
      <p>This step is not built yet. Nothing can be added here today.</p>
      <p>
        <Link href={ROUTES.home}>Back to home</Link>
      </p>
    </section>
  );
}

export type { IntakeQuestionSetResponse };

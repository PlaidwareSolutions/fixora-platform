'use client';

import type { Draft } from '../../lib/onboarding-property/rebase';

const list = (names: readonly string[]): string =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

/**
 * Said above the button when what this form shows was changed meanwhile. The words name nobody: it
 * can be the person's own earlier save, from another tab or one whose answer was lost.
 */
export function ChangedMeanwhile<K extends string>({
  draft,
  labels,
}: {
  readonly draft: Draft<K>;
  readonly labels: Readonly<Record<K, string>>;
}) {
  const { clashes, moved } = draft;
  if (clashes.length === 0 && moved.length === 0) return null;
  return (
    <div role="alert" className="notice" data-testid="changed-meanwhile">
      <p>This home was changed in the meantime. Nothing was saved over that change.</p>
      {moved.length === 0 ? null : (
        <p>The form now shows the saved value for: {list(moved.map((key) => labels[key]))}.</p>
      )}
      {clashes.length === 0 ? null : (
        <p>
          Changed here and meanwhile: {list(clashes.map((key) => labels[key]))}. Choose which one to
          keep, then save.
        </p>
      )}
    </div>
  );
}

/** Beside a field both changed: the value saved meanwhile, and the choice. */
export function ClashChoice({
  id,
  inputId,
  label,
  saved,
  onAnswer,
}: {
  readonly id: string;
  readonly inputId: string;
  readonly label: string;
  readonly saved: string;
  readonly onAnswer: (keep: 'typed' | 'saved') => void;
}) {
  // the buttons go away with the answer: the focus goes to the field they were about
  const answer = (keep: 'typed' | 'saved') => (): void => {
    onAnswer(keep);
    document.getElementById(inputId)?.focus();
  };
  return (
    <span className="clash" role="group" aria-label={`Two values for ${label}`} data-testid={id}>
      <span id={id}>{saved === '' ? 'Emptied meanwhile.' : `Saved meanwhile: ${saved}`}</span>
      <button type="button" className="secondary" aria-describedby={id} onClick={answer('saved')}>
        Use the saved one
      </button>
      <button type="button" className="secondary" aria-describedby={id} onClick={answer('typed')}>
        Keep mine
      </button>
    </span>
  );
}

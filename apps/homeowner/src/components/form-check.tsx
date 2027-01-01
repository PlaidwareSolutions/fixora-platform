'use client';

import { type SyntheticEvent, useState } from 'react';

/**
 * FIX-HO-020 (A7, A8; plan G-HO-020-5): the account forms say themselves what is missing. The browser's
 * own bubble disappears after a moment and no field names it, so the form is `noValidate` and each field
 * that cannot be sent gets a message that stays, belongs to the field and is announced. The fields keep
 * `required`, so a screen reader still says so before anything is pressed. Only what the browser already
 * refused is refused here: an empty field, or an address that is not one. No password rule.
 */
export interface FieldWords {
  readonly missing: string;
  /** For `type="email"`: something was entered that cannot be an address. */
  readonly mismatch?: string;
}

export const EMAIL_WORDS: FieldWords = {
  missing: 'Enter your email address.',
  mismatch: 'Enter a full email address, for example name@example.com.',
};
export const CODE_WORDS: FieldWords = { missing: 'Enter the code from the email.' };
export const PASSWORD_WORDS: FieldWords = { missing: 'Enter a password.' };

export function problemOf(
  validity: Pick<ValidityState, 'valueMissing' | 'typeMismatch'>,
  words: FieldWords,
): string | undefined {
  if (validity.valueMissing) return words.missing;
  if (validity.typeMismatch) return words.mismatch ?? words.missing;
  return undefined;
}

export type FieldProblems = Readonly<Record<string, string>>;

export const problemId = (id: string): string => `${id}-problem`;

/** `aria-invalid` and `aria-describedby` of a field: its own problem, and anything else that describes it. */
export function problemProps(problems: FieldProblems, id: string, also?: string) {
  const own = problems[id] === undefined ? undefined : problemId(id);
  const ids = [own, also].filter((value) => value !== undefined).join(' ');
  return {
    ...(own === undefined ? {} : { 'aria-invalid': true }),
    ...(ids === '' ? {} : { 'aria-describedby': ids }),
  } as const;
}

export function FieldProblem({
  id,
  problems,
}: {
  readonly id: string;
  readonly problems: FieldProblems;
}) {
  const text = problems[id];
  if (text === undefined) return null;
  return (
    <p id={problemId(id)} role="alert" className="field-error" data-testid="field-error">
      {text}
    </p>
  );
}

/** The problems of one form's fields, by field id; `words` names every field the form requires. */
export function useFormCheck(words: Readonly<Record<string, FieldWords>>) {
  const [problems, setProblems] = useState<FieldProblems>({});
  /** True when the form can be sent; otherwise the first field with a problem has the focus. */
  const check = (form: HTMLFormElement): boolean => {
    const found: Record<string, string> = {};
    let first: HTMLInputElement | undefined;
    for (const field of form.elements) {
      if (!(field instanceof HTMLInputElement)) continue;
      const own = words[field.id];
      const problem = own === undefined ? undefined : problemOf(field.validity, own);
      if (problem === undefined) continue;
      found[field.id] = problem;
      first ??= field;
    }
    setProblems(found);
    first?.focus();
    return first === undefined;
  };
  /** The message of a field goes as soon as the person changes that field. */
  const onChange = (event: SyntheticEvent<HTMLFormElement>) => {
    const changed = event.target;
    if (!(changed instanceof HTMLInputElement) || problems[changed.id] === undefined) return;
    setProblems(Object.fromEntries(Object.entries(problems).filter(([id]) => id !== changed.id)));
  };
  return {
    problems,
    check,
    clear: () => {
      setProblems({});
    },
    form: { noValidate: true, onChange } as const,
  };
}

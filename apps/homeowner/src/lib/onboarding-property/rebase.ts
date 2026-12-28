'use client';

import { useState } from 'react';

type Fields<K extends string> = Readonly<Record<K, string>>;
type Same<K extends string> = (a: string, b: string, key: K) => boolean;

/**
 * What a person types over a saved record that someone else can change meanwhile. `base` is the
 * record the form was last compared with, so a newer one shows which fields the other person changed
 * and which this one did. Nothing the other person saved is sent back to its old value unseen.
 */
export interface Draft<K extends string> {
  readonly version: number;
  readonly base: Fields<K>;
  readonly typed: Fields<K>;
  /** Fields both changed: the typed value stays in the form until the person chooses. */
  readonly clashes: readonly K[];
  /** Fields only the other person changed: the form now holds the saved value. */
  readonly moved: readonly K[];
}

export const startDraft = <K extends string>(version: number, saved: Fields<K>): Draft<K> => ({
  version,
  base: saved,
  typed: saved,
  clashes: [],
  moved: [],
});

/** The draft over a newer record. The record it already knows, or an older one, changes nothing. */
export function rebase<K extends string>(
  draft: Draft<K>,
  version: number,
  saved: Fields<K>,
  same: Same<K>,
): Draft<K> {
  if (version <= draft.version) return draft;
  const typed: Record<K, string> = { ...draft.typed };
  const clashes: K[] = [];
  const moved: K[] = [];
  for (const key of Object.keys(saved) as K[]) {
    const waiting = draft.clashes.includes(key);
    if (same(typed[key], draft.base[key], key) && !waiting) {
      // nobody typed here: always the saved value; one moved by the read before this is still said
      typed[key] = saved[key];
      if (!same(saved[key], draft.base[key], key) || draft.moved.includes(key)) moved.push(key);
    } else if (same(saved[key], typed[key], key)) {
      continue; // both came to the same value: nothing to choose
    } else if (same(saved[key], draft.base[key], key)) {
      if (waiting) clashes.push(key);
    } else clashes.push(key);
  }
  return { version, base: saved, typed, clashes, moved };
}

export const typeInto = <K extends string>(draft: Draft<K>, key: K, value: string): Draft<K> => ({
  ...draft,
  typed: { ...draft.typed, [key]: value },
});

/** The person's answer to one clash: the value typed here, or the one saved meanwhile. */
export const answerClash = <K extends string>(
  draft: Draft<K>,
  key: K,
  keep: 'typed' | 'saved',
): Draft<K> => ({
  ...draft,
  typed: keep === 'saved' ? { ...draft.typed, [key]: draft.base[key] } : draft.typed,
  clashes: draft.clashes.filter((other) => other !== key),
});

/** One field of this form was saved, and the record is now at `version`. */
export const savedField = <K extends string>(
  draft: Draft<K>,
  key: K,
  value: string,
  version: number,
): Draft<K> => ({
  ...draft,
  version: Math.max(version, draft.version),
  base: { ...draft.base, [key]: value },
});

/** The draft of a mounted form, moved to every newer record the page reads. */
export function useDraft<K extends string>(version: number, saved: Fields<K>, same: Same<K>) {
  const [stored, setDraft] = useState(() => startDraft(version, saved));
  const draft = rebase(stored, version, saved, same);
  if (draft !== stored) setDraft(draft);
  return [draft, setDraft] as const;
}

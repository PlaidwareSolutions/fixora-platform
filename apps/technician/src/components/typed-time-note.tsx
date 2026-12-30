import { instantOfLocal, localTimeProblem, twiceText } from '@fixora/shared-types';

import { whenHere } from '../lib/time';

function noteText(text: string, iso: string | undefined): string {
  if (iso === undefined) return localTimeProblem(text, '');
  const twice = twiceText(text);
  if (twice === undefined) return '';
  // a window Fixora already holds may be the second of the two
  return Date.parse(iso) <= Date.parse(instantOfLocal(text) ?? '')
    ? twice
    : `This time comes twice, because the clocks go back. This is ${whenHere(iso)}.`;
}

/**
 * Below a typed time, only while the clocks change: the time does not exist, or it comes twice, and then
 * which of the two it is. `iso` is the instant that would be sent. The field names `id` as its
 * description, so the element is always there.
 */
export function TypedTimeNote({
  id,
  text,
  iso,
}: {
  readonly id: string;
  readonly text: string;
  readonly iso: string | undefined;
}) {
  const note = noteText(text, iso);
  return (
    <p className="notice" id={id} hidden={note === ''}>
      {note}
    </p>
  );
}

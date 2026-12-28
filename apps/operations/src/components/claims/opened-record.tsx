import Link from 'next/link';

import type { Opened } from '../../lib/claims/claim-api';
import { shortRef } from '../review/labels';

/** A record the open form answered with, as the form keeps it: nothing of the record but its state. */
export interface OpenedNow {
  readonly id: string;
  /** Its state in plain words when an earlier try had opened it; `undefined` when it is new. */
  readonly earlier?: { readonly state: string | undefined; readonly ended: boolean };
}

export function openedNow<T extends { readonly status: string }>(
  id: string,
  opened: Opened<T>,
  labels: Readonly<Record<T['status'], string>>,
  ended: readonly T['status'][],
): OpenedNow {
  const { now } = opened;
  if (now === 'new') return { id };
  if (now === 'unread') return { id, earlier: { state: undefined, ended: false } };
  const status = now as T['status'];
  return { id, earlier: { state: labels[status], ended: ended.includes(status) } };
}

/**
 * The way on to a record just opened. When the answer was a replay (an earlier try had opened it) it
 * says so with the state read now, never that a new one is open.
 */
export function OpenedRecord({
  noun,
  path,
  opened,
}: {
  readonly noun: 'claim' | 'complaint';
  readonly path: string;
  readonly opened: OpenedNow;
}) {
  const { id, earlier } = opened;
  return (
    <p className="way-on" data-testid={`opened-${noun}`} role={earlier && 'status'}>
      {earlier === undefined ? null : (
        <>
          No new {noun} was opened: this request had already opened one.{' '}
          {earlier.state === undefined
            ? 'Its state could not be read, so check it before you go on. '
            : `It is read as: ${earlier.state}. `}
          {earlier.ended
            ? 'What you typed is kept, so you can confirm again to open a new one. '
            : ''}
        </>
      )}
      <Link href={`${path}/${encodeURIComponent(id)}`}>
        Open the {earlier === undefined ? 'new ' : ''}
        {noun} {shortRef(id)}
      </Link>
    </p>
  );
}

'use client';

import { type ScreenReads, useReadSince, withReadAgain } from '@fixora/staff-shell';

import { type CaseRefusal, caseCopy } from '../../lib/cases/refusals';
import { useReads, useShell } from '../../lib/shell-context';

/** The correlation id the person can quote; a refusal that never reached the server has none. */
export function SupportReference({ reference }: { readonly reference: string }) {
  if (reference === '') return null;
  return (
    <>
      Support reference: <code data-testid="support-reference">{reference}</code>
    </>
  );
}

/** One refusal of the server, in the screen's own words and with the support reference (D-5). */
export function CaseNotice({
  refusal,
  withAction = true,
  reads,
}: {
  readonly refusal: CaseRefusal;
  /** False: the notice offers no control (the timeline, FIX-OPSW-004 D-4; review L-6). */
  readonly withAction?: boolean;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = caseCopy(refusal.id);
  const { retryAccess } = useShell();
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(copy.body, read)}</p>
      {withAction && refusal.effect === 'second_factor' && retryAccess !== undefined ? (
        <button type="button" onClick={retryAccess}>
          Enter the code
        </button>
      ) : null}
      {refusal.reference === '' ? null : (
        <p>
          <SupportReference reference={refusal.reference} />
        </p>
      )}
    </section>
  );
}

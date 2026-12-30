'use client';

import {
  type ScreenReads,
  personInField,
  useReadSince,
  withEarlier,
  withReadAgain,
} from '@fixora/staff-shell';
import { useEffect, useRef } from 'react';

import { type DispatchRefusal, dispatchCopy } from '../../lib/dispatch/refusals';
import { useReads } from '../../lib/shell-context';
import { takeFocus } from '../../lib/use-confirm-focus';
import { notNowReason } from './labels';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-006 D-7). */
export function DispatchNotice({
  refusal,
  reads,
}: {
  readonly refusal: DispatchRefusal;
  /** The reads this notice speaks of, where they are not the ones of the screen around it. */
  readonly reads?: ScreenReads | 'unsaid';
}) {
  const read = useReadSince(refusal, useReads(reads));
  const copy = dispatchCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{withReadAgain(withEarlier(copy.body, refusal.earlierUnknown), read)}</p>
      {refusal.reasonCodes === undefined ? null : (
        <ul aria-label="Reasons Fixora named" data-testid="refusal-reasons">
          {refusal.reasonCodes.map((code) => (
            <li key={code}>{notNowReason(code)}</li>
          ))}
        </ul>
      )}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
          {refusal.reasonCodes === undefined ? null : (
            <>
              {' '}
              (<code>{refusal.reasonCodes.join(', ')}</code>)
            </>
          )}
        </p>
      )}
    </section>
  );
}

/** Where a refusal belongs: the action, by its panel's id, or the technician list. */
export const TECHNICIAN_LIST = 'technicians';

/** The server's last refusal and the button it answers; without one it is about the whole page. */
export interface DispatchAnswer {
  readonly refusal: DispatchRefusal;
  readonly from?: string | undefined;
}

/**
 * The refusal of a command, brought into view where it stands: the page can be many screens long.
 * With `focus` it also takes the focus when nothing has it, for a button that no panel gives it back to.
 */
export function AnswerNotice({
  refusal,
  focus = false,
}: {
  readonly refusal: DispatchRefusal;
  readonly focus?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) takeFocus(box.current);
    // a person who is in a field by now is not moved
    if (!personInField()) box.current?.scrollIntoView({ block: 'nearest' });
  }, [refusal, focus]);
  return (
    <div ref={box} className="answer" {...(focus ? { tabIndex: -1 } : {})}>
      <DispatchNotice refusal={refusal} />
    </div>
  );
}

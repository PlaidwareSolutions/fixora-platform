'use client';

import { type QueueRefusal, queueCopy } from '../../lib/queues/refusals';
import { useShell } from '../../lib/shell-context';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-002 D-5). */
export function QueueNotice({ refusal }: { readonly refusal: QueueRefusal }) {
  const copy = queueCopy(refusal.id);
  const { retryAccess } = useShell();
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{copy.body}</p>
      {refusal.effect === 'second_factor' && retryAccess !== undefined ? (
        <button type="button" onClick={retryAccess}>
          Enter the code
        </button>
      ) : null}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}

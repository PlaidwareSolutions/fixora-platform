import { REFUSAL_COPY, type Refusal } from '../../lib/review/refusals';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-005 D13). */
export function ReviewNotice({ refusal }: { readonly refusal: Refusal }) {
  const copy = REFUSAL_COPY[refusal.id];
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{copy.body}</p>
      <p>
        Support reference: <code data-testid="support-reference">{refusal.reference}</code>
      </p>
    </section>
  );
}

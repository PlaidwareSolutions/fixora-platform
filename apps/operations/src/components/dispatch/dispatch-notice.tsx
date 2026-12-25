import { type DispatchRefusal, dispatchCopy } from '../../lib/dispatch/refusals';

/** One refusal of the server, in its own words and with the support reference (FIX-OPSW-006 D-7). */
export function DispatchNotice({ refusal }: { readonly refusal: DispatchRefusal }) {
  const copy = dispatchCopy(refusal.id);
  return (
    <section className="notice-box" role="alert" data-refusal={refusal.id}>
      <p className="notice-title">{copy.title}</p>
      <p>{copy.body}</p>
      {refusal.reasonCodes === undefined ? null : (
        <ul aria-label="Reasons the server named" data-testid="refusal-reasons">
          {refusal.reasonCodes.map((code) => (
            <li key={code}>
              <code>{code}</code>
            </li>
          ))}
        </ul>
      )}
      {refusal.reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{refusal.reference}</code>
        </p>
      )}
    </section>
  );
}

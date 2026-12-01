import type { RefusalCopy } from '../../lib/commands/refusals';

/** One refusal of the server, in plain words with the support reference (FIX-MGMT-002 D-6). */
export function RefusalNotice({
  id,
  copy,
  reference,
}: {
  readonly id: string;
  readonly copy: RefusalCopy;
  readonly reference: string;
}) {
  return (
    <section className="notice-box" role="alert" data-refusal={id}>
      <h2>{copy.title}</h2>
      <p>{copy.body}</p>
      {reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{reference}</code>
        </p>
      )}
    </section>
  );
}

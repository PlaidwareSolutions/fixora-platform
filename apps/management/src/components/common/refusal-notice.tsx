import { type RefusalCopy, readRefusalCopy } from '../../lib/commands/refusals';

/** One refusal of the server, in plain words with the support reference (FIX-MGMT-002 D-6). */
export function RefusalNotice({
  id,
  copy,
  reference,
  sent = false,
}: {
  readonly id: string;
  readonly copy: RefusalCopy;
  readonly reference: string;
  /** It answers a command, so whether that was carried out can be open. */
  readonly sent?: boolean;
}) {
  const said = sent ? copy : readRefusalCopy(id, copy);
  return (
    <section className="notice-box" role="alert" data-refusal={id}>
      <h2>{said.title}</h2>
      <p>{said.body}</p>
      {reference === '' ? null : (
        <p>
          Support reference: <code data-testid="support-reference">{reference}</code>
        </p>
      )}
    </section>
  );
}

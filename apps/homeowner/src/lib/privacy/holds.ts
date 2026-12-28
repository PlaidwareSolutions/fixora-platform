/**
 * Whether the server's state, read after a press of the privacy page, is what the person asked for.
 * A "done" notice is shown only when it is (`press.ts`, `confirmPress`).
 */
interface Consents {
  readonly consents: readonly { readonly consent_type: string; readonly status: string }[];
}
interface Deletion {
  readonly request: { readonly state: string } | null;
}
interface DataExport {
  readonly request: { readonly export_id: string; readonly state: string } | null;
}

export const consentIs =
  (type: string, status: 'GRANTED' | 'WITHDRAWN') =>
  (read: Consents): boolean =>
    read.consents.some((row) => row.consent_type === type && row.status === status);

/** A request is open: recorded, or already due. */
export const deletionAsked = ({ request }: Deletion): boolean =>
  request?.state === 'REQUESTED' || request?.state === 'DUE';

export const deletionCancelled = ({ request }: Deletion): boolean => request?.state === 'CANCELLED';

/**
 * The copy the answer names, or, without an answer, one that is being prepared or that became ready
 * since `before`: an old copy proves nothing.
 */
export const exportAsked =
  (before: string | undefined, answered?: string) =>
  ({ request }: DataExport): boolean => {
    if (request === null) return false;
    const open = request.state === 'REQUESTED' || request.state === 'PREPARING';
    if (answered !== undefined)
      return request.export_id === answered && (open || request.state === 'READY');
    return open || (request.state === 'READY' && request.export_id !== before);
  };

export const accountClosed = (read: { readonly account_status?: string | undefined }): boolean =>
  read.account_status === 'CLOSED';

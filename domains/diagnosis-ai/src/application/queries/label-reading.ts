import {
  type LabelProposal,
  judgeReading,
  labelPhotoType,
} from '../../domain/value-objects/label-read.js';
import type { LabelAccessPort, LabelReaderPort, LabelSubject } from '../ports/label-reader.js';

/**
 * `ExtractEquipmentIdentity` (FIX-DIAG-013): read make, model and serial number from one photo and
 * answer a proposal. It writes nothing: it is given no transaction, repository, store or event sink,
 * so no home fact, part, diagnosis record or photo can remain after it, whatever the answer.
 *
 * Not reachable from any route yet and composed nowhere: with no reader it answers `NOT_AVAILABLE`.
 */
export interface LabelReadingDependencies {
  readonly access: LabelAccessPort;
  /** `undefined` where no provider is composed or no rollout is active: fails closed. */
  readonly reader: LabelReaderPort | undefined;
  readonly maxPhotoBytes: number;
  readonly timeoutMs: number;
}

export interface LabelReadingRequest {
  readonly subject: LabelSubject;
  readonly photo: Uint8Array;
}

export type LabelReadingAnswer =
  | { readonly kind: 'READ'; readonly proposal: LabelProposal }
  | { readonly kind: 'COULD_NOT_READ' }
  /** Refused before any provider call. */
  | { readonly kind: 'NOT_ALLOWED' | 'CONSENT_REQUIRED' | 'CHECK_UNAVAILABLE' }
  | { readonly kind: 'NOT_AVAILABLE' }
  | { readonly kind: 'PHOTO_REFUSED'; readonly reason: 'EMPTY' | 'TOO_LARGE' | 'NOT_A_PHOTO' }
  /** The provider failed, timed out or answered something unusable; never an empty success. */
  | { readonly kind: 'FAILED'; readonly reason: 'TIMEOUT' | 'PROVIDER' | 'MALFORMED' };

export async function extractEquipmentIdentity(
  dependencies: LabelReadingDependencies,
  { subject, photo }: LabelReadingRequest,
): Promise<LabelReadingAnswer> {
  const { access, reader, maxPhotoBytes, timeoutMs } = dependencies;
  try {
    // the relation first: a stranger learns nothing about the consent. Only `true` passes.
    const related: unknown = await access.mayRead(subject);
    if (related !== true) return { kind: 'NOT_ALLOWED' };
    const consented: unknown = await access.hasConsent(subject);
    if (consented !== true) return { kind: 'CONSENT_REQUIRED' };
  } catch {
    return { kind: 'CHECK_UNAVAILABLE' };
  }
  if (reader === undefined) return { kind: 'NOT_AVAILABLE' };
  if (photo.byteLength === 0) return { kind: 'PHOTO_REFUSED', reason: 'EMPTY' };
  if (photo.byteLength > maxPhotoBytes) return { kind: 'PHOTO_REFUSED', reason: 'TOO_LARGE' };
  const type = labelPhotoType(photo);
  if (type === undefined) return { kind: 'PHOTO_REFUSED', reason: 'NOT_A_PHOTO' };

  // an adapter that ignores the signal still cannot hold the caller past the time limit
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<'TIMEOUT'>((done) => {
    timer = setTimeout(() => {
      controller.abort();
      done('TIMEOUT');
    }, timeoutMs);
  });
  const answered = (async () => reader.readLabel({ bytes: photo, type }, controller.signal))().then(
    (raw) => ({ raw }),
    () => 'PROVIDER' as const,
  );
  const outcome = await Promise.race([answered, timedOut]);
  clearTimeout(timer);
  if (controller.signal.aborted) return { kind: 'FAILED', reason: 'TIMEOUT' };
  if (typeof outcome === 'string') return { kind: 'FAILED', reason: outcome };
  const judged = judgeReading(outcome.raw);
  return judged.kind === 'MALFORMED' ? { kind: 'FAILED', reason: 'MALFORMED' } : judged;
}

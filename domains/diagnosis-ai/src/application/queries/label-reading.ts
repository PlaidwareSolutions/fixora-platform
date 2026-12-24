import { cleanLabelPhoto } from '../../domain/value-objects/label-photo.js';
import { type LabelProposal, judgeReading } from '../../domain/value-objects/label-read.js';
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
  /** Width times height, as the file declares it: a small file can declare a huge picture. */
  readonly maxPhotoPixels: number;
  /** For each check, and again for the provider call. */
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

const TIMED_OUT = Symbol('timed out');

/** The work's answer, or `TIMED_OUT`; work that ignores its limit still cannot hold the caller. */
async function within<T>(
  timeoutMs: number,
  work: () => Promise<T>,
  onTimeout?: () => void,
): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<typeof TIMED_OUT>((done) => {
    timer = setTimeout(() => {
      done(TIMED_OUT);
      onTimeout?.();
    }, timeoutMs);
  });
  try {
    return await Promise.race([(async () => work())(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

const isLimit = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

export async function extractEquipmentIdentity(
  dependencies: LabelReadingDependencies,
  { subject, photo }: LabelReadingRequest,
): Promise<LabelReadingAnswer> {
  const { access, reader, maxPhotoBytes, maxPhotoPixels, timeoutMs } = dependencies;
  // a missing limit compares false and would let any size through: a composition fault, refused
  if (![maxPhotoBytes, maxPhotoPixels, timeoutMs].every(isLimit)) {
    throw new RangeError('label reading needs its size, pixel and time limits, each above zero');
  }
  try {
    // the relation first: a stranger learns nothing about the consent. Only `true` passes.
    const related: unknown = await within(timeoutMs, () => access.mayRead(subject));
    if (related === TIMED_OUT) return { kind: 'CHECK_UNAVAILABLE' };
    if (related !== true) return { kind: 'NOT_ALLOWED' };
    const consented: unknown = await within(timeoutMs, () => access.hasConsent(subject));
    if (consented === TIMED_OUT) return { kind: 'CHECK_UNAVAILABLE' };
    if (consented !== true) return { kind: 'CONSENT_REQUIRED' };
  } catch {
    return { kind: 'CHECK_UNAVAILABLE' };
  }
  if (reader === undefined) return { kind: 'NOT_AVAILABLE' };
  if (photo.byteLength === 0) return { kind: 'PHOTO_REFUSED', reason: 'EMPTY' };
  if (photo.byteLength > maxPhotoBytes) return { kind: 'PHOTO_REFUSED', reason: 'TOO_LARGE' };
  // the phone's position and device are in the file, not in the picture: they go no further
  const cleaned = cleanLabelPhoto(photo);
  if (cleaned === undefined) return { kind: 'PHOTO_REFUSED', reason: 'NOT_A_PHOTO' };
  if (cleaned.width * cleaned.height > maxPhotoPixels) {
    return { kind: 'PHOTO_REFUSED', reason: 'TOO_LARGE' };
  }

  const controller = new AbortController();
  let raw: unknown;
  try {
    raw = await within(
      timeoutMs,
      () => reader.readLabel(cleaned, controller.signal),
      () => {
        controller.abort();
      },
    );
  } catch {
    return { kind: 'FAILED', reason: 'PROVIDER' };
  }
  if (raw === TIMED_OUT) return { kind: 'FAILED', reason: 'TIMEOUT' };
  const judged = judgeReading(raw);
  return judged.kind === 'MALFORMED' ? { kind: 'FAILED', reason: 'MALFORMED' } : judged;
}

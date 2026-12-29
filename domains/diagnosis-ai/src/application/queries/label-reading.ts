import { cleanLabelPhoto } from '../../domain/value-objects/label-photo.js';
import { type LabelProposal, judgeReading } from '../../domain/value-objects/label-read.js';
import type {
  LabelAccessPort,
  LabelCallAccount,
  LabelCallPermission,
  LabelReaderPort,
  LabelSubject,
} from '../ports/label-reader.js';

/**
 * `ExtractEquipmentIdentity` (FIX-DIAG-013): read make, model and serial number from one photo and
 * answer a proposal. It writes nothing: it is given no transaction, repository, store or event sink,
 * so no home fact, part, diagnosis record or photo can remain after it, whatever the answer. The
 * caller records that a read happened and what it cost (`read-equipment-label.ts`), never the photo or
 * a value.
 */
export interface LabelReading {
  readonly reader: LabelReaderPort;
  readonly maxPhotoBytes: number;
  /** Width times height, as the file declares it: a small file can declare a huge picture. */
  readonly maxPhotoPixels: number;
  /** The longer of width and height, declared the same way: a provider can refuse a long, thin picture. */
  readonly maxPhotoSidePixels: number;
  /** For the provider call. */
  readonly timeoutMs: number;
}

export interface LabelReadingDependencies {
  readonly access: LabelAccessPort;
  /** `undefined` where no provider is composed: fails closed. */
  readonly reading:
    | (LabelReading & {
        readonly account: LabelCallAccount;
        /** Counts this read for the person and the home; only `ALLOWED` lets it go on. */
        readonly takeOfDay: () => Promise<'ALLOWED' | 'LIMIT_PERSON' | 'LIMIT_HOME'>;
      })
    | undefined;
  /**
   * OD-W12-04 is with counsel: a technician's photo is read as synthetic test data only, and refused
   * otherwise.
   */
  readonly workOrderReads: 'REFUSED' | 'SYNTHETIC_ONLY';
  /** For each check. */
  readonly checkTimeoutMs: number;
}

export interface LabelReadingRequest {
  readonly subject: LabelSubject;
  readonly photo: Uint8Array;
  /** The caller's own deadline: once it has passed nothing is sent, and a call under way is aborted. */
  readonly signal?: AbortSignal;
  /** Called just before the photo goes to the reader; if it throws, nothing is sent. */
  readonly onReaderCall?: () => void;
}

/** Whose day is full: the person's, the home's, or the whole environment's. */
const LIMITS = Object.freeze(['LIMIT_PERSON', 'LIMIT_HOME', 'LIMIT_DAY'] as const);
type LabelLimit = (typeof LIMITS)[number];

/** Why a read is refused before the photo is sent. */
export type LabelRefusal =
  | 'NOT_ALLOWED'
  | 'PURPOSE_NOT_PERMITTED'
  | 'CONSENT_REQUIRED'
  | 'CHECK_UNAVAILABLE'
  | 'NOT_AVAILABLE'
  | LabelLimit;

export type LabelReadingAnswer =
  | { readonly kind: 'READ'; readonly proposal: LabelProposal }
  | { readonly kind: 'COULD_NOT_READ' }
  /** Refused before any provider call. */
  | { readonly kind: LabelRefusal }
  | { readonly kind: 'PHOTO_REFUSED'; readonly reason: 'EMPTY' | 'TOO_LARGE' | 'NOT_A_PHOTO' }
  /** The provider failed, timed out or answered something unusable; never an empty success. */
  | { readonly kind: 'FAILED'; readonly reason: 'TIMEOUT' | 'PROVIDER' | 'MALFORMED' };

const TIMED_OUT = Symbol('timed out');

/** The work's answer, or `TIMED_OUT`; work that ignores its limit still cannot hold the caller. */
async function within<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
  caller?: AbortSignal,
): Promise<T | typeof TIMED_OUT> {
  const controller = new AbortController();
  let stop = (): void => undefined;
  const limit = new Promise<typeof TIMED_OUT>((done) => {
    stop = () => {
      done(TIMED_OUT);
      controller.abort();
    };
  });
  const timer = setTimeout(stop, timeoutMs);
  caller?.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([(async () => work(controller.signal))(), limit]);
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', stop);
  }
}

const isLimit = (value: number | undefined): boolean =>
  value !== undefined && Number.isSafeInteger(value) && value > 0;

/**
 * Whether this read may happen at all, with nothing of the photo needed to say so: the API asks it
 * before it reads the request body, and `extractEquipmentIdentity` asks it again before the photo is
 * used, because an upload can outlast a withdrawn consent.
 */
export async function labelReadRefusal(
  { access, reading, workOrderReads, checkTimeoutMs }: LabelReadingDependencies,
  subject: LabelSubject,
): Promise<LabelRefusal | undefined> {
  const { maxPhotoBytes, maxPhotoPixels, maxPhotoSidePixels, timeoutMs } = reading ?? {};
  // a missing limit compares false and would let any size through: a composition fault, refused
  if (
    !isLimit(checkTimeoutMs) ||
    (reading !== undefined &&
      ![maxPhotoBytes, maxPhotoPixels, maxPhotoSidePixels, timeoutMs].every(isLimit))
  ) {
    throw new RangeError('label reading needs its size, pixel and time limits, each above zero');
  }
  try {
    // the relation first: a stranger learns nothing about the consent. Only `true` passes.
    const related: unknown = await within(checkTimeoutMs, () => access.mayRead(subject));
    if (related === TIMED_OUT) return 'CHECK_UNAVAILABLE';
    if (related !== true) return 'NOT_ALLOWED';
    if (subject.purpose !== 'HOMEOWNER_EQUIPMENT' && workOrderReads !== 'SYNTHETIC_ONLY') {
      return 'PURPOSE_NOT_PERMITTED';
    }
    const consented: unknown = await within(checkTimeoutMs, () => access.hasConsent(subject));
    if (consented === TIMED_OUT) return 'CHECK_UNAVAILABLE';
    if (consented !== true) return 'CONSENT_REQUIRED';
  } catch {
    return 'CHECK_UNAVAILABLE';
  }
  if (reading === undefined) return 'NOT_AVAILABLE';
  return mayCall(checkTimeoutMs, () => reading.account.available());
}

/** Only `ALLOWED` lets a read go on. An answer that cannot be had refuses, and an unknown word too. */
async function mayCall(
  checkTimeoutMs: number,
  ask: () => Promise<LabelCallPermission | LabelLimit>,
): Promise<LabelLimit | 'NOT_AVAILABLE' | 'CHECK_UNAVAILABLE' | undefined> {
  try {
    const answer = await within(checkTimeoutMs, ask);
    if (answer === TIMED_OUT) return 'CHECK_UNAVAILABLE';
    if (answer === 'ALLOWED') return undefined;
    return LIMITS.find((limit) => limit === answer) ?? 'NOT_AVAILABLE';
  } catch {
    return 'CHECK_UNAVAILABLE';
  }
}

export async function extractEquipmentIdentity(
  dependencies: LabelReadingDependencies,
  { subject, photo, signal, onReaderCall }: LabelReadingRequest,
): Promise<LabelReadingAnswer> {
  const refusal = await labelReadRefusal(dependencies, subject);
  if (refusal !== undefined) return { kind: refusal };
  const { reading } = dependencies;
  if (reading === undefined) return { kind: 'NOT_AVAILABLE' };
  const { reader, account, takeOfDay, maxPhotoBytes, maxPhotoPixels, maxPhotoSidePixels } = reading;
  const { timeoutMs } = reading;
  if (photo.byteLength === 0) return { kind: 'PHOTO_REFUSED', reason: 'EMPTY' };
  if (photo.byteLength > maxPhotoBytes) return { kind: 'PHOTO_REFUSED', reason: 'TOO_LARGE' };
  // the phone's position and device are in the file, not in the picture: they go no further
  const cleaned = cleanLabelPhoto(photo);
  if (cleaned === undefined) return { kind: 'PHOTO_REFUSED', reason: 'NOT_A_PHOTO' };
  const { width, height } = cleaned;
  if (width * height > maxPhotoPixels || Math.max(width, height) > maxPhotoSidePixels) {
    return { kind: 'PHOTO_REFUSED', reason: 'TOO_LARGE' };
  }
  // nobody is waiting any more: nothing is sent, so this is not a read
  const gone = (): boolean => signal?.aborted === true;
  if (gone()) return { kind: 'CHECK_UNAVAILABLE' };
  // recorded before it is sent; what stops between the two leaves a call counted that was not made
  const refused =
    (await mayCall(dependencies.checkTimeoutMs, takeOfDay)) ??
    (await mayCall(dependencies.checkTimeoutMs, () => account.begin()));
  if (refused !== undefined) return { kind: refused };
  if (gone()) return { kind: 'CHECK_UNAVAILABLE' };

  onReaderCall?.();
  let raw: unknown;
  try {
    raw = await within(
      timeoutMs,
      (limit) =>
        reader.readLabel(cleaned, limit, (usage) => {
          account.used(usage);
        }),
      signal,
    );
  } catch {
    return { kind: 'FAILED', reason: 'PROVIDER' };
  }
  if (raw === TIMED_OUT) return { kind: 'FAILED', reason: 'TIMEOUT' };
  const judged = judgeReading(raw);
  return judged.kind === 'MALFORMED' ? { kind: 'FAILED', reason: 'MALFORMED' } : judged;
}

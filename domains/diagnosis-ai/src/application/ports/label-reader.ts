import type { LabelPhoto } from '../../domain/value-objects/label-photo.js';

/**
 * The label reader port, `ExtractEquipmentIdentity` of the Day-4 target architecture section 18
 * (FIX-DIAG-013 D-1; ADR-0011 S2, S6). One still photo in, one raw answer out. The answer is
 * `unknown` on purpose: `judgeReading` judges it, so no adapter can vouch for its own output. An
 * adapter keeps no photo and logs no value. A rejection, or an abort, is a failed read.
 *
 * A `LabelPhoto` is only made by `cleanLabelPhoto`: the phone's metadata is already out of it.
 */
export interface LabelReaderPort {
  readLabel(photo: LabelPhoto, signal: AbortSignal): Promise<unknown>;
}

/**
 * What a label may be read for, a closed list (O-5): a homeowner's own equipment, on their property,
 * or a technician's work order. Each has its own relation and its own consent.
 */
export const LABEL_PURPOSES = Object.freeze([
  'HOMEOWNER_EQUIPMENT',
  'WORK_ORDER_EQUIPMENT',
] as const);
export type LabelPurpose = (typeof LABEL_PURPOSES)[number];

/**
 * May this person have a label read, for this subject? Both are asked at decision time and never
 * cached; a rejection means "unknown" and refuses. `mayRead` is the caller's relation to the home or
 * the work order; `hasConsent` is the consent the read needs (OD-W12-04: until counsel answers, the
 * homeowner's media capture consent, for a technician's photo too).
 */
export interface LabelSubject {
  readonly userId: string;
  readonly purpose: LabelPurpose;
  /** The property, or the work order, the purpose names. */
  readonly id: string;
}

export interface LabelAccessPort {
  mayRead(subject: LabelSubject): Promise<boolean>;
  hasConsent(subject: LabelSubject): Promise<boolean>;
}

/** The consumer's fake: answers what the test scripted and keeps no photo. */
export interface ScriptedLabelReader extends LabelReaderPort {
  readonly calls: number;
}

export function createScriptedLabelReader(
  answer: (photo: LabelPhoto, signal: AbortSignal) => unknown,
): ScriptedLabelReader {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async readLabel(photo, signal) {
      calls += 1;
      return Promise.resolve(answer(photo, signal));
    },
  };
}

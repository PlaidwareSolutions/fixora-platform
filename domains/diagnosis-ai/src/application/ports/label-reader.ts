import type { LabelPhoto } from '../../domain/value-objects/label-photo.js';

/**
 * The label reader port, `ExtractEquipmentIdentity` of the Day-4 target architecture section 18
 * (FIX-DIAG-013 D-1; ADR-0011 S2, S6). One still photo in, one raw answer out. The answer is
 * `unknown` on purpose: `judgeReading` judges it, so no adapter can vouch for its own output. An
 * adapter keeps no photo and logs no value. A rejection, or an abort, is a failed read. It sends the
 * photo once and never repeats a call. As soon as the provider says what the call cost, before the answer
 * is judged, it reports it with `used`; a call it never reports is counted at its ceiling.
 *
 * A `LabelPhoto` is only made by `cleanLabelPhoto`: the phone's metadata is already out of it.
 */
export interface LabelReaderPort {
  readLabel(
    photo: LabelPhoto,
    signal: AbortSignal,
    used: (usage: LabelCallUsage) => void,
  ): Promise<unknown>;
}

/** What the provider reported for one call, priced from the adapter's price list, rounded up. */
export interface LabelCallUsage {
  readonly inputUnits: number;
  readonly outputUnits: number;
  readonly costMicroUsd: number;
}

/** Whether a call may be made now. `LIMIT_DAY`: the environment has no read or no money left today. */
export type LabelCallPermission = 'ALLOWED' | 'NOT_AVAILABLE' | 'LIMIT_DAY';

/**
 * The money side of one read: whether a call may be made now, the record written before the photo is
 * sent, and what the call used. A rejection means "unknown" and refuses.
 */
export interface LabelCallAccount {
  /** The active rollout is what the reader runs as, and the day and the month have room for a call. */
  available(): Promise<LabelCallPermission>;
  /** Asks again and records the call, committed; only `ALLOWED` lets the photo be sent. */
  begin(): Promise<LabelCallPermission>;
  used(usage: LabelCallUsage): void;
}

/**
 * A person's and a home's reads of one day (D-42): `take` counts one read of each and says whose day is
 * full. Counted atomically by the composition; not the authority for money. A rejection refuses.
 */
export interface LabelDayAllowance {
  take(who: {
    readonly userId: string;
    readonly propertyId: string;
  }): Promise<'ALLOWED' | 'LIMIT_PERSON' | 'LIMIT_HOME'>;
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

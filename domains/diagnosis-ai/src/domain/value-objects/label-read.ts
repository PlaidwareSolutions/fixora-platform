/**
 * What a label reader may answer, and what Fixora makes of it (FIX-DIAG-013 D-2, D-3).
 *
 * A reading is a PROPOSAL: it is shown in a form and only the person who saves the form writes
 * anything. The reader's answer is untrusted input, because the text comes from a photo: it is
 * judged field by field and never followed. One field that breaks a rule fails the whole reading,
 * so a malformed answer is never shown as a partial or an empty success (Constitution section 11).
 */
export const LABEL_FIELDS = Object.freeze(['make', 'model', 'serialNumber'] as const);
export type LabelField = (typeof LABEL_FIELDS)[number];

/** `UNSURE` is shown as "check this"; no numeric threshold exists before the trial (OD-W12-10). */
export const LABEL_CONFIDENCES = Object.freeze(['CLEAR', 'UNSURE'] as const);
export type LabelConfidence = (typeof LABEL_CONFIDENCES)[number];

export interface LabelValue {
  readonly value: string;
  readonly confidence: LabelConfidence;
}

/** `null` is a field the label does not show or the reader could not read; never a guess. */
export type LabelProposal = Readonly<Record<LabelField, LabelValue | null>>;

export type JudgedReading =
  | { readonly kind: 'READ'; readonly proposal: LabelProposal }
  | { readonly kind: 'COULD_NOT_READ' }
  | { readonly kind: 'MALFORMED' };

/** The part contract's own limit (`manufacturer`, `model_number`, `serial_number`). */
export const MAX_LABEL_VALUE_LENGTH = 200;

/** Control, format (bidirectional, zero-width), invisible, private and unpaired characters; line breaks. */
const REFUSED_CHARACTERS =
  /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** A value with no letter or digit names nothing, and can look blank (U+2800). */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasExactly = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

function judgeField(raw: unknown): LabelValue | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw) || !hasExactly(raw, ['value', 'confidence'])) return undefined;
  const { value, confidence } = raw;
  if (typeof value !== 'string' || REFUSED_CHARACTERS.test(value)) return undefined;
  const trimmed = value.trim();
  if (!LETTER_OR_DIGIT.test(trimmed) || trimmed.length > MAX_LABEL_VALUE_LENGTH) return undefined;
  const known = LABEL_CONFIDENCES.find((each) => each === confidence);
  return known === undefined ? undefined : Object.freeze({ value: trimmed, confidence: known });
}

/** Judge a reader's raw answer. Never throws; the answer's content is in no message. */
export function judgeReading(raw: unknown): JudgedReading {
  try {
    return judge(raw);
  } catch {
    return { kind: 'MALFORMED' }; // an answer whose own accessor throws
  }
}

function judge(raw: unknown): JudgedReading {
  if (!isRecord(raw) || !hasExactly(raw, LABEL_FIELDS)) return { kind: 'MALFORMED' };
  const make = judgeField(raw.make);
  const model = judgeField(raw.model);
  const serialNumber = judgeField(raw.serialNumber);
  if (make === undefined || model === undefined || serialNumber === undefined) {
    return { kind: 'MALFORMED' };
  }
  if (make === null && model === null && serialNumber === null) return { kind: 'COULD_NOT_READ' };
  return { kind: 'READ', proposal: Object.freeze({ make, model, serialNumber }) };
}

export type LabelPhotoType = 'image/jpeg' | 'image/png';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The photo's type from its own first bytes; the type a client declares is never trusted. */
export function labelPhotoType(bytes: Uint8Array): LabelPhotoType | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return 'image/png';
  return undefined;
}

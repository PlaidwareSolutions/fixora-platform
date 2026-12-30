import { isRecord } from '@fixora/shared-types';

/**
 * The support contact (FIX-MGMT-008 Part 2): what the support pages show. The apps build a `tel:` and
 * a `mailto:` link from it, so a phone number and an address are accepted only in a form that holds
 * nothing else; the hours are the one free line, and never part of a link. The database repeats these
 * rules (`platform.business_setting_value_valid`), except the word an example's hours may hold.
 */
export interface SupportContact {
  /** `+1` and ten digits. */
  readonly phone: string;
  /** Lower case. */
  readonly email: string;
  readonly hours: string;
  /** True for an example: a number kept for fiction and an address no mail can reach. */
  readonly placeholder: boolean;
}

export const MAX_EMAIL_LENGTH = 254;
export const MAX_HOURS_LENGTH = 80;

const PHONE = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;
const EMAIL = /^[a-z0-9]+([._-][a-z0-9]+)*@([a-z0-9]+(-+[a-z0-9]+)*\.)+[a-z]{2,24}$/;
/** The mark of an example: in the hours of a real contact it would call that contact made up. */
const PLACEHOLDER_WORD = /placeholder/i;
const HOURS = /^[A-Za-z0-9][A-Za-z0-9 ,.:;&()-]{1,78}[A-Za-z0-9.)]$/;
/** 555-0100 to 555-0199, in any area code: kept for fiction. */
const RESERVED_PHONE = /^\+1[0-9]{3}55501[0-9]{2}$/;
/** The names of RFC 2606 and RFC 6761 that no mail can reach. */
const RESERVED_EMAIL = /(\.(example|test|invalid|localhost)|[@.]example\.(com|net|org))$/;

export type SupportContactReading =
  | { readonly ok: true; readonly value: SupportContact }
  | { readonly ok: false; readonly fields: readonly string[] };

/**
 * Reads a value strictly: every field, no other. An example must be one nobody can ring or write to,
 * and a value that is not marked as an example must not be one.
 */
export function readSupportContact(input: unknown): SupportContactReading {
  if (!isRecord(input)) return { ok: false, fields: ['value'] };
  const { phone, email, hours, placeholder, ...others } = input;
  const wrong = new Set<string>(Object.keys(others));
  if (typeof phone !== 'string' || !PHONE.test(phone)) wrong.add('phone');
  if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
    wrong.add('email');
  }
  if (typeof hours !== 'string' || !HOURS.test(hours)) wrong.add('hours');
  if (typeof placeholder !== 'boolean') wrong.add('placeholder');
  if (
    wrong.size === 0 &&
    typeof phone === 'string' &&
    typeof email === 'string' &&
    typeof hours === 'string' &&
    typeof placeholder === 'boolean'
  ) {
    if (RESERVED_PHONE.test(phone) !== placeholder) wrong.add('phone');
    if (RESERVED_EMAIL.test(email) !== placeholder) wrong.add('email');
    if (!placeholder && PLACEHOLDER_WORD.test(hours)) wrong.add('hours');
    const fields = [...wrong].sort();
    if (fields.length === 0) {
      return { ok: true, value: Object.freeze({ phone, email, hours, placeholder }) };
    }
  }
  return { ok: false, fields: [...wrong].sort() };
}

/** The four parts with their types, whatever they say. */
export function isSupportContactShape(value: unknown): value is SupportContact {
  return (
    isRecord(value) &&
    typeof value.phone === 'string' &&
    typeof value.email === 'string' &&
    typeof value.hours === 'string' &&
    typeof value.placeholder === 'boolean'
  );
}

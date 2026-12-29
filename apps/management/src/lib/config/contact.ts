import type { BusinessSettingChangeResponse, SupportContact } from '@fixora/api-client';

/**
 * What a person types for the support contact, and what is sent (FIX-MGMT-008 Part 2). The server
 * decides; the checks here say what is wrong before anything is sent, in the words of the field. Every
 * contact entered here is an example: the owners approved no real one (FD-15, OD-W11-09).
 */

export const PLACEHOLDER_MARK = '(Placeholder)';

export type Typed = { readonly value: string } | { readonly problem: string };

const EMAIL = /^[a-z0-9]+([._-][a-z0-9]+)*@([a-z0-9]+(-+[a-z0-9]+)*\.)+[a-z]{2,24}$/;
const EXAMPLE_EMAIL = /(\.(example|test|invalid|localhost)|[@.]example\.(com|net|org))$/;
const HOURS = /^[A-Za-z0-9][A-Za-z0-9 ,.:;&()-]{1,78}[A-Za-z0-9.)]$/;

/** "(512) 555-0142", "512-555-0142" or "+1 512 555 0142" as the server takes it. */
export function typedPhone(typed: string): Typed {
  const text = typed.trim();
  const [, digits] = /^(?:\+?1)?([2-9]\d{2}[2-9]\d{6})$/.exec(text.replace(/[\s().-]/g, '')) ?? [];
  if (digits === undefined)
    return { problem: 'Enter a US phone number with its area code, like (512) 555-0142.' };
  return digits.slice(3, 8) === '55501'
    ? { value: `+1${digits}` }
    : {
        problem:
          'This could be somebody’s real number. Use one that ends in 555-0100 to 555-0199: those are kept for examples.',
      };
}

export function typedEmail(typed: string): Typed {
  const text = typed.trim().toLowerCase();
  if (text.length > 254 || !EMAIL.test(text))
    return { problem: 'Enter one email address, like support@fixora.example.' };
  return EXAMPLE_EMAIL.test(text)
    ? { value: text }
    : {
        problem:
          'This could be somebody’s real address. Use one that ends in .example: no mail can reach it.',
      };
}

export function typedHours(typed: string): Typed {
  const text = typed.trim();
  return HOURS.test(text)
    ? { value: text }
    : {
        problem:
          'Enter one short line of 3 to 80 letters and numbers, like Monday to Friday, 8 am to 6 pm.',
      };
}

/** "+15125550142" as people write it. */
export function phoneText(phone: string): string {
  const [, area, exchange, line] = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone) ?? [];
  return area === undefined || exchange === undefined || line === undefined
    ? phone
    : `(${area}) ${exchange}-${line}`;
}

export type OpenChange = BusinessSettingChangeResponse;
export type Contact = SupportContact;

/** The step an open change waits for; `wait` when the person who wrote it cannot take it. */
export type NextStep = 'validate' | 'approve' | 'activate' | 'wait' | undefined;

export function nextStepOf(change: OpenChange, me: string | undefined): NextStep {
  switch (change.status) {
    case 'DRAFT':
      return 'validate';
    case 'VALIDATED':
      return change.drafted_by === me ? 'wait' : 'approve';
    case 'APPROVED':
      return 'activate';
    default:
      return undefined;
  }
}

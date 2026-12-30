import type { SupportContactResponse } from '@fixora/api-client';

/**
 * The support contact as the support page shows it (FIX-MGMT-008 Part 2). A link is built only from a
 * phone number and an address in exactly the form the API promises, checked here again, so nothing
 * else can come into a `tel:` or `mailto:` link; anything else is no contact at all. An example has
 * no links: nobody answers there.
 */
export interface SupportContactView {
  readonly phone: { readonly text: string; readonly href?: string };
  readonly email: { readonly text: string; readonly href?: string };
  readonly hours: string;
  readonly example: boolean;
}

const PHONE = /^\+1([2-9][0-9]{2})([2-9][0-9]{2})([0-9]{4})$/;
const EMAIL = /^[a-z0-9]+([._-][a-z0-9]+)*@([a-z0-9]+(-+[a-z0-9]+)*\.)+[a-z]{2,24}$/;

export function supportContactView(
  answer: SupportContactResponse | undefined,
): SupportContactView | undefined {
  const contact = answer?.support_contact;
  if (contact === null || contact === undefined) return undefined;
  const { phone, email, hours, placeholder } = contact;
  const [, area, exchange, line] = PHONE.exec(phone) ?? [];
  if (area === undefined || exchange === undefined || line === undefined) return undefined;
  if (email.length > 254 || !EMAIL.test(email)) return undefined;
  // only a contact that says it is a real one gets links
  const real = (placeholder as unknown) === false;
  return {
    phone: { text: `(${area}) ${exchange}-${line}`, ...(real ? { href: `tel:${phone}` } : {}) },
    email: { text: email, ...(real ? { href: `mailto:${email}` } : {}) },
    hours,
    example: !real,
  };
}

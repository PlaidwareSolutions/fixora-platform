import type { RecoverPayeeAccountResponse } from '@fixora/api-client';

/**
 * The provider's hosted setup address of a contractor company (FIX-OPSW-008 L-6; ADR-0019 PC-8). The
 * server answers it once, with a stored repeat, and keeps it nowhere. This is the only module that takes
 * it out of an answer, and `components/payments/setup-address.tsx` the only one that shows it.
 */
export interface SetupAddress {
  readonly companyId: string;
  readonly address: string;
  readonly validUntil: string;
}

/** Only a plain https address is shown: staff hand it over as it is. */
function isHttps(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const { protocol, username, password } = new URL(text);
  return protocol === 'https:' && username === '' && password === '';
}

/** `signedIn`: an answer that arrives after the session ended shows nothing. */
export function setupAddressOf(
  answer: RecoverPayeeAccountResponse,
  signedIn: boolean,
): SetupAddress | undefined {
  if (!signedIn) return undefined;
  const { onboarding, payee_organization_id: companyId, result } = answer;
  if (result !== 'RECORDED' || onboarding === null || !isHttps(onboarding.url)) return undefined;
  return Object.freeze({
    companyId,
    address: onboarding.url,
    validUntil: onboarding.valid_until,
  });
}

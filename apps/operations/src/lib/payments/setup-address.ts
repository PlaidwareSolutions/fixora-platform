import type {
  PayeeOnboardingAddressResponse,
  PayeeOnboardingResponse,
  RecoverPayeeAccountResponse,
} from '@fixora/api-client';

/**
 * The provider's hosted setup address of a contractor company (FIX-OPSW-008 L-6; ADR-0019 PC-8). The
 * server answers it once, with the start of the setup, with a stored repeat or when staff ask for a new one (G-COM-002-11 a), and
 * keeps it nowhere. This is the only module that takes
 * it out of an answer, and `components/payments/setup-address.tsx` the only one that shows it.
 */
export interface SetupAddress {
  readonly companyId: string;
  readonly address: string;
  readonly validUntil: string;
}

/** The answers that may carry a setup address. */
export type SetupAnswer =
  RecoverPayeeAccountResponse | PayeeOnboardingResponse | PayeeOnboardingAddressResponse;

/** Only a plain https address is shown: staff hand it over as it is. */
function isHttps(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const { protocol, username, password } = new URL(text);
  return protocol === 'https:' && username === '' && password === '';
}

/** `signedIn`: an answer that arrives after the session ended shows nothing. */
export function setupAddressOf(answer: SetupAnswer, signedIn: boolean): SetupAddress | undefined {
  if (!signedIn) return undefined;
  const { onboarding, payee_organization_id: companyId } = answer;
  if ('result' in answer && answer.result !== 'RECORDED') return undefined;
  if (onboarding === null || !isHttps(onboarding.url)) return undefined;
  return Object.freeze({
    companyId,
    address: onboarding.url,
    validUntil: onboarding.valid_until,
  });
}

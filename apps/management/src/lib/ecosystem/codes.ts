import { dayText } from '../when';

/**
 * The contract's shapes for what a person types on the partners screen (FIX-MGMT-009 D-6, D-8).
 * Checked here so a value that cannot be accepted is never sent; the server checks each again and
 * decides. Nothing is changed for the person: what is confirmed is exactly what was typed.
 */

/** `CreatePartnerRequest.partner_key`, `CreateIntegrationRequest.adapter_key`. */
export const LABEL = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** `RotateCredentialAdd.variable_name`: the name of a Railway variable, never its value. */
export const VARIABLE_NAME = /^INTEGRATION_SECRET_[A-Z0-9]+(_[A-Z0-9]+)*$/;

/** `ReasonedIntegrationRequest.reason_code` and the other reason and resolution codes. */
export const REASON = /^[A-Z][A-Z0-9_]{0,63}$/;

export const isLabel = (value: string): boolean => LABEL.test(value);
export const isVariableName = (value: string): boolean =>
  value.length <= 64 && VARIABLE_NAME.test(value);
export const isReason = (value: string): boolean => REASON.test(value);
export const isDisplayName = (value: string): boolean =>
  value.trim().length > 0 && value.length <= 200;

/**
 * An https address, as the contract describes it (no user information, query or fragment). The
 * destination guard on the server decides whether deliveries may go there (FIX-ECO-006); the client
 * checks only that it is such an address (D-8).
 */
export function isEndpointAddress(value: string): boolean {
  if (value.length < 12 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.search === '' &&
      url.hash === '' &&
      !value.includes('?') &&
      !value.includes('#')
    );
  } catch {
    return false;
  }
}

export function labelProblem(value: string): string | undefined {
  if (value === '' || isLabel(value)) return undefined;
  if (value.length > 64) return 'A label has at most 64 characters.';
  if (/[A-Z]/.test(value)) return 'A label is lower case.';
  return 'A label has lower-case letters, digits and hyphens, starting with a letter or digit.';
}

export function variableProblem(value: string): string | undefined {
  if (value === '' || isVariableName(value)) return undefined;
  if (!value.startsWith('INTEGRATION_SECRET_')) return 'The name starts with INTEGRATION_SECRET_.';
  return 'Capital letters and digits in words joined by single underscores; at most 64 characters.';
}

export function reasonProblem(value: string): string | undefined {
  if (value === '' || isReason(value)) return undefined;
  if (/[a-z]/.test(value)) return 'A code is upper case: use capital letters.';
  if (/\s/.test(value)) return 'A code has no spaces: use an underscore.';
  return 'Capital letters, digits and underscores, starting with a letter; at most 64 characters.';
}

export function addressProblem(value: string): string | undefined {
  if (value === '' || isEndpointAddress(value)) return undefined;
  return 'An https address with no user name, password, query (?) or fragment (#).';
}

/**
 * The scheme and host of an endpoint address, and nothing more. The server already returns only
 * that (`https://host/…`); taking the origin again here means a full address returned by mistake
 * still shows no path, which may carry a token (review m-1, defence in depth).
 */
export function endpointOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'an endpoint address';
  }
}

/** A short, stable tag for a record, so two records that otherwise read the same differ (review M-1). */
export const shortTag = (id: string): string => `#${id.replace(/-/g, '').slice(-6)}`;

/**
 * How an endpoint is named everywhere on the screen: its origin, the day it was registered and a
 * short tag of its id, so two endpoints on the same host are never confused on a power action.
 */
export const endpointName = (endpoint: {
  readonly id: string;
  readonly url: string;
  readonly created_at: string;
}): string =>
  `${endpointOrigin(endpoint.url)} (registered ${dayText(endpoint.created_at)}, ${shortTag(endpoint.id)})`;

/** How a credential reference is named: purpose, day registered and a short tag of its id. */
export const referenceName = (reference: {
  readonly id: string;
  readonly purpose: string;
  readonly registered_at: string;
}): string =>
  `${reference.purpose}, registered ${dayText(reference.registered_at)} (${shortTag(reference.id)})`;

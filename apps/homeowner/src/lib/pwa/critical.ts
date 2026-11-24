import type { ApiClient } from '@fixora/api-client';

import type { ClientReporter } from '../reporting';
import { FIRST_TASK_EVENTS } from './install-controller';

/**
 * The critical workflows (FIX-HO-018 D6): the pages where a reload would lose work the person has
 * not sent, or interrupt a ceremony. On these pages no update or install offer is shown and an
 * update is never applied (a required update, `CLIENT_VERSION_UNSUPPORTED`, is still shown: the
 * server already refuses this build's writes).
 *
 * The requirement names capture and upload (FIX-HO-005), scope approval (FIX-HO-012), sign-off
 * (FIX-HO-014) and payment. The last three have no screen yet: each of those requirements adds its
 * path here (plan hand-off H-2). The forms below hold typed work only in memory.
 */
export const CRITICAL_PATHS: ReadonlySet<string> = new Set([
  // FIX-HO-005: capture and upload (media is in memory until uploaded)
  '/diagnose/capture',
  // FIX-HO-004: the guided questions (unsaved answers are in memory)
  '/diagnose/intake',
  // FIX-HO-008: availability windows being chosen
  '/diagnose/book',
  // FIX-HO-002: the address and the equipment step
  '/property/onboard',
  '/property/onboard/equipment',
  // FIX-HO-021 and FIX-HO-001: account forms, the passkey ceremony and the sign-in return
  '/sign-up',
  '/reset-password',
  '/account/passkeys',
  '/auth/callback',
  // FIX-ID-006: consents and the deletion request
  '/account/privacy',
]);

export function isCriticalPath(pathname: string): boolean {
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return CRITICAL_PATHS.has(trimmed);
}

/** The code the API answers when this build is below the supported version (section 32). */
export const CLIENT_VERSION_UNSUPPORTED = 'CLIENT_VERSION_UNSUPPORTED';

/** Every API failure is seen once more here: `CLIENT_VERSION_UNSUPPORTED` makes the update required. */
export function observeVersion(api: ApiClient, onUnsupported: () => void): ApiClient {
  return Object.freeze({
    async call(...args: Parameters<ApiClient['call']>) {
      const result = await api.call(...args);
      if (
        !result.ok &&
        result.failure.kind === 'api' &&
        result.failure.code === CLIENT_VERSION_UNSUPPORTED
      ) {
        try {
          onUnsupported();
        } catch {
          // the screen still gets its failure
        }
      }
      return result;
    },
  }) as ApiClient;
}

/** The reporter, with the three server-confirmed first tasks also telling the install offer (D8). */
export function observeFirstTask(
  reporter: ClientReporter,
  onFirstTask: () => void,
): ClientReporter {
  return Object.freeze({
    report(fields: Readonly<Record<string, unknown>>) {
      reporter.report(fields);
      if (
        fields.kind === 'funnel' &&
        typeof fields.name === 'string' &&
        FIRST_TASK_EVENTS.has(fields.name)
      ) {
        try {
          onFirstTask();
        } catch {
          // the offer is a convenience; the report already went out
        }
      }
    },
  });
}

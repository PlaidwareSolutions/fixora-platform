import { AUTH_AUTHORIZER_UNAVAILABLE, AUTH_FORBIDDEN } from '@fixora/platform-auth';
import { AppError, isAppError } from '@fixora/platform-errors';

import type { DiagnosticCase } from '../../domain/aggregates/model.js';
import type { DiagnosisRuntime } from './runtime.js';

/**
 * Whether a person is independent of a case, by the rule of OD-SVC-003-04 ("independent of the job"):
 * not the person who asked for it, and not an owner or member of the household of its home. An absent
 * port, a rejection or an answer that is no list is neither yes nor no (ADR-0011 S6): the retryable
 * `AUTH_AUTHORIZER_UNAVAILABLE`, and nothing is written.
 */
export async function isIndependentOfCase(
  runtime: DiagnosisRuntime,
  diagnosticCase: DiagnosticCase,
  userId: string,
): Promise<boolean> {
  if (diagnosticCase.userId === userId) return false;
  let properties: unknown;
  try {
    properties = await runtime.propertyAccess?.propertyIdsOfUser(userId);
  } catch (cause) {
    throw new AppError(AUTH_AUTHORIZER_UNAVAILABLE, { cause });
  }
  if (!Array.isArray(properties)) throw new AppError(AUTH_AUTHORIZER_UNAVAILABLE);
  return !properties.includes(diagnosticCase.propertyId);
}

/** The acting reviewer of every command that starts or decides a review; refused as one who may not. */
export async function requireIndependentReviewer(
  runtime: DiagnosisRuntime,
  diagnosticCase: DiagnosticCase,
  userId: string,
): Promise<void> {
  if (!(await isIndependentOfCase(runtime, diagnosticCase, userId))) {
    throw new AppError(AUTH_FORBIDDEN);
  }
}

/** What the audit row of a safety close says when the check could not be made. */
export const INDEPENDENCE_NOT_CHECKED = 'INDEPENDENCE_NOT_CHECKED';

/**
 * The same rule for the safety close alone, with one exemption: when independence cannot be read, the
 * close goes on and its audit row says so. A danger to people does not wait for this check, and the
 * close only makes a case more careful: no result, no booking, the household reads the stop. A person
 * who is known not to be independent is refused as everywhere else.
 */
export async function independenceForSafetyClose(
  runtime: DiagnosisRuntime,
  diagnosticCase: DiagnosticCase,
  userId: string,
): Promise<typeof INDEPENDENCE_NOT_CHECKED | undefined> {
  try {
    await requireIndependentReviewer(runtime, diagnosticCase, userId);
    return undefined;
  } catch (error) {
    if (isAppError(error) && error.code === AUTH_AUTHORIZER_UNAVAILABLE.code) {
      return INDEPENDENCE_NOT_CHECKED;
    }
    throw error;
  }
}

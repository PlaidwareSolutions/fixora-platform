import {
  AUTH_SIGN_IN_REPORT_INVALID,
  type BrowserSignInReport,
  readBrowserSignInReport,
} from '@fixora/platform-auth';
import { AppError } from '@fixora/platform-errors';

import { API_PREFIX, type RouteDefinition, defineRoute } from '../http/router.js';

export interface BrowserSignInRoutesOptions {
  /** Takes a report without waiting for anything (`composition/browser-sign-in-reports.ts`). */
  readonly take: (report: BrowserSignInReport) => void;
}

/**
 * `POST /api/v1/auth/sign-in-failures` (G-PROD-006-4): an app says that a sign-in step failed between the
 * browser and the identity provider. Anonymous, because nobody is signed in then. The body is three
 * words from closed lists; anything else is refused and neither stored nor logged. The answer says only
 * that the report arrived.
 */
export function browserSignInRoutes(
  options: BrowserSignInRoutesOptions,
): readonly RouteDefinition[] {
  const RECEIVED = Object.freeze({ received: true });
  return [
    defineRoute({
      method: 'POST',
      path: `${API_PREFIX}/auth/sign-in-failures`,
      operationId: 'reportSignInFailure',
      auth: 'anonymous',
      body: 'json',
      errors: [AUTH_SIGN_IN_REPORT_INVALID],
      handle: (request) => {
        const report = readBrowserSignInReport(request.body);
        if (report === undefined) throw new AppError(AUTH_SIGN_IN_REPORT_INVALID);
        options.take(report);
        return Promise.resolve({ status: 202, data: RECEIVED });
      },
    }),
  ];
}

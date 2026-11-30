import type { ApiClient } from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';
import type { ComponentType, ReactNode } from 'react';

import type { AccessState, KeptDenial } from './access.js';
import type { ScreenState } from './gate.js';

/**
 * What one staff application tells the shared shell about itself (FIX-SEC-005 Part 2b, section 13.2):
 * its brand, its home route, the prefix of its form element ids, the sentences of its access copy
 * that differ, its admission reads and the two screens it renders itself. Nothing here is a founder,
 * legal or commercial value; it is presentation and composition.
 */
export interface StaffShellProfile {
  /** The header brand, for example "Fixora operations". */
  readonly brand: string;
  /** The application's home route, reported by the second-factor screens. */
  readonly homePath: string;
  /** The prefix of the sign-in form's element ids (`<prefix>-email`, `<prefix>-code`). */
  readonly idPrefix: string;
  /** The screen copy that differs from the shared copy, by state. */
  readonly copy?: Partial<Record<ScreenState, { readonly title?: string; readonly body?: string }>>;
  /** The application's admission reads (its own `load-access.ts`). */
  readonly loadAccess: (
    api: ApiClient,
    session: Pick<SessionController, 'withRenewal'>,
  ) => Promise<AccessState>;
  /** The application's shell around its pages. */
  readonly ShellFrame: ComponentType<{
    readonly permissions: readonly string[];
    readonly userId?: string | undefined;
    readonly degraded?: KeptDenial | undefined;
    readonly onRetry: () => void;
    readonly children: ReactNode;
  }>;
  /** The application's notice above the sign-in form. */
  readonly SessionNotice: ComponentType;
}

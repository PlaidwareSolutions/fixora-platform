import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { GateView } from '@fixora/staff-shell';

import {
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  decideContext,
  nextAccess,
} from '../lib/access';
import { render, testServices } from '../lib/test-services';
import { OperationsHome } from './operations-home';
import {
  CredentialReviewOnly,
  DiagnosisReviewOnly,
  DispatchExceptionsOnly,
  PAGE_REFUSED,
} from './require-permission';

/**
 * Founder round 32: the shell admits a holder of either surface's key; each surface's pages mount
 * only for their own key, and the home links only the surfaces the list allows. Rendered inside the
 * real shell frame, which hands the server's permission list down. Presentation only (ADR-0012 R19).
 */

const SCREEN = 'SURFACE-SCREEN-MOUNTED';

function inShell(permissions: readonly string[], page: ReactNode): string {
  const { services } = testServices();
  return render(
    services,
    <GateView outcome={{ kind: 'shell', permissions }} onRetry={() => undefined}>
      {page}
    </GateView>,
  );
}

const DIAGNOSIS = [DIAGNOSIS_REVIEW_PERMISSION];
const CREDENTIAL = [CREDENTIAL_REVIEW_PERMISSION];
const BOTH = [DIAGNOSIS_REVIEW_PERMISSION, CREDENTIAL_REVIEW_PERMISSION];
const AGENT = [CREDENTIAL_REVIEW_PERMISSION, DISPATCH_EXCEPTION_PERMISSION];

describe('the page gate', () => {
  it.each([
    ['AI review', DIAGNOSIS, true, DiagnosisReviewOnly],
    ['AI review', CREDENTIAL, false, DiagnosisReviewOnly],
    ['AI review', BOTH, true, DiagnosisReviewOnly],
    ['credential review', CREDENTIAL, true, CredentialReviewOnly],
    ['credential review', DIAGNOSIS, false, CredentialReviewOnly],
    ['credential review', BOTH, true, CredentialReviewOnly],
    ['dispatch exceptions', AGENT, true, DispatchExceptionsOnly],
    ['dispatch exceptions', BOTH, false, DispatchExceptionsOnly],
    ['dispatch exceptions', CREDENTIAL, false, DispatchExceptionsOnly],
    ['AI review', AGENT, false, DiagnosisReviewOnly],
  ] as const)('%s page with %j mounts its screen: %s', (_label, held, mounts, Gate) => {
    const markup = inShell(
      held,
      <Gate>
        <p>{SCREEN}</p>
      </Gate>,
    );
    if (mounts) {
      expect(markup).toContain(SCREEN);
      expect(markup).not.toContain('data-state="forbidden"');
    } else {
      expect(markup).not.toContain(SCREEN);
      expect(markup).toContain('data-state="forbidden"');
      expect(markup).toContain(PAGE_REFUSED.title);
    }
  });

  it('the refusal names no surface and no key', () => {
    const markup = inShell(
      CREDENTIAL,
      <DiagnosisReviewOnly>
        <p>{SCREEN}</p>
      </DiagnosisReviewOnly>,
    );
    const main = markup.slice(markup.indexOf('<main'));
    for (const word of ['AI review', 'diagnos', 'credential', 'Credential']) {
      expect(main).not.toContain(word);
    }
  });

  it('outside a shell (no permission list) the gate mounts nothing', () => {
    const { services } = testServices();
    const markup = render(
      services,
      <CredentialReviewOnly>
        <p>{SCREEN}</p>
      </CredentialReviewOnly>,
    );
    expect(markup).not.toContain(SCREEN);
    expect(markup).toContain('data-state="forbidden"');
  });
});

describe('a re-ask that narrows the list takes the surface away at once', () => {
  it('after [diagnosis, credential] -> [credential] the AI review gate refuses and the credential gate admits', () => {
    const me = (permissions: string[]) => ({
      registered: true,
      account_status: 'ACTIVE',
      user_id: 'u-1',
      permissions,
    });
    const wide = decideContext(me(BOTH));
    const access = nextAccess(wide, decideContext(me(CREDENTIAL)));
    if (access.phase !== 'granted') throw new Error('expected a grant');
    expect(access.permissions).toEqual(CREDENTIAL);
    const ai = inShell(
      access.permissions,
      <DiagnosisReviewOnly>
        <p>{SCREEN}</p>
      </DiagnosisReviewOnly>,
    );
    expect(ai).not.toContain(SCREEN);
    expect(ai).toContain('data-state="forbidden"');
    expect(ai).not.toContain('href="/ops/ai-review"');
    const credentials = inShell(
      access.permissions,
      <CredentialReviewOnly>
        <p>{SCREEN}</p>
      </CredentialReviewOnly>,
    );
    expect(credentials).toContain(SCREEN);
  });
});

describe('the Operations home and navigation per key', () => {
  const links = (markup: string): string[] =>
    [...markup.matchAll(/href="(\/ops[^"]*)"/g)].map((m) => m[1] ?? '');

  it('a credential-only reviewer sees credential review only, in the navigation and on the home', () => {
    const markup = inShell(CREDENTIAL, <OperationsHome />);
    expect(links(markup)).toEqual(['/ops', '/ops/credentials', '/ops/credentials']);
    expect(markup).not.toContain('AI review');
  });

  it('a diagnosis-only reviewer sees AI review only', () => {
    const markup = inShell(DIAGNOSIS, <OperationsHome />);
    expect(links(markup)).toEqual(['/ops', '/ops/ai-review', '/ops/ai-review']);
    expect(markup).not.toContain('Credential review');
  });

  it('a holder of both sees both', () => {
    const markup = inShell(BOTH, <OperationsHome />);
    expect(links(markup)).toEqual([
      '/ops',
      '/ops/ai-review',
      '/ops/credentials',
      '/ops/ai-review',
      '/ops/credentials',
    ]);
    expect(markup).not.toContain('Dispatch exceptions');
  });

  it('an operations agent (credential review and dispatch, FIX-ID-009 0102) sees both and no AI review', () => {
    const markup = inShell(AGENT, <OperationsHome />);
    expect(links(markup)).toEqual([
      '/ops',
      '/ops/credentials',
      '/ops/dispatch',
      '/ops/credentials',
      '/ops/dispatch',
    ]);
    expect(markup).not.toContain('AI review');
  });
});

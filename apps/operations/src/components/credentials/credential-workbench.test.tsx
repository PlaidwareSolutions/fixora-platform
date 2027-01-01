import { describe, expect, it } from 'vitest';

import type { CredentialResult } from '../../lib/credentials/credential-api';
import { type CredentialEvidenceReadResponse, createApiClient } from '@fixora/api-client';

import type { CredentialDeps } from '../../lib/credentials/credential-api';
import {
  BLOCK_ID,
  CONTRACTOR_ID,
  CREDENTIAL_ID,
  EVIDENCE,
  ME,
  block,
  credential,
  technician,
  workbench,
} from '../../lib/credentials/fixtures';
import type { CredentialRefusal } from '../../lib/credentials/refusals';
import type { CompanyData, WorkbenchData } from '../../lib/credentials/use-credential-data';
import type { AppServices } from '../../lib/app-context';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { CLEAR_STATEMENT, OverrideHistory } from './block-panel';
import { CredentialTable } from './credential-table';
import { DocumentList, TypedDetail, evidenceRead } from './credential-evidence';
import { CredentialNotice } from './credential-notice';
import { CreateCompany, DUPLICATE_WARNING } from './company-create';
import { CompanyBody } from './company-page';
import type { DecisionContext } from './decision-forms';
import { LinkPanel } from './invitation-panel';
import { WorkbenchBody } from './technician-workbench';

/**
 * The workbench body for each status (FIX-OPSW-007 D-4 to D-12), rendered to static markup. What is
 * not offered is absent from the markup. The reads, timers and the step-up are proved in the browser
 * suite (`e2e/specs/credentials.spec.ts`).
 */
const noop = (): void => undefined;

function body(
  data: WorkbenchData,
  options: {
    degraded?: boolean;
    stale?: boolean;
    reading?: boolean;
    notice?: CredentialRefusal;
    permissions?: readonly string[];
  } = {},
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const deps = { drafts: services.drafts } as unknown as CredentialDeps;
  return render(
    services,
    <ShellContext.Provider
      value={{
        userId: ME,
        permissions: options.permissions ?? [],
        degraded: options.degraded === true ? 'unavailable' : undefined,
        staleLists: options.stale,
        readingAgain: options.reading,
      }}
    >
      <WorkbenchBody
        data={data}
        context={{
          deps,
          scope: 'credentials-test',
          onDone: noop,
          onRefetch: noop,
          onBlock: noop,
          onNotice: noop,
        }}
        userId={ME}
        onBlock={noop}
        notice={options.notice}
      />
    </ShellContext.Provider>,
  );
}

const has = (markup: string, action: string): boolean => markup.includes(`data-action="${action}"`);
const STEP_ACTIONS = ['step-identity', 'step-documents', 'step-training', 'step-sandbox'];
const TECH_ACTIONS = [
  ...STEP_ACTIONS,
  'payment-readiness',
  'approve',
  'reject-technician',
  'activate',
  'suspend',
];

describe('the technician decisions offered per status (D-4; AC-1)', () => {
  it.each([
    ['IDENTITY_PENDING', ['step-identity']],
    ['DOCUMENTS_PENDING', ['step-documents']],
    ['PAYMENT_PENDING', ['payment-readiness']],
    ['TRAINING_PENDING', ['step-training']],
    ['SANDBOX_TEST', ['step-sandbox']],
    ['REVIEW', ['approve', 'reject-technician']],
    ['APPROVED', ['activate', 'suspend']],
    ['ACTIVE', ['suspend']],
    ['SUSPENDED', []],
  ] as const)('%s offers %j and nothing else', (status, offered) => {
    const markup = body(workbench({ technician: technician({ status }) }));
    for (const action of TECH_ACTIONS) {
      expect(has(markup, action), action).toBe((offered as readonly string[]).includes(action));
    }
    expect(has(markup, 'background-check')).toBe(true);
  });

  it('a rejected technician: no decision and no background check', () => {
    const markup = body(workbench({ technician: technician({ status: 'REJECTED' }) }));
    for (const action of [...TECH_ACTIONS, 'background-check'])
      expect(has(markup, action)).toBe(false);
    expect(markup).toContain('data-testid="no-decision"');
  });
});

describe('credentials (D-4, D-6; AC-3)', () => {
  it('a credential being verified offers verify, reject and the document read, and no document is in the markup before a click', () => {
    const markup = body(workbench());
    expect(has(markup, `verify-${CREDENTIAL_ID}`)).toBe(true);
    expect(has(markup, `reject-credential-${CREDENTIAL_ID}`)).toBe(true);
    expect(has(markup, `start-verification-${CREDENTIAL_ID}`)).toBe(false);
    expect(markup).toContain('Show documents and typed detail');
    expect(markup).not.toContain('data-testid="evidence-answer"');
    expect(markup).not.toContain('read_url');
    expect(markup).not.toContain('signature');
  });

  it('a submitted credential offers only the start; a verified one offers no decision and no document read', () => {
    const submitted = body(
      workbench({ technicianCredentials: [credential({ status: 'SUBMITTED' })] }),
    );
    expect(has(submitted, `start-verification-${CREDENTIAL_ID}`)).toBe(true);
    expect(has(submitted, `verify-${CREDENTIAL_ID}`)).toBe(false);
    const verified = body(
      workbench({ technicianCredentials: [credential({ status: 'VERIFIED' })] }),
    );
    expect(verified).not.toContain('Show documents and typed detail');
    expect(verified).not.toContain(`data-action="verify-${CREDENTIAL_ID}"`);
  });

  it('each credential shows the reference and the version that a manual action on a case asks for (G-OPS-006-2)', () => {
    const markup = body(
      workbench({ technicianCredentials: [credential({ status: 'VERIFIED', version: 7 })] }),
    );
    const folded = markup.split('<summary>Reference and version</summary>')[1];
    expect(folded).toContain(`<code>${CREDENTIAL_ID}</code>`);
    expect(folded).toMatch(/Credential version<\/dt><dd[^>]*>7</);
    expect(folded).toContain('Copy the credential reference');
  });

  it('the company’s own credentials are listed and decided in the same way', () => {
    const markup = body(
      workbench({
        technicianCredentials: [],
        companyCredentials: [
          credential({ technician_id: null, kind: 'INSURANCE', status: 'SUBMITTED' }),
        ],
      }),
    );
    expect(markup).toContain('data-testid="technician-credentials-none"');
    expect(markup).toContain('Fixture licence (insurance)');
    expect(markup).toContain('<code>FIXTURE_LICENCE</code>');
    expect(has(markup, `start-verification-${CREDENTIAL_ID}`)).toBe(true);
  });

  it('the typed detail shows only the fields the server gave; none says why', () => {
    const markup = render(testServices().services, <TypedDetail detail={EVIDENCE.typed_detail} />);
    expect(markup).toContain('FIXTURE-LN-0001');
    expect(markup).toContain('Licence number');
    expect(markup).not.toContain('Policy number');
    const none = render(
      testServices().services,
      <TypedDetail
        detail={{
          license_number: null,
          issuing_authority: null,
          jurisdiction: null,
          carrier_name: null,
          policy_number: null,
        }}
      />,
    );
    expect(none).toContain('data-testid="typed-detail-none"');
  });

  it('a document link is offered only at the configured evidence origin, as a download with no referrer', () => {
    const services = testServices().services;
    const at = render(
      services,
      <DocumentList evidence={EVIDENCE.evidence} origin="https://storage.example.test" />,
    );
    expect(at).toContain('download=""');
    expect(at).toContain('rel="noreferrer noopener"');
    expect(at).toContain('referrerPolicy="no-referrer"');
    const elsewhere = render(
      services,
      <DocumentList evidence={EVIDENCE.evidence} origin="https://other.example.test" />,
    );
    expect(elsewhere).not.toContain('href=');
    expect(elsewhere).toContain('Document 1 (application/pdf, 20 KB)');
    const unset = render(
      services,
      <DocumentList evidence={EVIDENCE.evidence} origin={undefined} />,
    );
    expect(unset).not.toContain('href=');
  });
});

describe('blocks and overrides (D-9)', () => {
  it('an active block offers the clear with the three contract reasons; a cleared one offers nothing', () => {
    const active = body(workbench({ blocks: { technician: [block()], contractor: [] } }));
    expect(has(active, `clear-${BLOCK_ID}`)).toBe(true);
    for (const reason of ['MANUAL_STAFF_CLEAR', 'ISSUED_IN_ERROR', 'CREDENTIAL_RENEWED']) {
      expect(active).toContain(`value="${reason}"`);
    }
    expect(CLEAR_STATEMENT).toContain('sign-in from the last 15 minutes');
    expect(CLEAR_STATEMENT).toContain('refuses it if you belong to the company');
    const cleared = body(
      workbench({
        blocks: {
          technician: [
            block({
              status: 'CLEARED',
              clear_reason_code: 'MANUAL_STAFF_CLEAR',
              cleared_at: '2026-11-22T10:00:00.000Z',
            }),
          ],
          contractor: [],
        },
      }),
    );
    expect(has(cleared, `clear-${BLOCK_ID}`)).toBe(false);
    expect(cleared).toContain('Cleared by staff');
  });

  it('a company block is listed and cleared from the same screen', () => {
    const markup = body(
      workbench({
        blocks: {
          technician: [],
          contractor: [block({ subject: { type: 'contractor', id: 'c' } })],
        },
      }),
    );
    expect(markup).toContain('data-testid="blocks-company"');
    expect(has(markup, `clear-${BLOCK_ID}`)).toBe(true);
  });

  it('the history names the signed-in person as "You" and anyone else without an id; no reason text exists to show', () => {
    const entry = {
      manual_override_id: 'o1',
      kind: 'ELIGIBILITY_BLOCK_CLEAR' as const,
      subject: { type: 'technician' as const, id: 't' },
      eligibility_block_id: BLOCK_ID,
      clear_reason_code: 'ISSUED_IN_ERROR' as const,
      policy_name: 'fixture-policy',
      policy_version: null,
      created_at: '2026-11-21T10:00:00.000Z',
      actor_id: 'someone-else',
      signed_in_at: '2026-11-21T09:59:00.000Z',
      before: {},
      after: {},
    };
    const markup = render(
      testServices().services,
      <OverrideHistory
        subject="technician"
        entries={[entry, { ...entry, manual_override_id: 'o2', actor_id: ME }]}
        userId={ME}
      />,
    );
    expect(markup).toContain('Another staff member');
    expect(markup).toContain('You');
    expect(markup).not.toContain('someone-else');
  });
});

describe('fail closed (D-3, D-12, D-13)', () => {
  it.each([
    ['Fixora cannot be reached', { degraded: true }],
    ['a re-read failed', { stale: true }],
    ['a read is in flight', { reading: true }],
  ])('every decision is switched off when %s', (_why, options) => {
    const markup = body(workbench({ blocks: { technician: [block()], contractor: [] } }), options);
    const buttons = [
      ...markup.matchAll(/<button type="button"( disabled="")?[^>]*>Review and confirm/g),
    ];
    expect(buttons.length).toBeGreaterThan(2);
    for (const button of buttons) expect(button[1], button[0]).toBe(' disabled=""');
  });

  it('the case link is offered only with its key', () => {
    const without = body(workbench());
    expect(has(without, 'open-case')).toBe(false);
    expect(without).toContain('data-testid="case-link-not-permitted"');
    expect(has(body(workbench(), { permissions: ['ops-case.create'] }), 'open-case')).toBe(true);
  });

  it('the server’s refusal is shown with its own text and the reasons it named (AC-2)', () => {
    const markup = body(workbench(), {
      notice: { id: 'self_approval', effect: 'keep', reference: 'corr-1' },
    });
    expect(markup).toContain('data-refusal="self_approval"');
    expect(markup).toContain('Someone independent of this company must do this');
    const reasons = render(
      testServices().services,
      <CredentialNotice
        refusal={{
          id: 'not_eligible',
          effect: 'refetch',
          reference: 'r',
          reasonCodes: ['FIXTURE_CODE'],
        }}
      />,
    );
    expect(reasons).toContain('FIXTURE_CODE');
  });
});

describe('the evidence read (review round item 1)', () => {
  const refused =
    (
      id: CredentialRefusal['id'],
      effect: CredentialRefusal['effect'],
    ): (() => Promise<CredentialResult<CredentialEvidenceReadResponse>>) =>
    () =>
      Promise.resolve({ ok: false, refusal: { id, effect, reference: 'r' } });

  async function run(read: () => Promise<CredentialResult<CredentialEvidenceReadResponse>>) {
    const calls = { refetch: 0, block: 0 };
    const state = await evidenceRead(read, {
      onRefetch: () => {
        calls.refetch += 1;
      },
      onBlock: () => {
        calls.block += 1;
      },
    });
    return { state, calls };
  }

  it.each([
    ['credential_not_under_review'],
    ['credential_not_found'],
    ['technician_not_found'],
  ] as const)('%s reads the workbench again, as its text says, and is shown', async (id) => {
    const { state, calls } = await run(refused(id, 'refetch'));
    expect(calls).toEqual({ refetch: 1, block: 0 });
    expect(state).toEqual({ phase: 'refused', refusal: { id, effect: 'refetch', reference: 'r' } });
  });

  it('a refusal kept on screen reads nothing again; the second factor replaces the screen; a success is shown', async () => {
    expect((await run(refused('supply_storage_unavailable', 'retry'))).calls).toEqual({
      refetch: 0,
      block: 0,
    });
    expect((await run(refused('second_factor', 'second_factor'))).calls).toEqual({
      refetch: 0,
      block: 1,
    });
    const ok = await run(() => Promise.resolve({ ok: true, data: EVIDENCE, replayed: false }));
    expect(ok.state).toEqual({ phase: 'ready', answer: EVIDENCE });
    expect(ok.calls).toEqual({ refetch: 0, block: 0 });
  });
});

describe('when a credential expires', () => {
  it('is the day it was given as, in every zone, with no time of day', () => {
    // midnight UTC; the suite runs west of it, where that moment is still the evening before
    const markup = render(
      testServices().services,
      <CredentialTable
        title="Credentials"
        testId="credentials"
        credentials={[credential({ expires_at: '2026-11-30T00:00:00.000Z' })]}
        context={{
          deps: {} as CredentialDeps,
          scope: 'credentials-test',
          onDone: noop,
          onRefetch: noop,
          onBlock: noop,
          onNotice: noop,
        }}
        onBlock={noop}
      />,
    );
    expect(markup).toContain('Expires Nov 30, 2026<');
    expect(markup).not.toContain('Nov 29');
    expect(markup).not.toContain('<time');
  });
});

describe('the onboarding legs around the review (Part 2)', () => {
  const contextOf = (services: ReturnType<typeof testServices>['services']): DecisionContext => ({
    deps: { drafts: services.drafts } as unknown as CredentialDeps,
    scope: 'credentials-test',
    onDone: noop,
    onRefetch: noop,
    onBlock: noop,
    onNotice: noop,
  });
  const company = (
    permissions: readonly string[],
    record: CompanyData['company'] = {
      id: CONTRACTOR_ID,
      legal_name: 'FIXTURE COMPANY',
      version: 1,
    },
  ): string => {
    const { services: base } = testServices();
    // the setup address asks through the API client; nothing is sent here
    const services: AppServices = {
      ...base,
      api: createApiClient({
        baseUrl: 'https://api.example.test',
        client: { app: 'operations-web', version: 't', buildId: 't' },
        credential: () => undefined,
      }),
    };
    return render(
      services,
      <ShellContext.Provider value={{ userId: ME, permissions }}>
        <CreateCompany context={contextOf(services)} />
        <CompanyBody
          data={{
            contractorId: CONTRACTOR_ID,
            company: record,
            credentials: [],
            blocks: [],
            history: [],
          }}
          context={contextOf(services)}
          userId={ME}
          onBlock={noop}
          notice={undefined}
        />
      </ShellContext.Provider>,
    );
  };

  it.each([
    ['contractor.create', 'create-company'],
    ['organization-invitation.create', 'invite-administrator'],
    ['risk.eligibility-block.create', 'place-block-company'],
    ['ops-case.create', 'open-case'],
    ['payee.onboard', 'new-setup-address'],
  ])('%s shows its control and no other', (key, action) => {
    const controls = [
      'create-company',
      'invite-administrator',
      'place-block-company',
      'open-case',
      'new-setup-address',
    ];
    const markup = company([key]);
    for (const control of controls) {
      expect(has(markup, control), control).toBe(control === action);
    }
  });

  it('a company this account may not read: said plainly, the rest is shown (G-OPSW-007-7)', () => {
    const hidden = company(['ops-case.create'], 'not_permitted');
    expect(hidden).toContain('data-testid="company-not-permitted"');
    expect(hidden).toContain('its name is not shown');
    expect(hidden).not.toContain('data-testid="company-name"');
    expect(hidden).toContain(CONTRACTOR_ID);
    expect(hidden).toContain('data-section="company-credentials"');
    expect(has(hidden, 'open-case')).toBe(true);
    const shown = company([]);
    expect(shown).toContain('FIXTURE COMPANY');
    expect(shown).not.toContain('data-testid="company-not-permitted"');
  });

  it('the times the technician can work are read in every status but the final ones', () => {
    const shown = (status: 'ACTIVE' | 'REJECTED') =>
      body(workbench({ technician: technician({ status }) }));
    expect(shown('ACTIVE')).toContain('data-section="availability"');
    expect(shown('REJECTED')).not.toContain('data-section="availability"');
  });

  it('the skills need both the revision key and the key of the list, and a status that allows it', () => {
    const keys = ['technician.skills.revise', 'trade.manage'];
    const shown = (permissions: readonly string[], status = 'REVIEW' as const): boolean =>
      body(workbench({ technician: technician({ status }) }), { permissions }).includes(
        'data-section="skills"',
      );
    expect(shown(keys)).toBe(true);
    expect(shown(keys.slice(0, 1))).toBe(false);
    expect(shown(keys.slice(1))).toBe(false);
    const early = body(workbench({ technician: technician({ status: 'PAYMENT_PENDING' }) }), {
      permissions: keys,
    });
    expect(early).not.toContain('data-section="skills"');
  });

  it('warns before every creation, a first try after a reload included, that the company may exist', () => {
    const markup = company(['contractor.create']);
    expect(markup).toContain('data-testid="company-may-exist"');
    expect(markup).toContain('before this page was reloaded, the company may already exist');
    expect(DUPLICATE_WARNING).toContain('before you create it again');
  });

  it('the link panel shows the whole address with the origin, and otherwise the path and where to open it', () => {
    const path = `/organization-invitations/accept#token=${'A'.repeat(43)}`;
    const view = {
      kind: 'shown',
      path,
      invitationId: BLOCK_ID,
      expiresAt: '2027-01-08T10:00:00.000Z',
    };
    const panel = (origin: string | undefined): string =>
      render(
        testServices().services,
        <LinkPanel
          view={view as Parameters<typeof LinkPanel>[0]['view']}
          contractorAppOrigin={origin}
          onDone={noop}
        />,
      );
    const whole = panel('https://contractor.example.test');
    expect(whole).toContain(`value="https://contractor.example.test${path}"`);
    expect(whole).not.toContain('data-testid="invitation-path-only"');
    // OD-SEC-H-S1-01: the server refuses the person who made the link
    expect(whole).toContain('You made this link, so you cannot use it yourself.');
    const alone = panel(undefined);
    expect(alone).toContain(`value="${path}"`);
    expect(alone).toContain('must be opened on the contractor app');
    expect(alone).not.toContain('http');
    // never a link the page itself could follow, prefetch or leave in the history
    for (const markup of [whole, alone]) expect(markup).not.toContain('href');
  });
});

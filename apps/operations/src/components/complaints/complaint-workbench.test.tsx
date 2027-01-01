import type { ComplaintResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import type { ClaimDeps } from '../../lib/claims/claim-api';
import { COMPLAINT_STATUSES } from '../../lib/complaints/complaint-api';
import { COMPLAINT_ID, complaint, incident } from '../../lib/complaints/fixtures';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { IncidentsOnly } from '../require-permission';
import { COMPLAINT_STEP_STATEMENT, ComplaintBody } from './complaint-workbench';

/**
 * The complaint workbench body for each complaint state (FIX-OPSW-009 Part 2 D-15), rendered to static
 * markup. What is not offered is absent from the markup. The reads, the refusals and the version
 * conflict are proved in the browser suite (`e2e/specs/complaints.spec.ts`).
 */
const noop = (): void => undefined;
const ME = '0c1d2e3f-4a5b-4c6d-8e7f-000000910901';

function body(
  data: ComplaintResponse,
  options: { stale?: boolean; permissions?: readonly string[] } = {},
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const deps = { drafts: services.drafts } as unknown as ClaimDeps;
  return render(
    services,
    <ShellContext.Provider
      value={{
        userId: ME,
        staleLists: options.stale,
        permissions: options.permissions ?? ['risk.complaint.read', 'risk.complaint.advance'],
      }}
    >
      <ComplaintBody
        complaint={data}
        context={{
          deps,
          scope: `complaints-${COMPLAINT_ID}`,
          onDone: noop,
          onRefetch: noop,
          onBlock: noop,
          onNotice: noop,
        }}
        notice={undefined}
      />
    </ShellContext.Provider>,
  );
}

const STEPS = [
  'complaint-triage',
  'complaint-investigate',
  'complaint-propose',
  'complaint-resolve',
  'complaint-close',
];
const has = (markup: string, action: string): boolean => markup.includes(`data-action="${action}"`);

describe('the step offered per complaint state (D-15; AC-1)', () => {
  it.each([
    ['OPEN', 'complaint-triage'],
    ['TRIAGED', 'complaint-investigate'],
    ['INVESTIGATING', 'complaint-propose'],
    ['RESOLUTION_PENDING', 'complaint-resolve'],
    ['RESOLVED', 'complaint-close'],
    ['CLOSED', undefined],
  ] as const)('%s offers %s and nothing else', (status, offered) => {
    const markup = body(complaint({ status }));
    for (const step of STEPS) expect(has(markup, step), step).toBe(step === offered);
    expect(markup.includes('data-testid="no-action"')).toBe(offered === undefined);
  });

  it('a reader without risk.complaint.advance is told so and offered nothing', () => {
    const markup = body(complaint({ status: 'OPEN' }), { permissions: ['risk.complaint.read'] });
    for (const step of STEPS) expect(has(markup, step), step).toBe(false);
    expect(markup).toContain('data-testid="not-your-action"');
  });

  it('a stale read switches the step off', () => {
    const markup = body(complaint({ status: 'OPEN' }), { stale: true });
    expect(markup).toMatch(/<button type="button" disabled="">Review and confirm: [^<]+<\/button>/);
  });
});

describe('the record and the no-consequence statements (OD-W6-15 placeholder)', () => {
  it('shows the subject kind, the category code and its list version; no text field', () => {
    const markup = body(complaint({ subject_kind: 'CONTRACTOR', category_code: 'FIXTURE_CODE' }));
    expect(markup).toContain('The contractor on it');
    expect(markup).toContain('Fixture code');
    expect(markup).toMatch(/Details for support.*<code>FIXTURE_CODE<\/code>.*Category list.*v1/s);
    // the whole reference, which the forms of this and the next pages ask for
    expect(markup).toMatch(
      /Work order reference<\/dt><dd[^>]*><code>[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}<\/code>/,
    );
    expect(markup).not.toContain('placeholder rule');
    expect(markup).not.toContain('<textarea');
  });

  it('every step statement says that no consequence follows', () => {
    for (const statement of Object.values(COMPLAINT_STEP_STATEMENT)) {
      expect(statement).toContain('no finding, outcome, block, suspension');
    }
  });

  it('no state offers a money, refund, block or suspension control', () => {
    for (const status of COMPLAINT_STATUSES) {
      const markup = body(complaint({ status }));
      expect(markup).not.toMatch(/data-action="[^"]*(refund|payout|block|suspend)/);
    }
  });
});

describe('the incident pages gate (D-13)', () => {
  it('mounts nothing without risk.incident.read', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    const markup = render(
      services,
      <ShellContext.Provider value={{ userId: ME, permissions: ['risk.complaint.read'] }}>
        <IncidentsOnly>
          <p>SCREEN {incident().incident_id}</p>
        </IncidentsOnly>
      </ShellContext.Provider>,
    );
    expect(markup).not.toContain('SCREEN');
  });
});

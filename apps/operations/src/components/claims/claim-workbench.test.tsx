import { describe, expect, it } from 'vitest';

import type { ClaimDeps } from '../../lib/claims/claim-api';
import { CLAIM_ID, INCIDENT_ID, WORK_ORDER_ID, detail } from '../../lib/claims/fixtures';
import type { ClaimRefusal } from '../../lib/claims/refusals';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { STEP_STATEMENT } from './claim-forms';
import { ClaimBody } from './claim-workbench';

/**
 * The claim workbench body for each claim state (FIX-OPSW-009 D-4, D-6), rendered to static markup.
 * What is not offered is absent from the markup. The reads, the step-up, the separations and the
 * version conflict are proved in the browser suite (`e2e/specs/claims.spec.ts`).
 */
const noop = (): void => undefined;
const ALL_KEYS = ['risk.claim.read', 'risk.claim.progress', 'risk.claim.decide'];
const ME = '0c1d2e3f-4a5b-4c6d-8e7f-000000900901';

function body(
  data: ReturnType<typeof detail>,
  options: {
    stale?: boolean;
    reading?: boolean;
    notice?: ClaimRefusal;
    permissions?: readonly string[];
  } = {},
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const deps = { drafts: services.drafts } as unknown as ClaimDeps;
  return render(
    services,
    <ShellContext.Provider
      value={{
        userId: ME,
        staleLists: options.stale,
        readingAgain: options.reading,
        permissions: options.permissions ?? ALL_KEYS,
      }}
    >
      <ClaimBody
        data={data}
        context={{
          deps,
          scope: `claims-${CLAIM_ID}`,
          onDone: noop,
          onRefetch: noop,
          onBlock: noop,
          onNotice: noop,
        }}
        notice={options.notice}
      />
    </ShellContext.Provider>,
  );
}

const ACTIONS = [
  'claim-evidence',
  'claim-review',
  'claim-decide',
  'claim-remediation',
  'claim-close',
  'claim-withdraw',
];
const has = (markup: string, action: string): boolean => markup.includes(`data-action="${action}"`);
const enabledConfirms = (markup: string): number =>
  [
    ...markup.matchAll(/<button type="button"( disabled="")?>Review and confirm: [^<]+<\/button>/g),
  ].filter((m) => m[1] === undefined).length;

describe('the actions offered per claim state (D-4; AC-1)', () => {
  it.each([
    ['OPEN', ['claim-evidence', 'claim-withdraw']],
    ['EVIDENCE_GATHERING', ['claim-evidence', 'claim-review', 'claim-withdraw']],
    ['REVIEW', ['claim-decide']],
    ['DECISION', ['claim-remediation']],
    ['REMEDIATION', ['claim-close']],
    ['CLOSED', []],
  ] as const)('%s offers %j and nothing else', (status, offered) => {
    const markup = body(detail({ status }));
    for (const action of ACTIONS) {
      expect(has(markup, action), action).toBe((offered as readonly string[]).includes(action));
    }
    expect(markup.includes('data-testid="no-action"')).toBe(offered.length === 0);
  });
});

describe('the payout hold and no remediation control (D-6; AC-2, OD-W6-16 placeholder)', () => {
  it.each(['OPEN', 'EVIDENCE_GATHERING', 'REVIEW', 'DECISION', 'REMEDIATION'] as const)(
    'a %s claim states that its work order payout is held',
    (status) => {
      const markup = body(detail({ status }));
      expect(markup).toContain('data-holds="true"');
      expect(markup).toContain('Any open claim holds it back.');
    },
  );

  it('a closed claim states that it no longer holds the payout', () => {
    const markup = body(
      detail({ status: 'CLOSED', outcome_code: 'UPHELD', outcome_policy_version: 'v1' }),
    );
    expect(markup).toContain('data-holds="false"');
    expect(markup).toContain('<code>UPHELD</code>');
  });

  it('shows no payout figure and no money, refund, credit or insurance control in any state', () => {
    for (const status of [
      'OPEN',
      'EVIDENCE_GATHERING',
      'REVIEW',
      'DECISION',
      'REMEDIATION',
      'CLOSED',
    ] as const) {
      const markup = body(detail({ status }));
      expect(markup).not.toMatch(
        /data-action="[^"]*(refund|credit|payout|insurance|rework|money)/i,
      );
      expect(markup).not.toMatch(/[$€£]\s?\d/);
    }
  });

  it('the remediation step says, before it is confirmed, that it records the step only', () => {
    expect(STEP_STATEMENT.remediation).toContain(
      'records only that the claim moved to its remediation step',
    );
    expect(STEP_STATEMENT.remediation).toContain(
      'No rework, refund, credit or insurance action exists on this screen',
    );
  });
});

describe('the record (OD-W8-06 A: identifiers and states only)', () => {
  it('shows references, steps and the state, never evidence content', () => {
    const data = {
      ...detail({ status: 'EVIDENCE_GATHERING', incident_id: INCIDENT_ID }),
      evidence: [
        {
          evidence_id: '0c1d2e3f-4a5b-4c6d-8e7f-000000900501',
          kind: 'WORK_ORDER' as const,
          reference_id: WORK_ORDER_ID,
          recorded_at: '2026-12-01T10:05:00.000Z',
        },
      ],
      steps: [
        {
          from: 'OPEN' as const,
          to: 'EVIDENCE_GATHERING' as const,
          at: '2026-12-01T10:05:00.000Z',
        },
      ],
    };
    const markup = body(data);
    expect(markup).toContain('data-testid="claim-status"');
    expect(markup).toContain('Gathering evidence');
    expect(markup).not.toContain('data-testid="evidence-none"');
    expect(markup).toContain('data-evidence=');
  });
});

describe('actions off while the read is stale or in flight (D-3)', () => {
  it('enables the confirm buttons on a current read', () => {
    expect(enabledConfirms(body(detail({ status: 'DECISION' })))).toBeGreaterThan(0);
  });

  it.each([
    ['a failed re-read or offline', { stale: true }],
    ['a read in flight', { reading: true }],
  ] as const)('switches every confirm off on %s', (_, options) => {
    const markup = body(detail({ status: 'DECISION' }), options);
    expect(markup).toContain('Review and confirm');
    expect(enabledConfirms(markup)).toBe(0);
  });
});

describe('the actions by the person’s keys (D-4)', () => {
  it('a reader alone is offered nothing and told why; a decider is offered the decision only', () => {
    const read = body(detail({ status: 'REVIEW' }), { permissions: ['risk.claim.read'] });
    expect(read).not.toContain('data-action=');
    expect(read).toContain('Your account cannot act on a claim in this state.');
    expect(read).not.toContain('data-testid="no-action"');
    const progress = body(detail({ status: 'EVIDENCE_GATHERING' }), {
      permissions: ['risk.claim.read', 'risk.claim.decide'],
    });
    expect(progress).not.toContain('data-action=');
    const decide = body(detail({ status: 'REVIEW' }), {
      permissions: ['risk.claim.read', 'risk.claim.decide'],
    });
    expect(has(decide, 'claim-decide')).toBe(true);
    expect(decide).not.toContain('not-your-action');
  });
});

it('shows the whole work order reference, which the forms for a complaint or an incident ask for', () => {
  const claim = detail({ status: 'OPEN' });
  expect(body(claim)).toMatch(
    new RegExp(`Details for support.*<code>${WORK_ORDER_ID}</code>`, 's'),
  );
});

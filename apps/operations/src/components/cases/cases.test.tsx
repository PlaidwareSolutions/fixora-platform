import type { OpsCaseViewResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_REVIEW_PERMISSION,
  DISPATCH_EXCEPTION_PERMISSION,
  INCIDENT_READ_PERMISSION,
  OPS_CASE_ASSIGN_PERMISSION,
  OPS_CASE_CLOSE_PERMISSION,
  OPS_CASE_ESCALATE_PERMISSION,
  OPS_CASE_NOTE_PERMISSION,
  OPS_CASE_READ_PERMISSION,
  OPS_CASE_RESOLVE_PERMISSION,
  STAFF_USER_READ_PERMISSION,
} from '../../lib/access';
import type { CaseDeps, StaffMember } from '../../lib/cases/case-api';
import { type CaseState, caseOffer, noteValid } from '../../lib/cases/offer';
import type { CaseRead } from '../../lib/cases/use-case-data';
import { ShellContext, type ShellState } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { CasesOnly } from '../require-permission';
import { type CaseContext, staffLabel } from './case-forms';
import {
  CaseActions,
  CaseFacts,
  CaseAssignments,
  CaseEscalations,
  CaseNotes,
  CaseUrgency,
} from './case-workspace';

/**
 * The case workspace (FIX-OPSW-010 D-1 to D-7), rendered to static markup: it shows exactly the
 * server's answer, offers each command only where the key and the state allow it, keeps a note as
 * text, and switches every command off while the case cannot be trusted.
 */

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const THIRD = '33333333-3333-4333-8333-333333333333';
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const ALL = [
  OPS_CASE_READ_PERMISSION,
  OPS_CASE_ASSIGN_PERMISSION,
  OPS_CASE_ESCALATE_PERMISSION,
  OPS_CASE_NOTE_PERMISSION,
  OPS_CASE_RESOLVE_PERMISSION,
  OPS_CASE_CLOSE_PERMISSION,
  STAFF_USER_READ_PERMISSION,
];
const STATES: readonly CaseState[] = [
  'OPEN',
  'ASSIGNED',
  'IN_PROGRESS',
  'WAITING_EXTERNAL',
  'WAITING_CUSTOMER',
  'ESCALATED',
  'RESOLVED',
  'CLOSED',
];

const viewOf = (state: CaseState, assignee: string | null = null): OpsCaseViewResponse => ({
  case: {
    id: CASE_ID,
    case_kind: 'DISPATCH',
    subject_type: 'SERVICE_REQUEST',
    subject_id: '00000301-0000-4000-8000-000000000000',
    ops_queue_id: '00000701-0000-4000-8000-000000000000',
    state,
    state_changed_at: '2026-12-01T10:00:00.000Z',
    opened_at: '2026-12-01T09:00:00.000Z',
    version: 5,
  },
  current_assignment:
    assignee === null
      ? null
      : {
          id: '00000901-0000-4000-8000-000000000000',
          assignee_user_id: assignee,
          assigned_by_user_id: OTHER,
          assigned_at: '2026-12-01T09:30:00.000Z',
          ended_at: null,
        },
  assignments:
    assignee === null
      ? []
      : [
          {
            id: '00000900-0000-4000-8000-000000000000',
            assignee_user_id: THIRD,
            assigned_by_user_id: THIRD,
            assigned_at: '2026-12-01T09:10:00.000Z',
            ended_at: '2026-12-01T09:30:00.000Z',
          },
          {
            id: '00000901-0000-4000-8000-000000000000',
            assignee_user_id: assignee,
            assigned_by_user_id: OTHER,
            assigned_at: '2026-12-01T09:30:00.000Z',
            ended_at: null,
          },
        ],
  escalations: [],
  notes: [],
});

const member = (id: string, role: string): StaffMember => ({
  user_id: id,
  status: 'ACTIVE',
  status_changed_at: '2026-11-01T00:00:00.000Z',
  created_at: '2026-11-01T00:00:00.000Z',
  erased: false,
  version: 1,
  role_assignments: [
    {
      role_assignment_id: '00000a01-0000-4000-8000-000000000000',
      role_key: role,
      role_kind: 'staff',
      scope: { type: 'platform' },
      assigned_at: '2026-11-01T00:00:00.000Z',
    },
  ],
});
const MINE = member(ME, 'ops_agent');
const STAFF = [MINE, member(OTHER, 'ops_agent'), member(THIRD, 'platform_admin')];
const staffReady: CaseRead<readonly StaffMember[]> = {
  state: { phase: 'ready', data: STAFF },
  refresh: () => undefined,
  busy: false,
  offline: false,
};

function markupOf(tree: React.ReactNode, shell: ShellState = {}, drafts?: Record<string, string>) {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  for (const [key, value] of Object.entries(drafts ?? {})) services.drafts.set(key, value);
  return {
    services,
    markup: render(
      services,
      <ShellContext.Provider value={{ userId: ME, permissions: ALL, ...shell }}>
        {tree}
      </ShellContext.Provider>,
    ),
  };
}

const contextOf = (services: { drafts: unknown }, version = 5): CaseContext => ({
  deps: { drafts: services.drafts } as unknown as CaseDeps,
  caseId: CASE_ID,
  version,
  userId: ME,
  onDone: () => undefined,
  onRefusal: (): void => undefined,
});

function actionsMarkup(
  view: OpsCaseViewResponse,
  options: {
    readonly permissions?: readonly string[];
    readonly shell?: ShellState;
    readonly drafts?: Record<string, string>;
    readonly staff?: CaseRead<readonly StaffMember[]>;
  } = {},
): string {
  const permissions = options.permissions ?? ALL;
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  for (const [key, value] of Object.entries(options.drafts ?? {})) services.drafts.set(key, value);
  return render(
    services,
    <ShellContext.Provider value={{ userId: ME, permissions, ...options.shell }}>
      <CaseActions
        offer={caseOffer(view, permissions, ME)}
        context={contextOf(services)}
        staff={options.staff ?? staffReady}
        currentAssignee={view.current_assignment?.assignee_user_id}
      />
    </ShellContext.Provider>,
  );
}

const offered = (markup: string): string[] =>
  [...markup.matchAll(/data-action="([a-z]+)"/g)].map((m) => m[1] ?? '');

/** What the workspace shows of the case itself, in its columns. */
const CaseDetails = (props: Parameters<typeof CaseFacts>[0]) => (
  <>
    <CaseFacts {...props} />
    <CaseNotes {...props} />
    <CaseAssignments {...props} />
    <CaseEscalations {...props} />
  </>
);

describe('which commands are offered (D-2): the key and the state the server answered', () => {
  it.each(STATES)('in %s, with every key, held by another person', (state) => {
    const offer = caseOffer(viewOf(state, OTHER), ALL, ME);
    const working = state !== 'RESOLVED' && state !== 'CLOSED';
    expect(offer.take).toBe(working);
    expect(offer.assign).toBe(working);
    expect(offer.escalate).toBe(working && state !== 'ESCALATED');
    expect(offer.note).toBe(state !== 'CLOSED');
    expect(offer.resolve).toBe(working && state !== 'OPEN');
    expect(offer.close).toBe(state === 'RESOLVED');
  });

  it('never offers Take on a case that is already the person’s (FIX-OPSW-002 low 4)', () => {
    expect(caseOffer(viewOf('ASSIGNED', ME), ALL, ME).take).toBe(false);
    expect(caseOffer(viewOf('ASSIGNED', OTHER), ALL, ME).take).toBe(true);
    expect(caseOffer(viewOf('ASSIGNED', OTHER), ALL, undefined).take).toBe(false);
  });

  it('never offers Resolve on a case nobody holds (OPERATIONS_CASE_NOT_TAKEN)', () => {
    expect(caseOffer(viewOf('ESCALATED', null), ALL, ME).resolve).toBe(false);
    expect(caseOffer(viewOf('ESCALATED', OTHER), ALL, ME).resolve).toBe(true);
  });

  it.each([
    [OPS_CASE_ASSIGN_PERMISSION, ['take', 'assign']],
    [OPS_CASE_ESCALATE_PERMISSION, ['escalate']],
    [OPS_CASE_NOTE_PERMISSION, ['note']],
    [OPS_CASE_RESOLVE_PERMISSION, ['resolve']],
  ] as const)('without %s, %j is not offered', (key, actions) => {
    const without = ALL.filter((k) => k !== key);
    const markup = actionsMarkup(viewOf('IN_PROGRESS', OTHER), { permissions: without });
    for (const action of actions) expect(offered(markup)).not.toContain(action);
    expect(offered(actionsMarkup(viewOf('IN_PROGRESS', OTHER)))).toEqual(
      expect.arrayContaining([...actions]),
    );
  });

  it('without ops-case.close, Close is not offered on a RESOLVED case', () => {
    expect(offered(actionsMarkup(viewOf('RESOLVED', OTHER)))).toEqual(['note', 'close']);
    expect(
      offered(
        actionsMarkup(viewOf('RESOLVED', OTHER), {
          permissions: ALL.filter((k) => k !== OPS_CASE_CLOSE_PERMISSION),
        }),
      ),
    ).toEqual(['note']);
  });

  it('a CLOSED case offers nothing and says so', () => {
    const markup = actionsMarkup(viewOf('CLOSED', OTHER));
    expect(offered(markup)).toEqual([]);
    expect(markup).toContain('No action is open to you');
  });

  it('with ops-case.assign but no user.read: Take only, and the reason there is no picker', () => {
    const markup = actionsMarkup(viewOf('OPEN'), {
      permissions: ALL.filter((k) => k !== STAFF_USER_READ_PERMISSION),
    });
    expect(offered(markup)).toContain('take');
    expect(offered(markup)).not.toContain('assign');
    expect(markup).toContain('data-testid="assign-needs-staff-read"');
  });

  it('every command is off while the case is stale, offline or being read again (D-4)', () => {
    for (const shell of [{ staleLists: true }, { readingAgain: true }]) {
      const markup = actionsMarkup(viewOf('IN_PROGRESS', OTHER), { shell });
      const buttons = [
        ...markup.matchAll(/<button type="button"( disabled="")?>Review and confirm: /g),
      ];
      expect(buttons.length).toBeGreaterThan(0);
      expect(buttons.every((m) => m[1] !== undefined)).toBe(true);
    }
  });
});

describe('the forms (D-2)', () => {
  const NOTE_KEY = `case-${CASE_ID}:note-text`;
  const noteButton = (markup: string): string => {
    const at = markup.indexOf('data-action="note"');
    const section = markup.slice(at, markup.indexOf('</section>', at));
    return /<button type="button"( disabled="")?>Review and confirm: /.exec(section)?.[1] ?? 'on';
  };

  it('a note is free text of 1 to 4000 characters with one that is not whitespace', () => {
    expect(noteValid('')).toBe(false);
    expect(noteValid(' \n\t ')).toBe(false);
    expect(noteValid(' x ')).toBe(true);
    expect(noteValid('x'.repeat(4000))).toBe(true);
    expect(noteValid('x'.repeat(4001))).toBe(false);
    // the server's rule counts code points and refuses control characters but tab, LF and CR
    expect(noteValid('😀'.repeat(4000))).toBe(true);
    expect(noteValid('a\tb\r\nc')).toBe(true);
    expect(noteValid('a\u000bb')).toBe(false);
    expect(noteValid('a\u0000b')).toBe(false);
  });

  it('the note form is off for only whitespace, on for text, and shows the kept draft', () => {
    const blank = actionsMarkup(viewOf('OPEN'), { drafts: { [NOTE_KEY]: '   ' } });
    expect(noteButton(blank)).toBe(' disabled=""');
    const typed = actionsMarkup(viewOf('OPEN'), { drafts: { [NOTE_KEY]: 'Kept <b>draft</b>' } });
    expect(noteButton(typed)).toBe('on');
    expect(typed).toContain('Kept &lt;b&gt;draft&lt;/b&gt;</textarea>');
  });

  it('the picker lists the staff the server answered, without the current assignee', () => {
    const markup = actionsMarkup(viewOf('ASSIGNED', OTHER));
    const options = [...markup.matchAll(/<option value="([0-9a-f-]+)"/g)].map((m) => m[1]);
    expect(options).toEqual([ME, THIRD]);
    expect(markup).toContain(`>${staffLabel(MINE, ME)}</option>`);
    expect(staffLabel(MINE, ME)).toBe('11111111 (you): Ops agent');
  });

  it('a failed staff read leaves the picker empty and says why', () => {
    const failed: CaseRead<readonly StaffMember[]> = {
      ...staffReady,
      state: { phase: 'failed', refusal: { id: 'forbidden', effect: 'keep', reference: 'r' } },
    };
    const markup = actionsMarkup(viewOf('ASSIGNED', OTHER), { staff: failed });
    expect(markup).toContain('data-testid="staff-failed"');
    expect([...markup.matchAll(/<option value="[0-9a-f-]+"/g)]).toHaveLength(0);
  });

  it('escalation offers exactly the approved list', () => {
    const markup = actionsMarkup(viewOf('OPEN'));
    const at = markup.indexOf('data-action="escalate"');
    const section = markup.slice(at, markup.indexOf('</section>', at));
    const codes = [...section.matchAll(/<option value="([A-Z_]+)"/g)].map((m) => m[1]);
    expect(codes).toEqual([
      'SAFETY_CONCERN',
      'CUSTOMER_COMPLAINT',
      'PAYMENT_ISSUE',
      'TECHNICAL_FAULT',
      'POLICY_QUESTION',
      'DEADLINE_AT_RISK',
      'NEEDS_ADMINISTRATOR',
    ]);
  });
});

describe('the case as answered (D-1, D-7)', () => {
  it('shows the state, holder, history, escalations and notes, a note as text', () => {
    const view: OpsCaseViewResponse = {
      ...viewOf('ESCALATED', ME),
      escalations: [
        {
          id: '00000b01-0000-4000-8000-000000000000',
          escalated_by_user_id: OTHER,
          reason_code: 'SAFETY_CONCERN',
          escalated_at: '2026-12-01T09:40:00.000Z',
        },
      ],
      notes: [
        {
          id: '00000c01-0000-4000-8000-000000000000',
          author_user_id: OTHER,
          body_text: '<img src=x onerror=alert(1)> called the customer',
          written_at: '2026-12-01T09:50:00.000Z',
        },
      ],
    };
    const { markup } = markupOf(<CaseDetails view={view} userId={ME} />);
    expect(markup).toContain('data-testid="case-state">Escalated<');
    expect(markup).toContain('data-testid="case-assignee">11111111 (you)<');
    expect(markup.match(/<tr role="row"><td/g)).toHaveLength(2);
    expect(markup).toContain('<li>Safety concern, by ');
    // the code is among the details for support, folded away
    expect(markup.split('<details')[1]).toContain('<code>SAFETY_CONCERN</code>');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt; called the customer');
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain(view.case.subject_id);
  });

  it('links a case about a service request to the request, for a holder of that page’s key only', () => {
    const request = '00000a81-0000-4000-8000-000000000000';
    const base = viewOf('OPEN');
    const facts = (type: string, permissions: readonly string[]): string =>
      markupOf(
        <CaseDetails
          view={{ ...base, case: { ...base.case, subject_type: type, subject_id: request } }}
          userId={ME}
        />,
        { permissions },
      ).markup;
    expect(facts('SERVICE_REQUEST', [DISPATCH_EXCEPTION_PERMISSION])).toContain(
      `<a data-testid="request-link" href="/ops/dispatch/${request}">Open the request</a>`,
    );
    expect(facts('SERVICE_REQUEST', [])).not.toContain('request-link');
    expect(facts('CLAIM', [DISPATCH_EXCEPTION_PERMISSION])).not.toContain('request-link');
  });

  it('links a claim case to its claim workbench, and no other case (FIX-OPSW-009 D-10)', () => {
    const claim = '00000a71-0000-4000-8000-000000000000';
    const base = viewOf('OPEN');
    const view: OpsCaseViewResponse = {
      ...base,
      case: {
        ...base.case,
        case_kind: 'COMPLAINT_CLAIM',
        subject_type: 'CLAIM',
        subject_id: claim,
      },
    };
    expect(markupOf(<CaseDetails view={view} userId={ME} />).markup).toContain(
      `<a data-testid="claim-link" href="/ops/claims/${claim}">Open the claim</a>`,
    );
    expect(markupOf(<CaseDetails view={base} userId={ME} />).markup).not.toContain('claim-link');
  });

  it('links a COMPLAINT case to its complaint workbench, a route and no call (FIX-OPSW-009 Part 2 D-18)', () => {
    const complaintId = '0c1d2e3f-4a5b-4c6d-8e7f-000000910101';
    const base = viewOf('OPEN');
    const view: OpsCaseViewResponse = {
      ...base,
      case: {
        ...base.case,
        case_kind: 'COMPLAINT_CLAIM',
        subject_type: 'COMPLAINT',
        subject_id: complaintId,
      },
    };
    expect(markupOf(<CaseDetails view={view} userId={ME} />).markup).toContain(
      `<a data-testid="complaint-link" href="/ops/complaints/${complaintId}">Open the complaint</a>`,
    );
    expect(markupOf(<CaseDetails view={base} userId={ME} />).markup).not.toContain(
      'complaint-link',
    );
  });

  it.each([
    ['TECHNICIAN', '/ops/credentials/', 'Open the technician'],
    ['CONTRACTOR', '/ops/credentials/companies/', 'Open the company'],
  ] as const)(
    'links a %s case to its credentials for a holder of that page’s key only (G-OPS-006-2)',
    (type, path, words) => {
      const subject = '0c1d2e3f-4a5b-4c6d-8e7f-000000910301';
      const base = viewOf('OPEN');
      const view: OpsCaseViewResponse = {
        ...base,
        case: { ...base.case, case_kind: 'CREDENTIAL', subject_type: type, subject_id: subject },
      };
      const facts = (permissions: readonly string[]): string =>
        markupOf(<CaseDetails view={view} userId={ME} />, { permissions }).markup;
      expect(facts([CREDENTIAL_REVIEW_PERMISSION])).toContain(
        `<a data-testid="credentials-link" href="${path}${subject}">${words}</a>`,
      );
      expect(facts([])).not.toContain('credentials-link');
    },
  );

  it('links an INCIDENT case to its incident, a route and no call (G-OPS-004-9)', () => {
    const incidentId = '0c1d2e3f-4a5b-4c6d-8e7f-000000910201';
    const base = viewOf('OPEN');
    const view: OpsCaseViewResponse = {
      ...base,
      case: { ...base.case, case_kind: 'SAFETY', subject_type: 'INCIDENT', subject_id: incidentId },
    };
    const facts = (permissions: readonly string[], shown = view): string =>
      markupOf(<CaseDetails view={shown} userId={ME} />, { permissions }).markup;
    const reader = facts([...ALL, INCIDENT_READ_PERMISSION]);
    expect(reader).toContain(
      `<a data-testid="incident-link" href="/ops/incidents/${incidentId}">Open the incident</a>`,
    );
    expect(reader).not.toContain('incident-no-access');
    // an operations agent may assign the case, not open the incident (G-OPS-004-10 D-12)
    const agent = facts(ALL);
    expect(agent).toContain(
      'Your account cannot open this incident. Under &#x27;Assign to a staff member&#x27;, choose a person marked Platform admin, and tell them yourself: no message is sent.',
    );
    // the words are the ones on the form and in its list
    expect(staffLabel(member(OTHER, 'platform_admin'), ME)).toMatch(/: Platform admin$/);
    // only where the form is there: not without the key to assign or to read staff, nor once it ended
    for (const missing of [OPS_CASE_ASSIGN_PERMISSION, STAFF_USER_READ_PERMISSION]) {
      const without = facts(ALL.filter((key) => key !== missing));
      expect(without, missing).not.toContain('incident-');
    }
    for (const state of ['RESOLVED', 'CLOSED'] as const) {
      expect(facts(ALL, { ...view, case: { ...view.case, state } }), state).not.toContain(
        'incident-',
      );
    }
    expect(agent).not.toContain('incident-link');
    expect(facts(ALL, base)).not.toContain('incident-');
  });

  it('marks a case about an open incident in words, and no other case (G-OPS-004-10 D-1)', () => {
    const about = (subject_type: string, state: CaseState): string => {
      const base = viewOf(state);
      return markupOf(<CaseUrgency view={{ ...base, case: { ...base.case, subject_type } }} />)
        .markup;
    };
    for (const state of STATES) {
      const ended = state === 'RESOLVED' || state === 'CLOSED';
      expect(about('INCIDENT', state).includes('Urgent: incident'), state).toBe(!ended);
      expect(about('WORK_ORDER', state), state).toBe('');
    }
  });

  it('links a PAYMENT and a PAYOUT case to its own page, a route and no call (FIX-OPSW-008 D-1)', () => {
    const subject = '0c1d2e3f-4a5b-4c6d-8e7f-000000800101';
    const base = viewOf('OPEN');
    for (const [type, href] of [
      ['PAYMENT', `/ops/payments/${subject}`],
      ['PAYOUT', `/ops/payments/payouts/${subject}`],
    ] as const) {
      const view: OpsCaseViewResponse = {
        ...base,
        case: { ...base.case, case_kind: 'PAYMENT', subject_type: type, subject_id: subject },
      };
      expect(markupOf(<CaseDetails view={view} userId={ME} />).markup).toContain(
        `<a data-testid="payment-link" href="${href}">`,
      );
    }
    expect(markupOf(<CaseDetails view={base} userId={ME} />).markup).not.toContain('payment-link');
  });

  it('a case that was never escalated says so among its facts, without a section of its own', () => {
    const { markup } = markupOf(<CaseDetails view={viewOf('OPEN')} userId={ME} />);
    expect(markup).toContain('<dt>Escalated</dt><dd>No</dd>');
    expect(markup).not.toContain('data-section="escalations"');
    expect(markup).not.toMatch(/G-OPS/);
  });

  it('says that the work moves cannot be recorded yet in the states they would apply (G-OPSW-010-1)', () => {
    expect(markupOf(<CaseDetails view={viewOf('IN_PROGRESS', ME)} userId={ME} />).markup).toContain(
      'data-testid="no-work-moves"',
    );
    expect(markupOf(<CaseDetails view={viewOf('OPEN')} userId={ME} />).markup).not.toContain(
      'data-testid="no-work-moves"',
    );
  });

  it('the page gate refuses without ops-case.read and mounts nothing', () => {
    const refused = markupOf(
      <CasesOnly>
        <p>SCREEN</p>
      </CasesOnly>,
      { permissions: [CREDENTIAL_REVIEW_PERMISSION] },
    ).markup;
    expect(refused).toContain('data-state="forbidden"');
    expect(refused).not.toContain('SCREEN');
    expect(
      markupOf(
        <CasesOnly>
          <p>SCREEN</p>
        </CasesOnly>,
        { permissions: [OPS_CASE_READ_PERMISSION] },
      ).markup,
    ).toContain('SCREEN');
  });
});

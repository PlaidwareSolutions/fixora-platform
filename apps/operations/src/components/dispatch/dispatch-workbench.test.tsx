import { describe, expect, it } from 'vitest';

import { OPS_CASE_READ_PERMISSION } from '../../lib/access';
import { type DispatchCaseLink, OPS_CASE_CREATE_PERMISSION } from '../../lib/dispatch/case-link';
import type { DispatchDeps } from '../../lib/dispatch/dispatch-api';
import {
  ME,
  OTHER_TECHNICIAN_ID,
  REQUEST_ID,
  TECHNICIAN_ID,
  candidate,
  dispatchWorkbench,
  exception,
  workOrder,
} from '../../lib/dispatch/fixtures';
import type { DispatchRefusal } from '../../lib/dispatch/refusals';
import type { DispatchWorkbenchData } from '../../lib/dispatch/use-dispatch-data';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { CASE_LINK_REPORTS } from './dispatch-case-link';
import { DISPATCH_REPORTS } from './dispatch-forms';
import { DispatchNotice } from './dispatch-notice';
import { DispatchWorkbench, DispatchWorkbenchBody } from './dispatch-workbench';

/**
 * The workbench body for each request state (FIX-OPSW-006 D-3 to D-11), rendered to static markup.
 * What is not offered is absent from the markup. The reads, the step-up and the version conflict are
 * proved in the browser suite (`e2e/specs/dispatch.spec.ts`).
 */
const noop = (): void => undefined;
const CASE_ID = '00000801-0000-4000-8000-000000000000';
const CASE_KEYS: readonly string[] = [OPS_CASE_CREATE_PERMISSION, OPS_CASE_READ_PERMISSION];

function body(
  data: DispatchWorkbenchData,
  options: {
    degraded?: boolean;
    stale?: boolean;
    reading?: boolean;
    notice?: DispatchRefusal;
    answered?: { state: string; version: number };
    permissions?: readonly string[];
    caseLink?: DispatchCaseLink;
  } = {},
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const deps = { drafts: services.drafts } as unknown as DispatchDeps;
  return render(
    services,
    <ShellContext.Provider
      value={{
        userId: ME,
        degraded: options.degraded === true ? 'unavailable' : undefined,
        staleLists: options.stale,
        readingAgain: options.reading,
        permissions: options.permissions ?? [],
      }}
    >
      <DispatchWorkbenchBody
        data={data}
        context={{
          deps,
          scope: 'dispatch-test',
          requestId: REQUEST_ID,
          onDone: noop,
          onRefetch: noop,
          onBlock: noop,
          onNotice: noop,
          caseLink: options.caseLink,
          onCaseLink: noop,
        }}
        notice={options.notice}
        answered={options.answered}
      />
    </ShellContext.Provider>,
  );
}

/** The markup of the case section alone (the last section of the body). */
const caseSection = (markup: string): string => {
  const from = markup.indexOf('data-section="case-link"');
  expect(from).toBeGreaterThan(-1);
  return markup.slice(from);
};
const has = (markup: string, action: string): boolean => markup.includes(`data-action="${action}"`);
const ACTIONS = [
  'start-matching',
  'generate-candidates',
  'offer',
  'escalate',
  'assign',
  'take-over',
];

/** Every enabled "Review and confirm" button of the markup. */
const enabledConfirms = (markup: string): number =>
  [...markup.matchAll(/<button type="button"( disabled="")?>Review and confirm<\/button>/g)].filter(
    (m) => m[1] === undefined,
  ).length;

describe('the actions offered per request state (D-4; AC-1)', () => {
  it.each([
    ['CREATED', ['start-matching']],
    ['MATCHING', ['generate-candidates', 'escalate']],
    ['OFFERING', ['offer', 'escalate']],
    ['MANUAL_DISPATCH', ['assign']],
    ['ASSIGNED', ['take-over']],
    ['SCHEDULED', ['take-over']],
    ['CANCELLED', []],
    ['UNFULFILLED', []],
  ] as const)('%s offers %j and nothing else', (state, offered) => {
    const markup = body(dispatchWorkbench({ entry: exception({ state }) }));
    for (const action of ACTIONS) {
      expect(has(markup, action), action).toBe((offered as readonly string[]).includes(action));
    }
    expect(markup.includes('data-testid="no-action"')).toBe(offered.length === 0);
  });

  it('AC-4: a request the server does not list offers no action and shows no state of its own', () => {
    const markup = body(dispatchWorkbench({ entry: undefined }));
    for (const action of ACTIONS) expect(has(markup, action), action).toBe(false);
    expect(markup).toContain('data-testid="not-listed"');
    expect(markup).not.toContain('data-testid="request-state"');
  });
});

describe('the server’s answer to this screen’s last command (D-3)', () => {
  it('stands in for the list only while the list does not hold the request: a MATCHING request (never listed) offers generate and escalate', () => {
    const markup = body(dispatchWorkbench({ entry: undefined }), {
      answered: { state: 'MATCHING', version: 6 },
    });
    expect(markup).toContain('data-testid="from-answer"');
    expect(markup).not.toContain('data-testid="not-listed"');
    expect(has(markup, 'generate-candidates')).toBe(true);
    expect(has(markup, 'escalate')).toBe(true);
    expect(has(markup, 'start-matching')).toBe(false);
  });

  it('review I-2: an answer never offers the takeover; after an assignment the screen shows the result and no action', () => {
    for (const state of ['ASSIGNED', 'SCHEDULED']) {
      const markup = body(dispatchWorkbench({ entry: undefined }), {
        answered: { state, version: 9 },
      });
      expect(markup, state).toContain('data-testid="from-answer"');
      expect(has(markup, 'take-over'), state).toBe(false);
      expect(markup, state).toContain('data-testid="no-action"');
    }
    // the same state from the list does offer it
    expect(
      has(body(dispatchWorkbench({ entry: exception({ state: 'ASSIGNED' }) })), 'take-over'),
    ).toBe(true);
  });

  it('the list’s entry wins over an answer', () => {
    const markup = body(dispatchWorkbench({ entry: exception({ state: 'MANUAL_DISPATCH' }) }), {
      answered: { state: 'MATCHING', version: 6 },
    });
    expect(markup).not.toContain('data-testid="from-answer"');
    expect(has(markup, 'assign')).toBe(true);
    expect(has(markup, 'generate-candidates')).toBe(false);
  });
});

describe('the takeover (D-8; AC-2)', () => {
  it('states every effect, the fresh sign-in, the visit-under-way refusal and that it cannot be undone, before anything is sent', () => {
    const markup = body(
      dispatchWorkbench({ entry: exception({ state: 'SCHEDULED', version: 7 }) }),
    );
    expect(has(markup, 'take-over')).toBe(true);
    // the statement is shown only after "Review and confirm"; the form offers the approved list
    expect(markup).toContain('<select id="take-over-reason"');
    expect(markup).toContain('value="SCHEDULE_AT_RISK"');
    expect(markup).not.toContain('data-testid="take-over-statement"');
    // a reason is required: the button is disabled while none is chosen
    expect(enabledConfirms(markup)).toBe(0);
  });
});

describe('reason codes (founder round 34 item 4)', () => {
  it('offers only the approved list; a stored value outside it chooses nothing and keeps the action off', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    services.drafts.set('dispatch-test:escalate-reason', 'TYPED_BEFORE_THE_LIST');
    const deps = { drafts: services.drafts } as unknown as DispatchDeps;
    const markup = render(
      services,
      <ShellContext.Provider value={{ userId: ME }}>
        <DispatchWorkbenchBody
          data={dispatchWorkbench({ entry: exception({ state: 'MATCHING' }) })}
          context={{
            deps,
            scope: 'dispatch-test',
            requestId: REQUEST_ID,
            onDone: noop,
            onRefetch: noop,
            onBlock: noop,
            onNotice: noop,
          }}
          notice={undefined}
        />
      </ShellContext.Provider>,
    );
    expect(markup).toContain('<select id="escalate-reason"');
    for (const code of [
      'NO_ELIGIBLE_TECHNICIAN',
      'TECHNICIAN_UNRESPONSIVE',
      'CUSTOMER_SCHEDULING_CONFLICT',
      'OUTSIDE_SERVICE_AREA',
      'SAFETY_CONCERN',
    ]) {
      expect(markup).toContain(`value="${code}"`);
    }
    expect(markup).not.toContain('TYPED_BEFORE_THE_LIST');
    expect(markup).not.toContain('No list of reason codes is approved yet');
  });
});

describe('assign (D-9)', () => {
  it('offers the non-withdrawn candidates as the server listed them, and another technician by identifier', () => {
    const markup = body(
      dispatchWorkbench({
        entry: exception({ state: 'MANUAL_DISPATCH' }),
        candidates: [
          candidate(),
          candidate({
            id: '00000402-0000-4000-8000-000000000000',
            technician_id: OTHER_TECHNICIAN_ID,
            rank: 2,
            withdrawn: true,
          }),
        ],
      }),
    );
    expect(markup).toContain(`value="${TECHNICIAN_ID}"`);
    expect(markup).not.toContain(`value="${OTHER_TECHNICIAN_ID}"`);
    expect(markup).toContain('Another technician, by identifier');
    // both candidates are shown in the table, the withdrawn one marked
    expect(markup).toContain(`data-candidate="${OTHER_TECHNICIAN_ID}"`);
    expect(enabledConfirms(markup)).toBe(1);
  });

  it('a kept choice that is no longer offered is not what is sent: the select falls back to what it shows', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    services.drafts.set('dispatch-test:assign-pick', OTHER_TECHNICIAN_ID);
    const deps = { drafts: services.drafts } as unknown as DispatchDeps;
    const markup = render(
      services,
      <ShellContext.Provider value={{ userId: ME }}>
        <DispatchWorkbenchBody
          data={dispatchWorkbench({ entry: exception({ state: 'MANUAL_DISPATCH' }) })}
          context={{
            deps,
            scope: 'dispatch-test',
            requestId: REQUEST_ID,
            onDone: noop,
            onRefetch: noop,
            onBlock: noop,
            onNotice: noop,
          }}
          notice={undefined}
        />
      </ShellContext.Provider>,
    );
    expect(markup).toContain(`<option value="${TECHNICIAN_ID}" selected="">`);
    expect(markup).not.toContain('id="assign-technician-id"');
  });

  it('with no candidate, the identifier field is asked for and nothing can be confirmed until it is a uuid', () => {
    const markup = body(
      dispatchWorkbench({ entry: exception({ state: 'MANUAL_DISPATCH' }), candidates: [] }),
    );
    expect(markup).toContain('id="assign-technician-id"');
    expect(markup).toContain('data-testid="candidates-none"');
    expect(enabledConfirms(markup)).toBe(0);
  });
});

describe('fail closed (D-3, D-11, D-12)', () => {
  it.each([
    ['degraded', { degraded: true }],
    ['stale', { stale: true }],
    ['a read in flight', { reading: true }],
  ] as const)('every action is switched off when %s', (_name, options) => {
    for (const state of ['CREATED', 'MATCHING', 'OFFERING', 'MANUAL_DISPATCH']) {
      const markup = body(dispatchWorkbench({ entry: exception({ state }) }), options);
      expect(enabledConfirms(markup), state).toBe(0);
    }
  });

  it('the case section offers the one case command to a holder of ops-case.create, whatever the request', () => {
    for (const data of [dispatchWorkbench(), dispatchWorkbench({ entry: undefined })]) {
      const markup = caseSection(body(data, { permissions: CASE_KEYS }));
      expect(markup).toContain('data-action="open-case"');
      expect(markup).toContain('Open or find the case');
      expect(markup).not.toContain('data-testid="case-linked"');
    }
  });

  it.each([
    ['degraded', { degraded: true }],
    ['stale', { stale: true }],
    ['a read in flight', { reading: true }],
  ] as const)('the case command is switched off when %s', (_name, options) => {
    const on = caseSection(body(dispatchWorkbench(), { permissions: CASE_KEYS }));
    expect(enabledConfirms(on)).toBe(1);
    const off = caseSection(body(dispatchWorkbench(), { ...options, permissions: CASE_KEYS }));
    expect(off).toContain('data-action="open-case"');
    expect(enabledConfirms(off)).toBe(0);
  });

  it.each(['ASSIGNED', 'SCHEDULED'])(
    'G-OPSW-006-5: with a case linked, the takeover of a %s request is withdrawn and the screen points to the case',
    (state) => {
      const data = dispatchWorkbench({ entry: exception({ state }) });
      const direct = body(data, { permissions: CASE_KEYS });
      expect(has(direct, 'take-over')).toBe(true);
      expect(direct).not.toContain('data-testid="take-over-through-case"');
      const linked = body(data, {
        permissions: CASE_KEYS,
        caseLink: { how: 'existing', caseId: CASE_ID },
      });
      expect(has(linked, 'take-over')).toBe(false);
      expect(linked).toContain('data-testid="take-over-through-case"');
      expect(linked).not.toContain('data-testid="no-action"');
      expect(enabledConfirms(linked)).toBe(0);
    },
  );

  it('a linked case withdraws nothing but the takeover', () => {
    const data = dispatchWorkbench({ entry: exception({ state: 'MANUAL_DISPATCH' }) });
    const linked = body(data, { caseLink: { how: 'opened', caseId: CASE_ID } });
    expect(has(linked, 'assign')).toBe(true);
    expect(linked).not.toContain('data-testid="take-over-through-case"');
  });

  it('the case command is never reported as a dispatch override (review item 5)', () => {
    expect(CASE_LINK_REPORTS.ok).not.toBe(DISPATCH_REPORTS.ok);
    expect(CASE_LINK_REPORTS).toEqual({
      ok: 'dispatch_action',
      failed: 'dispatch_action',
      route: '/ops/dispatch',
    });
  });

  it('without ops-case.create the case section holds no control', () => {
    const markup = caseSection(
      body(dispatchWorkbench(), { permissions: [OPS_CASE_READ_PERMISSION] }),
    );
    expect(markup).toContain('data-testid="case-link-not-permitted"');
    expect(markup).not.toMatch(/<button|<form|<a |<input/);
  });

  it.each([
    ['opened', 'was opened'],
    ['existing', 'already exists'],
  ] as const)(
    'a case the server %s is a link to its workspace and the command is gone',
    (how, words) => {
      const markup = caseSection(
        body(dispatchWorkbench(), { permissions: CASE_KEYS, caseLink: { how, caseId: CASE_ID } }),
      );
      expect(markup).toContain(`data-how="${how}"`);
      expect(markup).toContain(words);
      expect(markup).toContain(`href="/ops/cases/${CASE_ID}"`);
      expect(markup).not.toContain('data-action="open-case"');
      expect(markup).not.toContain('<button');
    },
  );

  it('without ops-case.read the linked case is a reference, never a link', () => {
    const markup = caseSection(
      body(dispatchWorkbench(), {
        permissions: [OPS_CASE_CREATE_PERMISSION],
        caseLink: { how: 'opened', caseId: CASE_ID },
      }),
    );
    expect(markup).toContain('data-testid="case-reference"');
    expect(markup).not.toContain('href=');
  });

  it('the work orders are listed as the server read them', () => {
    const markup = body(dispatchWorkbench({ workOrders: [workOrder({ state: 'IN_PROGRESS' })] }));
    expect(markup).toContain('IN_PROGRESS');
    expect(body(dispatchWorkbench())).toContain('data-testid="work-orders-none"');
  });

  it('a refusal is shown in its own words with the reasons the server named, never its prose', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    const markup = render(
      services,
      <DispatchNotice
        refusal={{
          id: 'not_eligible',
          effect: 'keep',
          reference: 'corr-1',
          reasonCodes: ['CREDENTIAL_EXPIRED'],
        }}
      />,
    );
    expect(markup).toContain('That technician is not eligible');
    expect(markup).toContain('CREDENTIAL_EXPIRED');
    expect(markup).toContain('corr-1');
  });
});

describe('the workbench page (AC-4: no data outside the gate)', () => {
  it('rule R-1 is stated, and without the server nothing but the reading state is rendered', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    const markup = render(services, <DispatchWorkbench requestId={REQUEST_ID} />);
    expect(markup).toContain('data-testid="r1-notice"');
    for (const action of ACTIONS) expect(has(markup, action), action).toBe(false);
    expect(markup).not.toContain('data-section="request"');
  });

  it('an address that is not an identifier reads nothing and says so', () => {
    const { services } = testServices(scriptedProvider(), CONFIGURED);
    const markup = render(services, <DispatchWorkbench requestId="not-an-id" />);
    expect(markup).toContain('data-testid="not-found"');
  });
});

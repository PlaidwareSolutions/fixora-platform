import { describe, expect, it } from 'vitest';

import { doc, schema, validate } from '../property-dashboard/contract-schema.test-support';
import { WORK_OUTCOMES, workStarted } from './work-status';
import {
  type CurrentWorkOrder,
  MAX_WORK_DESCRIPTION,
  MAX_WORK_ORDERS,
  parseApprovalStatus,
  parseServiceScope,
  workStartOf,
  readCurrentWorkOrder,
  versionLabel,
} from './read';
import {
  AT,
  OLD_WO,
  PRICE,
  REQUEST,
  V1,
  V2,
  WO,
  approvalStatus,
  currentScope,
  history,
  pending,
  version,
  workOrder,
} from './fixtures.test-support';

describe('FIX-HO-011 D-1: the current work order', () => {
  const isNever = (work: CurrentWorkOrder) => workStartOf(work) === 'never';

  it('work began: once one work order listed says so, whichever it is and whatever became of it', () => {
    const says = (...orders: (readonly [string, string?])[]) =>
      workStartOf(
        readCurrentWorkOrder(
          {
            work_orders: orders.map(([state, start], i) => ({
              ...workOrder(i === 0 ? WO : OLD_WO, state),
              ...(start === undefined ? {} : { work_start: start }),
            })),
          },
          REQUEST,
        ),
      );
    for (const [state, outcome] of Object.entries(WORK_OUTCOMES)) {
      const expected = workStarted(outcome) && outcome !== 'cancelled' ? 'begun' : undefined;
      if (expected !== undefined) expect(says([state]), state).toBe(expected);
      else expect(says([state]), state).not.toBe('begun');
      // the server's own word wins over a state that says less
      expect(says([state, 'STARTED']), state).toBe('begun');
    }
    for (const began of [['IN_PROGRESS'], ['COMPLETED'], ['CANCELLED', 'STARTED']] as const) {
      for (const other of [
        ['CREATED', 'NOT_STARTED'],
        ['CANCELLED', 'NOT_KNOWN'],
      ] as const) {
        expect(says(began, other)).toBe('begun');
        expect(says(other, began)).toBe('begun');
      }
    }
    expect(says(['CANCELLED', 'NOT_KNOWN'], ['CREATED', 'NOT_STARTED'])).toBe('not_known');
    expect(says(['CREATED', 'NOT_STARTED'], ['CANCELLED'])).toBe('not_known');
    expect(says()).toBe('never');
  });

  it('is the newest the server lists (oldest first): a superseded older order is never current', () => {
    const body = { work_orders: [workOrder(OLD_WO, 'CANCELLED'), workOrder(WO, 'CREATED')] };
    expect(validate(schema('HomeownerWorkOrderListResponse'), body)).toEqual([]);
    expect(readCurrentWorkOrder(body, REQUEST)).toEqual({
      kind: 'work',
      id: WO,
      outcome: 'reviewing',
      earlierIds: [OLD_WO],
      start: 'not_known',
    });
  });

  it('none listed is none; a full page (the server cut the newest) or any malformed item is unreadable', () => {
    expect(readCurrentWorkOrder({ work_orders: [] }, REQUEST)).toEqual({ kind: 'none' });
    const full = Array.from({ length: MAX_WORK_ORDERS }, () => workOrder(WO, 'CREATED'));
    expect(readCurrentWorkOrder({ work_orders: full }, REQUEST)).toEqual({ kind: 'unreadable' });
    for (const bad of [
      null,
      [],
      { work_orders: 'x' },
      { work_orders: [{ ...workOrder(WO, 'CREATED'), id: 'nope' }] },
      { work_orders: [{ ...workOrder(WO, 'CREATED'), state: 3 }] },
      // another request's work order is never shown
      { work_orders: [{ ...workOrder(WO, 'CREATED'), service_request_id: OLD_WO }] },
    ])
      expect(readCurrentWorkOrder(bad, REQUEST)).toEqual({ kind: 'unreadable' });
  });

  it('an unknown state word is neutral, never a guess', () => {
    expect(readCurrentWorkOrder({ work_orders: [workOrder(WO, 'PAUSED')] }, REQUEST)).toEqual({
      kind: 'work',
      id: WO,
      outcome: 'neutral',
      earlierIds: [],
      start: 'not_known',
    });
  });

  it('no work was ever started: only when every work order listed is in a state before the start, or none is listed', () => {
    const says = (...states: string[]) =>
      isNever(
        readCurrentWorkOrder(
          { work_orders: states.map((s, i) => workOrder(i === 0 ? WO : OLD_WO, s)) },
          REQUEST,
        ),
      );
    const before = ['CREATED', 'ACCEPTED', 'TECH_REVIEW', 'SCOPE_CONFIRMED', 'SCHEDULED'];
    before.push('EN_ROUTE', 'ARRIVED');
    for (const state of Object.keys(WORK_OUTCOMES))
      expect(says(state), state).toBe(before.includes(state));
    expect(says()).toBe(true);
    expect(says('CREATED', 'CREATED')).toBe(true);
    // an earlier one that was started, a cancelled one (it may have been), a word not known
    for (const other of ['IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'PAUSED']) {
      expect(says(other, 'CREATED'), other).toBe(false);
      expect(says('CREATED', other), other).toBe(false);
    }
    expect(workStartOf({ kind: 'unreadable' })).toBe('not_known');
  });

  it('with `work_start` the server says it also of a cancelled one; anything but NOT_STARTED, for any one of them, is no', () => {
    const says = (...orders: (readonly [string, unknown?])[]) => {
      const work_orders = orders.map(([state, start], i) => ({
        ...workOrder(i === 0 ? WO : OLD_WO, state),
        ...(start === undefined ? {} : { work_start: start }),
      }));
      return isNever(readCurrentWorkOrder({ work_orders }, REQUEST));
    };
    const body = { work_orders: [{ ...workOrder(WO, 'CANCELLED'), work_start: 'NOT_STARTED' }] };
    expect(validate(schema('HomeownerWorkOrderListResponse'), body)).toEqual([]);
    expect(says(['CANCELLED', 'NOT_STARTED'])).toBe(true);
    expect(says(['CANCELLED', 'NOT_STARTED'], ['CREATED', 'NOT_STARTED'])).toBe(true);
    for (const start of ['STARTED', 'NOT_KNOWN', 'not_started', null, true]) {
      expect(says(['CANCELLED', start]), String(start)).toBe(false);
      expect(says(['CREATED', start]), String(start)).toBe(false);
      expect(says(['CANCELLED', start], ['CREATED', 'NOT_STARTED']), String(start)).toBe(false);
      expect(says(['CREATED', 'NOT_STARTED'], ['CANCELLED', start]), String(start)).toBe(false);
    }
    // an older server, or one of them without the word
    expect(says(['CANCELLED'], ['CREATED', 'NOT_STARTED'])).toBe(false);
    expect(says(['CANCELLED', 'NOT_STARTED'], ['CREATED'])).toBe(true);
    // a word that the state contradicts, and a state this app does not know
    for (const state of ['IN_PROGRESS', 'COMPLETED', 'CLOSED', 'PAUSED'])
      expect(says([state, 'NOT_STARTED']), state).toBe(false);
  });

  it('holds the page bound to the server and the words bound to the published contract', () => {
    const request = doc.components.schemas.ScopeDescriptionRequest as unknown as {
      properties: { work_description: { maxLength: number } };
    };
    expect(MAX_WORK_DESCRIPTION).toBe(request.properties.work_description.maxLength);
  });
});

describe('FIX-HO-011 D-5, D-6: the scope reads through the allowlist', () => {
  it('reads the current version, the proposed one and the history; copies no money and no status word', () => {
    const c = currentScope(
      'SCOPE_CHANGE_PENDING',
      version(V1, 1, 'Clear the line', PRICE),
      pending,
    );
    const h = history(
      [version(V1, 1, 'Clear the line', PRICE), version(V2, 2, 'Also the trap', PRICE)],
      V1,
    );
    expect(validate(schema('CurrentScopeResponse'), c)).toEqual([]);
    expect(validate(schema('ScopeHistoryResponse'), h)).toEqual([]);
    const read = parseServiceScope(c, h, WO);
    expect(read).toEqual({
      kind: 'scope',
      view: {
        outcome: 'change_waiting',
        current: { id: V1, number: 1, text: 'Clear the line', recordedAt: AT },
        proposedId: V2,
        versions: [
          { id: V1, number: 1, text: 'Clear the line', recordedAt: AT },
          { id: V2, number: 2, text: 'Also the trap', recordedAt: AT },
        ],
      },
    });
    const text = JSON.stringify(read);
    expect(text).not.toMatch(/price|amount|USD|12500|PENDING|LABOR/);
    if (read.kind !== 'scope') throw new Error('unreadable');
    expect(read.view.versions.map((v) => versionLabel(v, read.view))).toEqual([
      'current',
      'proposed',
    ]);
  });

  it('no scope yet: no current version and an empty history', () => {
    const read = parseServiceScope(currentScope('CREATED', null), history([], null), WO);
    expect(read).toEqual({
      kind: 'scope',
      view: { outcome: 'reviewing', current: null, proposedId: null, versions: [] },
    });
  });

  it('a version neither current nor proposed is "not the current scope" (no status word is read)', () => {
    const c = currentScope('IN_PROGRESS', version(V1, 1, 'Clear the line'));
    const h = history([version(V1, 1, 'Clear the line'), version(V2, 2, 'Declined words')], V1);
    const read = parseServiceScope(c, h, WO);
    if (read.kind !== 'scope') throw new Error('unreadable');
    expect(read.view.versions.map((v) => versionLabel(v, read.view))).toEqual(['current', 'other']);
  });

  it('reads the words by the server count: 4000 emoji are shown, format characters stripped', () => {
    const emoji = '\u{1F527}'.repeat(4000);
    const c = currentScope('SCOPE_CONFIRMED', version(V1, 1, emoji));
    const h = history([version(V1, 1, '​​')], V1);
    const read = parseServiceScope(c, h, WO);
    if (read.kind !== 'scope') throw new Error('unreadable');
    expect(read.view.current?.text).toBe(emoji);
    expect(read.view.versions[0]?.text).toBe('');
  });

  it('a body naming another work order, or any version it cannot read whole, is unreadable as a whole', () => {
    const good = currentScope('SCOPE_CONFIRMED', version(V1, 1, 'Clear the line'));
    const h = history([version(V1, 1, 'Clear the line')], V1);
    for (const [c, hh] of [
      [{ ...good, work_order_id: OLD_WO }, h],
      [good, { ...h, work_order_id: OLD_WO }],
      [currentScope('SCOPE_CONFIRMED', { ...version(V1, 1, 'x'), work_order_id: OLD_WO }), h],
      [currentScope('SCOPE_CONFIRMED', version(V1, 1, '   ')), h],
      [good, history([version(V1, 0, 'x')], V1)],
      [good, history([{ ...version(V1, 1, 'x'), created_at: 'yesterday' }], V1)],
      [good, history([version(V1, 1, 'x'.repeat(4001))], V1)],
      [currentScope('SCOPE_CONFIRMED', null, { ...pending, proposed_scope_version_id: 'x' }), h],
      [good, { ...h, versions: 'x' }],
      [null, h],
    ] as const)
      expect(parseServiceScope(c, hh, WO)).toEqual({ kind: 'unreadable' });
  });
});

describe('FIX-HO-012 D-3: the approval status through the allowlist', () => {
  it('reads the change, its version, the two texts and the server statement; the fixture is the contract', () => {
    const body = approvalStatus('SCOPE_CHANGE_PENDING', { canApprove: true, canReject: true });
    expect(validate(schema('CustomerApprovalStatusResponse'), body)).toEqual([]);
    expect(parseApprovalStatus(body, WO)).toEqual({
      kind: 'change',
      view: {
        outcome: 'change_waiting',
        pending: {
          id: '88888888-8888-4888-8888-888888888888',
          version: 2,
          requestedAt: AT,
          baseText: 'Clear the condensate line',
          proposedId: V2,
          proposedText: 'Clear the line and replace the trap',
        },
        canApprove: true,
        canReject: true,
      },
    });
  });

  it('D-6: a priced body copies no amount and no decision word', () => {
    const body = approvalStatus('SCOPE_CHANGE_PENDING', { priced: true });
    expect(validate(schema('CustomerApprovalStatusResponse'), body)).toEqual([]);
    const read = JSON.stringify(parseApprovalStatus(body, WO));
    expect(read).not.toMatch(/price|amount|currency|USD|12500|last_decision|status/);
  });

  it('a reader not offered an answer reads the change with both statements false; no change pending is shown as none', () => {
    const member = parseApprovalStatus(approvalStatus('SCOPE_CHANGE_PENDING'), WO);
    expect(member).toMatchObject({ kind: 'change', view: { canApprove: false, canReject: false } });
    expect(parseApprovalStatus(approvalStatus('IN_PROGRESS', { pending: false }), WO)).toEqual({
      kind: 'change',
      view: { outcome: 'in_progress', pending: null, canApprove: false, canReject: false },
    });
  });

  it('another work order, a missing or non-boolean statement, a decision offered on no change, or a malformed part is unreadable', () => {
    const good = approvalStatus('SCOPE_CHANGE_PENDING', { canApprove: true });
    expect(parseApprovalStatus(good, '99999999-9999-4999-8999-999999999999')).toEqual({
      kind: 'unreadable',
    });
    for (const broken of [
      { ...good, can_approve_scope_change: 'yes' },
      Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'can_reject_scope_change')),
      { ...approvalStatus('IN_PROGRESS', { pending: false }), can_approve_scope_change: true },
      { ...good, pending: { ...(good.pending as object), version: 0 } },
      { ...good, pending: { ...(good.pending as object), proposed_scope_version_id: 'x' } },
      { ...good, pending: { ...(good.pending as object), proposed_work_description: '   ' } },
      { ...good, pending: { ...(good.pending as object), requested_at: 'never' } },
      { ...good, pending: 'pending' },
      null,
    ])
      expect(parseApprovalStatus(broken, WO), JSON.stringify(broken)).toEqual({
        kind: 'unreadable',
      });
  });
});

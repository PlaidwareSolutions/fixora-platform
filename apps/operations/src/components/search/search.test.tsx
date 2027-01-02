import { describe, expect, it } from 'vitest';

import { type SearchResult, resultLink, searchRefusalOf } from '../../lib/search/search-api';
import { ShellContext, type ShellState } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { CasesOnly } from '../require-permission';
import { OperationalSearch, SearchResults } from './operational-search';

/**
 * The operational search (FIX-OPSW-003 D-2, D-7): the page mounts with `ops-case.read`, the screen
 * shows the server's answer (kind, identifier, status) and opens only what Operations has a screen
 * for, each key refusal has its own words, and the text is never in a link.
 */
const ME = '11111111-1111-4111-8111-111111111111';
const CASE = '00000801-0000-4000-8000-000000000000';
const WO = '00000501-0000-4000-8000-000000000000';
const SR = '00000301-0000-4000-8000-000000000000';
const USER = '00000101-0000-4000-8000-000000000000';

function markupOf(tree: React.ReactNode, shell: ShellState) {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(
    services,
    <ShellContext.Provider value={{ userId: ME, ...shell }}>{tree}</ShellContext.Provider>,
  );
}

const failure = (code: string, details: Record<string, unknown> = {}) =>
  ({
    kind: 'api',
    status: 400,
    code,
    message: 'ignored',
    retryable: false,
    details,
    correlationId: 'corr-1',
  }) as const;

describe('the page (D-7)', () => {
  it('mounts only for a holder of ops-case.read; the form holds one input and no query string', () => {
    const page = <CasesOnly>inside</CasesOnly>;
    expect(markupOf(page, { permissions: ['ops-queue.read'] })).not.toContain('inside');
    expect(markupOf(page, { permissions: ['ops-case.read'] })).toContain('inside');
    const markup = markupOf(<OperationalSearch />, { permissions: ['ops-case.read'] });
    expect(markup.match(/<input/g)).toHaveLength(1);
    expect(markup).toContain('role="search"');
    expect(markup).not.toMatch(/action="|method="get"/i);
  });
});

describe('the answer (D-5, D-7)', () => {
  it('lists kind, identifier and status; a case opens its workspace, a work order its dispatch workbench, others nothing', () => {
    const markup = markupOf(
      <SearchResults
        answer={{
          key: 'identifier',
          results: [
            { kind: 'OPS_CASE', id: CASE, status: 'OPEN', service_request_id: null },
            { kind: 'WORK_ORDER', id: WO, status: 'IN_PROGRESS', service_request_id: SR },
            { kind: 'CUSTOMER', id: USER, status: 'ACTIVE', service_request_id: null },
            // a kind the server adds later is shown as it sent it
            {
              kind: 'LATER_KIND',
              id: USER,
              status: 'X',
              service_request_id: null,
            } as unknown as SearchResult,
          ],
        }}
      />,
      { permissions: ['ops-case.read'] },
    );
    expect(markup).toContain(`href="/ops/cases/${CASE}"`);
    expect(markup).toContain(`href="/ops/dispatch/${SR}"`);
    expect([...markup.matchAll(/href="/g)]).toHaveLength(2);
    expect(markup).toContain('Operations case');
    expect(markup).toContain('LATER_KIND');
    expect(markup).toContain('4 records found.');
  });

  it('an empty answer says search is not a complete record', () => {
    const markup = markupOf(<SearchResults answer={{ key: 'email', results: [] }} />, {
      permissions: ['ops-case.read'],
    });
    expect(markup).toContain('email address');
    expect(markup).toContain('not a complete record');
    // G-ID-009-6: no match by email does not say that there is no account
    expect(markup).toContain('can still have an account');
    const byNumber = markupOf(<SearchResults answer={{ key: 'identifier', results: [] }} />, {
      permissions: ['ops-case.read'],
    });
    expect(byNumber).not.toContain('can still have an account');
  });

  it('a work order without its request, and a customer, open nothing', () => {
    expect(
      resultLink({ kind: 'WORK_ORDER', id: WO, status: 'X', service_request_id: null }),
    ).toBeNull();
    expect(
      resultLink({ kind: 'CUSTOMER', id: WO, status: 'X', service_request_id: null }),
    ).toBeNull();
  });

  it('a payment opens its workbench (FIX-OPSW-008 D-1)', () => {
    expect(resultLink({ kind: 'PAYMENT', id: WO, status: 'X', service_request_id: null })).toBe(
      `/ops/payments/${WO}`,
    );
  });
});

describe('the refusals (D-2)', () => {
  it('each key refusal has its own id; a malformed search its own; the rest is the case mapping', () => {
    expect(
      searchRefusalOf(failure('OPERATIONS_SEARCH_KEY_REFUSED', { key: 'unsupported' })),
    ).toEqual({ id: 'search_key_unsupported', effect: 'keep', reference: 'corr-1' });
    expect(
      searchRefusalOf(failure('OPERATIONS_SEARCH_KEY_REFUSED', { key: 'email_not_permitted' })),
    ).toEqual({ id: 'search_email_not_permitted', effect: 'keep', reference: 'corr-1' });
    expect(searchRefusalOf(failure('OPERATIONS_REQUEST_INVALID')).id).toBe('search_invalid');
    expect(searchRefusalOf(failure('AUTH_FORBIDDEN')).id).toBe('forbidden');
  });
});

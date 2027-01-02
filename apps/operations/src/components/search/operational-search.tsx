'use client';

import { ReadButton, oncePerPress } from '@fixora/staff-shell';
import Link from 'next/link';
import { type SyntheticEvent, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import type { CaseRefusal } from '../../lib/cases/refusals';
import { useReviewDeps } from '../../lib/review/use-review-data';
import { KIND_LABEL, type SearchResult, resultLink, runSearch } from '../../lib/search/search-api';
import { readableStatus } from '../../lib/words';
import { CaseNotice } from '../cases/case-notice';
import { Cell, Empty, Records, RowHead } from '../blocks';
import { OfflineNotice } from '../offline-notice';
import { PageHead } from '../page-head';

/**
 * `/ops/search` (FIX-OPSW-003 D-7, D-8): one input, one search. The text lives in this component's
 * state only: it is sent in the body of one POST, never put in the URL, browser storage or a report,
 * and it is cleared from nothing else because it is kept nowhere else. The server decides the key and
 * which kinds the person may see; the screen shows its answer (kind, identifier, status) and its
 * refusals, and opens a case or a work order's dispatch workbench where Operations has a screen.
 * Search is derived and never authoritative: a record not found here may still exist.
 */

export const SEARCH_ROUTE = '/ops/search';

const label = (kind: string): string =>
  Object.hasOwn(KIND_LABEL, kind) ? (KIND_LABEL[kind] ?? kind) : kind;

interface Answer {
  readonly key: string;
  readonly results: readonly SearchResult[];
}

export function OperationalSearch() {
  const deps = useReviewDeps();
  const { reporter } = useServices();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | undefined>(undefined);
  const [refusal, setRefusal] = useState<CaseRefusal | undefined>(undefined);
  const [offline, setOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );

  useEffect(() => {
    const on = (): void => {
      setOffline(false);
    };
    const off = (): void => {
      setOffline(true);
    };
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  const submit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (deps === undefined || busy || offline || text.trim().length === 0) return;
    setBusy(true);
    setRefusal(undefined);
    setAnswer(undefined);
    const result = await runSearch(deps, text);
    setBusy(false);
    if (result.ok) {
      setAnswer({ key: result.data.key, results: result.data.results });
      // D-8: the key kind only; never the text, never an identifier
      reporter.report({
        kind: 'funnel',
        name: 'search_performed',
        route: SEARCH_ROUTE,
        state: `${result.data.key}:ok`,
      });
      return;
    }
    setRefusal(result.refusal);
    reporter.report({
      kind: 'error',
      name: 'search_refused',
      route: SEARCH_ROUTE,
      state: `search:${result.refusal.effect === 'retry' ? 'failed' : 'refused'}`,
      correlationId: result.refusal.reference,
    });
  };

  return (
    <>
      <PageHead
        title="Search"
        lead="Find one record by its reference, or a customer by an exact email address."
      />
      <form
        onKeyDown={oncePerPress}
        className="card search-card"
        role="search"
        aria-label="Operational search"
        autoComplete="off"
        aria-busy={busy}
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label htmlFor="ops-search-text">
          Case, customer, work order or payment reference, or an exact email address
        </label>
        <div className="search-line">
          <input
            id="ops-search-text"
            name="ops-search-text"
            type="search"
            aria-describedby="ops-search-hint"
            autoComplete="off"
            spellCheck={false}
            maxLength={254}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              // review N-3: an answer describes the text that was sent, not a new one
              setAnswer(undefined);
            }}
          />
          <ReadButton
            submit
            className=""
            reading={busy}
            off={offline || deps === undefined || text.trim().length === 0}
          >
            {busy ? 'Searching' : 'Search'}
          </ReadButton>
        </div>
        <p id="ops-search-hint" className="help">
          Searching by email needs the email search permission. It finds only an address that the
          person saved and that is verified, and matches it exactly. Names, street addresses and
          phone numbers are not searched.
        </p>
      </form>
      {offline ? (
        <OfflineNotice>Search is switched off until you are back online.</OfflineNotice>
      ) : null}
      {refusal === undefined ? null : <CaseNotice refusal={refusal} reads="unsaid" />}
      {answer === undefined ? null : <SearchResults answer={answer} />}
    </>
  );
}

/** Where each record's link goes (`resultLink`). */
const OPENS: Readonly<Record<string, string>> = Object.freeze({
  OPS_CASE: 'Open the case',
  WORK_ORDER: 'Open its request in dispatch',
  PAYMENT: 'Open the payment',
});

export function SearchResults({ answer }: { readonly answer: Answer }) {
  if (answer.results.length === 0) {
    return (
      <Empty icon="search" testId="no-results" announced>
        Nothing you may open matches this {answer.key === 'email' ? 'email address' : 'identifier'}.
        Search is not a complete record: a record you cannot read, or one written moments ago, is
        not listed.
        {answer.key === 'email'
          ? ' The person can still have an account: only a verified address is found. Search by their whole account number instead.'
          : null}
      </Empty>
    );
  }
  return (
    <section aria-label="Search results">
      <p className="help" role="status" data-testid="result-count">
        {answer.results.length === 1
          ? '1 record found.'
          : `${String(answer.results.length)} records found.`}
      </p>
      <Records
        label="Records found (list)"
        caption="Records that match"
        columns={['Record', 'Reference', 'Status', 'Open']}
      >
        {answer.results.map((result) => {
          const link = resultLink(result);
          return (
            <tr role="row" key={`${result.kind}:${result.id}`} data-kind={result.kind}>
              <RowHead>{label(result.kind)}</RowHead>
              <Cell label="Reference">
                <code>{result.id}</code>
              </Cell>
              <Cell label="Status">
                <span className="chip">{readableStatus(result.status)}</span>
              </Cell>
              <Cell label="Open">
                {link === null ? (
                  'No Operations screen'
                ) : (
                  <Link href={link}>{OPENS[result.kind] ?? 'Open it'}</Link>
                )}
              </Cell>
            </tr>
          );
        })}
      </Records>
    </section>
  );
}

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { OpsCaseSummary, OpsQueueCasePageResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  CREDENTIAL_REVIEW_PERMISSION,
  DIAGNOSIS_REVIEW_PERMISSION,
  OPS_CASE_ASSIGN_PERMISSION,
  OPS_QUEUE_PERMISSION,
} from '../../lib/access';
import { caseStateLabel } from '../../lib/queues/filters';
import type { QueueDeps } from '../../lib/queues/queues-api';
import type { QueueRefusal } from '../../lib/queues/refusals';
import type { OpsQueue } from '../../lib/queues/use-queue-data';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import type { Loaded } from '../../lib/use-read';
import { OperationsHome } from '../operations-home';
import { QueuesOnly } from '../require-permission';
import { QueueSections, REVIEW_COUNT_BOUND, ReviewTile, reviewCountAge } from './queue-overview';
import { QueueWaiting } from './waiting-in-queue';
import { IncidentNotice, LastRead } from './incident-notice';
import { QueuePageBody, type TakeContext, takeContextFor } from './queue-page';

/**
 * The queue screens (FIX-OPSW-002 D-2 to D-8), rendered to static markup: each shows exactly what the
 * server's answer states, Take is offered only where D-5 allows, and nothing invents a threshold.
 */

const NOW = new Date('2026-12-01T12:00:00.000Z');
const ME = '11111111-1111-4111-8111-111111111111';
const queue = (key: string, open: number, mine: number, oldest: string | null): OpsQueue => ({
  id: `0000070${String(key.length % 10)}-0000-4000-8000-${key
    .padEnd(12, '0')
    .slice(0, 12)
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '0')}`,
  queue_key: key,
  open_case_count: open,
  oldest_opened_at: oldest,
  my_case_count: mine,
  untaken_incident_count: 0,
  newest_untaken_incident_opened_at: null,
});
/** The answer of an API from before G-OPS-004-10. */
const asOlderApi = (q: OpsQueue): OpsQueue =>
  Object.fromEntries(
    Object.entries(q).filter(([name]) => !name.includes('untaken')),
  ) as unknown as OpsQueue;
const QUEUES: readonly OpsQueue[] = [
  queue('DISPATCH', 7, 2, '2026-11-28T12:00:00.000Z'),
  queue('SAFETY', 0, 0, null),
  queue('CREDENTIAL', 3, 0, '2026-12-01T09:00:00.000Z'),
];

const markupOf = (tree: React.ReactNode, permissions: readonly string[] = []): string => {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(
    services,
    <ShellContext.Provider value={{ userId: ME, permissions }}>{tree}</ShellContext.Provider>,
  );
};
const ready = <T,>(data: T, stale?: QueueRefusal): Loaded<T, QueueRefusal> =>
  stale === undefined ? { phase: 'ready', data } : { phase: 'ready', data, stale };
const counts = (markup: string): string[] =>
  [...markup.matchAll(/data-testid="open-count">(\d+)</g)].map((m) => m[1] ?? '');

/** The markup with the time elements taken away: a sentence reads through its time. */
const wordsOf = (...args: Parameters<typeof markupOf>): string =>
  markupOf(...args).replace(/<\/?time[^>]*>/g, '');

describe('the home’s queue sections (D-2, D-3)', () => {
  it('says what waits in one queue, exactly as answered, with the way there', () => {
    const of = (key: string) =>
      markupOf(<QueueWaiting notCounted="NOT COUNTED" queueKey={key} state={ready(QUEUES)} />);
    expect(of('DISPATCH')).toContain('7 cases open.');
    expect(of('DISPATCH')).toContain('Cases in the Dispatch queue');
    expect(of('SAFETY')).toContain('NOT COUNTED');
    expect(of('DISPATCH')).toContain('Nov 28, 2026, 6:00 AM CST');
    expect(of('DISPATCH')).toContain(`href="/ops/queues/${QUEUES[0]?.id ?? 'x'}"`);
    expect(of('SAFETY')).toContain('No case is open.');
    // no answer about the queue is never "none is open": left out, failed, or not read again
    const none = 'No case is open';
    expect(of('COMPLAINT_CLAIM')).toContain('This page cannot say what is waiting');
    expect(of('COMPLAINT_CLAIM')).not.toContain(none);
    const refusal: QueueRefusal = { id: 'unavailable', effect: 'retry', reference: 'r' };
    const failed = markupOf(
      <QueueWaiting
        notCounted="NOT COUNTED"
        queueKey="SAFETY"
        state={{ phase: 'failed', refusal }}
      />,
    );
    expect(failed).toContain('role="alert"');
    expect(failed).not.toContain(none);
    expect(
      markupOf(
        <QueueWaiting notCounted="NOT COUNTED" queueKey="SAFETY" state={{ phase: 'loading' }} />,
      ),
    ).not.toContain(none);
    expect(
      markupOf(
        <QueueWaiting notCounted="NOT COUNTED" queueKey="SAFETY" state={ready(QUEUES, refusal)} />,
      ),
    ).toContain('role="alert"');
  });

  it('shows each queue’s open count, oldest time and age exactly as answered', () => {
    const markup = markupOf(<QueueSections state={ready(QUEUES)} now={NOW} />);
    expect(counts(markup)).toEqual(['7', '3', '0']);
    expect(markup).toContain('Nov 28, 2026, 6:00 AM CST');
    expect(markup).toContain('3 days');
    expect(markup).toContain('3 hours');
    expect(markup).toContain(
      'Safety</a></th><td role="cell" data-label="Open cases"><span data-testid="open-count">0</span></td>',
    );
  });

  it('a refetch replaces every count with the new answer; nothing is summed or kept', () => {
    const next = QUEUES.map((q) => ({
      ...q,
      open_case_count: q.open_case_count + 10,
      my_case_count: 0,
    }));
    const markup = markupOf(<QueueSections state={ready(next)} now={NOW} />);
    expect(counts(markup)).toEqual(['17', '10', '13']);
    expect(markup).toContain('data-testid="my-cases-empty"');
    expect(markup).toContain('To take one, open a queue below.');
    // and no such way on where no queue holds a case
    const none = markupOf(
      <QueueSections
        state={ready(next.map((q) => ({ ...q, open_case_count: 0, oldest_opened_at: null })))}
        now={NOW}
      />,
    );
    expect(none).toContain('data-testid="my-cases-empty"');
    expect(none).not.toContain('To take one');
  });

  it('"My cases" lists the queues where the server counted the caller’s cases, linked to the filter', () => {
    const markup = markupOf(<QueueSections state={ready(QUEUES)} now={NOW} />);
    expect(markup).toContain(`href="/ops/queues/${QUEUES[0]?.id ?? ''}?assignee=me"`);
    expect(markup).toContain('Dispatch: 2');
    expect(markup).not.toContain('Credentials: 0');
    expect(markup).not.toContain('Safety: 0');
  });

  it('a failed first read shows the refusal; a failed re-read keeps the counts and says so', () => {
    const refusal: QueueRefusal = { id: 'unavailable', effect: 'retry', reference: 'ref-1' };
    const failed = markupOf(<QueueSections state={{ phase: 'failed', refusal }} now={NOW} />);
    expect(failed).toContain('data-refusal="unavailable"');
    expect(failed).not.toContain('data-testid="queue-table"');
    const stale = markupOf(<QueueSections state={ready(QUEUES, refusal)} now={NOW} />);
    expect(stale).toContain('data-refusal="unavailable"');
    expect(counts(stale)).toEqual(['7', '3', '0']);
  });

  it('the AI review tile shows the server’s count, and says "or more" at the read’s bound', () => {
    expect(markupOf(<ReviewTile state={ready(4)} />)).toContain('>4 open<');
    expect(markupOf(<ReviewTile state={ready(REVIEW_COUNT_BOUND)} />)).toContain(
      `>${String(REVIEW_COUNT_BOUND)} or more open<`,
    );
    const loading = markupOf(<ReviewTile state={{ phase: 'loading' }} />);
    expect(loading).toContain('href="/ops/ai-review"');
    expect(loading).not.toContain('data-testid="review-count"');
    expect(loading).toContain('Reading the number');
  });

  it('G-OPSW-015-5: a count that cannot be read is said, with a retry; never a number, never nothing', () => {
    const refusal: QueueRefusal = { id: 'unavailable', effect: 'retry', reference: 'ref-1' };
    const failed = markupOf(<ReviewTile state={{ phase: 'failed', refusal }} />);
    expect(failed).toContain('href="/ops/ai-review"');
    expect(failed).toContain('Number not known');
    expect(failed).toContain('The number of open AI reviews is not known');
    expect(failed).toContain('Read the number again');
    // the alert holds the sentences only: a changed button or reference is not said again
    const alert = /<div role="alert">(.*?)<\/div>/.exec(failed)?.[1] ?? '';
    expect(alert).toContain('The number of open AI reviews is not known');
    expect(alert).not.toMatch(/button|ref-1/);
    expect(failed).toContain('ref-1');
    expect(failed).not.toMatch(/data-testid="review-count"|\d+ open/);
    const stale = markupOf(<ReviewTile state={ready(4, refusal)} />);
    expect(stale).toContain('4 open when last read');
    expect(stale).toContain('The number of open AI reviews may be out of date');
    expect(markupOf(<ReviewTile state={ready(4)} />)).not.toMatch(/when last read|role="alert"/);
  });

  it('G-OPSW-015-5: the count says when it was read, unless it was read with the queues beside it', () => {
    const count = '2026-12-01T11:27:01.000Z';
    expect(reviewCountAge(count, '2026-12-01T11:27:03.000Z', false)).toBeUndefined();
    expect(reviewCountAge(count, '2026-12-01T11:27:03.000Z', true)).toBe(count);
    expect(reviewCountAge(count, '2026-12-01T11:32:52.000Z', false)).toBe(count);
    expect(reviewCountAge('2026-12-01T11:40:00.000Z', '2026-12-01T11:32:52.000Z', false)).toBe(
      '2026-12-01T11:40:00.000Z',
    );
    expect(reviewCountAge(count, undefined, false)).toBe(count);
    expect(reviewCountAge(undefined, count, true)).toBeUndefined();
    const old = wordsOf(
      <ReviewTile state={ready(4)} readAt={count} queuesReadAt="2026-12-01T11:32:52.000Z" />,
    );
    expect(old).toContain('Read Dec 1, 2026, 5:27:01 AM CST');
  });

  it('G-OPS-004-10 D-10: what could not be checked is said, never shown as none', () => {
    const older = QUEUES.map(asOlderApi);
    const refusal: QueueRefusal = { id: 'unavailable', effect: 'retry', reference: 'ref-1' };
    // the last: read before without an incident, and not since
    for (const state of [
      ready(older),
      { phase: 'failed', refusal } as const,
      ready(QUEUES, refusal),
    ]) {
      const markup = markupOf(<IncidentNotice state={state} />);
      expect(markup).toContain('Fixora could not check for open incidents.');
      expect(markup).not.toContain('Urgent');
    }
    expect(markupOf(<IncidentNotice state={ready(older)} />)).toContain(
      `<a href="/ops/queues/${QUEUES[1]?.id ?? 'x'}">Look in the Safety queue</a>`,
    );
  });

  it('G-OPS-004-10 D-7: the minute is promised only while the reads work and count incidents', () => {
    const readAt = '2026-12-01T11:58:07.000Z';
    const refusal: QueueRefusal = { id: 'unavailable', effect: 'retry', reference: 'ref-1' };
    const older = QUEUES.map(asOlderApi);
    const line = (state: Parameters<typeof LastRead>[0]['state'], offline = false) =>
      wordsOf(<LastRead state={state} readAt={readAt} offline={offline} />);
    expect(line(ready(QUEUES))).toContain('Last read Dec 1, 2026, 5:58:07 AM CST.');
    expect(line(ready(QUEUES))).toContain('within about a minute');
    for (const not of [
      line(ready(QUEUES, refusal)),
      line(ready(QUEUES), true),
      line(ready(older)),
    ]) {
      expect(not).toContain('Last read');
      expect(not).not.toContain('minute');
    }
    expect(line({ phase: 'loading' })).toBe('');
  });

  it('G-OPS-004-10: the notice names the incident cases nobody took, links to them, and is there only then', () => {
    const waiting = QUEUES.map((q) =>
      q.queue_key === 'SAFETY'
        ? {
            ...q,
            untaken_incident_count: 2,
            newest_untaken_incident_opened_at: '2026-12-01T11:00:00.000Z',
          }
        : q,
    );
    const markup = markupOf(<IncidentNotice state={ready(waiting)} />);
    expect(markup).toContain('Urgent: incident</h2>');
    expect(markup).toContain(
      '2 incidents are open and nobody has taken them. They may involve an injury, so look at them first.',
    );
    expect(markup).toContain('Dec 1, 2026, 5:00 AM CST');
    expect(markup).toContain(`href="/ops/queues/${QUEUES[1]?.id ?? 'x'}?assignee=unassigned"`);
    for (const none of [ready(QUEUES), { phase: 'loading' } as const]) {
      const quiet = markupOf(<IncidentNotice state={none} />);
      expect(quiet).not.toContain('Urgent');
      expect(quiet).not.toContain('incidents-unchecked');
      // the line that speaks is on the page before there is anything to say
      expect(quiet).toContain('role="alert"');
    }

    // a failed re-read: the notice stays, says when it was read, and promises nothing (D-10)
    const refusal: QueueRefusal = { id: 'unavailable', effect: 'retry', reference: 'ref-1' };
    const readAt = '2026-12-01T11:58:07.000Z';
    const old = markupOf(<IncidentNotice state={ready(waiting, refusal)} readAt={readAt} />);
    expect(old).toContain('Urgent: incident</h2>');
    expect(old.replace(/<\/?time[^>]*>/g, '')).toContain(
      'This was read Dec 1, 2026, 5:58:07 AM CST. It could not be read again since.',
    );
    expect(markup).not.toContain('incident-age');
  });

  it('the home reads the queues only for a holder of ops-queue.read', () => {
    const without = markupOf(<OperationsHome />, [CREDENTIAL_REVIEW_PERMISSION]);
    expect(without).not.toContain('Reading the queues');
    expect(without).not.toContain('incident-spoken');
    const holder = markupOf(<OperationsHome />, [OPS_QUEUE_PERMISSION]);
    expect(holder).toContain('Reading the queues');
    expect(holder).not.toContain('AI review');
    const both = markupOf(<OperationsHome />, [OPS_QUEUE_PERMISSION, DIAGNOSIS_REVIEW_PERMISSION]);
    expect(both).toContain('data-testid="review-tile"');
  });
});

const CASES: readonly OpsCaseSummary[] = (
  ['OPEN', 'ASSIGNED', 'ESCALATED', 'RESOLVED'] as const
).map((state, index) => ({
  id: `0000080${String(index)}-0000-4000-8000-000000000000`,
  case_kind: 'DISPATCH',
  subject_type: 'SERVICE_REQUEST',
  subject_id: `0000030${String(index)}-0000-4000-8000-000000000000`,
  ops_queue_id: QUEUES[0]?.id ?? '',
  state,
  state_changed_at: '2026-12-01T11:00:00.000Z',
  opened_at: '2026-12-01T08:00:00.000Z',
  version: index + 1,
}));
const PAGE: OpsQueueCasePageResponse = {
  queue: { id: QUEUES[0]?.id ?? '', queue_key: 'DISPATCH' },
  cases: CASES,
  has_more: false,
};

describe('the queue page (D-4 to D-7)', () => {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const take: TakeContext = {
    deps: { drafts: services.drafts } as unknown as QueueDeps,
    scope: 'queue-test',
    userId: ME,
    onDone: () => undefined,
    onRefusal: () => undefined,
  };
  const takes = (markup: string): number => markup.split('data-action="take"').length - 1;

  it('offers Take on every case but a RESOLVED one, and only with the key', () => {
    const allowed = markupOf(<QueuePageBody page={PAGE} now={NOW} take={take} />);
    expect(takes(allowed)).toBe(3);
    const resolvedRow = allowed.slice(allowed.indexOf(`data-case="${CASES[3]?.id ?? ''}"`));
    expect(resolvedRow.slice(0, resolvedRow.indexOf('</tr>'))).not.toContain('data-action="take"');
    expect(takes(markupOf(<QueuePageBody page={PAGE} now={NOW} take={undefined} />))).toBe(0);
  });

  it('offers Take only to a holder of ops-case.assign whom the shell names', () => {
    const deps = take.deps;
    const handlers = { onDone: () => undefined, onRefusal: () => undefined };
    const holder = { userId: ME, permissions: [OPS_QUEUE_PERMISSION, OPS_CASE_ASSIGN_PERMISSION] };
    expect(takeContextFor(holder, deps, 'q', handlers)?.userId).toBe(ME);
    expect(takeContextFor(holder, deps, 'q', handlers)?.scope).toBe('queue-q');
    expect(
      takeContextFor({ userId: ME, permissions: [OPS_QUEUE_PERMISSION] }, deps, 'q', handlers),
    ).toBeUndefined();
    expect(
      takeContextFor({ permissions: holder.permissions }, deps, 'q', handlers),
    ).toBeUndefined();
    expect(takeContextFor(holder, undefined, 'q', handlers)).toBeUndefined();
  });

  it('keeps the server’s order: no client sort (D-4)', () => {
    // newest first, as the server answers order=newest: a client sort by opened_at would reverse it
    const shuffled = [CASES[2], CASES[0], CASES[3], CASES[1]]
      .filter((c): c is OpsCaseSummary => c !== undefined)
      .map((c, index) => ({ ...c, opened_at: `2026-11-2${String(9 - index)}T08:00:00.000Z` }));
    const markup = markupOf(
      <QueuePageBody page={{ ...PAGE, cases: shuffled }} now={NOW} take={undefined} />,
    );
    const order = [...markup.matchAll(/data-case="([0-9a-f-]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(shuffled.map((c) => c.id));
  });

  it('marks the open incident cases in words, each in its own row, and no other (G-OPS-004-10 D-1)', () => {
    const cases = CASES.map((c, index) =>
      index === 1 ? c : { ...c, subject_type: 'INCIDENT' as const },
    );
    const markup = markupOf(<QueuePageBody page={{ ...PAGE, cases }} now={NOW} take={undefined} />);
    const marked = markup
      .split('data-case="')
      .slice(1)
      .map((row) => row.includes('Urgent: incident'));
    // the second is about a job and the last one is resolved
    expect(marked).toEqual([true, false, true, false]);
  });

  it('switches Take off while the list is stale or offline (D-6)', () => {
    const { services: s } = testServices(scriptedProvider(), CONFIGURED);
    const markup = render(
      s,
      <ShellContext.Provider value={{ userId: ME, staleLists: true }}>
        <QueuePageBody page={PAGE} now={NOW} take={take} />
      </ShellContext.Provider>,
    );
    expect(
      markup.match(
        /<button type="button" class="secondary" disabled="" aria-label="Take: case [0-9a-f]{8}">Take<\/button>/g,
      ),
    ).toHaveLength(3);
  });

  it('shows the short references, each linking to its case workspace (D-7; FIX-OPSW-010 D-6)', () => {
    const markup = markupOf(<QueuePageBody page={PAGE} now={NOW} take={take} />);
    expect(markup).toContain(
      `<a aria-label="Open case 00000800" href="/ops/cases/${CASES[0]?.id ?? 'x'}">00000800</a>`,
    );
    expect(markup).not.toContain(CASES[0]?.subject_id ?? 'x');
    expect(markup.match(/href="\/ops\/cases\//g)).toHaveLength(CASES.length);
  });

  it('says how many it shows when the server has more, and that none matches when empty', () => {
    const more = markupOf(
      <QueuePageBody page={{ ...PAGE, has_more: true }} now={NOW} take={take} />,
    );
    expect(more).toContain('Showing the first 4 cases');
    const none = markupOf(<QueuePageBody page={{ ...PAGE, cases: [] }} now={NOW} take={take} />);
    expect(none).toContain('data-testid="queue-empty"');
    expect(none).toContain('No case matches these filters.');
    const empty = markupOf(
      <QueuePageBody page={{ ...PAGE, cases: [] }} now={NOW} take={take} narrowed={false} />,
    );
    expect(empty).toContain('No case is waiting in this queue.');
  });

  it('the page gate refuses without ops-queue.read and mounts nothing', () => {
    const refused = markupOf(
      <QueuesOnly>
        <p>SCREEN</p>
      </QueuesOnly>,
      [CREDENTIAL_REVIEW_PERMISSION],
    );
    expect(refused).toContain('data-state="forbidden"');
    expect(refused).not.toContain('SCREEN');
    expect(
      markupOf(
        <QueuesOnly>
          <p>SCREEN</p>
        </QueuesOnly>,
        [OPS_QUEUE_PERMISSION],
      ),
    ).toContain('SCREEN');
  });
});

describe('no invented threshold (OD-W8-05 open)', () => {
  it('gives a case the same state chip whatever its age or the number of cases', () => {
    const chips = (now: Date, cases: typeof PAGE.cases) =>
      [
        ...markupOf(
          <QueuePageBody page={{ ...PAGE, cases }} now={now} take={undefined} />,
        ).matchAll(/<span class="chip"[^>]*>[^<]*<\/span>/g),
      ].map(([chip]) => chip);
    const states = PAGE.cases.map(
      ({ state }) => `<span class="chip">${caseStateLabel(state)}</span>`,
    );
    expect(chips(NOW, PAGE.cases)).toEqual(states);
    expect(chips(new Date(NOW.getTime() + 900 * 86_400_000), PAGE.cases)).toEqual(states);
    expect(chips(NOW, PAGE.cases.slice(0, 1))).toEqual(states.slice(0, 1));
  });

  const dir = join(import.meta.dirname);
  const sources = readdirSync(dir)
    .filter((name) => name.endsWith('.tsx') && !name.endsWith('.test.tsx'))
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .concat(readFileSync(join(dir, '..', '..', 'lib', 'queues', 'filters.ts'), 'utf8'));

  it('no colour, "overdue", "at risk", "SLA" or "target" in the queue screens', () => {
    for (const text of sources) {
      const code = text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        // the one mark with a tone: a case about an open incident, always with its words (G-OPS-004-10)
        .replace('<span className="chip" data-tone="stop" data-testid="urgent-mark">', '');
      expect(code).not.toMatch(/overdue|at risk|\bSLA\b|target/i);
      // only the named layout classes; a chip only for the count the server returned and a case's own state
      expect(code).not.toMatch(/className=\{|style=|data-tone/);
      const classes = code
        .replace(/className="chip" data-testid="review-count"/g, '')
        // the case's own state word: `caseStateLabel` is given the state and nothing else
        .replace('<span className="chip">{caseStateLabel(entry.state)}</span>', '')
        .matchAll(/className="([^"]*)"/g);
      for (const [, name] of classes) {
        expect([
          'actions',
          'filter-name',
          'filters',
          'icon-chip',
          'lead',
          'notice',
          'notice-box',
          'notice-title',
          'page-head',
          'review-tile',
          'row-note',
          'secondary',
          'section-title',
          'table-wrap',
          // what waits in one queue, and its button
          'button secondary',
          'card waiting',
          // the open incident nobody has taken, its button and its spoken line (G-OPS-004-10)
          'button',
          'card urgent',
          'heard-only',
        ]).toContain(name);
      }
      expect(code).not.toMatch(/\b(red|amber|green|yellow)\b/i);
    }
  });
});

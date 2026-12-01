import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { P, R1, WO2, historyPage, wireEntry } from '../../lib/history/fixtures.test-support';
import { type HistoryEntry, parseHistoryPage } from '../../lib/history/read';
import { HISTORY_WORDS } from '../../lib/history/words';
import { createReporter } from '../../lib/reporting';
import { render, testServices } from '../../lib/test-services';
import { HistoryLink } from './history-screen';
import { HistoryEntryView, HistoryList, HistoryUnreadable } from './history-view';

const noop = () => undefined;
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ');
const entriesOf = (wire: unknown[], next: string | null = null): readonly HistoryEntry[] => {
  const page = parseHistoryPage(historyPage(wire, next), P);
  if (page.kind !== 'page') throw new Error('fixture');
  return page.page.entries;
};
const first = <T,>(items: readonly T[]): T => {
  const [item] = items;
  if (item === undefined) throw new Error('fixture');
  return item;
};
const list = (entries: readonly HistoryEntry[], more = false) =>
  renderToStaticMarkup(
    <HistoryList entries={entries} zone="America/Chicago" more={more} onOlder={noop} />,
  );

describe('FIX-HO-015 D-12: an entry of the history (AC-1)', () => {
  const html = renderToStaticMarkup(
    <HistoryEntryView entry={first(entriesOf([wireEntry()]))} zone="America/Chicago" />,
  );

  it('shows the completion date in the home zone, the trade and the current records with their text', () => {
    expect(html).toContain('Completed');
    expect(html).toContain('Nov 20, 2026');
    expect(html).toContain('CST');
    expect(html).toContain('Trade: Plumbing');
    expect(html).toContain('Corroded valve seat under the kitchen sink');
    expect(html).toContain('Quarter-turn shut-off valve');
    expect(text(html)).toContain('Quantity: 2');
    expect(html).toContain('Leak stopped; valve replaced');
  });

  it('labels every technician record as confirmed by the technician, as text with its border pattern', () => {
    const labels = html.match(/data-testid="history-provenance"[^>]*>([^<]+)</g) ?? [];
    // the completion, the current finding and the part
    expect(labels).toHaveLength(3);
    for (const label of labels) expect(label).toContain('Confirmed by your technician');
    expect(html).toContain('prov-confirmed');
  });

  it('lists only the current records and says how many were corrected (nothing dropped silently)', () => {
    expect(html.match(/data-testid="history-finding"/g)).toHaveLength(1);
    expect(html).not.toContain('Slow drip');
    expect(html).toContain(HISTORY_WORDS.correctedOne);
  });

  it('a source other than the technician reads "Other source", never confirmed', () => {
    const other = renderToStaticMarkup(
      <HistoryEntryView
        entry={first(entriesOf([wireEntry({ source_type: 'AI_INFERRED' })]))}
        zone={null}
      />,
    );
    expect(other).toContain('Other source');
    expect(other).toContain('prov-neutral');
  });

  it('a record whose text Fixora does not return says so; a missing trade and outcome summary say so', () => {
    const wire = wireEntry({ trade_code: null });
    const findings = (wire.findings as Record<string, unknown>[]).map((finding) => ({
      ...finding,
      description: null,
    }));
    const outcomes = (wire.outcomes as Record<string, unknown>[]).map((outcome) => ({
      ...outcome,
      summary: null,
    }));
    const shown = renderToStaticMarkup(
      <HistoryEntryView entry={first(entriesOf([{ ...wire, findings, outcomes }]))} zone={null} />,
    );
    expect(shown).toContain(HISTORY_WORDS.textUnavailable);
    expect(shown).toContain('Trade not available');
    expect(shown).toContain(HISTORY_WORDS.outcomeWithoutSummary);
  });

  it('an entry with no record says so for each kind', () => {
    const bare = renderToStaticMarkup(
      <HistoryEntryView
        entry={first(entriesOf([wireEntry({ findings: [], installed_parts: [], outcomes: [] })]))}
        zone={null}
      />,
    );
    expect(bare).toContain(HISTORY_WORDS.noFindings);
    expect(bare).toContain(HISTORY_WORDS.noParts);
    expect(bare).toContain(HISTORY_WORDS.noOutcome);
    expect(bare).not.toContain('data-testid="history-corrected"');
  });

  it('D-13: links to the completed work of its request, with a name that tells the entries apart', () => {
    expect(html).toContain(`href="/service/${R1}/complete"`);
    expect(html).toMatch(/aria-label="See the completed work, completed Nov 20, 2026/);
  });

  it('D-16: one heading per entry, lists named by their headings', () => {
    expect(html.match(/<h2 /g)).toHaveLength(1);
    expect(html).toMatch(/<ul aria-labelledby="history-entry-[^"]+-findings"/);
    expect(html).toMatch(/<ul aria-labelledby="history-entry-[^"]+-parts"/);
  });
});

describe('FIX-HO-015 D-14: the list', () => {
  it('lists the entries newest first as the server orders them', () => {
    const html = list(entriesOf([wireEntry(), wireEntry({ work_order_id: WO2 })]));
    expect(html.match(/data-testid="history-entry"/g)).toHaveLength(2);
    expect(html).not.toContain('history-empty');
  });

  it('the honest empty state only on the last page; "Show older work" while more follows', () => {
    expect(list([])).toContain(HISTORY_WORDS.empty);
    const more = list([], true);
    expect(more).not.toContain(HISTORY_WORDS.empty);
    expect(more).toContain(HISTORY_WORDS.showOlder);
  });

  it('an unreadable answer is said so with a retry, never partly shown', () => {
    const html = renderToStaticMarkup(<HistoryUnreadable onRetry={noop} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain(HISTORY_WORDS.unreadable);
    expect(html).toContain(HISTORY_WORDS.tryAgain);
  });

  it('AC-3: no price, estimate, payment or photo text in what is rendered', () => {
    const html = text(list(entriesOf([wireEntry()]))) + text(list([]));
    expect(html).not.toMatch(/pric|estimat|payment|\bpaid\b|\bcost|\bfee|invoice|photo|\$/i);
  });
});

describe('FIX-HO-015 the page', () => {
  it('D-10: the dashboard link names the home in its address', () => {
    const { services } = testServices();
    expect(render(services, <HistoryLink propertyId={P} />)).toContain(
      `href="/history?property=${P}"`,
    );
  });

  it('D-17: the funnel event passes the reporter allowlist with a closed state only', () => {
    const reports: unknown[] = [];
    const reporter = createReporter((report) => reports.push(report));
    reporter.report({
      kind: 'funnel',
      name: 'service_history_viewed',
      route: '/history',
      state: 'entries',
    });
    expect(reports).toHaveLength(1);
  });
});

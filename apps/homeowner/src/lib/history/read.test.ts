import { describe, expect, it } from 'vitest';

import { F_NEW, P, PART, WO1, WO2, historyPage, wireEntry } from './fixtures.test-support';
import {
  correctedCount,
  correctedSentence,
  currentOf,
  parseHistoryPage,
  provenanceLabel,
  statesEmpty,
  tradeLabel,
} from './read';
import { HISTORY_WORDS } from './words';

const parsed = (entries: unknown[], next: string | null = null) => {
  const page = parseHistoryPage(historyPage(entries, next), P);
  if (page.kind !== 'page') throw new Error('fixture unreadable');
  return page.page;
};

describe('FIX-HO-015 D-11: the history page is read against the contract', () => {
  it('reads a whole entry, in the server order, with its trade, records and text', () => {
    const page = parsed([wireEntry(), wireEntry({ work_order_id: WO2, trade_code: null })], WO2);
    expect(page.nextAfter).toBe(WO2);
    expect(page.entries.map((entry) => [entry.workOrderId, entry.tradeCode])).toEqual([
      [WO1, 'PLUMBING'],
      [WO2, null],
    ]);
    const [first] = page.entries;
    expect(first?.findings.map((finding) => [finding.status, finding.text])).toEqual([
      ['SUPERSEDED', null],
      ['CURRENT', 'Corroded valve seat under the kitchen sink'],
    ]);
    expect(first?.parts.map((part) => [part.id, part.quantity, part.text])).toEqual([
      [PART, 2, 'Quarter-turn shut-off valve'],
    ]);
    expect(first?.outcomes.map((outcome) => outcome.summary)).toEqual([
      'Leak stopped; valve replaced',
    ]);
  });

  it('reads no field the contract does not name (a price or payment field is never read)', () => {
    const [entry] = parsed([wireEntry({ price: { total: 100 }, payment_status: 'PAID' })]).entries;
    expect(JSON.stringify(entry)).not.toMatch(/price|payment|PAID/i);
  });

  it.each([
    ['another property', { ...historyPage([wireEntry()]), property_id: WO1 }],
    ['a malformed cursor', historyPage([wireEntry()], 'nope')],
    ['no entries list', { property_id: P, next_after: null }],
    ['a malformed trade', historyPage([wireEntry({ trade_code: 'plumbing' })])],
    ['an unknown status', historyPage([wireEntry({ outcomes: [{ status: 'DONE' }] })])],
    [
      'a part with no quantity',
      historyPage([
        wireEntry({
          installed_parts: [
            {
              installed_part_id: PART,
              work_task_id: null,
              installed_at: '2026-11-20T15:00:00.000Z',
              source_type: 'TECHNICIAN_CONFIRMED',
              status: 'CURRENT',
              superseded_by_installed_part_id: null,
              description: 'x',
            },
          ],
        }),
      ]),
    ],
    [
      'text over the bound',
      historyPage([wireEntry({ findings: [textFinding('x'.repeat(4001))] })]),
    ],
    ['blank text', historyPage([wireEntry({ findings: [textFinding('   ')] })])],
  ])('one entry it cannot read whole makes the page unreadable: %s', (_label, raw) => {
    expect(parseHistoryPage(raw, P)).toEqual({ kind: 'unreadable' });
  });
});

function textFinding(description: unknown) {
  return {
    finding_id: F_NEW,
    observed_at: '2026-11-20T15:00:00.000Z',
    source_type: 'TECHNICIAN_CONFIRMED',
    status: 'CURRENT',
    superseded_by_finding_id: null,
    description,
  };
}

describe('FIX-HO-015 D-12: labels and what is listed', () => {
  it('AC-1: only TECHNICIAN_CONFIRMED reads as confirmed; any other source fails closed', () => {
    expect(provenanceLabel('TECHNICIAN_CONFIRMED')).toBe('Confirmed by your technician');
    for (const other of ['USER_PROVIDED', 'AI_INFERRED', 'TEMPLATE', 'technician_confirmed', '']) {
      expect(provenanceLabel(other), other).toBe(HISTORY_WORDS.otherSource);
    }
  });

  it('shows the trade code in sentence case, and says when it is not available', () => {
    expect(tradeLabel('PLUMBING')).toBe('Trade: Plumbing');
    expect(tradeLabel('GARAGE_DOOR')).toBe('Trade: Garage door');
    expect(tradeLabel(null)).toBe('Trade not available');
  });

  it('lists the records the server states are current and counts the corrected ones', () => {
    const [entry] = parsed([wireEntry()]).entries;
    if (entry === undefined) throw new Error('fixture');
    expect(currentOf(entry.findings).map((finding) => finding.id)).toEqual([F_NEW]);
    expect(correctedCount(entry)).toBe(1);
    expect(correctedSentence(0)).toBeNull();
    expect(correctedSentence(1)).toBe(HISTORY_WORDS.correctedOne);
    expect(correctedSentence(3)).toBe(
      '3 earlier records of this visit were corrected by your technician.',
    );
  });

  it('D-14: the list says it is empty only when the server says no page follows', () => {
    expect(statesEmpty(0, false)).toBe(true);
    expect(statesEmpty(0, true)).toBe(false);
    expect(statesEmpty(1, false)).toBe(false);
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  MAX_PART_DETAIL,
  MAX_RECORD_TEXT,
  TECHNICIAN_SOURCE,
  parseCompletedWork,
} from './completion';
import {
  FINDING,
  FINDING_FIX,
  OLD_WO,
  PART,
  PRICE,
  WO,
  finding,
  findings,
  outcome,
  part,
  parts,
} from './fixtures.test-support';

const parse = (f: unknown, p: unknown, o: unknown) => parseCompletedWork(f, p, o, WO);

describe('FIX-HO-014 D-4: the completed-work allowlist', () => {
  it('reads the findings, parts and outcome words, nothing else', () => {
    const answer = parse(
      findings([finding(FINDING, 'The trap was cracked.')]),
      parts([part(PART, 'P-trap')]),
      outcome('The trap was replaced.'),
    );
    expect(answer).toEqual({
      kind: 'completed',
      view: {
        findings: [
          { id: FINDING, text: 'The trap was cracked.', observedAt: '2030-03-01T15:30:00.000Z' },
        ],
        parts: [
          {
            id: PART,
            text: 'P-trap',
            manufacturer: 'Acme',
            modelNumber: null,
            serialNumber: 'SN-1',
            quantity: 2,
            installedAt: '2030-03-01T15:30:00.000Z',
          },
        ],
        outcome: { summary: 'The trap was replaced.', recordedAt: '2030-03-01T15:30:00.000Z' },
        actions: { version: 3, canSignOff: false, canReport: false },
      },
    });
  });

  it("H-6, H-8: the version and the two statements are the server's, copied as stated; anything else is unreadable", () => {
    const read = (o: unknown) => parse(findings([]), parts([]), o);
    const both = read(outcome(undefined, { can_sign_off: true, can_report_problem: true }));
    expect(both.kind === 'completed' && both.view.actions).toEqual({
      version: 3,
      canSignOff: true,
      canReport: true,
    });
    const concernOnly = read(outcome(undefined, { can_report_problem: true }));
    expect(concernOnly.kind === 'completed' && concernOnly.view.actions).toEqual({
      version: 3,
      canSignOff: false,
      canReport: true,
    });
    for (const broken of [
      { ...outcome(undefined), can_report_problem: undefined },
      { ...outcome(undefined), can_report_problem: 'true' },
      { ...outcome(undefined), can_sign_off: 1 },
      { ...outcome(undefined), work_order_version: 0 },
      { ...outcome(undefined), work_order_version: 2.5 },
      { ...outcome(undefined), work_order_version: '3' },
    ])
      expect(read(broken), JSON.stringify(broken)).toEqual({ kind: 'unreadable' });
  });

  it('shows only the rows nothing supersedes (a correction replaces what it names)', () => {
    const answer = parse(
      findings([finding(FINDING, 'Old words.'), finding(FINDING_FIX, 'New words.', FINDING)]),
      parts([]),
      outcome(undefined),
    );
    expect(answer.kind === 'completed' && answer.view.findings.map((f) => f.text)).toEqual([
      'New words.',
    ]);
    expect(answer.kind === 'completed' && answer.view.outcome).toBe(null);
  });

  it('D-6: a body with extra price-shaped fields copies no amount, and the outcome code is never copied', () => {
    const priced = { ...part(PART, 'P-trap'), price: PRICE, amount_minor: 12500 };
    const answer = parse({ ...findings([]), price: PRICE }, parts([priced]), outcome(null));
    const text = JSON.stringify(answer);
    expect(text).not.toMatch(/12500|amount|currency|price|TEST_RESOLVED/);
    expect(answer.kind === 'completed' && answer.view.outcome).toEqual({
      summary: null,
      recordedAt: '2030-03-01T15:30:00.000Z',
    });
  });

  it('another work order, a non-technician source, a bad quantity, an over-long text or a missing field is unreadable', () => {
    const ok = [findings([]), parts([]), outcome(undefined)] as const;
    const bad: [unknown, unknown, unknown][] = [
      [{ ...ok[0], work_order_id: OLD_WO }, ok[1], ok[2]],
      [findings([{ ...finding(FINDING, 'x'), source_type: 'AI' }]), ok[1], ok[2]],
      [findings([{ ...finding(FINDING, 'x'), work_order_id: OLD_WO }]), ok[1], ok[2]],
      [ok[0], parts([{ ...part(PART, 'x'), quantity: 0 }]), ok[2]],
      [ok[0], parts([{ ...part(PART, 'x'), quantity: 1.5 }]), ok[2]],
      [
        ok[0],
        parts([{ ...part(PART, 'x'), manufacturer: 'm'.repeat(MAX_PART_DETAIL + 1) }]),
        ok[2],
      ],
      [findings([finding(FINDING, 'w'.repeat(MAX_RECORD_TEXT + 1))]), ok[1], ok[2]],
      [ok[0], ok[1], { work_order_id: WO }],
      [ok[0], ok[1], { ...outcome('x'), work_order_id: OLD_WO }],
      [null, ok[1], ok[2]],
    ];
    for (const [f, p, o] of bad) expect(parse(f, p, o)).toEqual({ kind: 'unreadable' });
  });

  it('the bounds equal the published contract', () => {
    const yaml = readFileSync(
      resolve(import.meta.dirname, '../../../../../contracts/api/openapi.yaml'),
      'utf8',
    );
    const block = (name: string) =>
      yaml.slice(yaml.indexOf(`    ${name}:`), yaml.indexOf(`    ${name}:`) + 1500);
    expect(block('InstalledPartRequest')).toContain(
      `description: { type: string, minLength: 1, maxLength: ${String(MAX_RECORD_TEXT)} }`,
    );
    expect(block('InstalledPartRequest')).toContain(
      `manufacturer: { type: [string, 'null'], minLength: 1, maxLength: ${String(MAX_PART_DETAIL)} }`,
    );
    expect(block('TechnicianFindingRequest')).toContain(`maxLength: ${String(MAX_RECORD_TEXT)}`);
    expect(TECHNICIAN_SOURCE).toBe('TECHNICIAN_CONFIRMED');
  });
});

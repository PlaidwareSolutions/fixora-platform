import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ITEM_ID, COMPANY_ID, intent, item, payment, payout } from './fixtures';
import {
  COMPANY_ITEM,
  type LostSubject,
  RECOVERY_RESULT,
  type RecoveryResult,
  closingLostRecord,
  isAboutCompany,
  isLostCompanyAccount,
  isLostCustomerRecord,
  keepAnswer,
  nextStep,
  readAnswer,
  recoveryWords,
} from './lost-records';

/** What staff read and may do about a lost record (FIX-OPSW-008 L-2, L-3, L-7), held to Commerce's list. */
const RECOVERY = readFileSync(
  join(
    import.meta.dirname,
    '../../../../..',
    'domains/commerce/src/application/commands/record-recovery.ts',
  ),
  'utf8',
);
const start = RECOVERY.indexOf('export const RECOVERY_RESULTS');
const RESULTS = [
  ...RECOVERY.slice(start, RECOVERY.indexOf('] as const', start)).matchAll(/^ {2}'([A-Z_]+)',$/gm),
].map((m) => m[1] as RecoveryResult);
const SUBJECTS: readonly LostSubject[] = ['customer', 'company'];
const AT = '2026-12-20T10:00:00.000Z';

const words = (subject: LostSubject, result: RecoveryResult): string => {
  const { title, body } = recoveryWords(subject, result, result === 'FOUND' ? AT : null);
  return `${title} ${body}`;
};

describe('the answers about a lost record', () => {
  it('every result of the server has its own words, and no other', () => {
    expect(RESULTS).toHaveLength(13);
    expect(Object.keys(RECOVERY_RESULT).sort()).toEqual([...RESULTS].sort());
    for (const subject of SUBJECTS) {
      expect(new Set(RESULTS.map((r) => recoveryWords(subject, r, null).title)).size).toBe(13);
    }
  });

  it('none found says first that it proves nothing, and never that none was made', () => {
    for (const subject of SUBJECTS) {
      const { title, body } = recoveryWords(subject, 'NONE', null);
      expect(title).toContain('That proves nothing');
      expect(body).toMatch(/^The provider may still have made it/);
      expect(body).toContain('Nothing was changed');
    }
  });

  it('only a stored record reads as stored, and only it lets anybody go on', () => {
    for (const subject of SUBJECTS) {
      for (const result of RESULTS) {
        expect(/(?:record|account) is stored/.test(words(subject, result)), result).toBe(
          result === 'RECORDED',
        );
      }
    }
    expect(words('customer', 'RECORDED')).toContain('The customer can enter a card');
    expect(words('company', 'RECORDED')).not.toContain('customer');
  });

  it('what cannot be settled here is sent to the commerce lead', () => {
    for (const result of ['SEVERAL', 'TAKEN', 'CONFLICT', 'REPEAT_REFUSED'] as const) {
      for (const subject of SUBJECTS) {
        expect(words(subject, result), result).toMatch(/tell the commerce lead/i);
      }
    }
  });

  it('an answer that looking again only repeats names the end and the commerce lead (no loop after 23 hours)', () => {
    for (const subject of SUBJECTS) {
      for (const result of ['ANSWERED', 'NOT_TAKEN'] as const) {
        expect(words(subject, result)).toContain('23 hours');
        expect(words(subject, result)).toContain(
          'tell the commerce lead: looking again gives this same answer',
        );
      }
    }
  });

  it('a found record is named by the time the provider made it', () => {
    expect(recoveryWords('customer', 'FOUND', AT).title).toContain(`, made ${AT}.`);
    expect(recoveryWords('customer', 'FOUND', AT).body).toContain('Nothing is stored yet');
  });
});

describe('what may follow (ADR-0019 B: look first)', () => {
  it('nothing before a look; confirm after a found one; repeat only where none was found or an answer waits', () => {
    expect(nextStep(undefined)).toBeUndefined();
    const after = (step: string | undefined) =>
      RESULTS.filter((result) => nextStep({ result, createdAt: AT }) === step).sort();
    expect(after('confirm')).toEqual(['FOUND']);
    expect(after('repeat')).toEqual([
      'ANSWERED',
      'NONE',
      'NOT_TAKEN',
      'REPEAT_NOT_TAKEN',
      'STILL_UNCLEAR',
    ]);
  });

  it('a found record without its time cannot be confirmed', () => {
    expect(nextStep({ result: 'FOUND', createdAt: null })).toBeUndefined();
  });

  it('the last answer is kept as text and read back, and anything else is no answer', () => {
    for (const createdAt of [AT, null]) {
      const kept = { result: 'FOUND' as const, createdAt };
      expect(readAnswer(keepAnswer(kept))).toEqual(kept);
    }
    for (const text of ['', 'SOMETHING', 'toString 2026']) {
      expect(readAnswer(text)).toBeUndefined();
    }
  });
});

describe('which items are about a lost record (L-7)', () => {
  const unclear = item({ kind: 'PROVIDER_OUTCOME_UNKNOWN' });

  it('a payment nobody was ever asked about: the homeowner’s customer record', () => {
    const created = payment({ state: 'CREATED', reconciliation_items: [unclear] });
    expect(isLostCustomerRecord(created, unclear)).toBe(true);
    expect(isLostCustomerRecord(created, item())).toBe(false);
    // two answers that disagree are not settled by looking again
    expect(isLostCustomerRecord(created, item({ kind: 'PROVIDER_ANSWER_CONFLICT' }))).toBe(false);
  });

  it('never once the provider was asked for a hold, a charge or a payout', () => {
    expect(isLostCustomerRecord(payment({ intents: [intent()] }), unclear)).toBe(false);
    const { id, amount, state, state_changed_at, version } = payout();
    expect(
      isLostCustomerRecord(
        payment({ payouts: [{ id, amount, state, state_changed_at, version }] }),
        unclear,
      ),
    ).toBe(false);
  });

  const listed = (kind: string, company: string | null = COMPANY_ID) => ({
    id: ITEM_ID,
    kind,
    payee_organization_id: company,
  });

  it('an item that names a company is about its account; only an unclear one can be settled', () => {
    expect(isAboutCompany(listed('PROVIDER_ANSWER_CONFLICT'))).toBe(true);
    expect(isAboutCompany(listed('UNMATCHED_CAPTURE', null))).toBe(false);
    // an API older than this screen leaves the field out
    expect(isAboutCompany({})).toBe(false);
    expect(isLostCompanyAccount(listed('PROVIDER_OUTCOME_UNKNOWN'))).toBe(true);
    expect(isLostCompanyAccount(listed('PROVIDER_ANSWER_CONFLICT'))).toBe(false);
    expect(isLostCompanyAccount(listed('PROVIDER_OUTCOME_UNKNOWN', null))).toBe(false);
  });

  it('every kind the server opens for a lost record has words of its own for a company', () => {
    const held = readFileSync(
      join(
        import.meta.dirname,
        '../../../../..',
        'domains/commerce/src/application/commands/held-asks.ts',
      ),
      'utf8',
    );
    const from = held.indexOf('const HELD_KINDS');
    const kinds = [
      ...held.slice(from, held.indexOf('] as const', from)).matchAll(/'([A-Z_]+)'/g),
    ].map((m) => m[1] ?? '');
    expect(kinds).toHaveLength(3);
    expect(Object.keys(COMPANY_ITEM).sort()).toEqual(kinds.sort());
    for (const text of Object.values(COMPANY_ITEM)) expect(text.before).not.toMatch(/payout/);
  });

  it('closing says that it works only once the request has ended', () => {
    for (const subject of SUBJECTS) {
      expect(closingLostRecord(subject)).toMatch(/only when the request has ended/);
    }
  });
});

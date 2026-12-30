import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ITEM_ID, COMPANY_ID, item } from './fixtures';
import {
  COMPANY_ITEM,
  HELD_COMPANY_ITEM,
  HELD_CUSTOMER_ITEM,
  CONFLICT_CUSTOMER_ITEM,
  CUSTOMER_ITEM,
  MISMATCH_CUSTOMER_ITEM,
  type LostSubject,
  RECOVERY_RESULT,
  type RecoveryResult,
  SPARE_CUSTOMER_ITEM,
  closingLostRecord,
  companyItem,
  companyOf,
  customerRecordItem,
  isAboutCompany,
  isLostCompanyAccount,
  isLostCustomerRecord,
  keepAnswer,
  nextSteps,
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

  it('an answer that is here already is confirmed at any time, without the commerce lead (G-OPSW-008-9)', () => {
    for (const subject of SUBJECTS) {
      expect(words(subject, 'ANSWERED')).toContain('This has no time limit');
      expect(words(subject, 'ANSWERED')).not.toMatch(/23 hours|commerce lead/);
    }
  });

  it('not taken: send again comes first, and closing only when that is no longer possible', () => {
    for (const subject of SUBJECTS) {
      const text = words(subject, 'NOT_TAKEN');
      expect(text).toMatch(
        /Send the same request again first\..*23 hours.*too late.*already settled while the item is still open, close the item/,
      );
      expect(text).not.toContain('commerce lead');
    }
  });

  it('a record held already may answer a repeat too: then nothing was sent', () => {
    for (const subject of SUBJECTS) {
      expect(words(subject, 'TAKEN')).toContain('If you sent the request again, nothing was sent');
      expect(recoveryWords(subject, 'TAKEN', null).title).not.toContain('found');
    }
  });

  it('a found record is named by the time the provider made it', () => {
    expect(recoveryWords('customer', 'FOUND', AT).title).toContain(`, made ${AT}.`);
    expect(recoveryWords('customer', 'FOUND', AT).body).toContain('Nothing is stored yet');
  });
});

describe('what may follow (ADR-0019 B: look first)', () => {
  it('nothing before a look; confirm after a found one; repeat only where none was found or taken', () => {
    expect(nextSteps(undefined)).toEqual([]);
    const after = (step: 'confirm' | 'answer' | 'repeat') =>
      RESULTS.filter((result) => nextSteps({ result, createdAt: AT }).includes(step)).sort();
    expect(after('confirm')).toEqual(['FOUND']);
    expect(after('answer')).toEqual(['ANSWERED', 'NOT_TAKEN']);
    expect(nextSteps({ result: 'NOT_TAKEN', createdAt: null })).toEqual(['repeat', 'answer']);
    expect(after('repeat')).toEqual(['NONE', 'NOT_TAKEN', 'REPEAT_NOT_TAKEN', 'STILL_UNCLEAR']);
  });

  it('a found record without its time cannot be confirmed', () => {
    expect(nextSteps({ result: 'FOUND', createdAt: null })).toEqual([]);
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

describe('which items are about a lost record (P-7)', () => {
  const unclear = (about: 'CUSTOMER_RECORD' | 'PAYOUT' | 'PAYMENT') =>
    item({ kind: 'PROVIDER_OUTCOME_UNKNOWN', about });

  it('the server says that an unclear item is about the homeowner’s customer record', () => {
    expect(isLostCustomerRecord(unclear('CUSTOMER_RECORD'))).toBe(true);
    expect(isLostCustomerRecord(unclear('PAYMENT'))).toBe(false);
    expect(isLostCustomerRecord(unclear('PAYOUT'))).toBe(false);
    // two answers that disagree are not settled by looking again
    expect(
      isLostCustomerRecord(item({ kind: 'PROVIDER_ANSWER_CONFLICT', about: 'CUSTOMER_RECORD' })),
    ).toBe(false);
  });

  it('a spare customer record has its own words, and the same kind about a payment keeps its own', () => {
    const late = (about: 'CUSTOMER_RECORD' | 'PAYMENT') =>
      item({ kind: 'CONFIRMATION_REQUIRED', about });
    expect(customerRecordItem(late('CUSTOMER_RECORD'))).toBe(SPARE_CUSTOMER_ITEM);
    expect(customerRecordItem(late('PAYMENT'))).toBeUndefined();
    expect(customerRecordItem(unclear('CUSTOMER_RECORD'))).toBe(CUSTOMER_ITEM);
    // nothing about it is looked for again
    expect(isLostCustomerRecord(late('CUSTOMER_RECORD'))).toBe(false);
    expect(SPARE_CUSTOMER_ITEM.before).toMatch(/has a record.*stored first/);
    expect(COMPANY_ITEM.CONFIRMATION_REQUIRED?.before).toMatch(/has its account.*stored first/);
  });

  it('two answers, or a number used twice, about a customer record: no word about a payout, a refund or sending again', () => {
    const about = 'CUSTOMER_RECORD' as const;
    const conflict = customerRecordItem(item({ kind: 'PROVIDER_ANSWER_CONFLICT', about }));
    const mismatch = customerRecordItem(item({ kind: 'PROVIDER_CALL_MISMATCH', about }));
    expect(conflict).toBe(CONFLICT_CUSTOMER_ITEM);
    expect(mismatch).toBe(MISMATCH_CUSTOMER_ITEM);
    for (const text of [conflict, mismatch]) {
      expect(text?.before).toContain('tell the commerce lead');
      expect([text?.label, text?.before].join(' ')).not.toMatch(/payout|refund|send it again/);
    }
  });

  it('a second record or account: the words claim no more than the server knows, and say what to do if it is in use', () => {
    for (const { before } of [SPARE_CUSTOMER_ITEM, HELD_CUSTOMER_ITEM]) {
      expect(before).toContain('The customer has a record');
      expect(before).not.toContain('can pay');
    }
    for (const text of [HELD_COMPANY_ITEM, COMPANY_ITEM.CONFIRMATION_REQUIRED]) {
      expect(text?.before).toMatch(/did set up a second one, leave this item open/);
    }
  });

  it('an API older than this screen leaves the field out, and nothing is guessed', () => {
    const older: Partial<ReturnType<typeof item>> = unclear('CUSTOMER_RECORD');
    Reflect.deleteProperty(older, 'about');
    expect(isLostCustomerRecord(older as ReturnType<typeof item>)).toBe(false);
  });

  const listed = (kind: string, company: string | null = COMPANY_ID) => ({
    id: ITEM_ID,
    kind,
    payee_organization_id: company,
  });

  it('an item that names a company is about its account; only an unclear one can be settled', () => {
    expect(isAboutCompany(listed('PROVIDER_ANSWER_CONFLICT'))).toBe(true);
    expect(isAboutCompany(listed('UNMATCHED_CAPTURE', null))).toBe(false);
    // it names the company, and is handled with the other reports
    expect(isAboutCompany(listed('UNMATCHED_PAYOUT'))).toBe(false);
    expect(companyOf(listed('UNMATCHED_PAYOUT'))).toBe(COMPANY_ID);
    // an API older than this screen leaves the field out
    expect(isAboutCompany({})).toBe(false);
    expect(isLostCompanyAccount(listed('PROVIDER_OUTCOME_UNKNOWN'))).toBe(true);
    expect(isLostCompanyAccount(listed('PROVIDER_ANSWER_CONFLICT'))).toBe(false);
    expect(isLostCompanyAccount(listed('PROVIDER_OUTCOME_UNKNOWN', null))).toBe(false);
  });

  it('once Fixora holds the record, nothing is looked for or sent again, and the item can be closed at once', () => {
    const customer = { ...unclear('CUSTOMER_RECORD'), record_held: true };
    expect(isLostCustomerRecord(customer)).toBe(false);
    expect(customerRecordItem(customer)).toBe(HELD_CUSTOMER_ITEM);
    // the server says it of a customer record only
    expect(customerRecordItem({ ...unclear('PAYMENT'), record_held: true })).toBeUndefined();
    const company = { ...listed('PROVIDER_OUTCOME_UNKNOWN'), record_held: true };
    expect(isLostCompanyAccount(company)).toBe(false);
    expect(companyItem(company)).toBe(HELD_COMPANY_ITEM);
    // another kind keeps its words; and so does an item of an API that leaves the field out
    expect(companyItem({ ...company, kind: 'PROVIDER_ANSWER_CONFLICT' })).toBe(
      COMPANY_ITEM.PROVIDER_ANSWER_CONFLICT,
    );
    expect(companyItem(listed('PROVIDER_OUTCOME_UNKNOWN'))).toBe(
      COMPANY_ITEM.PROVIDER_OUTCOME_UNKNOWN,
    );
    for (const { before } of [HELD_CUSTOMER_ITEM, HELD_COMPANY_ITEM]) {
      expect(before).toMatch(/keeps using it.*not sent again.*unused second one/);
      expect(before).not.toMatch(/23 hours|Send it again/);
    }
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
    const spare = /const SPARE_KIND = '([A-Z_]+)'/.exec(held)?.[1] ?? '';
    expect(spare).toBe('CONFIRMATION_REQUIRED');
    // and the item about an account that is not active, which no lost answer opens (G-COM-002-7)
    expect(Object.keys(COMPANY_ITEM).sort()).toEqual([...kinds, spare, 'PAYEE_NOT_READY'].sort());
    for (const text of Object.values(COMPANY_ITEM)) expect(text.before).not.toMatch(/payout/);
    // G-COM-002-7: the item names no customer, so it asks nobody to tell one
    expect(COMPANY_ITEM.PAYEE_NOT_READY?.before).not.toMatch(/tell them/);
  });

  it('closing says that sending again comes first, and when the server allows it', () => {
    for (const subject of SUBJECTS) {
      expect(closingLostRecord(subject)).toMatch(
        /did not take the request.*Send it again first.*23 hours.*refused/,
      );
    }
  });
});

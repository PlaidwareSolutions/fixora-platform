import { describe, expect, test } from 'vitest';

import {
  characterLength,
  isBoundedText,
  isOwnerLabel,
  isParameterName,
  isPolicyName,
  isReasonCode,
  isSubjectReference,
  isUuid,
  subjectReference,
  uuid,
  validDate,
} from './identifiers.js';

describe('the identifier and text shapes the risk schema stores', () => {
  test('policy names follow definePolicy: lowercase dotted segments, at most 128 characters', () => {
    for (const name of [
      'fixture.sample-limit',
      'trust-risk.hold.criteria',
      `a.${'b'.repeat(126)}`,
    ]) {
      expect(isPolicyName(name)).toBe(true);
    }
    for (const name of [
      'single',
      'Upper.case',
      'a..b',
      '.a.b',
      'a.b.',
      `a.${'b'.repeat(127)}`,
      1,
    ]) {
      expect(isPolicyName(name)).toBe(false);
    }
  });

  test('owner labels, parameter names and reason codes', () => {
    expect(isOwnerLabel('trust-risk')).toBe(true);
    expect(isOwnerLabel(' ')).toBe(false);
    expect(isOwnerLabel('a\u0007b')).toBe(false);
    expect(isOwnerLabel('x'.repeat(65))).toBe(false);
    expect(isParameterName('maxAmount_2')).toBe(true);
    for (const name of ['MaxAmount', '2max', 'max-amount', 'm'.repeat(65)]) {
      expect(isParameterName(name)).toBe(false);
    }
    expect(isReasonCode('LIMIT_EXCEEDED')).toBe(true);
    for (const code of ['limit', 'LIMIT__X', '_LIMIT', 'L'.repeat(65)]) {
      expect(isReasonCode(code)).toBe(false);
    }
  });

  test('bounded text counts code points like PostgreSQL length() and refuses control characters', () => {
    expect(characterLength('\u{1F600}')).toBe(1);
    expect(isBoundedText('\u{1F600}'.repeat(10), 10)).toBe(true);
    expect(isBoundedText('a'.repeat(11), 10)).toBe(false);
    expect(isBoundedText('a\u0085b', 10)).toBe(false);
    expect(isBoundedText('\t', 10)).toBe(false);
  });

  test('subjects use the PolicySubject bounds and are copied with exactly type and id', () => {
    const subject = { type: 'user_account', id: 'a1', extra: 'dropped' };
    expect(isSubjectReference(subject)).toBe(true);
    expect(subjectReference(subject, 'subject')).toEqual({ type: 'user_account', id: 'a1' });
    for (const bad of [
      { type: 'User', id: 'a1' },
      { type: 'user', id: ' ' },
      { type: 'user', id: 'x'.repeat(257) },
      { type: 't'.repeat(65), id: 'a1' },
      { type: 'user', id: 'a\nb' },
      'user:a1',
    ]) {
      expect(isSubjectReference(bad)).toBe(false);
    }
    expect(() => subjectReference({ type: 'user', id: 'secret\n' }, 'subject')).toThrow(
      /^subject must be/,
    );
  });

  test('a subject id has one spelling: a uuid lower-cased, surrounding whitespace refused', () => {
    // Review finding: holds matched subject ids by exact text, so a hold placed under an
    // upper-case uuid or a padded id was missed by a lookup under the canonical id ("not held").
    expect(
      subjectReference({ type: 'user', id: '3F2A9C10-4E5F-4A6B-8C7D-9E0F1A2B3CDE' }, 'subject'),
    ).toEqual({ type: 'user', id: '3f2a9c10-4e5f-4a6b-8c7d-9e0f1a2b3cde' });
    expect(subjectReference({ type: 'job', id: 'Ext-Ref-7' }, 'subject')).toEqual({
      type: 'job',
      id: 'Ext-Ref-7',
    });
    for (const id of ['3f2a9c10-4e5f-4a6b-8c7d-9e0f1a2b3cde ', ' a1', 'a1\u00a0', '\u3000a1']) {
      expect(isSubjectReference({ type: 'user', id })).toBe(false);
      expect(() => subjectReference({ type: 'user', id }, 'subject')).toThrow(/^subject must be/);
    }
  });

  test('uuids and dates', () => {
    expect(isUuid('7A1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D')).toBe(true);
    expect(uuid('7A1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D', 'id')).toBe(
      '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    );
    expect(() => uuid('nope', 'id')).toThrow('id must be a uuid');
    const at = new Date('2026-11-02T00:00:00Z');
    expect(validDate(at, 'at')).toEqual(at);
    expect(validDate(at, 'at')).not.toBe(at);
    expect(() => validDate(new Date('x'), 'at')).toThrow('at must be a valid Date');
    expect(() => validDate('2026-11-02', 'at')).toThrow(TypeError);
  });
});

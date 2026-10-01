import { DatabaseError } from 'pg';
import { describe, expect, test } from 'vitest';

import { DriverQueryError } from './driver.js';
import { isConnectionSqlstate, toDriverQueryError } from './pg-driver.js';

const NOT_A_REAL_PASSWORD = 'not-a-real-password';

/** What the driver would say; it must never leave the seam. */
const PROVIDER_TEXT = `duplicate key value violates unique constraint "users_email_key" DETAIL: Key (email)=(someone@example.test) already exists. at postgres://fixora:${NOT_A_REAL_PASSWORD}@db.internal/fixora`;

function databaseError(code: string | undefined): DatabaseError {
  const error = new DatabaseError(PROVIDER_TEXT, PROVIDER_TEXT.length, 'error');
  error.code = code;
  error.constraint = 'users_email_key';
  error.schema = 'identity';
  error.table = 'users';
  error.detail = 'Key (email)=(someone@example.test) already exists.';
  error.hint = 'a hint';
  return error;
}

describe('the pg adapter translates every rejection into a DriverQueryError (FIX-DATA-003 S-7)', () => {
  test.each([
    ['23505', 'statement'],
    ['42P01', 'statement'],
    ['40P01', 'statement'],
    ['08006', 'connection'],
    ['08P01', 'connection'],
    ['57P01', 'connection'],
    ['57P02', 'connection'],
    ['57P03', 'connection'],
    ['53300', 'connection'],
    [undefined, 'statement'],
  ] as const)(
    'a DatabaseError with SQLSTATE %s is a %s failure keeping its identifiers',
    (code, kind) => {
      const translated = toDriverQueryError(databaseError(code));
      expect(translated).toBeInstanceOf(DriverQueryError);
      expect(translated.kind).toBe(kind);
      expect(translated.sqlstate).toBe(code);
      expect(translated.constraint).toBe('users_email_key');
      expect(translated.schema).toBe('identity');
      expect(translated.table).toBe('users');
      expect(translated.cause).toBeInstanceOf(DatabaseError);
    },
  );

  test('anything else the driver throws is a connection-class (transport) failure', () => {
    const socket = Object.assign(new Error('Connection terminated unexpectedly'), {
      code: 'ECONNRESET',
    });
    const translated = toDriverQueryError(socket);
    expect(translated.kind).toBe('connection');
    expect(translated.sqlstate).toBeUndefined();
    expect(translated.cause).toBe(socket);
    expect(toDriverQueryError('text').kind).toBe('connection');
  });

  test('the message is fixed text with no provider text, detail, hint, key value or credential', () => {
    for (const translated of [
      toDriverQueryError(databaseError('23505')),
      toDriverQueryError(databaseError('08006')),
      toDriverQueryError(new Error(PROVIDER_TEXT)),
    ]) {
      expect([
        'the database rejected a statement',
        'the database connection failed while a statement was running',
      ]).toContain(translated.message);
      expect(translated.message).not.toContain('users_email_key');
      expect(translated.message).not.toContain('someone@example.test');
      expect(translated.message).not.toContain('not-a-real-password');
      expect(translated.message).not.toContain('hint');
      expect(JSON.stringify(translated)).not.toContain('someone@example.test');
      expect(Object.keys(translated)).not.toContain('detail');
      expect(Object.keys(translated)).not.toContain('hint');
    }
  });

  test('isConnectionSqlstate covers class 08, the server-shutdown conditions and too many connections', () => {
    expect(
      ['08000', '08003', '08006', '57P01', '57P02', '57P03', '53300'].every(isConnectionSqlstate),
    ).toBe(true);
    expect(['23505', '40001', '42P01', '53200', '57014', '25P02'].some(isConnectionSqlstate)).toBe(
      false,
    );
  });
});

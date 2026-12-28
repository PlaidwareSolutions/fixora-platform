import type { Intent } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { createIntentBook } from './intent-book';

const intent = (n: string): Intent => ({ idempotencyKey: `key-${n}`, correlationId: `c-${n}` });

describe('the intent book (AC-08)', () => {
  it('reuses the key of a failed step for an unchanged payload', () => {
    const book = createIntentBook();
    book.record('create', 'p1', { ok: false, intent: intent('1') });
    expect(book.intentFor('create', 'p1')).toEqual(intent('1'));
  });

  it('gives a changed payload a new key', () => {
    const book = createIntentBook();
    book.record('create', 'p1', { ok: false, intent: intent('1') });
    expect(book.intentFor('create', 'p2')).toBeUndefined();
  });

  it('drops the key after a success and keeps steps apart', () => {
    const book = createIntentBook();
    book.record('grant', 'p', { ok: false, intent: intent('g') });
    book.record('join', 'p', { ok: false, intent: intent('j') });
    book.record('grant', 'p', { ok: true, intent: intent('g') });
    expect(book.intentFor('grant', 'p')).toBeUndefined();
    expect(book.intentFor('join', 'p')).toEqual(intent('j'));
    book.record('leave', 'p', { ok: false, intent: intent('l') });
    book.forget('leave');
    expect(book.intentFor('leave', 'p')).toBeUndefined();
    expect(book.intentFor('join', 'p')).toEqual(intent('j'));
    book.clear();
    expect(book.intentFor('join', 'p')).toBeUndefined();
  });
});

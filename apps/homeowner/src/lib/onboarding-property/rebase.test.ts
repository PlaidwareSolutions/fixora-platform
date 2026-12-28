import { describe, expect, it } from 'vitest';

import { sameAddressPart } from './address';
import { sameNumber } from './identifier-edit';
import { answerClash, rebase, savedField, startDraft, typeInto } from './rebase';

/** What a form holds when someone else changes the same record meanwhile (review of #995). */
const start = () => startDraft(3, { model: 'M-1', serial: 'S-1' });

describe('a form over a record someone else can change', () => {
  it('keeps everything for the record it knows and for an older one', () => {
    const draft = typeInto(start(), 'model', 'M-2');
    expect(rebase(draft, 3, { model: 'X', serial: 'X' }, sameNumber)).toBe(draft);
    expect(rebase(draft, 2, { model: 'X', serial: 'X' }, sameNumber)).toBe(draft);
  });

  it('moves a field nobody typed in to the saved value, and says so', () => {
    const draft = typeInto(start(), 'model', 'M-2');
    expect(rebase(draft, 4, { model: 'M-1', serial: 'S-OTHER' }, sameNumber)).toEqual({
      version: 4,
      base: { model: 'M-1', serial: 'S-OTHER' },
      typed: { model: 'M-2', serial: 'S-OTHER' },
      clashes: [],
      moved: ['serial'],
    });
  });

  it('asks about a field both changed, keeping what was typed until the answer', () => {
    const draft = rebase(
      typeInto(start(), 'model', 'M-MINE'),
      4,
      { model: 'M-OTHER', serial: 'S-1' },
      sameNumber,
    );
    expect(draft).toMatchObject({
      base: { model: 'M-OTHER' },
      typed: { model: 'M-MINE' },
      clashes: ['model'],
      moved: [],
    });
    expect(answerClash(draft, 'model', 'typed')).toMatchObject({
      typed: { model: 'M-MINE' },
      clashes: [],
    });
    expect(answerClash(draft, 'model', 'saved')).toMatchObject({
      typed: { model: 'M-OTHER' },
      clashes: [],
    });
  });

  it('keeps an unanswered question over a newer record that did not touch the field', () => {
    const asked = rebase(
      typeInto(start(), 'model', 'M-MINE'),
      4,
      { model: 'M-OTHER', serial: 'S-1' },
      sameNumber,
    );
    const later = rebase(asked, 5, { model: 'M-OTHER', serial: 'S-2' }, sameNumber);
    expect(later).toMatchObject({ clashes: ['model'], moved: ['serial'] });
    // and still says what moved when a third read changes nothing more
    expect(rebase(later, 6, { model: 'M-OTHER', serial: 'S-2' }, sameNumber)).toMatchObject({
      clashes: ['model'],
      moved: ['serial'],
    });
  });

  it('asks nothing when both came to the same value', () => {
    const draft = typeInto(startDraft(1, { region: 'TX' }), 'region', 'ok ');
    expect(rebase(draft, 2, { region: 'OK' }, sameAddressPart)).toMatchObject({
      clashes: [],
      moved: [],
    });
  });

  it('an untouched field takes the saved value, also when only the capitals differ', () => {
    const start = startDraft(1, { city: 'springfield', region: 'tx' });
    expect(rebase(start, 2, { city: 'Springfield', region: 'TX' }, sameAddressPart)).toMatchObject({
      typed: { city: 'Springfield', region: 'TX' },
      moved: ['city'],
      clashes: [],
    });
    // capitals the person corrected are a change of theirs, except in the state
    const typed = typeInto(typeInto(start, 'city', 'Springfield'), 'region', 'TX');
    expect(rebase(typed, 2, { city: 'Shelbyville', region: 'OK' }, sameAddressPart)).toMatchObject({
      typed: { city: 'Springfield', region: 'OK' },
      moved: ['region'],
      clashes: ['city'],
    });
  });

  it('knows its own save: the field is recorded and its version is not a change of someone else', () => {
    const draft = savedField(typeInto(start(), 'model', 'M-2'), 'model', 'M-2', 4);
    expect(draft).toMatchObject({ version: 4, base: { model: 'M-2', serial: 'S-1' } });
    expect(rebase(draft, 4, { model: 'M-2', serial: 'S-1' }, sameNumber)).toBe(draft);
  });
});

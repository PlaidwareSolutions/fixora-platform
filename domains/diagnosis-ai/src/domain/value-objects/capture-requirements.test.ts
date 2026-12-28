import { describe, expect, test } from 'vitest';

import {
  assertCaptureWording,
  assertReleaseCaptureWording,
  placeholderCaptureWording,
} from './capture-requirements.js';

/**
 * FIX-HO-005, amendment A-23 and the owner decision of 2026-12-26: the draft capture
 * wording reads as the finished product, and a release composition refuses it.
 */
describe('the placeholder capture wording', () => {
  const set = placeholderCaptureWording();

  test('is valid, frozen and marked not for release', () => {
    expect(() => {
      assertCaptureWording(set, 't');
    }).not.toThrow();
    expect(set.release_status).toBe('NOT_FOR_RELEASE');
    expect(Object.isFrozen(set)).toBe(true);
    expect(Object.isFrozen(set.consents)).toBe(true);
    expect(Object.isFrozen(set.guidance)).toBe(true);
  });

  test('each card ends with the one mark, and no text describes itself', () => {
    const texts = [
      ...set.consents.map((c) => c.purpose_text),
      set.people_in_frame.text,
      set.declined_notice,
      set.no_evidence_notice,
      ...set.guidance.map((g) => g.text),
    ];
    expect(texts.length).toBeGreaterThan(4);
    // the two consents are one card, and the filming tips are one list
    expect(texts.map((text) => text.endsWith(' (Placeholder)'))).toEqual([
      false,
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      true,
    ]);
    for (const text of texts) {
      expect(text.replace(/ \(Placeholder\)$/, '')).not.toMatch(
        /placeholder|for release|counsel|supplied by|\bOD-/i,
      );
    }
    // nobody is told that this consent wording is final
    expect(set.consents.map((c) => c.purpose_text).join(' ')).toMatch(
      /final wording of both choices is being prepared/,
    );
  });

  test('declining is said as it is: the case is not sent and cannot be sent without the choice', () => {
    expect(set.declined_notice).toMatch(/has not been sent/);
    expect(set.declined_notice).toMatch(/cannot be sent from here without this choice/);
  });

  test('the people statement changed, so an answer to the earlier one does not count for it', () => {
    expect(set.people_in_frame.confirmation_key).not.toBe('people_in_frame_confirmed');
    expect(set.version).toBeGreaterThan(1);
  });

  test('has both consent types and a confirmation key the answer command accepts', () => {
    expect(set.consents.map((c) => c.consent_type).sort()).toEqual([
      'audio_narration',
      'media_capture',
    ]);
    expect(set.people_in_frame.confirmation_key).toMatch(/^[a-z][a-z0-9._-]{0,63}$/);
  });
});

describe('assertCaptureWording', () => {
  const refuses = (mutate: (set: Record<string, unknown>) => void): void => {
    const set: Record<string, unknown> = { ...placeholderCaptureWording() };
    mutate(set);
    expect(() => {
      assertCaptureWording(set, 't');
    }).toThrow(TypeError);
  };

  test('refuses malformed sets', () => {
    refuses((s) => (s.consents = []));
    refuses((s) => (s.release_status = 'MAYBE'));
    refuses((s) => (s.declined_notice = ''));
    refuses((s) => (s.no_evidence_notice = ''));
    refuses((s) => (s.people_in_frame = { confirmation_key: 'Bad Key', text: 'x' }));
    refuses(
      (s) =>
        (s.guidance = [
          { key: 'a', text: 'x' },
          { key: 'a', text: 'y' },
        ]),
    );
    refuses((s) => (s.version = -1));
    expect(() => {
      assertCaptureWording(null, 't');
    }).toThrow(TypeError);
  });

  test('the message never names a text', () => {
    try {
      assertCaptureWording({ ...placeholderCaptureWording(), consents: [] }, 't');
    } catch (error) {
      expect((error as Error).message).not.toMatch(/placeholder|photos/i);
    }
  });
});

describe('assertReleaseCaptureWording', () => {
  test('refuses a missing and a not-for-release set, accepts a governed one', () => {
    expect(() => {
      assertReleaseCaptureWording(undefined);
    }).toThrow(/capture wording/);
    expect(() => {
      assertReleaseCaptureWording(placeholderCaptureWording());
    }).toThrow(/not for release/);
    expect(() => {
      assertReleaseCaptureWording({ ...placeholderCaptureWording(), release_status: 'GOVERNED' });
    }).not.toThrow();
  });
});

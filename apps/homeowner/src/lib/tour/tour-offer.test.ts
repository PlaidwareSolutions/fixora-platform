import { describe, expect, it, vi } from 'vitest';

import { createTourOffer } from './tour-offer';

const KEY = 'fixora.homeowner.tour';

function device(value?: string) {
  const kept = new Map(value === undefined ? [] : [[KEY, value]]);
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, text: string) => void kept.set(key, text),
    removeItem: (key: string) => void kept.delete(key),
  };
}
const none = () => undefined;

describe('the offer of the short tour', () => {
  it('is made only after the device answered, and not again once it was answered', () => {
    const offer = createTourOffer();
    const seen = vi.fn();
    offer.subscribe(seen);
    expect(offer.isOffered()).toBe(false);
    const storage = device();
    offer.start(storage, none);
    expect(offer.isOffered()).toBe(true);
    offer.answer();
    expect(offer.isOffered()).toBe(false);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(storage.kept.get(KEY)).toBe('{"answered":true,"v":1}');
    // the next page load on the same device
    const later = createTourOffer();
    later.start(storage, none);
    expect(later.isOffered()).toBe(false);
  });

  it('a tour opened from its address counts, before the home page was seen', () => {
    const offer = createTourOffer();
    const storage = device();
    offer.answer(storage);
    offer.start(storage, none);
    expect(offer.isOffered()).toBe(false);
  });

  it('a device that keeps nothing still takes the answer for this page load', () => {
    const offer = createTourOffer();
    offer.start(undefined, none);
    expect(offer.isOffered()).toBe(true);
    offer.answer();
    offer.start(undefined, none);
    expect(offer.isOffered()).toBe(false);
  });

  it('drops and reports a record of another build', () => {
    const storage = device('{"answered":true,"v":9}');
    const rejected = vi.fn();
    const offer = createTourOffer();
    offer.start(storage, rejected);
    expect(rejected).toHaveBeenCalledWith('unknown_version');
    expect(storage.kept.size).toBe(0);
    expect(offer.isOffered()).toBe(true);
  });
});

import { plainAction, plainName } from '@fixora/staff-shell';

/**
 * Plain reading of the system's own names: `fulfillment.booking-blocks`, `platform_admin`,
 * `LEAK_REPAIR`, `vetoWindowHours`. Mechanical only: the words are the key's own, in its order, so a
 * plain name never says more than the key does. A screen shows the key itself beside it.
 */

export { plainAction, plainName };

/** The units a setting's key may end in, as words. */
const UNITS: Readonly<Record<string, string>> = Object.freeze({
  seconds: 'seconds',
  minutes: 'minutes',
  hours: 'hours',
  days: 'days',
  bps: 'basis points',
});

/** A policy setting (`vetoWindowHours`): its words, and its unit when the key ends in one. */
export function plainSetting(key: string): string {
  const name = plainName(key);
  const at = name.lastIndexOf(' ');
  const last = name.slice(at + 1);
  const unit = at > 0 && Object.hasOwn(UNITS, last) ? UNITS[last] : undefined;
  return unit === undefined ? name : `${name.slice(0, at)}, in ${unit}`;
}

/** The same words inside a sentence: a small first letter, but "AI" stays "AI". */
export const inSentence = (text: string): string =>
  text.replace(/^[A-Z](?![A-Z])/, (first) => first.toLowerCase());

/** The first part of a dotted key and the rest, both read plainly: the area and the name in it. */
export function plainParts(key: string): { readonly area: string; readonly name: string } {
  const at = key.indexOf('.');
  return at <= 0 || at === key.length - 1
    ? { area: '', name: plainName(key) }
    : { area: plainName(key.slice(0, at)), name: plainName(key.slice(at + 1)) };
}

/** An event name (`fixora.<area>.<event>`): the same reading without the product's own prefix. */
export const plainEvent = (event: string): string =>
  plainParts(event.replace(/^fixora\./, '')).name;

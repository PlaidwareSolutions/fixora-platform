/**
 * Plain reading of the system's own names, for both staff applications: `platform_admin`,
 * `LEAK_REPAIR`, `operations.case.viewed`. Mechanical only: the words are the key's own, in its
 * order, so a plain name never says more than the key does. A screen shows the key itself beside it.
 */

/** Words that stay in capitals. */
const CAPITALS: ReadonlySet<string> = new Set(['ai', 'api', 'id', 'zip', 'sms', 'hvac', 'url']);

/** The words of one key, first letter in capitals; the key itself when it holds no word. */
export function plainName(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s._:/-]+/)
    .filter((word) => word !== '')
    .map((word) => (CAPITALS.has(word.toLowerCase()) ? word.toUpperCase() : word.toLowerCase()));
  const text = words.join(' ');
  return text === '' ? key : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** An action of the audit history (`identity.user.suspend`): what it was done to, and what was done. */
export const plainAction = (action: string): string =>
  plainName(action.split('.').slice(-2).join('.'));

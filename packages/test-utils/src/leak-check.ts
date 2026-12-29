/**
 * @fixora/test-utils/leak-check: what a "this short number appears nowhere" check may leave out.
 *
 * Every page and log carries many random identifiers, and one of them can hold the same six digits
 * as a one-time code by chance (CI met one in a correlation id). A check that searches for a short
 * code therefore reads the text without its random identifiers, and only without these.
 *
 * This entry resolves to its source, not to `dist`: CI lists the browser specs of `tests/e2e` before
 * anything is built. So it imports nothing and uses only syntax that Playwright and Node can strip.
 */

/**
 * The one shape taken out: a complete version 4 UUID as `crypto.randomUUID` writes it (lower case,
 * its version and variant digits in place), which is random by definition. It must stand on its own:
 * a hexadecimal digit directly before or after it means it is part of something longer, which stays.
 * A percent-encoded character before it (`%22`) is a separator, not digits of its own.
 */
const RANDOM_UUID =
  /(?:(?<![0-9a-f])|(?<=%[0-9A-Fa-f]{2}))[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![0-9a-f])/g;

/**
 * `text` with each random identifier replaced by `<id>`, so its neighbours never join. Everything
 * else is untouched: timestamps, long digit runs, hexadecimal digests, other identifiers and parts
 * of a UUID are still searched. For short numeric codes only; search the raw text for a secret that
 * cannot occur by chance.
 */
export function withoutRandomIds(text: string): string {
  return text.replace(RANDOM_UUID, '<id>');
}

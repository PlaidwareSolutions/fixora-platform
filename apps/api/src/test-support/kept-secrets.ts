/**
 * What may stand in no audit row, event or log line (FIX-COM-005 D-12): the shapes of a provider key,
 * a webhook secret and a client secret. One list for the API suites that scan what a run left behind;
 * each adds the references and the card rule of its own fixtures.
 */
const KEY_SHAPES = /(?:sk|rk|pk)_(?:test|live)_|whsec_|_secret_/;

/** The first forbidden key shape in `text`, or nothing. */
export const keptKeyShapes = (text: string): readonly string[] => KEY_SHAPES.exec(text) ?? [];

/** Made-up values of each shape, put together here so that no secret scanner stops at this file. */
export const LEAKING_VALUES: readonly string[] = Object.freeze([
  ['sk', 'test', 'aaaaaaaaaaaaaaaaaaaaaaaa'].join('_'),
  ['whsec', 'bbbbbbbbbbbbbbbbbbbbbbbb'].join('_'),
  ['pi', 'cccccccc', 'secret', 'dddddddddddd'].join('_'),
  '4242'.repeat(4),
]);

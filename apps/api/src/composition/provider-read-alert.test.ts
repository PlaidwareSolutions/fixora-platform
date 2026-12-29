import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, test } from 'vitest';

/**
 * G-COM-002-5: no test starts the API with a real provider, so this holds that the bootstrap hands
 * Commerce the watched ports, never the plain ones.
 */
test('the bootstrap composes Commerce with the watched provider reads', () => {
  const source = readFileSync(fileURLToPath(new URL('../bootstrap.ts', import.meta.url)), 'utf8');
  expect(source.match(/payments\.providers/g)).toHaveLength(1);
  expect(source).toMatch(/providers: watchProviderReads\(payments\.providers, \{/);
});

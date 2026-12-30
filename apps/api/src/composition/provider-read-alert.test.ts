import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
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

/**
 * A refused key does not prove that a money call did nothing (ADR-0021 SC-8). So the mark only tells staff
 * about a read, and no payment rule may see it.
 */
test('only the watch of the reads asks whether a key or account was refused', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const users = ['apps', 'domains', 'packages', 'platform'].flatMap((area) =>
    readdirSync(join(root, area))
      .map((name) => join(root, area, name, 'src'))
      .filter((source) => existsSync(source))
      .flatMap((source) =>
        readdirSync(source, { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
          .map((file) => join(source, file)),
      )
      .filter((file) => /\bisAccessRefused\b/.test(readFileSync(file, 'utf8'))),
  );
  expect(users.map((file) => relative(root, file)).sort()).toEqual([
    'apps/api/src/composition/provider-read-alert.ts',
    'platform/adapters/src/failure.ts',
    'platform/adapters/src/index.ts',
  ]);
});

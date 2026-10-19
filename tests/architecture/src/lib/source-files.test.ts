import { chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from './scan.js';
import { removeFixture } from './test-support/fixture.js';
import { providerFixture } from './test-support/provider-fixture.js';

const roots: string[] = [];
const fixture = () => {
  const root = providerFixture();
  roots.push(root);
  return root;
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});
describe('required source discovery fails closed', () => {
  test.skipIf(process.platform === 'win32')(
    'an unenumerable package is reported rather than treated as having no manifest',
    () => {
      const root = fixture();
      const path = join(root, 'platform/audit');
      chmodSync(path, 0o000);
      try {
        expect(
          scanWorkspace(root).failures.some(
            (failure) =>
              failure.path === 'platform/audit' && failure.message.includes('cannot be enumerated'),
          ),
        ).toBe(true);
      } finally {
        chmodSync(path, 0o755);
      }
    },
  );
  test('a directory symlink is reported, never silently skipped or followed', () => {
    const root = fixture();
    symlinkSync(
      join(root, 'packages/shared/src'),
      join(root, 'apps/api/src/alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(scanWorkspace(root).failures).toMatchObject([
      {
        code: 'ARCH_SCAN_FAILED',
        path: 'apps/api/src/alias',
        message: 'source/configuration symlink is unsupported',
      },
    ]);
  });
  test('a workspace package symlink is reported', () => {
    const root = fixture();
    symlinkSync(
      join(root, 'packages/shared'),
      join(root, 'packages/alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(scanWorkspace(root).failures.some((failure) => failure.path === 'packages/alias')).toBe(
      true,
    );
  });
  test.skipIf(process.platform === 'win32')(
    'an unreadable source is a diagnostic, not an uncaught error',
    () => {
      const root = fixture();
      const path = join(root, 'packages/shared/src/index.ts');
      chmodSync(path, 0o000);
      try {
        expect(
          scanWorkspace(root).failures.some(
            (failure) =>
              failure.path === 'packages/shared/src/index.ts' &&
              failure.message.includes('cannot be read'),
          ),
        ).toBe(true);
      } finally {
        chmodSync(path, 0o644);
      }
    },
  );
  test.skipIf(process.platform === 'win32')(
    'an unenumerable required directory is a diagnostic',
    () => {
      const root = fixture();
      const path = join(root, 'apps/api/src/closed');
      mkdirSync(path);
      chmodSync(path, 0o000);
      try {
        expect(
          scanWorkspace(root).failures.some(
            (failure) =>
              failure.path === 'apps/api/src/closed' &&
              failure.message.includes('cannot be enumerated'),
          ),
        ).toBe(true);
      } finally {
        chmodSync(path, 0o755);
      }
    },
  );
});

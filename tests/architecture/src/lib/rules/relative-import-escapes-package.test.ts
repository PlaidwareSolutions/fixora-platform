import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { relativeImportEscapesPackageRule } from './relative-import-escapes-package.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return relativeImportEscapesPackageRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE', () => {
  test('the clean fixture passes: relative imports stay inside their package', () => {
    expect(run()).toEqual([]);
  });

  test('a relative import into another package or out of every package is rejected', () => {
    expect(
      run({
        'packages/shared/src/escape.ts':
          "import { audit } from '../../../platform/audit/src/index.js';\nimport { tool } from '../../../scripts/tool.mjs';\nexport const e = [audit, tool];\n",
      }),
    ).toEqual([
      'ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE [packages/shared/src/escape.ts:1] "../../../platform/audit/src/index.js": relative import leaves packages/shared into @fixora/platform-audit (platform/audit); packages are consumed through their public entry points only',
      'ARCH_RELATIVE_IMPORT_ESCAPES_PACKAGE [packages/shared/src/escape.ts:2] "../../../scripts/tool.mjs": relative import leaves packages/shared outside every workspace package; packages are consumed through their public entry points only',
    ]);
  });
});

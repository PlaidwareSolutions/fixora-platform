import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { domainPackageJson, makeFixture, removeFixture } from '../test-support/fixture.js';
import { bullmqImportRule } from './bullmq-import.js';

const roots: string[] = [];
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture({
    'domains/alpha/package.json': domainPackageJson('alpha'),
    ...files,
  });
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_BULLMQ_IMPORT (FIX-ID-004 AC-10)', () => {
  test('a file outside platform/queues that imports bullmq fails, whatever the form', () => {
    const scan = scanOf({
      'domains/alpha/src/a.ts': "import { Queue } from 'bullmq';\nexport const q = Queue;\n",
      'domains/alpha/src/b.ts': "import type { Job } from 'bullmq';\nexport type J = Job;\n",
      'domains/alpha/src/c.test.ts': "import { Worker } from 'bullmq';\nexport const w = Worker;\n",
    });
    expect(scan.failures).toEqual([]);
    expect(bullmqImportRule(scan).map((v) => v.path)).toEqual([
      'domains/alpha/src/a.ts',
      'domains/alpha/src/b.ts',
      'domains/alpha/src/c.test.ts',
    ]);
    expect(bullmqImportRule(scan)[0]?.code).toBe('ARCH_BULLMQ_IMPORT');
  });

  test('the same imports under platform/queues pass, and other third-party modules are not this rule', () => {
    const scan = scanOf({
      'platform/queues/package.json': JSON.stringify({
        name: '@fixora/platform-queues',
        version: '0.0.0',
        private: true,
        type: 'module',
      }),
      'platform/queues/src/worker.ts':
        "import { Worker } from 'bullmq';\nexport const w = Worker;\n",
      'domains/alpha/src/d.ts': "import { x } from 'bullmq-like';\nexport const y = x;\n",
    });
    expect(bullmqImportRule(scan).map((v) => v.path)).toEqual([]);
  });
});

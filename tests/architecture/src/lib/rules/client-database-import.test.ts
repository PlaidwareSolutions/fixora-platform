import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { clientDatabaseImportRule } from './client-database-import.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture(files);
  roots.push(root);
  return clientDatabaseImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_CLIENT_DATABASE_IMPORT', () => {
  test('the clean fixture passes: the backend deployable may import the database package', () => {
    expect(run()).toEqual([]);
  });

  test('a web client importing the database package by name or by path is rejected', () => {
    expect(
      run({
        'apps/web/src/app/db.ts':
          "import { db } from '@fixora/platform-database';\nimport { db as direct } from '../../../../platform/database/src/index.js';\nexport const dbs = [db, direct];\n",
      }),
    ).toEqual([
      'ARCH_CLIENT_DATABASE_IMPORT [apps/web/src/app/db.ts:1] "@fixora/platform-database": web client @fixora/web-client imports @fixora/platform-database (platform/database); a client never touches the database',
      'ARCH_CLIENT_DATABASE_IMPORT [apps/web/src/app/db.ts:2] "../../../../platform/database/src/index.js": web client @fixora/web-client imports @fixora/platform-database (platform/database); a client never touches the database',
    ]);
  });

  test("a web client importing another platform package is not this rule's concern", () => {
    expect(
      run({
        'apps/web/src/app/audit.ts':
          "import { audit } from '@fixora/platform-audit';\nexport const a = audit;\n",
      }),
    ).toEqual([]);
  });
});

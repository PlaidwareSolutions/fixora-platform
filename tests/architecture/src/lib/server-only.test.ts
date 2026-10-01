import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from './scan.js';
import { serverOnlyPackageReason, serverOnlyReason } from './server-only.js';
import { configPackageFiles, makeFixture, removeFixture } from './test-support/fixture.js';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('server-only targets', () => {
  const root = makeFixture({
    ...configPackageFiles(),
    'apps/web/src/app/edges.ts':
      "import { serverConfig } from '@fixora/platform-config';\nimport { publicConfig } from '@fixora/platform-config/public';\nimport { db } from '@fixora/platform-database';\nimport { audit } from '@fixora/platform-audit';\nimport { shared } from '@fixora/shared';\nimport { alpha } from '@fixora/domain-alpha';\nimport { readFileSync } from 'node:fs';\nimport { useState } from 'react';\nimport { sibling } from './sibling.js';\nimport { direct } from '../../../../platform/database/src/index.js';\nexport const all = [serverConfig, publicConfig, db, audit, shared, alpha, readFileSync, useState, sibling, direct];\n",
    'apps/web/src/app/sibling.ts': "export const sibling = 's';\n",
  });
  roots.push(root);
  const scan = scanWorkspace(root);
  const edges = scan.edges.filter((edge) => edge.file.path === 'apps/web/src/app/edges.ts');
  const reason = (specifier: string): string | null => {
    const edge = edges.find((candidate) => candidate.ref.specifier === specifier);
    if (edge === undefined) throw new Error(`no edge for ${specifier}`);
    return serverOnlyReason(edge);
  };

  test('the set is exactly: server config entry, database, Node-preset packages, built-ins', () => {
    expect(reason('@fixora/platform-config')).toBe(
      'the server configuration entry of @fixora/platform-config (platform/config); only "@fixora/platform-config/public" is browser-safe',
    );
    expect(reason('@fixora/platform-config/public')).toBeNull();
    expect(reason('@fixora/platform-database')).toBe(
      'the database package @fixora/platform-database (platform/database)',
    );
    expect(reason('@fixora/platform-audit')).toBe(
      '@fixora/platform-audit (platform/audit), which extends the Node.js preset and runs on the server only',
    );
    expect(reason('node:fs')).toBe('the Node.js built-in module "node:fs"');
  });

  test('browser-safe packages, domains, third-party modules and own files are not server-only', () => {
    expect(reason('@fixora/shared')).toBeNull();
    expect(reason('@fixora/domain-alpha')).toBeNull();
    expect(reason('react')).toBeNull();
    expect(reason('./sibling.js')).toBeNull();
  });

  test('a path into another package is judged as that package', () => {
    expect(reason('../../../../platform/database/src/index.js')).toBe(
      'the database package @fixora/platform-database (platform/database)',
    );
  });

  test('a package is server-only by its preset, never by its name', () => {
    const shared = scan.packages.find((pkg) => pkg.dir === 'packages/shared');
    if (shared === undefined) throw new Error('fixture has no shared package');
    expect(
      serverOnlyPackageReason({ ...shared, name: '@fixora/platform-server-secrets' }, ''),
    ).toBeNull();
    expect(serverOnlyPackageReason({ ...shared, nodeOnly: true }, '')).toBe(
      '@fixora/shared (packages/shared), which extends the Node.js preset and runs on the server only',
    );
  });
});

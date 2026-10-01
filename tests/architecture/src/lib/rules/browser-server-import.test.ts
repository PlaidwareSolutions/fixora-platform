import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import {
  configPackageFiles,
  makeFixture,
  packageJson,
  removeFixture,
} from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { browserServerImportRule } from './browser-server-import.js';

const roots: string[] = [];
const run = (files: Parameters<typeof makeFixture>[0] = {}): string[] => {
  const root = makeFixture({ ...configPackageFiles(), ...files });
  roots.push(root);
  return browserServerImportRule(scanWorkspace(root)).map(formatViolation);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const CLIENT = "'use client';\n";
const WEB = '@fixora/web-client';
const ROOT = "root apps/web/src/app/widget.tsx: 'use client' directive";
const TAIL =
  'a browser bundle never carries server configuration, Node-only code or a Node.js built-in';

describe('ARCH_BROWSER_SERVER_IMPORT', () => {
  test('the clean fixture passes: no module is browser-bound', () => {
    expect(run()).toEqual([]);
  });

  test('a use-client module importing the server configuration entry is rejected; the public entry is allowed', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { serverConfig } from '@fixora/platform-config';\nimport { publicConfig } from '@fixora/platform-config/public';\nexport const Widget = () => <p>{serverConfig}{publicConfig}</p>;\n`,
      }),
    ).toEqual([
      `ARCH_BROWSER_SERVER_IMPORT [apps/web/src/app/widget.tsx:2] "@fixora/platform-config": browser-bound module of web client ${WEB} (${ROOT}) imports the server configuration entry of @fixora/platform-config (platform/config); only "@fixora/platform-config/public" is browser-safe; ${TAIL}`,
    ]);
  });

  test('a server-side module of a web client may import server configuration', () => {
    expect(
      run({
        'apps/web/src/app/page.tsx':
          "import { serverConfig } from '@fixora/platform-config';\nexport default function Page() {\n  return <main>{serverConfig}</main>;\n}\n",
        'apps/web/src/app/layout.tsx':
          "import { db } from '@fixora/platform-audit';\nexport default function Layout() {\n  return <html>{db}</html>;\n}\n",
      }),
    ).toEqual([]);
  });

  test('a transitive import through a local hook into a Node-only package is rejected at the hook', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { useThing } from './use-thing.js';\nexport const Widget = () => <p>{useThing()}</p>;\n`,
        'apps/web/src/app/use-thing.ts':
          "import { audit } from '@fixora/platform-audit';\nexport const useThing = () => audit;\n",
      }),
    ).toEqual([
      `ARCH_BROWSER_SERVER_IMPORT [apps/web/src/app/use-thing.ts:1] "@fixora/platform-audit": browser-bound module of web client ${WEB} (${ROOT}, imported by apps/web/src/app/widget.tsx) imports @fixora/platform-audit (platform/audit), which extends the Node.js preset and runs on the server only; ${TAIL}`,
    ]);
  });

  test('the walk enters a shared package through its exports map and rejects the database package behind it', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { shared } from '@fixora/shared';\nexport const Widget = () => <p>{shared}</p>;\n`,
        'packages/shared/src/index.ts':
          "import { db } from '@fixora/platform-database';\nexport const shared = db;\n",
      }),
    ).toEqual([
      `ARCH_BROWSER_SERVER_IMPORT [packages/shared/src/index.ts:1] "@fixora/platform-database": browser-bound module of web client ${WEB} (${ROOT}, imported by apps/web/src/app/widget.tsx) imports the database package @fixora/platform-database (platform/database); ${TAIL}`,
    ]);
  });

  test("a 'use server' directive on an intermediate module does not stop the walk", () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { act } from './actions.js';\nexport const Widget = () => <button onClick={() => act()}>x</button>;\n`,
        'apps/web/src/app/actions.ts':
          "'use server';\nimport { db } from '@fixora/platform-database';\nexport async function act() {\n  return db;\n}\n",
      }),
    ).toEqual([
      `ARCH_BROWSER_SERVER_IMPORT [apps/web/src/app/actions.ts:2] "@fixora/platform-database": browser-bound module of web client ${WEB} (${ROOT}, imported by apps/web/src/app/widget.tsx) imports the database package @fixora/platform-database (platform/database); ${TAIL}`,
    ]);
  });

  test('the instrumentation-client entry and pages modules are browser roots', () => {
    expect(
      run({
        'apps/web/src/instrumentation-client.ts':
          "import { serverConfig } from '@fixora/platform-config';\nexport const boot = serverConfig;\n",
        'apps/web/src/pages/index.tsx':
          "import { readFileSync } from 'node:fs';\nexport default function Home() {\n  return <main>{String(readFileSync)}</main>;\n}\n",
      }),
    ).toEqual([
      `ARCH_BROWSER_SERVER_IMPORT [apps/web/src/instrumentation-client.ts:1] "@fixora/platform-config": browser-bound module of web client ${WEB} (root apps/web/src/instrumentation-client.ts: instrumentation-client entry) imports the server configuration entry of @fixora/platform-config (platform/config); only "@fixora/platform-config/public" is browser-safe; ${TAIL}`,
      `ARCH_BROWSER_SERVER_IMPORT [apps/web/src/pages/index.tsx:1] "node:fs": browser-bound module of web client ${WEB} (root apps/web/src/pages/index.tsx: pages directory) imports the Node.js built-in module "node:fs"; ${TAIL}`,
    ]);
  });

  test('a path into a server-only package is judged as that package', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { publicConfig } from '../../../../platform/config/src/public.js';\nexport const Widget = () => <p>{publicConfig}</p>;\n`,
      }),
    ).toEqual([
      `ARCH_BROWSER_SERVER_IMPORT [apps/web/src/app/widget.tsx:2] "../../../../platform/config/src/public.js": browser-bound module of web client ${WEB} (${ROOT}) imports the server configuration entry of @fixora/platform-config (platform/config); only "@fixora/platform-config/public" is browser-safe; ${TAIL}`,
    ]);
  });

  test('a type-only import of a server-only target is exempt because it is erased', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import type { ServerConfig } from '@fixora/platform-config';\nimport type { Database } from '@fixora/platform-database';\nexport const Widget = (config: ServerConfig, db: Database) => <p>{String(config)}{String(db)}</p>;\n`,
      }),
    ).toEqual([]);
  });

  test('a stylesheet import is not followed, a missing relative module fails closed', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import './styles.css';\nimport { gone } from './missing.js';\nexport const Widget = () => <p>{gone}</p>;\n`,
        'apps/web/src/app/styles.css': 'p {}\n',
      }),
    ).toEqual([
      `ARCH_SCAN_FAILED [apps/web/src/app/widget.tsx:3] "./missing.js": an import of a browser-bound module of ${WEB} cannot be followed (no workspace source file exists at that path), so the browser graph is incomplete`,
    ]);
  });

  test('a workspace subpath without a readable exports target fails closed', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { extra } from '@fixora/shared/extra';\nexport const Widget = () => <p>{extra}</p>;\n`,
      }),
    ).toEqual([
      `ARCH_SCAN_FAILED [apps/web/src/app/widget.tsx:2] "@fixora/shared/extra": an import of a browser-bound module of ${WEB} cannot be followed (@fixora/shared has no readable exports target for "./extra"), so the browser graph is incomplete`,
    ]);
  });

  test('an exports target that maps to no source file fails closed', () => {
    expect(
      run({
        'packages/shared/package.json': packageJson('@fixora/shared', {
          exports: { '.': './dist/elsewhere.js' },
        }),
        'apps/web/src/app/widget.tsx': `${CLIENT}import { shared } from '@fixora/shared';\nexport const Widget = () => <p>{shared}</p>;\n`,
      }),
    ).toEqual([
      `ARCH_SCAN_FAILED [apps/web/src/app/widget.tsx:2] "@fixora/shared": an import of a browser-bound module of ${WEB} cannot be followed (the exports target "./dist/elsewhere.js" of @fixora/shared maps to no workspace source file), so the browser graph is incomplete`,
    ]);
  });

  test('a third-party import from a browser-bound module is not inspected', () => {
    expect(
      run({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { useState } from 'react';\nexport const Widget = () => <p>{String(useState)}</p>;\n`,
      }),
    ).toEqual([]);
  });

  test("a backend deployable importing the database package is not this rule's concern", () => {
    expect(
      run({
        'apps/api/src/main.ts':
          "'use client';\nimport { db } from '@fixora/platform-database';\nexport const main = db;\n",
      }),
    ).toEqual([]);
  });
});

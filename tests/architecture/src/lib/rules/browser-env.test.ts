import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { configPackageFiles, makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import { browserEnvReadRule, clientBuildTimeEnvRule } from './browser-env.js';

const roots: string[] = [];
const scan = (files: Parameters<typeof makeFixture>[0] = {}): ReturnType<typeof scanWorkspace> => {
  const root = makeFixture({ ...configPackageFiles(), ...files });
  roots.push(root);
  return scanWorkspace(root);
};
const envRead = (files: Parameters<typeof makeFixture>[0] = {}): string[] =>
  browserEnvReadRule(scan(files)).map(formatViolation);
const buildTime = (files: Parameters<typeof makeFixture>[0] = {}): string[] =>
  clientBuildTimeEnvRule(scan(files)).map(formatViolation);
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

const CLIENT = "'use client';\n";
const READ =
  "browser-bound module of web client @fixora/web-client (root apps/web/src/app/widget.tsx: 'use client' directive";
const READ_TAIL =
  'reads process.env; a browser receives public configuration only as the runtime values the server loads through @fixora/platform-config/public and delivers';

describe('ARCH_BROWSER_ENV_READ', () => {
  test('the clean fixture passes', () => {
    expect(envRead()).toEqual([]);
  });

  test('every form of process.env read in a browser-bound module is rejected; a server module may read it', () => {
    expect(
      envRead({
        'apps/web/src/app/widget.tsx': `${CLIENT}export const Widget = () => <p>{process.env.APP_ENV}</p>;\nexport const other = process['env'].X;\nconst { env } = process;\nexport const e = env;\n`,
        'apps/web/src/app/page.tsx':
          'export default function Page() {\n  return <main>{process.env.APP_ENV}</main>;\n}\n',
      }),
    ).toEqual([
      `ARCH_BROWSER_ENV_READ [apps/web/src/app/widget.tsx:2]: ${READ}) ${READ_TAIL}`,
      `ARCH_BROWSER_ENV_READ [apps/web/src/app/widget.tsx:3]: ${READ}) ${READ_TAIL}`,
      `ARCH_BROWSER_ENV_READ [apps/web/src/app/widget.tsx:4]: ${READ}) ${READ_TAIL}`,
    ]);
  });

  test('a module reached from a root is checked as well', () => {
    expect(
      envRead({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { label } from './label.js';\nexport const Widget = () => <p>{label}</p>;\n`,
        'apps/web/src/app/label.ts': "export const label = process.env.SERVICE_NAME ?? '';\n",
      }),
    ).toEqual([
      `ARCH_BROWSER_ENV_READ [apps/web/src/app/label.ts:1]: ${READ}, imported by apps/web/src/app/widget.tsx) ${READ_TAIL}`,
    ]);
  });

  test('an incomplete browser graph fails closed here too', () => {
    expect(
      envRead({
        'apps/web/src/app/widget.tsx': `${CLIENT}import { gone } from './missing.js';\nexport const Widget = () => <p>{gone}</p>;\n`,
      }),
    ).toEqual([
      'ARCH_SCAN_FAILED [apps/web/src/app/widget.tsx:2] "./missing.js": an import of a browser-bound module of @fixora/web-client cannot be followed (no workspace source file exists at that path), so the browser graph is incomplete',
    ]);
  });
});

const KEY_TAIL =
  'web client @fixora/web-client names a NEXT_PUBLIC_ key; Next.js would inline its value into the bundle at build time, and browser-visible configuration is PUBLIC_* runtime configuration read by the server (FIX-PLAT-001 S-1)';

describe('ARCH_CLIENT_BUILD_TIME_ENV', () => {
  test('the clean fixture passes, including a configuration without an env property', () => {
    expect(
      buildTime({
        'apps/web/next.config.ts':
          'const nextConfig = { reactStrictMode: true, poweredByHeader: false };\nexport default nextConfig;\n',
      }),
    ).toEqual([]);
  });

  test('a NEXT_PUBLIC_ key spelled in a literal, an identifier or a template anywhere in a web client is rejected', () => {
    expect(
      buildTime({
        'apps/web/src/app/page.tsx':
          "const key = 'NEXT_PUBLIC_API_URL';\nexport default function Page() {\n  return <main>{process.env.NEXT_PUBLIC_API_URL}{key}{`${key}NEXT_PUBLIC_X`}</main>;\n}\n",
      }),
    ).toEqual([
      `ARCH_CLIENT_BUILD_TIME_ENV [apps/web/src/app/page.tsx:1]: ${KEY_TAIL}`,
      `ARCH_CLIENT_BUILD_TIME_ENV [apps/web/src/app/page.tsx:3]: ${KEY_TAIL}`,
      `ARCH_CLIENT_BUILD_TIME_ENV [apps/web/src/app/page.tsx:3]: ${KEY_TAIL}`,
    ]);
  });

  test('an env property in the Next.js configuration is rejected', () => {
    expect(
      buildTime({
        'apps/web/next.config.ts':
          "const nextConfig = {\n  reactStrictMode: true,\n  env: { APP_ENV: 'development' },\n};\nexport default nextConfig;\n",
      }),
    ).toEqual([
      'ARCH_CLIENT_BUILD_TIME_ENV [apps/web/next.config.ts:3]: web client @fixora/web-client declares an "env" property in its Next.js configuration; Next.js inlines those values into every bundle at build time',
    ]);
  });

  test("a backend deployable or a package naming a NEXT_PUBLIC_ key is not this rule's concern", () => {
    expect(
      buildTime({
        'apps/api/src/main.ts': "export const key = 'NEXT_PUBLIC_API_URL';\n",
        'packages/shared/src/index.ts': "export const shared = 'NEXT_PUBLIC_API_URL';\n",
      }),
    ).toEqual([]);
  });
});

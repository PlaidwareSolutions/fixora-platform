import { afterAll, describe, expect, test } from 'vitest';

import { scanWorkspace } from '../scan.js';
import { domainPackageJson, makeFixture, removeFixture } from '../test-support/fixture.js';
import { formatViolation } from '../violation.js';
import {
  domainApplicationImportRule,
  routeSingleApplicationRule,
} from './domain-application-import.js';

const entry = (file: string): Record<string, string> => ({
  types: `./dist/contracts/${file}.d.ts`,
  default: `./dist/contracts/${file}.js`,
});
/** Alpha and beta expose the optional application entry (FIX-ID-002 D5). */
const withApplications: Record<string, string> = {
  'domains/alpha/package.json': domainPackageJson('alpha', {
    exports: {
      '.': entry('public'),
      './events': entry('events'),
      './application': entry('application'),
    },
  }),
  'domains/alpha/src/contracts/application.ts': "export const alphaCommands = 'alpha';\n",
  'domains/beta/package.json': domainPackageJson('beta', {
    exports: {
      '.': entry('public'),
      './events': entry('events'),
      './application': entry('application'),
    },
  }),
  'domains/beta/src/contracts/application.ts': "export const betaCommands = 'beta';\n",
};

const roots: string[] = [];
const scanOf = (files: Record<string, string>) => {
  const root = makeFixture({ ...withApplications, ...files });
  roots.push(root);
  return scanWorkspace(root);
};
afterAll(() => {
  for (const root of roots) removeFixture(root);
});

describe('ARCH_DOMAIN_APPLICATION_IMPORT (FIX-ID-002 D5)', () => {
  test("a deployable's src/ may import a domain's application entry", () => {
    const scan = scanOf({
      'apps/api/src/routes/alpha.ts':
        "import { alphaCommands } from '@fixora/domain-alpha/application';\nexport const routes = [alphaCommands];\n",
    });
    expect(scan.failures).toEqual([]);
    expect(domainApplicationImportRule(scan)).toEqual([]);
  });

  test('a domain, a platform package, a web client and a deployable file outside src/ may not', () => {
    const scan = scanOf({
      'domains/beta/src/application/commands/use-alpha.ts':
        "import { alphaCommands } from '@fixora/domain-alpha/application';\nexport const c = alphaCommands;\n",
      'platform/audit/src/alpha.ts':
        "import { alphaCommands } from '@fixora/domain-alpha/application';\nexport const c = alphaCommands;\n",
      'apps/web/src/app/alpha.ts':
        "import { alphaCommands } from '@fixora/domain-alpha/application';\nexport const c = alphaCommands;\n",
      'apps/api/scripts/seed.ts':
        "import { alphaCommands } from '@fixora/domain-alpha/application';\nexport const c = alphaCommands;\n",
    });
    expect(domainApplicationImportRule(scan).map((v) => v.path)).toEqual([
      'apps/api/scripts/seed.ts',
      'apps/web/src/app/alpha.ts',
      'domains/beta/src/application/commands/use-alpha.ts',
      'platform/audit/src/alpha.ts',
    ]);
    expect(
      formatViolation(
        domainApplicationImportRule(scan)[0] ?? { code: 'ARCH_SCAN_FAILED', message: '' },
      ),
    ).toBe(
      `ARCH_DOMAIN_APPLICATION_IMPORT [apps/api/scripts/seed.ts:1] "@fixora/domain-alpha/application": imports the application entry of @fixora/domain-alpha, which only a backend deployable's src/ under apps/ may import (FIX-ID-002 D5); reach a domain through its facade (.) or its events (./events)`,
    );
  });
});

describe('ARCH_ROUTE_SINGLE_APPLICATION (FIX-ID-002 D5; ADR-0011 T1)', () => {
  test("one module importing one domain's application entry passes; two modules for two domains pass", () => {
    const scan = scanOf({
      'apps/api/src/routes/alpha.ts':
        "import { alphaCommands } from '@fixora/domain-alpha/application';\nimport { betaEvent } from '@fixora/domain-beta/events';\nexport const routes = [alphaCommands, betaEvent];\n",
      'apps/api/src/routes/beta.ts':
        "import { betaCommands } from '@fixora/domain-beta/application';\nexport const routes = [betaCommands];\n",
    });
    expect(routeSingleApplicationRule(scan)).toEqual([]);
  });

  test("a module importing two domains' application entries fails, type-only imports included", () => {
    const scan = scanOf({
      'apps/api/src/routes/both.ts': [
        "import { alphaCommands } from '@fixora/domain-alpha/application';",
        "import type { betaCommands } from '@fixora/domain-beta/application';",
        'export const routes = [alphaCommands];',
        'export type B = typeof betaCommands;',
      ].join('\n'),
    });
    expect(routeSingleApplicationRule(scan).map(formatViolation)).toEqual([
      "ARCH_ROUTE_SINGLE_APPLICATION [apps/api/src/routes/both.ts:1]: reaches the application entries of 2 domains (@fixora/domain-alpha, @fixora/domain-beta) through its imports; one module composes one domain's commands, so no request transaction writes two domains (ADR-0011 T1, FIX-ID-002 D5); only the composition modules (src/main.ts, src/bootstrap.ts, src/routes/index.ts) and test code may reach several",
    ]);
  });

  /** Two domains composed the documented way: one route module each, collected in routes/index.ts. */
  const composed: Record<string, string> = {
    'apps/api/src/routes/alpha.ts': [
      "import type { alphaCommands } from '@fixora/domain-alpha/application';",
      'export const alphaRoutes = (a: typeof alphaCommands) => [a];',
    ].join('\n'),
    'apps/api/src/routes/beta.ts': [
      "import type { betaCommands } from '@fixora/domain-beta/application';",
      'export const betaRoutes = (b: typeof betaCommands) => [b];',
    ].join('\n'),
    'apps/api/src/routes/index.ts': [
      "import type { alphaCommands } from '@fixora/domain-alpha/application';",
      "import type { betaCommands } from '@fixora/domain-beta/application';",
      "import { alphaRoutes } from './alpha.js';",
      "import { betaRoutes } from './beta.js';",
      'export interface ApiDomains { readonly alpha: typeof alphaCommands; readonly beta: typeof betaCommands }',
      'export const apiRoutes = (d: ApiDomains) => [...alphaRoutes(d.alpha), ...betaRoutes(d.beta)];',
    ].join('\n'),
    'apps/api/src/composition/alpha.ts':
      "import { alphaCommands } from '@fixora/domain-alpha/application';\nexport const alpha = alphaCommands;\n",
    'apps/api/src/composition/beta.ts':
      "import { betaCommands } from '@fixora/domain-beta/application';\nexport const beta = betaCommands;\n",
    'apps/api/src/bootstrap.ts': [
      "import { alpha } from './composition/alpha.js';",
      "import { beta } from './composition/beta.js';",
      "import { apiRoutes } from './routes/index.js';",
      'export const routes = apiRoutes({ alpha, beta });',
    ].join('\n'),
    'apps/api/src/main.ts': "import { routes } from './bootstrap.js';\nexport const r = routes;\n",
    'apps/api/src/bootstrap.test.ts':
      "import { routes } from './bootstrap.js';\nexport const r = routes;\n",
    'apps/api/src/test-support/domains.ts':
      "import type { ApiDomains } from '../routes/index.js';\nexport type D = ApiDomains;\n",
  };

  test('the documented extension passes: routes/index.ts, the bootstrap and main compose several domains, each route module one (review finding: ApiDomains failed the rule)', () => {
    const scan = scanOf(composed);
    expect(scan.failures).toEqual([]);
    expect(routeSingleApplicationRule(scan)).toEqual([]);
  });

  test("a module that reaches two domains' application entries through its imports fails, ApiDomains included (review finding: indirect reach was not seen)", () => {
    const scan = scanOf({
      ...composed,
      'apps/api/src/routes/sneaky.ts': [
        "import { betaRoutes } from './beta.js';",
        "import type { ApiDomains } from './index.js';",
        'export const sneaky = (d: ApiDomains) => [d.alpha, ...betaRoutes(d.beta)];',
      ].join('\n'),
      'apps/api/src/http/helper.ts': [
        "import { alpha } from '../composition/alpha.js';",
        "import { beta } from '../composition/beta.js';",
        'export const both = [alpha, beta];',
      ].join('\n'),
    });
    expect(scan.failures).toEqual([]);
    expect(routeSingleApplicationRule(scan).map(formatViolation)).toEqual([
      "ARCH_ROUTE_SINGLE_APPLICATION [apps/api/src/http/helper.ts:1]: reaches the application entries of 2 domains (@fixora/domain-alpha, @fixora/domain-beta) through its imports; one module composes one domain's commands, so no request transaction writes two domains (ADR-0011 T1, FIX-ID-002 D5); only the composition modules (src/main.ts, src/bootstrap.ts, src/routes/index.ts) and test code may reach several",
      "ARCH_ROUTE_SINGLE_APPLICATION [apps/api/src/routes/sneaky.ts:1]: reaches the application entries of 2 domains (@fixora/domain-alpha, @fixora/domain-beta) through its imports; one module composes one domain's commands, so no request transaction writes two domains (ADR-0011 T1, FIX-ID-002 D5); only the composition modules (src/main.ts, src/bootstrap.ts, src/routes/index.ts) and test code may reach several",
    ]);
  });
});

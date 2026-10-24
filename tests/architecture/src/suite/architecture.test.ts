/**
 * FIX-REPO-005 architecture dependency tests: the repository-wide suite behind
 * `pnpm test:architecture`. It scans every workspace source file, applies the import-level rules
 * and invokes the structural validator of FIX-REPO-001 to FIX-REPO-004. One failing test is one
 * broken architecture rule, listed violation by violation.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

import { eventContractsRule } from '../lib/rules/event-contracts.js';
import { RULES } from '../lib/rules/index.js';
import { scanWorkspace } from '../lib/scan.js';
import { workspaceValidatorRule } from '../lib/validator.js';
import { formatViolation } from '../lib/violation.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

describe('FIX-REPO-005 architecture dependency tests', () => {
  const scan = scanWorkspace(repoRoot);
  test('four provider rules are registered separately from the existing architecture checks', () => {
    expect(
      RULES.filter((rule) =>
        [
          'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER',
          'ARCH_SCOPED_EXTERNAL_IMPORT',
          'ARCH_PROVIDER_ADAPTER_EXPOSED',
          'ARCH_TESTING_ENTRY_IN_RUNTIME',
        ].includes(rule.code),
      ).map((rule) => rule.code),
    ).toEqual([
      'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER',
      'ARCH_SCOPED_EXTERNAL_IMPORT',
      'ARCH_PROVIDER_ADAPTER_EXPOSED',
      'ARCH_TESTING_ENTRY_IN_RUNTIME',
    ]);
  });

  test('ARCH_SCAN_FAILED: every workspace source file is parsed and every import is analysable', () => {
    expect(scan.failures.map(formatViolation)).toEqual([]);
    expect(scan.files.length).toBeGreaterThan(0);
  });

  test('the thirteen logical domains of the Architecture Constitution (section 4) are present', () => {
    expect(scan.packages.filter((pkg) => pkg.kind === 'domain')).toHaveLength(13);
  });

  for (const rule of RULES) {
    test(`${rule.code}: ${rule.title}`, () => {
      expect(rule.run(scan).map(formatViolation)).toEqual([]);
    });
  }

  test('ARCH_WORKSPACE_INVALID: the workspace validator of FIX-REPO-001 to FIX-REPO-004 passes', () => {
    expect(workspaceValidatorRule({ root: repoRoot }).map(formatViolation)).toEqual([]);
  });

  test('ARCH_EVENT_CONTRACTS_INVALID: no unregistered canonical event contract; the FIX-EVT-001 checks pass', () => {
    expect(eventContractsRule({ root: repoRoot }).map(formatViolation)).toEqual([]);
  });
});

import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import ts from 'typescript';

import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { errorMessage } from '../util.js';
import { type Violation, violation } from '../violation.js';

/**
 * Shared by the three ADR-0010 policy rules of FIX-RISK-002 (D15 to D17): which files are code
 * policy modules, and how each is parsed for the syntax-level checks.
 *
 * A policy module is a source file directly under `domains/<domain>/src/policies/` (ADR-0010 PE-17;
 * the workspace validator keeps the directory flat) that is not a test file. A test file is
 * `*.test.<ext>` or `*.test-support.<ext>`: it builds fixtures and ships in no bundle.
 */
export const POLICY_MODULE_DIRECTORY = /^domains\/[^/]+\/src\/policies\//;

/** `*.test.<ext>` and `*.test-support.<ext>`, every scanner extension. */
export const TEST_MODULE = /\.test(?:-support)?\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

export function isTestModule(path: string): boolean {
  return TEST_MODULE.test(path);
}

/** The non-test modules under `domains/*\/src/policies/`, in scan order. */
export function policyModules(scan: ScanResult): SourceFile[] {
  return scan.files.filter(
    (file) =>
      file.pkg.kind === 'domain' &&
      POLICY_MODULE_DIRECTORY.test(file.path) &&
      !isTestModule(file.path),
  );
}

/** True when `absolute` lies directly in the same directory as `file` (a sibling policy module). */
export function isSibling(file: SourceFile, absolute: string): boolean {
  return dirname(absolute) === dirname(file.absolute);
}

/**
 * Parses one module with parent pointers set, so a rule can look at a node's context. An unreadable
 * file is an `ARCH_SCAN_FAILED` violation pushed onto `failures`, never a silent pass.
 */
export function parseModule(file: SourceFile, failures: Violation[]): ts.SourceFile | undefined {
  let text: string;
  try {
    text = readFileSync(file.absolute, 'utf8');
  } catch (error) {
    failures.push(
      violation('ARCH_SCAN_FAILED', `file could not be read: ${errorMessage(error)}`, {
        path: file.path,
      }),
    );
    return undefined;
  }
  return ts.createSourceFile(file.absolute, text, ts.ScriptTarget.ESNext, true);
}

export function lineOf(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

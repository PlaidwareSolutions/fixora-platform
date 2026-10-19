import { resolve } from 'node:path';

import { WORKSPACE_SCOPE } from './constants.js';
import { type ImportRef, createParseProgram, extractImports } from './imports.js';
import { type Target, resolveSpecifier } from './resolve.js';
import { type SourceFile, listSourceFiles } from './source-files.js';
import { type Location, type Violation, violation } from './violation.js';
import { type WorkspacePackage, discoverWorkspace } from './workspace.js';

/** One import statement, resolved. */
export interface ImportEdge {
  readonly file: SourceFile;
  readonly ref: ImportRef;
  readonly target: Target;
}

export interface ScanResult {
  readonly root: string;
  readonly packages: readonly WorkspacePackage[];
  readonly files: readonly SourceFile[];
  readonly edges: readonly ImportEdge[];
  /** `ARCH_SCAN_FAILED` items. Any of them means the rules did not see the whole picture. */
  readonly failures: readonly Violation[];
}

export function edgeLocation(edge: ImportEdge): Location {
  return { path: edge.file.path, line: edge.ref.line, specifier: edge.ref.specifier };
}

/**
 * Discovers the workspace packages, parses every source file and resolves every import. Fails
 * closed: an unreadable manifest, a file the compiler did not parse, a syntax error, a specifier
 * that is not a string literal, an unknown `@fixora/*` name, no domain package or no source file
 * at all each produce an `ARCH_SCAN_FAILED` failure.
 */
export function scanWorkspace(rootInput: string): ScanResult {
  const root = resolve(rootInput);
  const failures: Violation[] = [];
  const fail = (message: string, location: Location = {}): void => {
    failures.push(violation('ARCH_SCAN_FAILED', message, location));
  };

  const { packages, problems } = discoverWorkspace(root);
  for (const problem of problems) fail(problem.message, { path: problem.path });
  if (!packages.some((pkg) => pkg.kind === 'domain')) {
    fail('no domain package found under domains/; there is nothing to enforce');
  }

  const files = packages.flatMap((pkg) =>
    listSourceFiles(root, pkg, (path, message) => {
      fail(message, { path });
    }),
  );
  if (files.length === 0) {
    fail('no source file found in any workspace package; there is nothing to enforce');
  }

  const edges: ImportEdge[] = [];
  if (files.length > 0) {
    const program = createParseProgram(files.map((file) => file.absolute));
    for (const file of files) {
      const sourceFile = program.getSourceFile(file.absolute);
      if (sourceFile === undefined) {
        fail('file was not parsed by the TypeScript compiler', { path: file.path });
        continue;
      }
      const parsed = extractImports(program, sourceFile);
      for (const problem of parsed.problems) {
        fail(problem.message, { path: file.path, line: problem.line });
      }
      for (const ref of parsed.imports) {
        const target = resolveSpecifier(ref.specifier, file, packages);
        if (target.kind === 'unknown-workspace') {
          fail(`names a ${WORKSPACE_SCOPE} package that is not in the workspace`, {
            path: file.path,
            line: ref.line,
            specifier: ref.specifier,
          });
          continue;
        }
        edges.push({ file, ref, target });
      }
    }
  }

  return { root, packages, files, edges, failures };
}

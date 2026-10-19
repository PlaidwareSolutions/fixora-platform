import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';

import { IGNORED_DIRECTORIES, SOURCE_EXTENSIONS } from './constants.js';
import { compareStrings } from './util.js';
import type { WorkspacePackage } from './workspace.js';

export interface SourceFile {
  /** Repository-relative POSIX path, for example `domains/commerce/src/contracts/public.ts`. */
  readonly path: string;
  readonly absolute: string;
  readonly pkg: WorkspacePackage;
}

export function toPosix(path: string): string {
  return path.split(sep).join('/');
}

/** Every parseable source file of a package, in a deterministic order, skipping ignored directories. */
export function listSourceFiles(
  root: string,
  pkg: WorkspacePackage,
  fail: (path: string, message: string) => void = () => {
    /* Discovery-only callers inspect no diagnostics. scanWorkspace always supplies a reporter. */
  },
): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((left, right) =>
        compareStrings(left.name, right.name),
      );
    } catch {
      fail(toPosix(relative(root, dir)), 'required source directory cannot be enumerated');
      return;
    }
    for (const entry of entries) {
      const absolute = join(dir, entry.name);
      if (IGNORED_DIRECTORIES.has(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        fail(toPosix(relative(root, absolute)), 'source/configuration symlink is unsupported');
        continue;
      }
      if (entry.isDirectory()) {
        if (!IGNORED_DIRECTORIES.has(entry.name)) walk(absolute);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.includes(extname(entry.name))) {
        try {
          readFileSync(absolute, 'utf8');
        } catch {
          fail(toPosix(relative(root, absolute)), 'required source file cannot be read');
          continue;
        }
        files.push({ path: toPosix(relative(root, absolute)), absolute, pkg });
      }
    }
  };
  walk(pkg.absolute);
  return files;
}

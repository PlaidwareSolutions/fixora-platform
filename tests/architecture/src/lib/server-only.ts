import { CONFIG_PLATFORM_DIR, DATABASE_PLATFORM_DIR, PUBLIC_CONFIG_SUBPATH } from './constants.js';
import type { ImportEdge } from './scan.js';
import type { WorkspacePackage } from './workspace.js';

/**
 * The server-only targets a browser bundle must never carry (FIX-SEC-001). The set is deliberately
 * narrow and evidence-based: the server configuration entry of `@fixora/platform-config`
 * (FIX-PLAT-001 keeps the browser-safe contract on its `public` subpath), the database package
 * (Repository & Workspace Specification section 6, `client -> database`), any workspace package
 * that extends the Node.js preset, and the Node.js built-in modules. No package is classified by
 * its name. Architecture Constitution sections 20.5 and 30; Deployment Manifest section 9.
 */
export function serverOnlyPackageReason(
  pkg: WorkspacePackage,
  subpath: string | null,
): string | null {
  if (pkg.dir === CONFIG_PLATFORM_DIR) {
    if (subpath === PUBLIC_CONFIG_SUBPATH) return null;
    return `the server configuration entry of ${pkg.name} (${pkg.dir}); only "${pkg.name}/${PUBLIC_CONFIG_SUBPATH}" is browser-safe`;
  }
  if (pkg.dir === DATABASE_PLATFORM_DIR) {
    return `the database package ${pkg.name} (${pkg.dir})`;
  }
  if (pkg.nodeOnly) {
    return `${pkg.name} (${pkg.dir}), which extends the Node.js preset and runs on the server only`;
  }
  return null;
}

/** Why the target of an edge is server-only, or `null` when a browser-bound module may import it. */
export function serverOnlyReason(edge: ImportEdge): string | null {
  const { target } = edge;
  if (target.kind === 'builtin') {
    return `the Node.js built-in module "${edge.ref.specifier}"`;
  }
  if (target.kind === 'workspace') {
    return serverOnlyPackageReason(target.pkg, target.subpath);
  }
  if (target.kind === 'relative' && target.pkg !== null && target.pkg !== edge.file.pkg) {
    // A path into another package bypasses its exports map; the package as a whole is judged.
    return serverOnlyPackageReason(target.pkg, null);
  }
  return null;
}

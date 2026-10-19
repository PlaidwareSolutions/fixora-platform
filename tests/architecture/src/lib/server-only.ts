import { CONFIG_PLATFORM_DIR, DATABASE_PLATFORM_DIR, PUBLIC_CONFIG_SUBPATH } from './constants.js';
import type { ImportEdge } from './scan.js';
import type { WorkspacePackage } from './workspace.js';
import { PROVIDER_SDKS } from './provider-sdks.js';
import type { ProviderSdkRegistration } from './provider-sdks.js';
import { exportTargets } from './provider-graph.js';
import { toPosix } from './source-files.js';
import { relative } from 'node:path';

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
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): string | null {
  if (
    registry.some(
      (entry) =>
        entry.packageDir === pkg.dir && entry.exposure.tag === 'server' && subpath === 'server',
    )
  )
    return `registered server adapter export of ${pkg.name}`;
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
export function serverOnlyReason(
  edge: ImportEdge,
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): string | null {
  const { target } = edge;
  if (target.kind === 'builtin') {
    return `the Node.js built-in module "${edge.ref.specifier}"`;
  }
  if (target.kind === 'workspace') {
    return serverOnlyPackageReason(target.pkg, target.subpath, registry);
  }
  if (target.kind === 'relative' && target.pkg !== null) {
    const path = `${target.pkg.dir}/${toPosix(relative(target.pkg.absolute, target.absolute))}`;
    for (const sdk of registry.filter(
      (entry) => entry.packageDir === target.pkg?.dir && entry.exposure.tag === 'server',
    )) {
      const identities = [...sdk.runtimeFiles, ...sdk.secretConfigFiles];
      try {
        for (const entry of exportTargets(target.pkg.rawExports).get('server') ?? []) {
          identities.push(
            `${target.pkg.dir}/${entry
              .replace(/^\.\/dist\//, 'src/')
              .replace(/^\.\//, '')
              .replace(/\.d\.(ts|mts|cts)$/, '.$1')}`,
          );
        }
      } catch {
        /* Strict provider graph reports unsupported exports. */
      }
      const stem = (value: string): string => value.replace(/\.(?:[cm]?[jt]sx?)$/, '');
      if (identities.some((identity) => identity === path || stem(identity) === stem(path)))
        return `registered server adapter/configuration identity ${path}`;
    }
  }
  if (target.kind === 'relative' && target.pkg !== null && target.pkg !== edge.file.pkg) {
    // A path into another package bypasses its exports map; the package as a whole is judged.
    return serverOnlyPackageReason(target.pkg, null, registry);
  }
  return null;
}

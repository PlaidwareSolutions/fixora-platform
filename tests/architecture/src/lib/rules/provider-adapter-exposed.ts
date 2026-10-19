import { readFileSync } from 'node:fs';
import ts from 'typescript';

import {
  describeProviderTrail,
  exportSignature,
  graphClosure,
  providerGraph,
  providerWitness,
} from '../provider-graph.js';
import type { ProviderGraph } from '../provider-graph.js';
import {
  LEGACY_DATABASE_EDGES,
  LEGACY_DATABASE_EXPORTS,
  PROVIDER_SDKS,
  sdkFor,
} from '../provider-sdks.js';
import type { ProviderSdkRegistration } from '../provider-sdks.js';
import type { ScanResult } from '../scan.js';
import type { SourceFile } from '../source-files.js';
import { violation } from '../violation.js';
import type { Violation } from '../violation.js';

function legacyEdges(
  graph: ProviderGraph,
  root: readonly SourceFile[],
  protectedPaths: ReadonlySet<string>,
  registry: readonly ProviderSdkRegistration[],
): readonly string[] {
  const reachable = graphClosure(root, graph.outgoing);
  const canReach = new Set(protectedPaths);
  // Reverse fixed point includes cycles and every alternate route, not just a first witness.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [path, edges] of graph.outgoing) {
      if (canReach.has(path)) continue;
      if (
        edges.some(
          ({ edge, targets }) =>
            sdkFor(edge.ref.specifier, registry) !== undefined ||
            targets.some((target) => canReach.has(target.path)),
        )
      ) {
        canReach.add(path);
        changed = true;
      }
    }
  }
  return [...reachable]
    .flatMap((path) =>
      (graph.outgoing.get(path) ?? []).flatMap(({ edge, targets }) => {
        const prefix = `${edge.file.path}|${edge.ref.form}|${String(edge.ref.typeOnly)}|${edge.ref.specifier}|`;
        const sdk = sdkFor(edge.ref.specifier, registry);
        return sdk === undefined
          ? targets
              .filter((target) => canReach.has(target.path))
              .map((target) => prefix + target.path)
          : [prefix + `sdk:${sdk.root}`];
      }),
    )
    .sort();
}

/** Safe contracts/testing never expose concrete providers; only the exact database baseline is exempt. */
export function providerAdapterExposedRule(
  scan: ScanResult,
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): Violation[] {
  const graph = providerGraph(scan, registry);
  const result: Violation[] = [];
  const protectedPaths = new Set(
    registry.flatMap((sdk) => [...sdk.runtimeFiles, ...sdk.secretConfigFiles]),
  );
  const protectedFile = (file: SourceFile): boolean =>
    protectedPaths.has(file.path) ||
    (graph.outgoing.get(file.path) ?? []).some(
      ({ edge }) => sdkFor(edge.ref.specifier, registry) !== undefined,
    );
  for (const sdk of registry) {
    const pkg = scan.packages.find(
      (candidate) => candidate.name === sdk.packageName && candidate.dir === sdk.packageDir,
    );
    if (pkg === undefined) continue; // Registry validation reports missing identities, never silently passes the suite.
    const entries = graph.entries.get(pkg);
    if (sdk.exposure.tag === 'server') {
      const reached = graphClosure(entries?.get('server') ?? [], graph.outgoing);
      for (const path of [...sdk.runtimeFiles, ...sdk.secretConfigFiles]) {
        if (!reached.has(path))
          result.push(
            violation(
              'ARCH_PROVIDER_ADAPTER_EXPOSED',
              `registered ./server does not reach protected identity ${path}`,
              { path: `${pkg.dir}/package.json` },
            ),
          );
      }
    }
    for (const [subpath, roots] of entries ?? []) {
      if (sdk.exposure.tag === 'server' && subpath === 'server') continue;
      if (sdk.exposure.tag === 'legacy-database-root' && subpath === '') {
        try {
          const root = roots[0];
          if (
            root === undefined ||
            roots.length !== 1 ||
            root.path !== 'platform/database/src/index.ts'
          )
            throw new Error('mapped root changed');
          const raw = pkg.rawExports as Record<string, unknown>;
          const main: unknown = raw['.'];
          if (
            Object.keys(raw).length !== 1 ||
            main === null ||
            typeof main !== 'object' ||
            Object.keys(main).sort().join(',') !== 'default,types' ||
            (main as Record<string, unknown>).types !== './dist/index.d.ts' ||
            (main as Record<string, unknown>).default !== './dist/index.js' ||
            !pkg.nodeOnly
          )
            throw new Error('exports/server-only identity changed');
          const source = ts.createSourceFile(
            root.absolute,
            readFileSync(root.absolute, 'utf8'),
            ts.ScriptTarget.ESNext,
            true,
          );
          if (
            JSON.stringify(exportSignature(source)) !== JSON.stringify(LEGACY_DATABASE_EXPORTS) ||
            JSON.stringify(legacyEdges(graph, roots, protectedPaths, registry)) !==
              JSON.stringify(LEGACY_DATABASE_EDGES)
          )
            throw new Error('public signature or protected seven-edge graph changed');
        } catch {
          result.push(
            violation(
              'ARCH_PROVIDER_ADAPTER_EXPOSED',
              'legacy database root differs from the approved signature/exports/protected graph; review the legacy record instead of extending the exception',
              { path: `${pkg.dir}/src/index.ts` },
            ),
          );
        }
        continue;
      }
      const found = providerWitness(graph, roots, protectedFile);
      if (found === undefined) continue;
      const last = found.trail.at(-1)?.edge;
      result.push(
        violation(
          'ARCH_PROVIDER_ADAPTER_EXPOSED',
          describeProviderTrail(`${pkg.name}/${subpath}`, found.trail, found.file.path),
          {
            path: last?.file.path ?? found.file.path,
            line: last?.ref.line,
            specifier: last?.ref.specifier,
          },
        ),
      );
    }
  }
  return result;
}

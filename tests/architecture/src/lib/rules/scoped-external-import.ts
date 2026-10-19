import { providerGraph } from '../provider-graph.js';
import { permittedSdkImport, sdkFor } from '../provider-sdks.js';
import { inScopedRuntime, NON_PROVIDER_LIBRARIES } from '../scoped-external-imports.js';
import type { NonProviderRegistration } from '../scoped-external-imports.js';
import { edgeLocation } from '../scan.js';
import type { ScanResult } from '../scan.js';
import { violation } from '../violation.js';
import type { Violation } from '../violation.js';

/** Unknown imports are classified ONLY in the literal approved runtime roots. */
export function scopedExternalImportRule(
  scan: ScanResult,
  libraries: readonly NonProviderRegistration[] = NON_PROVIDER_LIBRARIES,
): Violation[] {
  const graph = providerGraph(scan);
  return scan.edges.flatMap((edge) => {
    if (
      edge.target.kind !== 'external' ||
      !inScopedRuntime(edge.file) ||
      graph.testingOnly.has(edge.file.path)
    )
      return [];
    if (
      (graph.outgoing.get(edge.file.path) ?? []).some(
        (resolved) => resolved.edge === edge && resolved.targets.length > 0,
      )
    )
      return [];
    const sdk = sdkFor(edge.ref.specifier);
    if (sdk !== undefined && permittedSdkImport(sdk, edge.file.path, edge.ref.specifier)) return [];
    if (
      libraries.some(
        (library) =>
          library.specifiers.includes(edge.ref.specifier) &&
          library.sourceRoots.some((root) => edge.file.path.startsWith(`${root}/`)),
      )
    )
      return [];
    return [
      violation(
        'ARCH_SCOPED_EXTERNAL_IMPORT',
        'external runtime import has no reviewed SDK file permission or non-provider classification',
        edgeLocation(edge),
      ),
    ];
  });
}

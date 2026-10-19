import { providerGraph } from '../provider-graph.js';
import {
  permittedSdkImport,
  PROVIDER_SDKS,
  sdkFor,
  validateProviderRegistry,
} from '../provider-sdks.js';
import type { ProviderSdkRegistration } from '../provider-sdks.js';
import { edgeLocation } from '../scan.js';
import type { ScanResult } from '../scan.js';
import { violation } from '../violation.js';
import type { Violation } from '../violation.js';

/** All source, including tests/configs and type-only edges. No directory-wide test permission. */
export function providerSdkOutsideAdapterRule(
  scan: ScanResult,
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): Violation[] {
  const result = [
    ...validateProviderRegistry(scan, registry),
    ...providerGraph(scan, registry).failures,
  ];
  for (const edge of scan.edges) {
    const sdk = sdkFor(edge.ref.specifier, registry);
    if (sdk !== undefined && !permittedSdkImport(sdk, edge.file.path, edge.ref.specifier)) {
      result.push(
        violation(
          'ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER',
          `SDK ${sdk.root} requires an exact registered file/specifier pair owned by ${sdk.packageName}`,
          edgeLocation(edge),
        ),
      );
    }
  }
  return result;
}

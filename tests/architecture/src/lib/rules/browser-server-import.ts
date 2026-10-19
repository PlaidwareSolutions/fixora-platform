import { browserGraph, describeBrowserModule } from '../browser-graph.js';
import { type ScanResult, edgeLocation } from '../scan.js';
import { serverOnlyReason } from '../server-only.js';
import { type Violation, violation } from '../violation.js';
import { PROVIDER_SDKS } from '../provider-sdks.js';
import type { ProviderSdkRegistration } from '../provider-sdks.js';

/**
 * A browser-bound module of a web client imports nothing server-only (FIX-SEC-001): not the
 * server configuration entry of `@fixora/platform-config`, not the database package, not a
 * package that extends the Node.js preset, not a Node.js built-in. The browser-safe
 * `@fixora/platform-config/public` entry remains allowed. The browser-bound set is the static
 * graph of `browser-graph.ts`; its failures are reported here as `ARCH_SCAN_FAILED`.
 *
 * Architecture Constitution sections 20.5 and 30; Repository & Workspace Specification section 6
 * (`client -> secret`); Deployment Manifest section 9; Client & Experience Architecture Standard
 * section 30.
 */
export function browserServerImportRule(
  scan: ScanResult,
  registry: readonly ProviderSdkRegistration[] = PROVIDER_SDKS,
): Violation[] {
  const violations: Violation[] = [];
  for (const pkg of scan.packages) {
    if (!pkg.webClient) continue;
    const graph = browserGraph(scan, pkg, registry);
    violations.push(...graph.failures);
    for (const { module, edge } of graph.edges) {
      const reason = serverOnlyReason(edge, registry);
      if (reason === null) continue;
      violations.push(
        violation(
          'ARCH_BROWSER_SERVER_IMPORT',
          `${describeBrowserModule(pkg, module)} imports ${reason}; a browser bundle never carries server configuration, Node-only code or a Node.js built-in`,
          edgeLocation(edge),
        ),
      );
    }
  }
  return violations;
}

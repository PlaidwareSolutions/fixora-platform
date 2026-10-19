import { describeProviderTrail, providerGraph, providerWitness } from '../provider-graph.js';
import type { ScanResult } from '../scan.js';
import { violation } from '../violation.js';
import type { Violation } from '../violation.js';

export function testingEntryInRuntimeRule(scan: ScanResult): Violation[] {
  const graph = providerGraph(scan);
  const result: Violation[] = [];
  for (const root of graph.runtimeSeeds) {
    const found = providerWitness(graph, [root], (file) => graph.testingOnly.has(file.path));
    if (found === undefined) continue;
    const last = found.trail.at(-1)?.edge;
    result.push(
      violation(
        'ARCH_TESTING_ENTRY_IN_RUNTIME',
        describeProviderTrail(root.path, found.trail, found.file.path),
        {
          path: last?.file.path ?? root.path,
          line: last?.ref.line,
          specifier: last?.ref.specifier,
        },
      ),
    );
  }
  return result;
}

import { readFileSync } from 'node:fs';

import type { ScanResult } from '../scan.js';
import { compareStrings } from '../util.js';
import { type Violation, violation } from '../violation.js';
import { isTestFile } from './external-import.js';

/**
 * `ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY` (FIX-FUL-002 fix round F8; FIX-FUL-009 decision D-1 and review
 * M1): cross-domain eligibility for Marketplace Fulfillment is assembled ONCE and wired ONCE.
 *
 * - The assembly is Fulfillment's `createCandidatePool`, defined in one module, and only the shared
 *   composition module calls it.
 * - The composition module exists once per backend deployable (one deployable may not import another's
 *   source) and the copies are byte-identical, so the providers and the pool each reads cannot differ
 *   between `fixora-api` and `fixora-worker`.
 * - Supply's eligibility reads and rule are named by no other non-test source outside Supply itself.
 * - Each deployable's bootstrap composes the ports through `composeFulfillmentPorts` and hands it its
 *   `decisionDatabase` (lexical; the worker's integration suite proves at run time that every port
 *   read runs on the decision pool).
 *
 * It lives in the architecture suite (never cached) because it compares files of several packages: a
 * change to one deployable's copy alone must re-run it.
 */
export interface EligibilityAssemblyConfig {
  /** The one module that defines `createCandidatePool`. */
  readonly assembly: string;
  /** The composition module of each backend deployable; every copy byte-identical. */
  readonly compositions: readonly string[];
  /** The bootstrap of each backend deployable, which must compose the ports over the decision pool. */
  readonly bootstraps: readonly string[];
  /** The provider package whose own source may name its reads. */
  readonly providerDir: string;
  /** The provider's reads and rule that only the composition may name. */
  readonly names: readonly string[];
}

export const FULFILLMENT_ELIGIBILITY_ASSEMBLY: EligibilityAssemblyConfig = Object.freeze({
  assembly: 'domains/marketplace-fulfillment/src/application/commands/candidate-assembly.ts',
  compositions: Object.freeze([
    'apps/api/src/composition/fulfillment.ts',
    'apps/worker/src/fulfillment-composition.ts',
  ]),
  bootstraps: Object.freeze(['apps/api/src/bootstrap.ts', 'apps/worker/src/bootstrap.ts']),
  providerDir: 'domains/marketplace-supply/',
  names: Object.freeze([
    'evaluateEligibility',
    'technicianEligibilityFacts',
    'techniciansForTrade',
    'technicianMatchingFacts',
    'evaluateTechnicianEligibility',
  ]),
});

const CODE = 'ARCH_FULFILLMENT_ELIGIBILITY_ASSEMBLY';

/** The source without comments: a name in a doc comment is not a use. */
function stripped(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

export function fulfillmentEligibilityAssemblyRule(
  scan: ScanResult,
  config: EligibilityAssemblyConfig = FULFILLMENT_ELIGIBILITY_ASSEMBLY,
): Violation[] {
  const found: Violation[] = [];
  const byPath = new Map(scan.files.map((file) => [file.path, file]));
  const read = (path: string): string | undefined => {
    const file = byPath.get(path);
    return file === undefined ? undefined : readFileSync(file.absolute, 'utf8');
  };
  const assembly = read(config.assembly);
  if (assembly === undefined || !/export function createCandidatePool\(/.test(assembly)) {
    found.push(
      violation(CODE, 'the one assembly module does not define createCandidatePool', {
        path: config.assembly,
      }),
    );
  }
  const [first, ...rest] = config.compositions;
  const reference = first === undefined ? undefined : read(first);
  for (const path of config.compositions) {
    if (read(path) === undefined) {
      found.push(violation(CODE, 'a composition module of the assembly is missing', { path }));
    }
  }
  for (const path of rest) {
    const text = read(path);
    if (reference !== undefined && text !== undefined && text !== reference) {
      found.push(
        violation(
          CODE,
          `differs from ${String(first)}: the two deployables must compose the same module, byte for byte`,
          { path },
        ),
      );
    }
  }
  for (const path of config.bootstraps) {
    const text = read(path);
    if (text === undefined) continue;
    const call = /composeFulfillmentPorts\(\{([\s\S]*?)\}\)/.exec(stripped(text));
    if (
      call === null ||
      !/\bdecisionDatabase\b(?!\s*:)|\bdecisionDatabase\s*:\s*decisionDatabase\b/.test(
        call[1] ?? '',
      )
    ) {
      found.push(
        violation(
          CODE,
          'composes the Fulfillment ports without composeFulfillmentPorts({ decisionDatabase, ... }): every port reads the decision pool (ADR-0011 P1)',
          { path },
        ),
      );
    }
  }
  const names = new RegExp(`\\b(${config.names.join('|')})\\b`);
  const assembles = /\bcreateCandidatePool\s*\(/;
  for (const file of scan.files) {
    // the product trees only: the architecture suite and the scripts are not compositions
    if (!/^(apps|domains|platform|packages)\//.test(file.path)) continue;
    if (isTestFile(file.path) || file.path.includes('/test-support/')) continue;
    if (file.path.startsWith(config.providerDir)) continue;
    if (config.compositions.includes(file.path)) continue;
    const text = stripped(readFileSync(file.absolute, 'utf8'));
    if (names.test(text)) {
      found.push(
        violation(
          CODE,
          "names the provider's eligibility reads or rule outside the one composition module: eligibility is assembled once",
          { path: file.path },
        ),
      );
    }
    if (file.path !== config.assembly && assembles.test(text)) {
      found.push(
        violation(CODE, 'calls createCandidatePool outside the one composition module', {
          path: file.path,
        }),
      );
    }
  }
  return found.sort((a, b) =>
    compareStrings(`${a.path ?? ''}:${a.message}`, `${b.path ?? ''}:${b.message}`),
  );
}

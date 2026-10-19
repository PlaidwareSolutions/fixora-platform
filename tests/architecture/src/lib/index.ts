/**
 * @fixora/architecture-tests (FIX-REPO-005). Internal to this package: it exports nothing to the
 * workspace (`"exports": {}`); the repository-wide suite under `src/suite/` and the unit tests under
 * `src/lib/` import these modules directly.
 */
export { DOMAIN_EXTERNAL_ALLOWLIST } from './allowlist.js';
export {
  type BrowserGraph,
  type BrowserModule,
  type BrowserRootReason,
  browserGraph,
  hasUseClientDirective,
} from './browser-graph.js';
export { findCycles } from './graph.js';
export { type ImportForm, type ImportRef, createParseProgram, extractImports } from './imports.js';
export { type Target, packageNameOf, resolveSpecifier } from './resolve.js';
export { type ArchitectureRule, RULES, runRules } from './rules/index.js';
export { type ImportEdge, type ScanResult, scanWorkspace } from './scan.js';
export { serverOnlyPackageReason, serverOnlyReason } from './server-only.js';
export { WORKSPACE_VALIDATOR, workspaceValidatorRule } from './validator.js';
export {
  ARCH_CODES,
  type ArchCode,
  type Violation,
  formatViolation,
  violation,
} from './violation.js';
export { type WorkspacePackage, discoverWorkspace } from './workspace.js';
export { providerGraph, strictSource, exportTargets } from './provider-graph.js';
export { PROVIDER_SDKS, validateProviderRegistry } from './provider-sdks.js';
export { SCOPED_RUNTIME_PACKAGES, NON_PROVIDER_LIBRARIES } from './scoped-external-imports.js';

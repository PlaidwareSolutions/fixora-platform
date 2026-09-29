/**
 * Third-party modules a domain package's `src/` may import (`ARCH_DOMAIN_EXTERNAL_IMPORT`).
 *
 * Governed, fail-closed list; it starts empty (FIX-REPO-005 approved decision D6). The Repository
 * & Workspace Specification section 6 allows a domain to depend on its own internals, other
 * domains' public interfaces and platform abstractions, and every domain manifest lists `vendor-sdk`
 * under `forbidden_dependencies`. An entry is added only by the requirement that needs it, with a
 * comment naming that requirement and stating why the module is a library and not a provider SDK.
 * Provider SDKs are never added: they live behind platform adapters (Architecture Constitution
 * section 14; adapter conventions are FIX-PLAT-008).
 */
export const DOMAIN_EXTERNAL_ALLOWLIST: ReadonlySet<string> = new Set<string>([]);

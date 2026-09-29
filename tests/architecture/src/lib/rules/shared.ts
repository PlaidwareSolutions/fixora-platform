import type { ImportEdge } from '../scan.js';
import type { WorkspacePackage } from '../workspace.js';

/** The workspace package an edge lands in, by name or by path; `null` for built-ins, externals and paths outside every package. */
export function targetPackageOf(edge: ImportEdge): WorkspacePackage | null {
  const { target } = edge;
  if (target.kind === 'workspace') return target.pkg;
  if (target.kind === 'relative') return target.pkg;
  return null;
}

/** The domain package an edge reaches when that domain is not the edge's own package. */
export function foreignDomainOf(edge: ImportEdge): WorkspacePackage | null {
  const pkg = targetPackageOf(edge);
  return pkg !== null && pkg.kind === 'domain' && pkg !== edge.file.pkg ? pkg : null;
}

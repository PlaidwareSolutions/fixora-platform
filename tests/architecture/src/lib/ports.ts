/**
 * The declared port graph of ADR-0011 (FIX-HOME-006 decision D9): the `ports` block of a domain's
 * `manifest.yaml`, each item `{ port, provider, operation, kind }`. The structural validator
 * (`scripts/validate-workspace.mjs`, `REPO_DOMAIN_MANIFEST_PORT`) owns the full manifest and checks
 * every port's provider and operation; this suite reads only the `ports` block, so that
 * `ARCH_DOMAIN_CYCLE` covers the port graph as well as the import graph (S4). The reader accepts
 * exactly the block form the manifests use and fails closed on anything else (the scan then
 * reports `ARCH_SCAN_FAILED`); it is not a YAML parser.
 */
export interface DeclaredPort {
  readonly port: string;
  readonly provider: string;
  readonly operation: string;
  readonly kind: string;
}

const PORT_KEYS = ['port', 'provider', 'operation', 'kind'] as const;
const TOP_LEVEL = /^[A-Za-z_][\w-]*:/;
const ITEM = /^ {2}- ([a-z]+): (\S+)$/;
const FIELD = /^ {4}([a-z]+): (\S+)$/;

export class PortsBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PortsBlockError';
  }
}

/** Strips a plain or single-quoted scalar's quotes; any other quoting fails closed. */
function scalar(raw: string): string {
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) return raw.slice(1, -1);
  if (/^[A-Za-z0-9_.-]+$/.test(raw)) return raw;
  throw new PortsBlockError(`unsupported scalar ${JSON.stringify(raw)}`);
}

/** The declared ports of a manifest's text; `[]` when it has no `ports` key or `ports: []`. */
export function readDeclaredPorts(text: string): readonly DeclaredPort[] {
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\s+#.*$/, '').trimEnd());
  const start = lines.findIndex((line) => line.startsWith('ports:'));
  if (start < 0) return [];
  const head = lines[start] ?? '';
  if (/^ports:\s*\[\]$/.test(head)) return [];
  if (!/^ports:$/.test(head)) throw new PortsBlockError('"ports:" must open a block list');
  const ports: Record<string, string>[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    if (TOP_LEVEL.test(line)) break;
    const item = ITEM.exec(line);
    const field = FIELD.exec(line);
    if (item !== null) {
      ports.push({ [item[1] ?? '']: scalar(item[2] ?? '') });
    } else if (field !== null && ports.length > 0) {
      const current = ports[ports.length - 1] ?? {};
      const key = field[1] ?? '';
      if (key in current) throw new PortsBlockError(`a port repeats "${key}"`);
      current[key] = scalar(field[2] ?? '');
    } else {
      throw new PortsBlockError(`unsupported line in the ports block: ${JSON.stringify(line)}`);
    }
  }
  return ports.map((entry) => {
    const keys = Object.keys(entry);
    if (keys.length !== PORT_KEYS.length || !PORT_KEYS.every((key) => keys.includes(key))) {
      throw new PortsBlockError(`a port must have exactly ${PORT_KEYS.join(', ')}`);
    }
    return Object.freeze({
      port: entry.port ?? '',
      provider: entry.provider ?? '',
      operation: entry.operation ?? '',
      kind: entry.kind ?? '',
    });
  });
}

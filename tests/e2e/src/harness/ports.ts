/**
 * The fixed loopback ports of the E2E harness (FIX-HO-001 D14, frozen), each overridable by its
 * variable so two worktrees can run side by side.
 */
function port(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65_535)
    throw new Error(`${name} must be a port`);
  return value;
}

export const E2E_PORTS = Object.freeze({
  api: port('E2E_API_PORT', 4310),
  control: port('E2E_CONTROL_PORT', 4311),
  web: port('E2E_WEB_PORT', 3101),
  storage: port('E2E_STORAGE_PORT', 4312),
});

export const API_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.api)}`;
export const CONTROL_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.control)}`;
export const WEB_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.web)}`;
export const STORAGE_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.storage)}`;

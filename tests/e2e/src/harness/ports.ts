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
  /** FIX-HO-021: the second homeowner server, composed with the identity provider adapter over the SDK stand-in. */
  webIdp: port('E2E_WEB_IDP_PORT', 3102),
  /** FIX-TECH-001: the technician app. */
  webTechnician: port('E2E_WEB_TECHNICIAN_PORT', 3103),
  /** FIX-VS-009: the Operations app, and the identity provider stand-in its server calls. */
  operations: port('E2E_OPERATIONS_PORT', 3105),
  staffProvider: port('E2E_STAFF_PROVIDER_PORT', 3106),
  /** FIX-VS-012 Part 2a: the Management app; its sign-in calls the same stand-in. */
  management: port('E2E_MANAGEMENT_PORT', 3107),
});

export const API_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.api)}`;
export const CONTROL_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.control)}`;
export const WEB_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.web)}`;
export const STORAGE_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.storage)}`;
/**
 * The second homeowner server is reached as `localhost`: a passkey's relying party id must be a
 * domain name, and a browser refuses an IP address for it.
 */
export const IDP_WEB_ORIGIN = `http://localhost:${String(E2E_PORTS.webIdp)}`;
export const IDP_WEB_READY_URL = `http://127.0.0.1:${String(E2E_PORTS.webIdp)}/health`;
/** FIX-TECH-001: the technician app, built and served with the fixture provider like the homeowner app. */
export const TECHNICIAN_WEB_ORIGIN = `http://127.0.0.1:${String(E2E_PORTS.webTechnician)}`;

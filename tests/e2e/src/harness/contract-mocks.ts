import { CONTROL_ORIGIN } from './ports.js';

/**
 * FIX-FUL-007 review m4: a mocked API answer must have the shape the real route publishes. Every 2xx
 * body a mocked spec serves is checked by the control server against the contract
 * (`assertResponseMatchesSchema` over `contracts/generated/api/openapi.json`), with the envelope's
 * `meta` the real server always adds. A spec that deliberately serves a field no route sends (a
 * hostile field, to prove the client's allowlist) names it in `deliberate`; it is removed before the
 * check, so the rest of the body is still held to the contract. Violations are collected and the spec
 * asserts there are none (`expectNoContractViolations`), so a mock cannot drift from the DTO again.
 */
export const contractViolations: string[] = [];

const META = Object.freeze({
  request_id: '00000000-0000-4000-8000-000000000001',
  correlation_id: '00000000-0000-4000-8000-000000000002',
});

function strip(value: unknown, deliberate: readonly string[]): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !deliberate.includes(key))
      .map(([key, inner]) => [
        key,
        Array.isArray(inner)
          ? inner.map((item) => strip(item, deliberate))
          : strip(inner, deliberate),
      ]),
  );
}

export async function checkMockedAnswer(
  request: { method(): string; url(): string },
  status: number,
  body: unknown,
  deliberate: readonly string[] = [],
): Promise<void> {
  if (status < 200 || status >= 300) return;
  const path = new URL(request.url()).pathname;
  const data = (body as { data?: unknown } | null)?.data;
  const answer = await fetch(`${CONTROL_ORIGIN}/contract/response`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      method: request.method(),
      path,
      status,
      body: { data: strip(data, deliberate), meta: META },
    }),
  });
  if (answer.status !== 200) {
    const why = (await answer.json().catch(() => ({}))) as { problem?: string };
    contractViolations.push(`${request.method()} ${path} ${String(status)}: ${why.problem ?? '?'}`);
  }
}

/** Takes the violations collected so far (and clears them). */
export function takeContractViolations(): string[] {
  return contractViolations.splice(0, contractViolations.length);
}

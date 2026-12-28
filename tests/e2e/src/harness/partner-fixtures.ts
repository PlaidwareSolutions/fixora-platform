import { CONTROL_ORIGIN } from './ports.js';

/**
 * The scripted partner of the E2E API and the worker's integration lane over it (FIX-VS-012 Part 2a,
 * `apps/api/src/test-support/e2e-partner.ts`), driven through the loopback control server. Test-only.
 */
export type PartnerMode = 'answering' | 'holding' | 'down';

export interface PartnerState {
  readonly mode: PartnerMode;
  /** The calls the partner is keeping waiting now. */
  readonly holding: { readonly deliver: number; readonly test_connection: number };
  /** Every delivery attempt so far, in order, with the bytes it carried. */
  readonly attempts: readonly { readonly delivery_id: string; readonly body: string }[];
}

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`control ${path} answered ${String(response.status)}`);
}

/** The partner answers, keeps every call waiting, or times out at once. */
export const setPartnerMode = (mode: PartnerMode): Promise<void> => post('/partner/mode', { mode });

/** The worker's Ecosystem consumers and jobs on their own schedule, or off (the default). */
export const setPartnerLane = (on: boolean): Promise<void> => post('/partner/lane', { on });

export async function partnerState(): Promise<PartnerState> {
  const response = await fetch(`${CONTROL_ORIGIN}/partner/state`);
  if (!response.ok) throw new Error(`control partner state answered ${String(response.status)}`);
  return (await response.json()) as PartnerState;
}

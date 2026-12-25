import { CONTROL_ORIGIN } from './ports.js';

/**
 * The learning fixtures of FIX-VS-008 Part 2a (plan section 11): the worker's Home Intelligence
 * learning consumers, fed in process by the E2E API's outbox dispatcher and driven through the
 * loopback control server. Test-only.
 */
async function post(path: string, body: unknown): Promise<Response> {
  const response = await fetch(`${CONTROL_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`control ${path} answered ${String(response.status)}`);
  return response;
}

/**
 * The six learning consumers on, or off (the default). `refuse` names one that does its work and
 * then throws, so its transaction rolls back: the forced projection failure.
 */
export async function setHomeConsumers(on: boolean, refuse?: string): Promise<void> {
  await post('/home/consumers', { on, ...(refuse === undefined ? {} : { refuse }) });
}

/** One run over the pending redelivery requests, in place of the worker's `event-redelivery` job. */
export async function runHomeRedeliveries(): Promise<readonly string[]> {
  const answer = await post('/home/redeliveries/run', {});
  return ((await answer.json()) as { outcomes: string[] }).outcomes;
}

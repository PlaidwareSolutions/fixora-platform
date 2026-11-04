import { API_ORIGIN, expect, test } from '../harness/index.js';

/**
 * The harness smoke spec (FIX-HO-001 freeze): both servers start, the homeowner origin is allowed by
 * the API's CORS policy, and a minted fixture principal reaches the real pipeline as a bearer
 * credential with the correlation identifier echoed.
 */
test('a fixture principal reaches the API from the homeowner origin', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const answer = await page.evaluate(
    async ([origin, token]) => {
      const correlation = crypto.randomUUID();
      const response = await fetch(`${origin}/api/v1/me`, {
        headers: { authorization: `Bearer ${token}`, 'x-correlation-id': correlation },
      });
      return {
        status: response.status,
        body: (await response.json()) as unknown,
        echoed: response.headers.get('x-correlation-id') === correlation,
      };
    },
    [API_ORIGIN, principal.token] as const,
  );
  expect(answer.status).toBe(200);
  expect(answer.body).toMatchObject({ data: { registered: false } });
  expect(answer.echoed).toBe(true);
});

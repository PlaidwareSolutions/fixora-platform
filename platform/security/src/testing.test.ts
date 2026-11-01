import { NEVER_CANCELLED, PROVIDER_UNAVAILABLE, providerFailure } from '@fixora/platform-adapters';
import { describe, expect, test } from 'vitest';

import { type HumanChallengeVerifier, challengeRefused } from './challenge.js';
import * as testing from './testing.js';
import { challengeFailed, challengePassed, createScriptedChallengeVerifier } from './testing.js';

const CONTEXT = { correlationId: 'corr-1', cancellation: NEVER_CANCELLED };

/** A flow under test depends on the port only, so the fake substitutes for the adapter. */
async function signupGate(verifier: HumanChallengeVerifier, token: string): Promise<string> {
  try {
    const result = await verifier.verify({ token, action: 'signup' }, CONTEXT);
    return result.kind === 'passed' ? 'continue' : `refused:${result.reason}`;
  } catch {
    return 'unavailable';
  }
}

describe('the scripted challenge verifier', () => {
  test('delivers each scripted verdict or failure once, in order, behind the port', async () => {
    const verifier = createScriptedChallengeVerifier({
      outcomes: [challengePassed('signup'), challengeRefused('token-invalid')],
    });
    verifier.script(
      challengeFailed(
        providerFailure(PROVIDER_UNAVAILABLE, { provider: 'turnstile', operation: 'siteverify' }),
      ),
    );
    expect(verifier.remaining).toBe(3);
    expect(await signupGate(verifier, 'secret-token')).toBe('continue');
    expect(await signupGate(verifier, 'secret-token')).toBe('refused:token-invalid');
    expect(await signupGate(verifier, 'secret-token')).toBe('unavailable');
    expect(verifier.callCount).toBe(3);
    expect(verifier.actions).toEqual(['signup', 'signup', 'signup']);
    expect(JSON.stringify(verifier)).not.toContain('secret-token'); // tokens are not retained
  });

  test('an exhausted script, a malformed outcome, action or context fails loudly', async () => {
    const verifier = createScriptedChallengeVerifier();
    expect(() => verifier.verify({ token: 't', action: 'signup' }, CONTEXT)).toThrow(TypeError);
    expect(() =>
      createScriptedChallengeVerifier({ outcomes: [{ kind: 'passed' } as never] }),
    ).toThrow(TypeError);
    expect(() => {
      verifier.script({ kind: 'refused', reason: 'nope' } as never);
    }).toThrow(TypeError);
    expect(() => challengePassed('bad action')).toThrow(TypeError);
    verifier.script(challengePassed('signup', { hostname: 'localhost' }));
    expect(() => verifier.verify({ token: 't', action: '' }, CONTEXT)).toThrow(TypeError);
    expect(() => verifier.verify({ token: 't', action: 'signup' }, {} as never)).toThrow(TypeError);
    await expect(verifier.verify({ token: 't', action: 'signup' }, CONTEXT)).resolves.toMatchObject(
      {
        kind: 'passed',
        hostname: 'localhost',
      },
    );
  });

  test('the testing entry exposes the scripted verifier and its outcome builders only', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'challengeFailed',
      'challengePassed',
      'createScriptedChallengeVerifier',
    ]);
  });
});

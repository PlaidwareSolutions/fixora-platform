import { describe, expect, test } from 'vitest';

import * as entry from './index.js';

describe('the root entry', () => {
  test('exposes exactly the public contract', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'CHALLENGE_ACTION_PATTERN',
      'EDGE_API_NAMESPACES',
      'EDGE_DECISIONS',
      'EDGE_ENVIRONMENTS',
      'EDGE_FINDING_CODES',
      'EDGE_REQUIRED_API_SURFACES',
      'EDGE_ROLES',
      'HUMAN_CHALLENGE_REFUSALS',
      'RATE_LIMITED',
      'RATE_LIMIT_UNAVAILABLE',
      'SECURITY_ERRORS',
      'TURNSTILE_ELIGIBLE_FLOWS',
      'TURNSTILE_MAX_TOKEN_LENGTH',
      'TURNSTILE_SITEVERIFY_URL',
      'assertChallengeCall',
      'challengeRefused',
      'createRateLimiter',
      'createTurnstileVerifier',
      'isChallengeAction',
      'isHumanChallengeRefusal',
      'isHumanChallengeVerifier',
      'matchEdgeSurfaces',
      'parseEdgeBaseline',
      'validateEdgeBaseline',
    ]);
  });
});

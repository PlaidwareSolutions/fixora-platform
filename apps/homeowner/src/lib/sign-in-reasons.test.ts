import { describe, expect, it } from 'vitest';

import { stateOfSignInFailure } from './sign-in-reasons';

describe('how a refused sign-in reads', () => {
  it('names what was typed: the code, or the address and password', () => {
    expect(stateOfSignInFailure('invalid', 'code')).toBe('code_wrong');
    expect(stateOfSignInFailure('invalid', 'password')).toBe('password_refused');
    expect(stateOfSignInFailure('invalid')).toBe('validation');
  });
  it('keeps every other reason, whatever was typed', () => {
    expect(stateOfSignInFailure('expired', 'code')).toBe('code_expired');
    expect(stateOfSignInFailure('rate_limited', 'code')).toBe('rate_limited');
    expect(stateOfSignInFailure('unavailable', 'password')).toBe('provider_unavailable');
  });
});

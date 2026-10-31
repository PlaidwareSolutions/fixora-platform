// A production module composing a fake lazily: forbidden too (FIX-PLAT-008 decision D3).
export async function compose(): Promise<unknown> {
  const testing: unknown = await import('@fixora/platform-auth/testing');
  return testing;
}

// The same specifier as an expression-free template literal is caught as well.
export async function composeTemplate(): Promise<unknown> {
  const testing: unknown = await import(`@fixora/platform-auth/testing`);
  return testing;
}

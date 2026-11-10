import { describe, expect, test } from 'vitest';

import { createNetworkGuard, isLoopback } from './network-guard.js';

describe('the network guard behind every test (review M-1a)', () => {
  const passed: string[] = [];
  const real: typeof fetch = (input) => {
    passed.push(typeof input === 'string' ? input : 'other');
    return Promise.resolve(new Response('ok'));
  };

  test('a non-loopback URL is refused and recorded without its query; loopback goes through', async () => {
    const guard = createNetworkGuard(real);
    await expect(guard.fetch('https://api.example.invalid/v1/x?signature=SECRET')).rejects.toThrow(
      /network must not be reached/,
    );
    expect(guard.hits()).toEqual(['https://api.example.invalid/v1/x']);
    expect(JSON.stringify(guard.hits())).not.toContain('SECRET');
    expect(await (await guard.fetch('http://127.0.0.1:9/ping')).text()).toBe('ok');
    expect(await (await guard.fetch(new URL('http://localhost:9/p'))).text()).toBe('ok');
    expect(passed).toEqual(['http://127.0.0.1:9/ping', 'other']);
    expect(guard.hits()).toHaveLength(1);
    guard.reset();
    expect(guard.hits()).toEqual([]);
  });

  test('look-alike hosts and unparseable input are not loopback', () => {
    expect(isLoopback('http://localhost.evil.example/')).toBe(false);
    expect(isLoopback('http://127.0.0.1.evil.example/')).toBe(false);
    expect(isLoopback('not a url')).toBe(false);
    expect(isLoopback('http://[::1]:8080/')).toBe(true);
  });

  test('the global instance is installed for this very test: the ambient fetch is the guard', () => {
    // not the one above; a call here would fail this test in its afterEach, so only inspect it
    expect(globalThis.fetch.name).not.toBe('fetch');
  });
});

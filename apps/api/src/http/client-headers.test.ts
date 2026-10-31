import { describe, expect, test } from 'vitest';

import { CLIENT_HEADERS, readClientHeaders } from './client-headers.js';
import type { HeaderGetter } from './headers.js';

const headers =
  (values: Record<string, string | undefined>): HeaderGetter =>
  (name) =>
    values[name];

describe('readClientHeaders', () => {
  test('names the three client headers of API & Contract Specification section 4', () => {
    expect(CLIENT_HEADERS).toEqual({
      client_app: 'x-fixora-client',
      client_version: 'x-fixora-client-version',
      client_build_id: 'x-fixora-build-id',
    });
  });

  test('keeps well-formed values under the grammar and nothing else', () => {
    expect(
      readClientHeaders(
        headers({
          'x-fixora-client': 'homeowner-web',
          'x-fixora-client-version': '1.2.3',
          'x-fixora-build-id': 'build-2026.10.31+abc_1',
        }),
      ),
    ).toEqual({
      client_app: 'homeowner-web',
      client_version: '1.2.3',
      client_build_id: 'build-2026.10.31+abc_1',
    });
  });

  test('drops an ill-formed value silently, never throws and freezes the result', () => {
    const fields = readClientHeaders(
      headers({
        'x-fixora-client': 'Homeowner Web',
        'x-fixora-client-version': '1.0 <script>',
        'x-fixora-build-id': 'b'.repeat(65),
      }),
    );
    expect(fields).toEqual({});
    expect(Object.isFrozen(fields)).toBe(true);
    expect(readClientHeaders(headers({}))).toEqual({});
    expect(
      readClientHeaders(headers({ 'x-fixora-client': 'ops', 'x-fixora-build-id': '-x' })),
    ).toEqual({
      client_app: 'ops',
    });
    expect(JSON.stringify(fields)).not.toContain('script');
  });
});

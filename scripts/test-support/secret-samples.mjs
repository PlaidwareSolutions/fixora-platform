/**
 * FIX-SEC-001 test support: one runtime-assembled sample per governed content pattern. Values are
 * built from parts so that no file in the repository contains a literal matching a pattern; the
 * tracked-file scanner reads this file as well.
 */
const join = (...parts) => parts.join('');

/** One assembled sample per content pattern, keyed by pattern name. */
export const SAMPLES = Object.freeze({
  'private key block': join('-----BEGIN RSA ', 'PRIVATE KEY-----'),
  'connection URL with user name and password': join(
    'postgres:',
    '//fixora:',
    'not-a-real-password',
    '@localhost:5432/fixora',
  ),
  'AWS access key identifier': join('AKIA', 'ABCDEFGHIJKLMNOP'),
  'GitHub token': join('ghp_', 'abcdefghijklmnopqrstuvwxyz0123456789'),
  'payment provider secret key': join('sk_live_', 'abcdefghijklmnopqrstuvwxyz'),
  'Slack token': join('xoxb-', '1234567890-abcdefghij'),
  'Google API key': join('AIza', 'Sy', 'a'.repeat(33)),
  'SendGrid API key': join('SG.', 'abcdefghijklmnopqrstuv', '.', 'a'.repeat(43)),
  'Anthropic API key': join('sk-ant-', 'api03-abcdefghijklmnopqrstuvwxyz'),
  'Cloudflare API token': join('cf', 'ut_', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ab'),
  'JSON web token': [
    'eyJhbGciOiJIUzI1NiJ9',
    'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
    'abcdefghijklmnopqrstuvwxyz',
  ].join('.'),
  'npm registry auth token': join('//registry.example.test/:_authToken', '=', 'abc'),
});

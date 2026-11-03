import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: the event contracts of the domain (FIX-ID-004, AC-01 to AC-04): the
 * registered schemas and examples, the producers' envelopes, the redaction rule over every payload
 * schema and the consumer contract of `PROPERTY_CREATED`. The same files also run under `pnpm test`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};

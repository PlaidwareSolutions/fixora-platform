import { defineFixoraTestConfig } from '@fixora/test-utils/vitest';

/**
 * `pnpm test:contract`: the event contracts of the domain (FIX-HOME-004 D11): the registered
 * schemas and examples, the producer's envelopes over real aggregates, and the redaction rule over
 * every payload schema. The same files also run under `pnpm test`.
 */
const base = defineFixoraTestConfig();

export default {
  ...base,
  test: { ...base.test, include: ['src/**/*.contract.test.ts'] },
};

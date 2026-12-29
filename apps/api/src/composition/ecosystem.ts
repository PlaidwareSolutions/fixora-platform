import { lookup } from 'node:dns/promises';

import {
  type EcosystemApplication,
  type EcosystemApplicationDeps,
  composeEcosystemApplication,
} from '@fixora/domain-ecosystem/application';
import {
  type DestinationResolver,
  type PartnerPort,
  type ResolvedAddress,
  type SecretEnvironment,
  isIntegrationSecretVariable,
} from '@fixora/platform-integrations';

/**
 * The composition of the Ecosystem staff application in `fixora-api` (FIX-ECO-002 plan D-9, D-10,
 * D-17; ADR-0011 S2). It reaches Ecosystem's application entry only.
 *
 * - **No partner adapter** (D-17; OD-W10-03 A): no partner is chosen, so none is composed;
 *   `TestIntegration` and `SyncExternalCatalog` answer `INTEGRATION_ADAPTER_NOT_COMPOSED` and write
 *   nothing. Only with `INTEGRATION_SCRIPTED_PARTNER` switched on (FIX-VS-012 Part 2b; off in every
 *   environment, refused in production) does the bootstrap pass the scripted partner here.
 * - **Secrets by name only** (D-9): the commands see only the variables whose NAME has the
 *   `INTEGRATION_SECRET_` format, so no other variable of the process can be resolved through them;
 *   a value never leaves the resolver (`resolveIntegrationSecret`).
 * - **The destination guard's resolver** (D-10): the operating system's resolver, every IPv4 and
 *   IPv6 answer, which the guard of `@fixora/platform-integrations` checks before an endpoint is
 *   registered. Nothing connects to the endpoint here.
 * - **The process's one outbox** (FIX-ECO-004 plan D-1; FIX-HOME-004 H-2): the eight Ecosystem events
 *   are written through it in the transaction of each state change.
 */
export const dnsDestinationResolver: DestinationResolver = async (hostname) => {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return Object.freeze(
    answers.map((answer): ResolvedAddress =>
      Object.freeze({ address: answer.address, family: answer.family === 6 ? 6 : 4 }),
    ),
  );
};

/** The `INTEGRATION_SECRET_*` variables of `source`, and nothing else. */
export function integrationSecrets(source: SecretEnvironment): SecretEnvironment {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(source).filter(([name]) => isIntegrationSecretVariable(name)),
    ),
  );
}

export function composeEcosystem(
  deps: Required<Pick<EcosystemApplicationDeps, 'database' | 'outbox'>> &
    Pick<EcosystemApplicationDeps, 'logger' | 'telemetry'> & {
      readonly source: SecretEnvironment;
      readonly adapters?: readonly PartnerPort[];
    },
): EcosystemApplication {
  return composeEcosystemApplication({
    database: deps.database,
    outbox: deps.outbox,
    logger: deps.logger,
    ...(deps.telemetry === undefined ? {} : { telemetry: deps.telemetry }),
    secrets: integrationSecrets(deps.source),
    resolveDestination: dnsDestinationResolver,
    ...(deps.adapters === undefined ? {} : { adapters: deps.adapters }),
  });
}

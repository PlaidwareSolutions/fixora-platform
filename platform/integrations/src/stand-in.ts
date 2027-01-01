import { randomBytes } from 'node:crypto';

import { PROVIDER_OUTCOME_UNKNOWN, providerFailure } from '@fixora/platform-adapters';
import {
  type AppEnvironment,
  ConfigError,
  SecretValue,
  type SectionValues,
  defineSection,
  field,
} from '@fixora/platform-config';

import { SCRIPTED_PARTNER_ADAPTER_KEY, assertPartnerComposition } from './composition.js';
import { type SecretKeyring, createKeyring } from './keyring.js';
import type { PartnerPort } from './ports.js';
import { MIN_SECRET_BYTES } from './settings.js';
import { createSignedWebhookVerifier } from './signing.js';
import type { OutboundTransport } from './transport/transport.js';

/**
 * The scripted partner of a deployed program (FIX-VS-012 plan section 7; OD-W10-03 A). It exists for
 * the partner run on Staging and is **off in every environment**: with `off` nothing is composed and
 * a program behaves exactly as without this module. Production refuses any other value at start.
 *
 * It is not the test fake of `./scripted`: that one answers from a queue a test fills and throws when
 * the queue is empty, which a deployed program cannot use. This one answers by its mode.
 */
const OWNER = 'FIX-VS-012';
const SECTION = 'integrationScriptedPartner'; // the Railway rules read the literal below

export const integrationScriptedPartnerSection = defineSection('integrationScriptedPartner', {
  INTEGRATION_SCRIPTED_PARTNER: field
    .enum(['off', 'answering', 'down'], {
      description:
        'The scripted partner of the Staging partner run: off (no partner is composed), answering (it takes signed deliveries) or down (every call times out); refused in production unless off',
      owner: OWNER,
    })
    .withDefault('off'),
  INTEGRATION_SECRET_TEST_RECEIVER: field
    .string({
      description:
        'The signing secret of the test receiver, at least 32 bytes; the same value on fixora-api and fixora-worker; a sealed variable the owner sets, required while the scripted partner is not off',
      owner: OWNER,
    })
    .secret()
    .optional(),
});

export type IntegrationScriptedPartnerConfig = SectionValues<
  typeof integrationScriptedPartnerSection.fields
>;

export type StandInPartnerMode = 'answering' | 'down';

/** What the switch decided: nothing, or a mode and the secret the test receiver verifies with. */
export type ScriptedPartnerSwitch =
  | { readonly on: false }
  | {
      readonly on: true;
      readonly mode: StandInPartnerMode;
      readonly receiverKeyring: SecretKeyring;
    };

const refuse = (key: string, message: string): never => {
  throw new ConfigError([{ code: 'CONFIG_INVALID', section: SECTION, key, message, owner: OWNER }]);
};

/**
 * Judges the switch before anything opens. Production refuses every value but `off`; with the switch
 * on, a missing or short secret is refused, naming the variable and never the value.
 */
export function scriptedPartnerSwitchFrom(
  config: IntegrationScriptedPartnerConfig,
  environment: AppEnvironment,
): ScriptedPartnerSwitch {
  const mode = config.INTEGRATION_SCRIPTED_PARTNER;
  if (mode === 'off') return Object.freeze({ on: false });
  if (environment === 'production') {
    return refuse(
      'INTEGRATION_SCRIPTED_PARTNER',
      'is refused in production: the scripted partner is composed only outside production (OD-W10-03)',
    );
  }
  const secret = config.INTEGRATION_SECRET_TEST_RECEIVER;
  if (secret === undefined) {
    return refuse(
      'INTEGRATION_SECRET_TEST_RECEIVER',
      'is required while INTEGRATION_SCRIPTED_PARTNER is not off',
    );
  }
  if (Buffer.byteLength(secret.reveal(), 'utf8') < MIN_SECRET_BYTES) {
    return refuse(
      'INTEGRATION_SECRET_TEST_RECEIVER',
      `must hold at least ${String(MIN_SECRET_BYTES)} bytes`,
    );
  }
  return Object.freeze({
    on: true,
    mode,
    receiverKeyring: createKeyring([{ secret, activeFrom: new Date(0) }]),
  });
}

export interface StandInPartnerOptions {
  readonly environment: AppEnvironment;
  readonly mode: StandInPartnerMode;
  /** Sends the deliveries while answering. A program that never delivers (the API) passes none. */
  readonly transport?: OutboundTransport;
}

/**
 * The partner by its mode. `answering`: a delivery goes out once through the transport, with its
 * destination guard and the signing secret the lane resolved, and the outcome is the transport's; a
 * probe is healthy; the catalogue is empty. `down`: nothing is sent and every call ends as a time-out,
 * an ambiguous answer that is never counted as delivered.
 */
export function createStandInPartner(options: StandInPartnerOptions): PartnerPort {
  const { environment, mode, transport } = options;
  assertPartnerComposition(environment, [SCRIPTED_PARTNER_ADAPTER_KEY]);
  const unknown = (operation: string) =>
    Promise.reject(
      providerFailure(PROVIDER_OUTCOME_UNKNOWN, { provider: 'integrations', operation }),
    );
  return Object.freeze<PartnerPort>({
    adapterKey: SCRIPTED_PARTNER_ADAPTER_KEY,
    // this partner sends no callback: the verifier holds a key nobody has, so it accepts nothing
    inboundVerifier: createSignedWebhookVerifier({
      keyring: createKeyring([
        { secret: new SecretValue(randomBytes(32).toString('hex')), activeFrom: new Date(0) },
      ]),
      now: () => new Date(),
    }),
    testConnection: () =>
      mode === 'down' ? unknown('testConnection') : Promise.resolve({ healthy: true }),
    deliver: async (request, context) => {
      if (mode === 'down') return Object.freeze({ kind: 'AMBIGUOUS', reason: 'TIMEOUT' });
      if (transport === undefined) {
        throw new TypeError('the scripted partner was composed without a transport');
      }
      return transport.send({ ...request, context });
    },
    fetchCatalogPage: () =>
      mode === 'down'
        ? unknown('fetchCatalogPage')
        : Promise.resolve({ entries: Object.freeze([]), nextCursor: null }),
  });
}

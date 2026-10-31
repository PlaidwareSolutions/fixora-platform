/**
 * AC-01: a provider can be substituted without domain or controller SDK coupling.
 *
 * A test-owned capability port is implemented twice: once over the scripted fake and once by a
 * hand-written second "vendor" stub, standing for a real adapter minus the SDK. One consumer
 * function is used with both, unchanged. Nothing here is a production port; the owning capability
 * declares the real ones.
 */
import { toAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { NEVER_CANCELLED, type ProviderCallContext } from './context.js';
import {
  PROVIDER_OUTCOME_UNKNOWN,
  PROVIDER_UNAVAILABLE,
  isProviderFailure,
  providerFailure,
  providerOutcome,
} from './failure.js';
import { createScriptedFake, fail, succeed } from './testing.js';

interface Coordinates {
  readonly latitude: number;
  readonly longitude: number;
}

interface AddressLookupInput {
  readonly postalCode: string;
}

/** The capability-owned port: a named method, Fixora-shaped input and output, the call context. */
interface AddressLookupPort {
  locate(input: AddressLookupInput, context: ProviderCallContext): Promise<Coordinates>;
}

/** The consumer: knows the port, knows no vendor. */
async function describeLocation(
  port: AddressLookupPort,
  postalCode: string,
  context: ProviderCallContext,
): Promise<string> {
  const point = await port.locate({ postalCode }, context);
  return `${String(point.latitude)},${String(point.longitude)}`;
}

const context: ProviderCallContext = { correlationId: 'corr-1', cancellation: NEVER_CANCELLED };

/** Implementation one: the scripted fake behind the port. */
function fakeLookup(
  outcomes: Parameters<typeof createScriptedFake<AddressLookupInput, Coordinates>>[0],
) {
  const fake = createScriptedFake<AddressLookupInput, Coordinates>(outcomes);
  const port: AddressLookupPort = {
    locate: (input, ctx) => fake.invoke(input, ctx),
  };
  return { port, fake };
}

/**
 * Implementation two: what a concrete adapter looks like from the outside. It receives the
 * context, derives a Fixora-shaped answer, and reports failures only through providerFailure with
 * static labels. A real one would call the vendor SDK where `answer` is computed and translate the
 * SDK's exceptions into the four codes; it is the only module allowed to import that SDK.
 */
function secondVendorLookup(options: { readonly outage?: boolean } = {}) {
  const seen: ProviderCallContext[] = [];
  const port: AddressLookupPort = {
    locate(input, ctx) {
      seen.push(ctx);
      if (options.outage === true) {
        return Promise.reject(
          providerFailure(PROVIDER_UNAVAILABLE, {
            provider: 'second-vendor',
            operation: 'locate',
            cause: new Error('fixture: connection refused'),
          }),
        );
      }
      const answer: Coordinates = { latitude: input.postalCode.length, longitude: 0 };
      return Promise.resolve(answer);
    },
  };
  return { port, seen };
}

describe('AC-01: provider substitution behind a capability port', () => {
  test('the same consumer works with the scripted fake and with a second vendor, unchanged', async () => {
    const { port: viaFake, fake } = fakeLookup({
      outcomes: [succeed({ latitude: 5, longitude: 0 })],
    });
    const { port: viaVendor, seen } = secondVendorLookup();

    expect(await describeLocation(viaFake, '12345', context)).toBe('5,0');
    expect(await describeLocation(viaVendor, '12345', context)).toBe('5,0');
    expect(fake.callCount).toBe(1);
    expect(seen.map((ctx) => ctx.correlationId)).toEqual(['corr-1']);
  });

  test('failures reach the consumer in the one taxonomy, with the outcome the code carries', async () => {
    const { port } = fakeLookup({
      outcomes: [
        fail(providerFailure(PROVIDER_UNAVAILABLE, { provider: 'maps', operation: 'locate' })),
        fail(providerFailure(PROVIDER_OUTCOME_UNKNOWN, { provider: 'maps', operation: 'locate' })),
      ],
    });

    const first = await describeLocation(port, '1', context).catch((error: unknown) => error);
    const second = await describeLocation(port, '1', context).catch((error: unknown) => error);

    expect(isProviderFailure(first)).toBe(true);
    expect(toAppError(first).code).toBe('PROVIDER_UNAVAILABLE');
    expect(toAppError(first).retryable).toBe(true);
    expect(providerOutcome(toAppError(first))).toBe('not-applied');

    expect(isProviderFailure(second)).toBe(true);
    expect(toAppError(second).code).toBe('PROVIDER_OUTCOME_UNKNOWN');
    expect(toAppError(second).retryable).toBe(false);
    expect(providerOutcome(toAppError(second))).toBe('unknown');
  });

  test('a vendor outage is the same failure whichever implementation reports it', async () => {
    const { port } = secondVendorLookup({ outage: true });
    const error = await describeLocation(port, '1', context).catch((cause: unknown) => cause);
    expect(isProviderFailure(error)).toBe(true);
    expect(toAppError(error).details).toEqual({
      provider: 'second-vendor',
      operation: 'locate',
      outcome: 'not-applied',
    });
    // The raw vendor error stays on cause for the server log and never reaches the client body.
    expect(JSON.stringify(error)).not.toContain('connection refused');
  });

  test("the caller's cancellation reaches whichever implementation is composed, by identity", async () => {
    const controller = { aborted: false };
    const received: ProviderCallContext[] = [];
    const { port: viaFake, fake } = fakeLookup({
      outcomes: [succeed({ latitude: 1, longitude: 1 })],
    });
    const capturing: AddressLookupPort = {
      locate(input, ctx) {
        received.push(ctx);
        return viaFake.locate(input, ctx);
      },
    };
    await describeLocation(capturing, '1', { correlationId: 'corr-2', cancellation: controller });
    expect(received).toHaveLength(1);
    expect(received[0]?.cancellation).toBe(controller);
    expect(received[0]?.correlationId).toBe('corr-2');
    expect(fake.callCount).toBe(1);

    // The second implementation sees the same object, and the flag the caller flips on it.
    controller.aborted = true;
    const { port: vendor, seen } = secondVendorLookup();
    await describeLocation(vendor, '1', { correlationId: 'corr-3', cancellation: controller });
    expect(seen[0]?.cancellation).toBe(controller);
    expect(seen[0]?.cancellation.aborted).toBe(true);
  });
});

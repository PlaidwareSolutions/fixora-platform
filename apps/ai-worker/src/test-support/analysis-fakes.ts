import type {
  AnalysisRequest,
  MultimodalReasoningProvider,
  ProviderAnswer,
} from '../analysis/ports.js';
import type { PortCall } from '../media/ports.js';

/**
 * Test-only fake of the AI provider port (FIX-DIAG-007 plan D-6). It counts its calls, so a test can
 * prove that nothing reached the provider (a held case, AC-02), keeps the requests it saw, and
 * answers, fails, hangs or returns a malformed answer on demand. No vendor, no SDK, no network.
 */
export type Behaviour =
  | { readonly kind: 'answer'; readonly answer: unknown }
  | { readonly kind: 'throw' }
  | { readonly kind: 'hang' };

export interface FakeProvider extends MultimodalReasoningProvider {
  /** What the next call does (consumed once); with none queued, `fallback` applies. */
  next(...behaviours: readonly Behaviour[]): void;
  /** What a call does when none is queued. */
  setFallback(behaviour: Behaviour): void;
  readonly calls: () => number;
  readonly requests: () => readonly AnalysisRequest[];
  /** True once a hanging call saw its signal abort. */
  readonly aborted: () => boolean;
}

export function createFakeProvider(initial: Behaviour): FakeProvider {
  let fallback = initial;
  const queue: Behaviour[] = [];
  const seen: AnalysisRequest[] = [];
  let count = 0;
  let sawAbort = false;
  return {
    next: (...behaviours) => {
      queue.push(...behaviours);
    },
    setFallback: (behaviour) => {
      fallback = behaviour;
    },
    calls: () => count,
    requests: () => [...seen],
    aborted: () => sawAbort,
    async analyze(request: AnalysisRequest, call: PortCall): Promise<ProviderAnswer> {
      count += 1;
      seen.push(request);
      const behaviour = queue.shift() ?? fallback;
      if (behaviour.kind === 'throw') throw new Error('fake provider unavailable');
      if (behaviour.kind === 'hang') {
        await new Promise<void>((resolve) => {
          call.signal.addEventListener('abort', () => {
            sawAbort = true;
            resolve();
          });
        });
        throw new Error('fake provider aborted');
      }
      return Promise.resolve(behaviour.answer as ProviderAnswer);
    },
  };
}

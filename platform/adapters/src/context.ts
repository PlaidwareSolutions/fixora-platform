/**
 * The call context every provider port method receives (FIX-PLAT-008, approved decision D1).
 *
 * Structural on purpose: the library TypeScript preset loads neither DOM nor Node.js types, so
 * nothing here names `AbortSignal`. A real `AbortSignal` satisfies `ProviderCancellation` by
 * shape, and so does any object with an `aborted` flag. The contract promises only that an
 * adapter may read the flag before and during a call; it does not promise listener registration
 * or the interruption of in-flight network work. A capability whose provider supports real
 * cancellation extends this context in its own port, under its own requirement.
 */
export interface ProviderCancellation {
  /** True once the caller no longer wants the result. */
  readonly aborted: boolean;
}

/** The context for a call that nothing will cancel; the default for tests and batch work. */
export const NEVER_CANCELLED: ProviderCancellation = Object.freeze({ aborted: false });

/**
 * What a port method receives beside its Fixora-shaped input. The correlation identifier is the
 * one of the current unit of work (`@fixora/platform-observability`), so an adapter's log lines
 * join the caller's journey; the adapter must never send it to the provider as business data.
 */
export interface ProviderCallContext {
  readonly correlationId: string;
  readonly cancellation: ProviderCancellation;
}

import { allowanceActorProvider, type HomeActorProvider } from './home-actors.js';
import { realActorProvider } from './home-actors-real.js';

/** The providers the matrix runs under, one switch (plan D2): the test authoriser, then the real one. */
export const HOME_ACTOR_PROVIDERS: readonly HomeActorProvider[] = Object.freeze([
  allowanceActorProvider,
  realActorProvider,
]);

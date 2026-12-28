import { type Logger, describeError } from '@fixora/platform-observability';

/**
 * Reads one fact of another domain. A failed read and a value that is no answer are `undefined`, and the
 * log names the fact, so that somebody can find out why a check was not made (G-FUL-002-1). The names
 * and the error code only: no id and no value.
 */
export async function readFact<T>(
  logger: Logger,
  name: string,
  read: () => Promise<unknown>,
  valid: (value: unknown) => value is T,
): Promise<T | undefined> {
  try {
    const value = await read();
    if (valid(value)) return value;
    logger.warn('fulfillment: a fact of another domain is no answer', { fact: name });
  } catch (error) {
    const { error_code } = describeError(error);
    logger.warn('fulfillment: a fact of another domain could not be read', {
      fact: name,
      error_code,
    });
  }
  return undefined;
}

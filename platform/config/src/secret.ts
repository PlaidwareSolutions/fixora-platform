const REDACTED = '[REDACTED]';

/**
 * A configuration value that must never be logged, serialised or printed. Every implicit
 * conversion yields `[REDACTED]`: template literals and `String()`, `JSON.stringify`, Node.js
 * `util.inspect` and therefore `console.log`. The underlying value is reached only through an
 * explicit `reveal()`.
 *
 * This is defence in depth, not permission to log. Code that holds a revealed value is responsible
 * for never writing it to logs, telemetry, errors or responses (Architecture Constitution section
 * 20.7; Initial Deployment Specification section 46). Call `reveal()` only where the credential is
 * actually used, for example when opening a connection.
 */
export class SecretValue<T = string> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  /** The underlying value. Keep the call site as close to the actual use as possible. */
  reveal(): T {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }
}

/** Object.prototype.toString reports `[object SecretValue]`; kept off the instance so a secret has no own properties. */
Object.defineProperty(SecretValue.prototype, Symbol.toStringTag, {
  value: 'SecretValue',
  writable: false,
  enumerable: false,
  configurable: false,
});

/**
 * Node.js `util.inspect` (and so `console.log`, `console.error` and the REPL) honours this
 * well-known symbol. Defined outside the class body because the symbol is not a `unique symbol`
 * type; looking it up by name keeps the package free of Node.js type dependencies.
 */
Object.defineProperty(SecretValue.prototype, Symbol.for('nodejs.util.inspect.custom'), {
  value: (): string => REDACTED,
  writable: false,
  enumerable: false,
  configurable: false,
});

declare const brandSymbol: unique symbol;

/**
 * Nominal typing helper. `Brand<string, 'WorkOrderId'>` is a string that cannot be confused with
 * a `Brand<string, 'CustomerId'>` at compile time. The brand exists only in the type system; at
 * runtime the value is the plain underlying value.
 */
export type Brand<T, Name extends string> = T & { readonly [brandSymbol]: Name };

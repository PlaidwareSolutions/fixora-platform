export interface Greeting {
  readonly name: string;
  readonly title?: string;
}

export function greet(greeting: Greeting): string {
  return greeting.title === undefined
    ? `Hello ${greeting.name}`
    : `Hello ${greeting.title} ${greeting.name}`;
}

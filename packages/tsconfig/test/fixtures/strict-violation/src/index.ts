const names: string[] = ['ada'];

// noUncheckedIndexedAccess: string | undefined is not assignable to string (TS2322).
export const first: string = names[0];

interface Options {
  readonly title?: string;
}

// exactOptionalPropertyTypes: undefined may not be written to an optional property (TS2375).
export const options: Options = { title: undefined };

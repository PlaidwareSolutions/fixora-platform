// verbatimModuleSyntax: a type-only import without `import type` is rejected (TS1484).
import { ReactNode } from 'react';

interface PanelProps {
  readonly title?: string;
  readonly children?: ReactNode;
}

const titles: string[] = ['Fixture'];

// noUncheckedIndexedAccess: string | undefined is not assignable to string (TS2322).
const first: string = titles[0];

// exactOptionalPropertyTypes: undefined may not be written to an optional property (TS2375).
const props: PanelProps = { title: undefined };

export default function Page() {
  return <section title={first}>{props.children}</section>;
}

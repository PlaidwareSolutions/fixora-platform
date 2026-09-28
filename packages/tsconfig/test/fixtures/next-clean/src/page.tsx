import type { ReactNode } from 'react';

interface PanelProps {
  readonly title: string;
  readonly children?: ReactNode;
}

export function Panel({ title, children }: PanelProps) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export default function Page() {
  return <Panel title="Fixture">clean</Panel>;
}

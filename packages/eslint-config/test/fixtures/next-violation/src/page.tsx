import { useState } from 'react';

export function Counter({ enabled }: { readonly enabled: boolean }) {
  if (enabled) {
    // react-hooks/rules-of-hooks: a hook called conditionally.
    const [count] = useState(0);
    return <span>{count}</span>;
  }
  return null;
}

export default function Page() {
  // @next/next/no-img-element: raw <img> instead of next/image.
  return <img src="/fixture.png" alt="fixture" />;
}

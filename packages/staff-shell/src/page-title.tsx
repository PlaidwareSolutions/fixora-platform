'use client';

import { useContext } from 'react';

import { AppContext } from './services.js';

/**
 * The browser's title of what is shown now, "Dispatch exceptions - Fixora operations" (WCAG 2.4.2;
 * G-OPSW-015-3). It stands beside the one `h1` of a screen and leaves with it, so a person who is
 * signed out, refused or waiting hears that, and never the name of a page they were not shown. The
 * root layout therefore sets no title. A title is kept in the browser's history: it names the page
 * and at most the short reference its address already has, never a person or the text of a record.
 */
export function PageTitle({ name }: { readonly name: string }) {
  const brand = useContext(AppContext)?.profile.brand;
  return <title>{brand === undefined ? name : `${name} - ${brand}`}</title>;
}

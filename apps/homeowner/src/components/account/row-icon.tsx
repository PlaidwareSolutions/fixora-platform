/** The line icons of the Account rows, in the design's stroke. Decoration: hidden from readers. */
const PATHS = Object.freeze({
  person:
    'M12 4.300a3.700 3.700 0 1 0 0 7.400 3.700 3.700 0 0 0 0-7.400zM4.500 20c.6-4 3.600-6 7.500-6s6.900 2 7.500 6',
  homes:
    'M3 11.500 9 6l6 5.500V20H3zM7.500 20v-4.500h3V20M12 6V4h9v16h-6M18 8v.1M18 12v.1M18 16v.1',
  add: 'M12 5v14M5 12h14',
  household:
    'M9 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM3 19.500c.5-3.300 2.800-5 6-5s5.500 1.700 6 5M16 5.500a2.800 2.800 0 0 1 0 5.400M17.500 14.800c2 .7 3.200 2.300 3.500 4.700',
  bell: 'M6 17v-6a6 6 0 0 1 12 0v6l1.500 1.500h-15zM10.500 21h3M12 5V3.500',
  key: 'M8 9a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 11l8-6M16 7.300l2.500 3',
  privacy: 'M12 3.500 5 6.500V12c0 4.300 3 7.300 7 8.500 4-1.200 7-4.200 7-8.500V6.500z',
  tools:
    'M14.500 6.500a4 4 0 0 1 5-3L17 6l1 2 2 .5 1-1.500a4 4 0 0 1-5.500 4L8 18.500A1.800 1.800 0 0 1 5.300 15.800z',
  route:
    'M6 15.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM18 3.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5zM8.500 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.500',
  support:
    'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM9.700 9.500a2.400 2.400 0 1 1 3.400 2.200c-.7.300-1.100.8-1.100 1.800M12 16.500v.1',
  calendar: 'M4.5 6h15v14h-15zM4.5 10.5h15M8.5 3.5V7M15.5 3.5V7',
  appearance:
    'M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 0 0 0-17zM12 3.500v17M12 7l5-1M12 11h8M12 15h7M12 19l3-.5',
});

export type RowIconName = keyof typeof PATHS;

export function RowIcon({ name }: { readonly name: RowIconName }) {
  return (
    <svg className="row-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}

'use client';

import { useState, useSyncExternalStore } from 'react';

import { APPEARANCES, type Appearance, appearanceOf, chooseAppearance } from '../../lib/appearance';
import { RowIcon } from './row-icon';

const LABELS: Readonly<Record<Appearance, string>> = Object.freeze({
  system: 'System',
  light: 'Light',
  dark: 'Dark',
});

const ICONS: Readonly<Record<Appearance, string>> = Object.freeze({
  system: 'M7.500 3h9v18h-9zM11 18h2',
  light:
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400',
  dark: 'M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z',
});

const never = (): (() => void) => () => undefined;

/** The design's System / Light / Dark switch. The choice is this device's, not the account's. */
export function AppearanceChoice() {
  // the server render cannot know it here: the first client frame reads the device
  const held = useSyncExternalStore<Appearance | undefined>(
    never,
    () => appearanceOf(document.cookie),
    () => undefined,
  );
  const [chosen, setChosen] = useState<Appearance | undefined>(undefined);
  const value = chosen ?? held;
  return (
    <div className="appearance">
      <h2 id="appearance" className="appearance-title">
        <RowIcon name="appearance" />
        Appearance
      </h2>
      <div className="choices" role="radiogroup" aria-labelledby="appearance">
        {APPEARANCES.map((one) => (
          <label key={one}>
            <input
              type="radio"
              name="appearance"
              value={one}
              checked={one === value}
              onChange={() => {
                setChosen(one);
                chooseAppearance(one, document, window.location.protocol === 'https:');
              }}
            />
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d={ICONS[one]} />
            </svg>
            {LABELS[one]}
          </label>
        ))}
      </div>
    </div>
  );
}

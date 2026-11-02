/**
 * System and equipment category keys (FIX-HOME-001 decision D4): the frozen mirror of the rows
 * migration `0009_home-reference-data.sql` seeds into `home.system_categories` and
 * `home.equipment_categories`, held equal to them by the read-only seed suite. Keys only: labels are
 * client text. A new category is one additive migration and an entry here, in the same change.
 * Whether an equipment category must match its system's category is a FIX-HOME-003 rule.
 */

/** The key grammar the category tables check: lower-case snake case segments. */
export const CATEGORY_KEY = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export const SYSTEM_CATEGORIES = Object.freeze([
  'heating_cooling',
  'water_heating',
  'plumbing',
  'electrical',
  'appliances',
  'roofing',
  'other',
] as const);

export type SystemCategory = (typeof SYSTEM_CATEGORIES)[number];

export interface EquipmentCategoryEntry {
  readonly key: string;
  readonly systemCategory: SystemCategory;
}

const entry = (key: string, systemCategory: SystemCategory): EquipmentCategoryEntry =>
  Object.freeze({ key, systemCategory });

/** Each equipment category key with the system category it belongs to, in seed order. */
export const EQUIPMENT_CATEGORIES: readonly EquipmentCategoryEntry[] = Object.freeze([
  entry('furnace', 'heating_cooling'),
  entry('air_conditioner', 'heating_cooling'),
  entry('heat_pump', 'heating_cooling'),
  entry('air_handler', 'heating_cooling'),
  entry('mini_split', 'heating_cooling'),
  entry('thermostat', 'heating_cooling'),
  entry('tank_water_heater', 'water_heating'),
  entry('tankless_water_heater', 'water_heating'),
  entry('heat_pump_water_heater', 'water_heating'),
  entry('water_softener', 'plumbing'),
  entry('water_filter', 'plumbing'),
  entry('sump_pump', 'plumbing'),
  entry('garbage_disposal', 'plumbing'),
  entry('electrical_panel', 'electrical'),
  entry('generator', 'electrical'),
  entry('refrigerator', 'appliances'),
  entry('dishwasher', 'appliances'),
  entry('range', 'appliances'),
  entry('wall_oven', 'appliances'),
  entry('cooktop', 'appliances'),
  entry('microwave', 'appliances'),
  entry('clothes_washer', 'appliances'),
  entry('clothes_dryer', 'appliances'),
  entry('other', 'other'),
]);

export function isSystemCategory(value: unknown): value is SystemCategory {
  return typeof value === 'string' && (SYSTEM_CATEGORIES as readonly string[]).includes(value);
}

export function isEquipmentCategory(value: unknown): value is string {
  return typeof value === 'string' && EQUIPMENT_CATEGORIES.some((item) => item.key === value);
}

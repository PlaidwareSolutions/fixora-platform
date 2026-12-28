import type {
  AddEquipmentRequest,
  AddPropertySystemRequest,
  IdentifyEquipmentRequest,
  PropertyTwinResponse,
} from '@fixora/api-client';

/**
 * The equipment step's categories and payloads (FIX-HO-002 D5). The lists are the contract's
 * enumerations, labelled by exhaustive records so a new contract value fails the type check until it
 * is labelled. `EQUIPMENT_SYSTEM` only decides what the form offers: no contract publishes the fit
 * (HO2-F2), so it is a copy of the Home Intelligence list, held equal to it by `equipment.test.ts`; the
 * rule itself stays the server's, and a mismatch is its 422. Brand and approximate age are absent because the contract has no
 * write for them (HO2-F1).
 */
export type SystemCategory = AddPropertySystemRequest['category_key'];
export type EquipmentCategory = AddEquipmentRequest['category_key'];
export type IdentifierType = IdentifyEquipmentRequest['identifier_type'];

export const SYSTEM_LABELS: Readonly<Record<SystemCategory, string>> = Object.freeze({
  heating_cooling: 'Heating and cooling',
  water_heating: 'Water heating',
  plumbing: 'Plumbing',
  electrical: 'Electrical',
  appliances: 'Appliances',
  roofing: 'Roofing',
  other: 'Other',
});

export const EQUIPMENT_LABELS: Readonly<Record<EquipmentCategory, string>> = Object.freeze({
  furnace: 'Furnace',
  air_conditioner: 'Air conditioner',
  heat_pump: 'Heat pump',
  air_handler: 'Air handler',
  mini_split: 'Mini split',
  thermostat: 'Thermostat',
  tank_water_heater: 'Tank water heater',
  tankless_water_heater: 'Tankless water heater',
  heat_pump_water_heater: 'Heat pump water heater',
  water_softener: 'Water softener',
  water_filter: 'Water filter',
  sump_pump: 'Sump pump',
  garbage_disposal: 'Garbage disposal',
  electrical_panel: 'Electrical panel',
  generator: 'Generator',
  refrigerator: 'Refrigerator',
  dishwasher: 'Dishwasher',
  range: 'Range',
  wall_oven: 'Wall oven',
  cooktop: 'Cooktop',
  microwave: 'Microwave',
  clothes_washer: 'Clothes washer',
  clothes_dryer: 'Clothes dryer',
  other: 'Other',
});

export const SYSTEM_CATEGORIES = Object.freeze(Object.keys(SYSTEM_LABELS) as SystemCategory[]);
export const EQUIPMENT_CATEGORIES = Object.freeze(
  Object.keys(EQUIPMENT_LABELS) as EquipmentCategory[],
);

/** The system each kind of equipment belongs to; `other` also fits every other system. */
export const EQUIPMENT_SYSTEM: Readonly<Record<EquipmentCategory, SystemCategory>> = Object.freeze({
  furnace: 'heating_cooling',
  air_conditioner: 'heating_cooling',
  heat_pump: 'heating_cooling',
  air_handler: 'heating_cooling',
  mini_split: 'heating_cooling',
  thermostat: 'heating_cooling',
  tank_water_heater: 'water_heating',
  tankless_water_heater: 'water_heating',
  heat_pump_water_heater: 'water_heating',
  water_softener: 'plumbing',
  water_filter: 'plumbing',
  sump_pump: 'plumbing',
  garbage_disposal: 'plumbing',
  electrical_panel: 'electrical',
  generator: 'electrical',
  refrigerator: 'appliances',
  dishwasher: 'appliances',
  range: 'appliances',
  wall_oven: 'appliances',
  cooktop: 'appliances',
  microwave: 'appliances',
  clothes_washer: 'appliances',
  clothes_dryer: 'appliances',
  other: 'other',
});

/**
 * The system's category as the server's rule reads it: its current `category` fact (a correction),
 * else the category first recorded. The home read sends only current facts; a superseded one is
 * skipped all the same.
 */
export function currentSystemCategory(
  twin: Pick<PropertyTwinResponse, 'systems' | 'facts'>,
  systemId: string,
): string {
  const system = twin.systems.find((item) => item.system_id === systemId);
  if (system === undefined) return '';
  const fact = twin.facts.find(
    (item) =>
      item.status !== 'SUPERSEDED' &&
      item.attribute === 'category' &&
      item.subject.type === 'system' &&
      item.subject.system_id === systemId,
  );
  return typeof fact?.value === 'string' ? fact.value : system.category_key;
}

/**
 * The kinds of equipment that fit a system, in the order of the labels. Never empty: `other` fits
 * every system, so a system with no kind of its own (roofing, or one this client does not know)
 * offers "Other" alone.
 */
export function equipmentFor(system: string): readonly EquipmentCategory[] {
  return EQUIPMENT_CATEGORIES.filter((key) => key === 'other' || EQUIPMENT_SYSTEM[key] === system);
}

/** The kind the person chose while it fits the system, else the first one that does. */
export function fittingEquipment(system: string, chosen: EquipmentCategory): EquipmentCategory {
  const fitting = equipmentFor(system);
  return fitting.includes(chosen) ? chosen : (fitting[0] ?? 'other');
}

/** A category the server returns that this client does not know is shown as "Other". */
export function systemLabel(key: string): string {
  return (SYSTEM_LABELS as Readonly<Record<string, string | undefined>>)[key] ?? 'Other';
}
export function equipmentLabel(key: string): string {
  return (EQUIPMENT_LABELS as Readonly<Record<string, string | undefined>>)[key] ?? 'Other';
}

export function systemPayload(
  expectedVersion: number,
  category: SystemCategory,
): AddPropertySystemRequest {
  return { expected_version: expectedVersion, category_key: category };
}

export function equipmentPayload(
  expectedVersion: number,
  systemId: string,
  category: EquipmentCategory,
): AddEquipmentRequest {
  return { expected_version: expectedVersion, system_id: systemId, category_key: category };
}

export const MAX_IDENTIFIER = 128;

/** Not blank, at most 128 characters, no control character (the contract's rule). */
export function identifierError(value: string): string | undefined {
  const text = value.trim();
  if (text === '') return undefined; // optional
  // eslint-disable-next-line no-control-regex -- the contract refuses control characters
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return 'Remove the special characters.';
  if (text.length > MAX_IDENTIFIER) return 'That is too long.';
  return undefined;
}

export function identifierPayload(
  expectedVersion: number,
  type: IdentifierType,
  value: string,
): IdentifyEquipmentRequest {
  return { expected_version: expectedVersion, identifier_type: type, value: value.trim() };
}

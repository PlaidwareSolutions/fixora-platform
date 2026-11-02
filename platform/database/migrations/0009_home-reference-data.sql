-- 0009_home-reference-data.sql (FIX-HOME-001)
-- owner: home-intelligence
--
-- The system and equipment category keys of the home schema (FIX-HOME-001 decision D4), identical
-- in every environment, so they are ledgered here rather than seeded per environment. Keys only:
-- labels are client text. The lists sit inside the requirement's delegated boundary and outside
-- FD-02 (which trades Fixora serves); a new category is one additive migration. The ledger applies
-- this file once; ON CONFLICT DO NOTHING keeps a replay harmless. Whether an equipment category
-- must match its system's category is a domain rule of FIX-HOME-003, not a constraint.

INSERT INTO home.system_categories (key)
VALUES
  ('heating_cooling'),
  ('water_heating'),
  ('plumbing'),
  ('electrical'),
  ('appliances'),
  ('roofing'),
  ('other')
ON CONFLICT (key) DO NOTHING;

INSERT INTO home.equipment_categories (key, system_category_key)
VALUES
  ('furnace', 'heating_cooling'),
  ('air_conditioner', 'heating_cooling'),
  ('heat_pump', 'heating_cooling'),
  ('air_handler', 'heating_cooling'),
  ('mini_split', 'heating_cooling'),
  ('thermostat', 'heating_cooling'),
  ('tank_water_heater', 'water_heating'),
  ('tankless_water_heater', 'water_heating'),
  ('heat_pump_water_heater', 'water_heating'),
  ('water_softener', 'plumbing'),
  ('water_filter', 'plumbing'),
  ('sump_pump', 'plumbing'),
  ('garbage_disposal', 'plumbing'),
  ('electrical_panel', 'electrical'),
  ('generator', 'electrical'),
  ('refrigerator', 'appliances'),
  ('dishwasher', 'appliances'),
  ('range', 'appliances'),
  ('wall_oven', 'appliances'),
  ('cooktop', 'appliances'),
  ('microwave', 'appliances'),
  ('clothes_washer', 'appliances'),
  ('clothes_dryer', 'appliances'),
  ('other', 'other')
ON CONFLICT (key) DO NOTHING;

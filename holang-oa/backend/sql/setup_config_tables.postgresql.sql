CREATE TABLE IF NOT EXISTS currencies (
  id TEXT PRIMARY KEY,
  name TEXT, name_en TEXT, symbol TEXT,
  rate DOUBLE PRECISION DEFAULT 1,
  is_default INTEGER DEFAULT 0,
  is_active INTEGER DEFAULT 1,
  last_updated TEXT, created_at TEXT, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS code_rules (
  id TEXT PRIMARY KEY,
  name TEXT, name_en TEXT, prefix TEXT, date_format TEXT, separator TEXT,
  serial_digits INTEGER DEFAULT 3,
  serial_start INTEGER DEFAULT 1,
  current_serial INTEGER DEFAULT 1,
  serial_reset TEXT DEFAULT 'never',
  last_reset_key TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT, updated_at TEXT
);

CREATE TABLE IF NOT EXISTS field_configs (
  module TEXT PRIMARY KEY,
  config_json TEXT,
  updated_at TEXT
);

INSERT INTO currencies (id, name, name_en, symbol, rate, is_default, is_active, created_at, updated_at)
SELECT defaults.*, stamp, stamp
FROM (VALUES
  ('CNY', '人民币', 'Chinese Yuan', '¥', 1.0, 1, 1),
  ('USD', '美元', 'US Dollar', '$', 7.25, 0, 1),
  ('EUR', '欧元', 'Euro', '€', 7.85, 0, 1),
  ('GBP', '英镑', 'British Pound', '£', 9.18, 0, 1),
  ('JPY', '日元', 'Japanese Yen', '¥', 0.048, 0, 1),
  ('HKD', '港币', 'Hong Kong Dollar', '$', 0.93, 0, 1)
) AS defaults(id, name, name_en, symbol, rate, is_default, is_active)
CROSS JOIN (SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS stamp) AS utc
ON CONFLICT (id) DO NOTHING;

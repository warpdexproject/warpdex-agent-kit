CREATE TABLE IF NOT EXISTS saved_smart_wallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address text NOT NULL CHECK (owner_address = 'default' OR owner_address ~ '^0x[0-9a-f]{40}$'),
  wallet_address text NOT NULL CHECK (wallet_address ~ '^0x[0-9a-f]{40}$'),
  role text NOT NULL CHECK (role IN ('DEV', 'COPY_TRADER', 'BOTH')),
  wallet_kind text NOT NULL DEFAULT 'EOA' CHECK (wallet_kind IN ('EOA', 'CONTRACT')),
  label text NOT NULL DEFAULT '',
  score integer NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  grade text NOT NULL DEFAULT 'C',
  venues jsonb NOT NULL DEFAULT '[]'::jsonb,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_scanned_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_address, wallet_address)
);

CREATE INDEX IF NOT EXISTS saved_smart_wallets_owner_idx
  ON saved_smart_wallets (owner_address, updated_at DESC);

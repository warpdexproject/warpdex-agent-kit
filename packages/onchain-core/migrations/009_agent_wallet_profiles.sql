CREATE TABLE IF NOT EXISTS agent_wallet_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_address text NOT NULL CHECK (owner_address = 'default' OR owner_address ~ '^0x[0-9a-f]{40}$'),
  wallet_address text NOT NULL CHECK (wallet_address ~ '^0x[0-9a-f]{40}$'),
  profile_name text NOT NULL CHECK (char_length(profile_name) BETWEEN 2 AND 32),
  source text NOT NULL CHECK (source IN ('generated', 'imported', 'watch')),
  default_amount_eth numeric(20, 8) NOT NULL DEFAULT 0.005 CHECK (default_amount_eth > 0),
  enabled boolean NOT NULL DEFAULT true,
  priority_rank bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_address, wallet_address)
);

CREATE UNIQUE INDEX IF NOT EXISTS agent_wallet_profiles_name_lower_idx
  ON agent_wallet_profiles (LOWER(profile_name));

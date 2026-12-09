# Security Model — Non-Custodial Execution & Transparency

WarpDEX Agent Kit is engineered around strict **self-custody** and **zero server-side private key exposure** on **Robinhood Mainnet (Chain ID `4663`)**.

## 1. Browser RAM-Only Signer Vault
- Generated and imported EVM private keys (`vault-engine/agent-wallet-vault.ts`) remain strictly in **volatile browser session RAM** (or caller process memory in CLI/Node SDK integrations).
- Private keys are **never** written to `localStorage`, `sessionStorage`, cookies, analytics payloads, or HTTP request bodies.
- Clearing RAM keys (`Wipe RAM Keys`) or refreshing the browser clears signers immediately; users must export their JSON/PK backup before leaving.

## 2. Database Schema Proof (Zero Private Keys Stored)
Inspect `packages/onchain-core/migrations/009_agent_wallet_profiles.sql`:
- `agent_wallet_profiles` persists **only**: `owner_address`, `wallet_address`, globally unique case-insensitive `profile_name`, `source` (`generated` | `imported` | `watch`), `default_amount_eth`, `enabled`, and `priority_rank`.
- There is **no** private-key column, seed column, or encrypted blob column anywhere in PostgreSQL.

## 3. Paper Simulation vs Real Money Isolation
- **Paper Simulation** virtual slots stay in local storage only, never trigger RPC write transactions, and reset cleanly via `Reset Paper` without affecting Real Money profiles.
- **Real Money (EVM)** operations strictly validate spendable on-chain ETH balances (minus `GAS_RESERVE_ETH` / `DISTRIBUTION_GAS_RESERVE_ETH`) and verify Meta Router targets against `META_ROUTER_WHITELIST` before signing.

## 4. Self-Custody & Irreversible Transfer Warning
- WarpDEX is non-custodial open-source tooling. Lost private keys, misconfigured automated triggers, or ETH transfers / 5-to-1 Wallet Distribution sweeps sent to incorrect addresses on Robinhood Mainnet cannot be reversed.
- Always back up private keys and verify destination `0x...` addresses prior to broadcasting transactions.

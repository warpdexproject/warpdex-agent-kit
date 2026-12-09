---
name: warpdex-agent-trade
description: Build, audit, and connect external bots, dApps, or trading pipelines to WarpDEX on Robinhood Mainnet (#4663), routing swaps and snipes through verified WarpdexAggregator (0xfD17b82C7896329De26617eC1593c05721d14513) with Token Scoring, Dev Snipe block monitoring, RAM-only EVM vault signing, and 5-to-1 Wallet Distribution sweeps.
---

# WarpDEX SDK & Trading Skill (`#4663`)

Use this guide when connecting an external app, CLI bot, or frontend to Robinhood Mainnet (`Chain ID 4663`) using the open-source WarpDEX SDK core packages.

## Core Modules

1. **`packages/onchain-core`** (Zero internal dependencies, pure ESM Node/Browser JS):
   - `contracts.js`: Verified addresses (`ROBINHOOD_CONTRACTS`, `WARPDEX_AGGREGATOR_ADDRESS = 0xfd17b82c7896329de26617ec1593c05721d14513`), high-level transaction builder (`buildWarpdexSnipeTx`), and zero-dep ABI encoders (`encodeAggregatorBuyPons`, `encodeAggregatorSellPons`, `encodeAggregatorBuyV3`, `encodeAggregatorSellV3`, `encodeAggregatorExecuteEthSwap`, `encodeAggregatorExecuteTokenSell`, `encodeAggregatorExecuteTokenSwap`) plus low-level curve/DEX helpers.
   - `scoring.js`: Deterministic 0–100 quantitative score engine (`scoreTokenIntel`), ATH drawdown analyzer (`computeAthMetrics`), L2+L1 gas/blob fee calculator (`computePaperExecutionFee`), and block/relayer launch scanner (`extractDevLaunchesFromBlock`).
   - `migrations/009_agent_wallet_profiles.sql`: Reference PostgreSQL schema proving zero server-side private key persistence.

2. **`packages/vault-engine`** (Pure TypeScript, only `viem` runtime dependency):
   - `agent-engine.ts`: Multi-wallet paper simulator (`simulateMultiWalletPaperBuy`), Trailing Profit Lock evaluator (`evaluatePositionAction`), Safety Gate (`evaluateEntryGate`), micro-cap dip intercept (`computeInterceptTargetPrice` / `shouldTriggerInterceptOrder`), shooter fleet selector (`pickShooterWalletsForShot`), min `$1.50` validator (`validateMinOrderUsd`), randomized balance allocator (`computeRandomWalletAllocations`), and 5-to-1 ETH sweep planner (`planWalletDistribution`).
   - `agent-wallet-vault.ts`: Standalone EVM key generator/importer (`generateEvmWallet`, `importEvmPrivateKey`), balance reader (`readNativeEthBalances`), Meta Router allowlist verifier (`isWhitelistedMetaRouter`), transaction broadcaster (`sendLocalKeyTransaction`), and native ETH sweepers (`sweepLocalKeyNativeEth`, `sweepInjectedNativeEth`) accepting any custom `rpcUrl` (defaults to `https://rpc.mainnet.chain.robinhood.com`).

## Non-Custodial Guardrails

- Never persist private keys to databases, `localStorage`, or log outputs; keep keys strictly in process/browser RAM.
- Always enforce `MIN_ORDER_USD = 1.5` and retain gas reserves (`GAS_RESERVE_ETH` for swaps, `DISTRIBUTION_GAS_RESERVE_ETH` for ETH sweeps).
- Always verify router targets with `isWhitelistedMetaRouter(to)` (`0xfd17b82c7896329de26617ec1593c05721d14513` WarpdexAggregator and approved Meta Routers) before broadcasting transactions.

## Verification Commands

```bash
node --test tests/onchain-core.test.js
node --test tests/vault-engine.test.mjs
```

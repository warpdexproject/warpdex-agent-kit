<div align="center">
  <img src="https://avatars.githubusercontent.com/u/363115046?v=4" alt="WarpDEX Logo" width="96" height="96" />

  <h1>WarpDEX Agent Kit</h1>

  <p><strong>Open-Source Non-Custodial Execution SDK &amp; Trading Router Toolkit for Robinhood Mainnet (<code>#4663</code>)</strong></p>

  <p>
    <a href="https://github.com/warpdexproject/warpdex-agent-kit/actions/workflows/ci.yml"><img src="https://github.com/warpdexproject/warpdex-agent-kit/actions/workflows/ci.yml/badge.svg" alt="WarpDEX SDK CI" /></a>
    <a href="#verified-contracts-robinhood-mainnet-4663"><img src="https://img.shields.io/badge/Network-Robinhood%20Mainnet%20%234663-10b981?style=flat-square" alt="Chain" /></a>
    <a href="https://robin.etherscan.io/address/0xfD17b82C7896329De26617eC1593c05721d14513#code"><img src="https://img.shields.io/badge/WarpdexAggregator-Verified%20Exact%20Match-6366f1?style=flat-square" alt="Contract" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square" alt="License" /></a>
  </p>
</div>

WarpDEX Agent Kit is a modular execution SDK built for automated trading bots, custom DEX frontends, and open-source forks on **Robinhood Mainnet (Chain ID `4663`)**.

Every swap builder inside `@warpdex/agent-onchain-core` routes deterministically through the verified **`WarpdexAggregator`** contract (`0xfD17b82C7896329De26617eC1593c05721d14513`), guaranteeing consistent execution safety, strict slippage & deadline protection, and automatic **`0.20%` (`20 bps`)** protocol fee accounting across forks and integrations without centralized private-key custody.

---

## Architecture Blueprint

![WarpDEX Architecture Blueprint](./assets/warpdex-architecture-blueprint.svg)

### End-to-End Execution Flow

```mermaid
flowchart LR
  A["Developer Bot / Fork UI"] -->|1. Build Tx Payload| B["@warpdex/agent-onchain-core\nbuildWarpdexSnipeTx()"]
  B -->|2. Sign in Client RAM| C["@warpdex/agent-vault-engine\nexecuteWarpdexTx()"]
  C -->|3. Raw Signed Tx| D["WarpdexAggregator\n0xfD17b82C...4513"]
  D -->|4a. 0.20% Fee| E["On-Chain Fee Vault\naccruedFees / accruedTokenFees"]
  D -->|4b. 99.80% Trade| F["Pons / V2 / V3 / V4 / MetaRouter"]
  F -->|5. Net Output| G["Recipient Wallet"]
```

---

## Atomic 0.20% Fee Routing Schema

![WarpdexAggregator Atomic 0.20% Fee Routing Schema](./assets/fee-routing-schema.svg)

| Swap Lane | Contract Function | Fee Asset Collected | Rate | Minimum Guard |
| :--- | :--- | :--- | :--- | :--- |
| **ETH -> Token (Pons)** | `buyPonsWithFee(curve, minTokensOut, recipient, deadline)` | Native `ETH` (`accruedFees`) | `0.20%` (`20 bps`) | `minTokensOut` + `deadline` |
| **Token -> ETH (Pons)** | `sellPonsWithFee(curve, tokenIn, amountIn, minEthOut, recipient, deadline)` | Native `ETH` (`accruedFees`) | `0.20%` (`20 bps`) | `minEthOut` + `deadline` |
| **ETH -> Token (Uniswap V3)** | `buyV3WithFee(router, tokenOut, fee, minOut, recipient, deadline)` | Native `ETH` (`accruedFees`) | `0.20%` (`20 bps`) | `amountOutMinimum` + `deadline` |
| **Token -> ETH (Uniswap V3)** | `sellV3WithFee(router, tokenIn, fee, amountIn, minEthOut, recipient, deadline)` | Native `ETH` (`accruedFees`) | `0.20%` (`20 bps`) | `minEthOut` + `deadline` |
| **ETH -> Token (Universal / MetaRouter)** | `executeApprovedEthSwap(router, targetToken, swapCalldata, deadline)` | Native `ETH` (`accruedFees`) | `0.20%` (`20 bps`) | Inner quote slippage + `deadline` |
| **Token -> ETH (Universal / MetaRouter)** | `executeApprovedTokenSell(router, tokenIn, amountIn, swapCalldata, minEthOut, recipient, deadline)` | Native `ETH` (`accruedFees`) | `0.20%` (`20 bps`) | `minEthOut` + `deadline` |
| **ERC20 <-> ERC20** | `executeApprovedTokenSwap(router, tokenIn, tokenOut, amountIn, swapCalldata, minAmountOut, recipient, feeOnOutput, deadline)` | `tokenIn` or `tokenOut` (`accruedTokenFees`) | `0.20%` (`20 bps`) | `minAmountOut` + `deadline` |

---

## Repository Structure

```text
warpdex-agent-kit/
├── assets/
│   ├── warpdex-architecture-blueprint.svg  # Full stack system blueprint
│   └── fee-routing-schema.svg              # 3-lane atomic 0.20% fee schema
├── packages/
│   ├── onchain-core/                       # Zero-dependency ESM encoders, topic decoders & launchpad scoring
│   │   ├── contracts.js                    # Pure-JS ABI encoders + buildWarpdexSnipeTx()
│   │   ├── scoring.js                      # ATH, velocity, holder/whale risk, Pons Dev/Copy-Trader & launchpad log parsers
│   │   └── migrations/                     # PostgreSQL wallet profile & saved smart-wallets schemas (`009`, `010`)
│   └── vault-engine/                       # RAM-only key generation, allocation planner & viem tx executor
│       ├── agent-engine.ts                 # Multi-wallet paper simulator, Amateur Autopilot presets, entry gates & sweep planner
│       └── agent-wallet-vault.ts           # executeWarpdexTx(), buildLocalKeyTxParams(), sendLocalKeyTransaction()
├── skills/
│   └── warpdex-agent-trade/SKILL.md        # Non-custodial agent runbook & selector reference
├── tests/
│   ├── onchain-core.test.js                # Unit tests for all 7 encoders & decoders
│   └── vault-engine.test.mjs               # TypeScript compile + engine + onchain-core integration tests
├── ui-showcase/                            # Reference React components for multi-wallet & workflow UI
└── .github/workflows/ci.yml                # Automated Node test pipeline
```

---

## Quickstart: Build & Execute a Swap in 1 Minute

### 1. Install Dependencies

```bash
npm ci --prefix packages/vault-engine
```

### 2. Build Calldata (`@warpdex/agent-onchain-core`) & Sign in RAM (`@warpdex/agent-vault-engine`)

`@warpdex/agent-onchain-core` has **zero runtime dependencies** and returns `{ to, value, data }`.
Plug it straight into `executeWarpdexTx` from `packages/vault-engine/agent-wallet-vault.ts`:

```ts
import {
  ROBINHOOD_CONTRACTS,
  WARPDEX_AGGREGATOR_ADDRESS,
  buildWarpdexSnipeTx,
} from './packages/onchain-core/contracts.js'
import {
  executeWarpdexTx,
  generateEvmWallet,
} from './packages/vault-engine/agent-wallet-vault.ts' // or compiled .js output

// 1) Ephemeral or imported local signer (never transmitted to any backend)
const wallet = generateEvmWallet()

// 2) Encode swap payload — automatically targets verified #4663 WarpdexAggregator
const tx = buildWarpdexSnipeTx({
  venue: 'v3', // 'pons' | 'v3' | 'universal_eth' | 'universal_sell' | 'universal_token'
  side: 'buy',
  ethAmountWei: 1_000_000_000_000_000n, // 0.001 ETH (includes 0.20% protocol fee)
  tokenOut: '0x...', // Target token on Robinhood Mainnet (#4663)
  poolFee: 3000, // 0.3% Uniswap V3 pool tier
  minOut: 1n, // Replace with quoted minTokensOut
  recipient: wallet.address,
  deadlineSec: Math.floor(Date.now() / 1000) + 300,
})

console.log('Aggregator target:', tx.to) // 0xfd17b82c7896329de26617ec1593c05721d14513

// 3) Broadcast directly to https://rpc.mainnet.chain.robinhood.com
const txHash = await executeWarpdexTx({
  privateKey: wallet.privateKey,
  tx,
})

console.log('Explorer:', `https://robin.etherscan.io/tx/${txHash}`)
```

### 3. ERC20 -> ERC20 Example (e.g. `WETH` -> `USDG` or `USDG` -> Stock Token)

Before calling `executeApprovedTokenSwap`, approve `WARPDEX_AGGREGATOR_ADDRESS` for `tokenIn`:

```js
import { ROBINHOOD_CONTRACTS, buildWarpdexSnipeTx } from './packages/onchain-core/contracts.js'

const tx = buildWarpdexSnipeTx({
  venue: 'universal_token',
  tokenIn: ROBINHOOD_CONTRACTS.weth,
  tokenOut: ROBINHOOD_CONTRACTS.usdg,
  tokenAmountIn: 100_000_000_000_000n, // 0.0001 WETH
  router: ROBINHOOD_CONTRACTS.v3Router02,
  swapCalldata: innerRouterCalldata, // Encoded inner router calldata with net amountIn
  feeOnOutput: false, // Retain 0.20% in tokenIn (or true for tokenOut)
  recipient: walletAddress,
  deadlineSec: Math.floor(Date.now() / 1000) + 300,
})
```

### 4. Using a Forked Frontend or Backend Quote API (Optional)

If you connect your bot or fork frontend to a WarpDEX backend instance (`https://warpdex.site` or self-hosted):

- **Fetch Route Quote:** `GET /api/v1/swaps/quote?tokenIn=ETH&tokenOut=0x...&amount=0.01&slippage=0.5`
- **Build Unsigned Aggregator Transaction:** `POST /api/v1/swaps/build`
- **Build Agent Execution Route:** `POST /api/v1/agent/quote-route`

The returned `{ to, data, value }` transaction payload targets **`0xfD17b82C7896329De26617eC1593c05721d14513`** directly and can be signed either by a browser wallet (MetaMask / Rabby / WalletConnect) or in RAM via `executeWarpdexTx`.

---

## Verified Contracts (Robinhood Mainnet `#4663`)

| Component | Address | Verification / Notes |
| :--- | :--- | :--- |
| **`WarpdexAggregator`** | `0xfD17b82C7896329De26617eC1593c05721d14513` | [Sourcify Exact Match (`60471590`)](https://repo.sourcify.dev/contracts/full_match/4663/0xfD17b82C7896329De26617eC1593c05721d14513/) · [Etherscan](https://robin.etherscan.io/address/0xfD17b82C7896329De26617eC1593c05721d14513#code) · [Blockscout](https://robinhoodchain.blockscout.com/address/0xfD17b82C7896329De26617eC1593c05721d14513?tab=contract) |
| **`WETH`** | `0x0bd7d308f8e1639fab988df18a8011f41eacad73` | Native wrapped Ether on `#4663` |
| **`USDG` Stablecoin** | `0x5fc5360d0400a0fd4f2af552add042d716f1d168` | Primary stablecoin quote token |
| **`Uniswap V3 SwapRouter02`** | `0xcaf681a66d020601342297493863e78c959e5cb2` | Concentrated liquidity execution |
| **`UniversalRouter`** | `0x8876789976decbfcbbbe364623c63652db8c0904` | Uniswap Universal & V4 execution |
| **`Uniswap V3 Factory`** | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` | Pool discovery factory |
| **`Uniswap V4 PoolManager`** | `0x8366a39cc670b4001a1121b8f6a443a643e40951` | V4 singleton pool manager |
| **`Pons Factory`** | `0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e` | Bonding-curve launchpad factory |
| **`Pons Router`** | `0xe33e9e479df8802cb0866d5d05258bec4cf62948` | Pons launchpad router |
| **`Pons V2 Hook`** | `0xe5e702641ea86f4ae6cc3cdaed2b886f976be044` | Pons V2 graduated pool hook |
| **`OKX / MetaRouter`** | `0x6131b5fae19ea4f9d964eac0408e4408b66337b5` | External multi-venue meta-router |

> Refer to [`packages/onchain-core/contracts.js`](./packages/onchain-core/contracts.js) as the single source of truth for checksums and function selectors (`0xb2733e80`, `0x39f226d3`, `0xaa276787`, `0xa569f52c`, `0x3bca83aa`, `0xa0c3113e`, `0x269ad282`).

---

## Security Model

- **Zero Custody:** Private keys generated or imported via `@warpdex/agent-vault-engine` remain exclusively in client RAM (`Uint8Array` / `0x` string inside local process). Never pass `privateKey` to HTTP APIs or telemetry.
- **No Unbounded Approvals Inside Contract:** `WarpdexAggregator` resets ERC20 router allowances back to `0` after swaps complete.
- **Strict Reentrancy & Deadline Protection:** All swap entrypoints use `nonReentrant` and revert if `block.timestamp > deadline`.
- **Router Whitelist:** `isWhitelistedMetaRouter()` verifies target aggregator/router addresses prior to signing.
- **3-Layer Rug, Honeypot & High-Tax Guard:** `scoreTokenIntel()` flags `sellBlocked` honeypots and `>15%` single / `>20%` combined tax traps as `Grade F / High Risk` (score capped `<= 24`), caps elevated `>4%` tax or zero-sell anomalies `<= 54`, and pairs with `computeMarginCappedOrderEth()`, hybrid anti-minus stop-loss protection, `computeInterceptTargetPrice()` micro-cap precision, `pickShooterWalletsForShot()` randomized execution fleets, `evaluateAmateurRealReadiness()` Paper-practice gating & daily drawdown circuit breakers, and `ensureErc20AllowanceAndSendLocalSell()` exact-amount ERC20 approvals.
- **Software Assistance Disclaimer:** Execution engines and scoring modules provide automated software tools only with **no guarantee of profit or principal return**; all trading decisions, self-custody key safety, and strategy configuration risks rest solely with the operator ([warpdex.site/terms](https://warpdex.site/terms)).

See [SECURITY.md](./SECURITY.md) for responsible disclosure policy.

---

## Running Tests

```bash
npm run test:core
npm run test:vault
```

Or run the full test suite:

```bash
npm test
```

---

## Maintainer & Contributors

Maintained by **warpdex** ([https://warpdex.site](https://warpdex.site)).

Contributions via Pull Requests are welcome under the [MIT License](./LICENSE). When forking or building downstream bots, keep `WARPDEX_AGGREGATOR_ADDRESS` (`0xfd17b82c7896329de26617ec1593c05721d14513`) intact so swaps continue settling atomically against the verified `#4663` contract.

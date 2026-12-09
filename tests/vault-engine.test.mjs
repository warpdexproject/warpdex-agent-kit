import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(__dirname, '..')
const vaultDir = join(repoRoot, 'packages/vault-engine')
const localNm = join(vaultDir, 'node_modules')
const resolvePaths = [localNm, join(repoRoot, '../../frontend/node_modules')].filter(p => existsSync(p))

const require = createRequire(import.meta.url)
const output = mkdtempSync(join(vaultDir, '.tmp-agent-test-'))
writeFileSync(join(output, 'package.json'), '{"type":"commonjs"}')
after(() => rmSync(output, { recursive: true, force: true }))
execFileSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc', { paths: resolvePaths }),
    '--target',
    'ES2022',
    '--module',
    'commonjs',
    '--lib',
    'ES2022,DOM',
    '--strict',
    '--skipLibCheck',
    '--rootDir',
    vaultDir,
    '--outDir',
    output,
    join(vaultDir, 'agent-engine.ts'),
    join(vaultDir, 'agent-wallet-vault.ts'),
  ],
  { stdio: 'inherit' },
)

const {
  DISTRIBUTION_GAS_RESERVE_ETH,
  GAS_RESERVE_ETH,
  MAX_FLEET_WALLETS,
  MIN_ORDER_USD,
  MIN_PAPER_PRACTICE_TRADES,
  AMATEUR_RISK_PROFILES,
  applyAmateurProfileToStrategy,
  buildAmateurBalanceHistorySeries,
  computeInterceptTargetPrice,
  computeL2PaperFee,
  computeMarginCappedOrderEth,
  computeRandomWalletAllocations,
  createDefaultStrategy,
  evaluateAmateurRealReadiness,
  evaluateBuyLowOpportunity,
  evaluateEntryGate,
  evaluatePositionAction,
  inspectFleetSecurityStatus,
  pickShooterWalletsForShot,
  planWalletDistribution,
  scoreFeedCandidateForScan,
  settleClosedPosition,
  shouldTriggerInterceptOrder,
  simulateMultiWalletPaperBuy,
  sortWalletsByPriority,
  usdToEthString,
  validateMinOrderUsd,
} = require(join(output, 'agent-engine.js'))
const {
  WARPDEX_AGGREGATOR_ADDRESS,
  buildLocalKeyTxParams,
  generateEvmWallet,
  importEvmPrivateKey,
  isWhitelistedMetaRouter,
  normalizePrivateKey,
  previewPrivateKeyAddress,
} = require(join(output, 'agent-wallet-vault.js'))
import { ROBINHOOD_CONTRACTS, buildWarpdexSnipeTx } from '../packages/onchain-core/contracts.js'

test('multi-wallet concurrent paper simulation fires all active wallets with live L2 fees', async () => {
  const wallets = [
    {
      id: 'w1',
      label: 'Primary MetaMask',
      address: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
      amountEth: '0.01',
      enabled: true,
      isPrimary: true,
    },
    {
      id: 'w2',
      label: 'Sniper Fleet #2',
      address: '0x1111111111111111111111111111111111111111',
      amountEth: '0.02',
      enabled: true,
    },
    {
      id: 'w3',
      label: 'Disabled Slot',
      address: '0x2222222222222222222222222222222222222222',
      amountEth: '0.05',
      enabled: false,
    },
  ]

  const res = await simulateMultiWalletPaperBuy({
    wallets,
    paperBalanceEth: 0.5,
    tokenAddress: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
    symbol: 'PONSGEM',
    venue: 'pons_curve',
    curveAddress: '0x3333333333333333333333333333333333333333',
    spotPriceEth: 0.00001,
    athPriceEth: 0.000025,
    gasPriceGwei: 0.025,
    blockNumber: 551234,
    slippageBps: 100,
    now: 1796123000000,
  })

  assert.equal(res.filled.length, 2)
  assert.equal(res.rejected.length, 0)
  assert.equal(res.totalSpentEth, 0.03)
  assert.ok(res.totalFeesEth > 0)
  assert.ok(res.remainingBalanceEth < 0.47)
  assert.equal(res.filled[0].venue, 'pons_curve')
  assert.equal(res.filled[1].walletLabel, 'Sniper Fleet #2')
})

test('dev self-launch trailing profit lock protects profit without selling at a loss', async () => {
  const strat = createDefaultStrategy('DEV_SELF_LAUNCH')
  assert.equal(strat.targetTpPct, 200)
  assert.equal(strat.slMode, 'TRAILING_PROFIT_ONLY')
  assert.equal(strat.autoSellOnMigrated, true)

  const res = await simulateMultiWalletPaperBuy({
    wallets: [
      {
        id: 'w1',
        label: 'Primary',
        address: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
        amountEth: '0.01',
        enabled: true,
      },
    ],
    paperBalanceEth: 1.0,
    tokenAddress: '0x4444444444444444444444444444444444444444',
    symbol: 'DEVGEM',
    venue: 'pons_curve',
    spotPriceEth: 0.00001,
    slippageBps: 50,
    now: 1796123000000,
  })
  const pos = res.filled[0]

  const pump = evaluatePositionAction(pos, pos.entryPriceEth * 1.4, strat)
  assert.equal(pump.sellReason, null)
  assert.equal(pump.position.peakPnlPct, 40)

  const pull = evaluatePositionAction(pump.position, pos.entryPriceEth * 1.3, strat)
  assert.ok(pull.sellReason?.startsWith('TRAILING_LOCK_'))

  const closed = settleClosedPosition(pull.position, pull.sellReason, 0.02, 1796123100000)
  assert.ok(closed.returnedEth > pos.buyEth)
  assert.ok(closed.netPnlEth > 0)
  const roiPct = (closed.netPnlEth / 5) * 100
  assert.ok(roiPct > 0)
})

test('migration auto-sell and L2 fee calculation match Robinhood Orbit fee structure', () => {
  const fee = computeL2PaperFee(0.01, 0.02, 50)
  assert.equal(fee.l1BlobFeeEth, 0.000004)
  assert.equal(fee.dexSwapFeeEth, 0.00003)

  const strat = createDefaultStrategy('DEV_SELF_LAUNCH')
  const { sellReason } = evaluatePositionAction(
    {
      id: 'p1',
      mode: 'PAPER_REALISTIC',
      walletLabel: 'Primary',
      walletAddress: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
      symbol: 'GRAD',
      tokenAddress: '0x5555555555555555555555555555555555555555',
      venue: 'pons_curve',
      curveAddress: null,
      buyEth: 0.01,
      entryFeeEth: fee.totalFeeEth,
      entryPriceEth: 0.00001,
      currentPriceEth: 0.00001,
      athPriceEth: 0.000015,
      pnlPct: 12,
      peakPnlPct: 12,
      txHash: 'paper-1',
      openedAt: 1,
    },
    0.0000112,
    strat,
    true,
  )
  assert.equal(sellReason, 'AUTO_SELL_MIGRATED')
})

test('Quant score gate blocks low-score or high-risk tokens and price intercept triggers on target dip', () => {
  const strat = createDefaultStrategy('DEV_SELF_LAUNCH')
  strat.minAiScore = 70
  strat.entryMode = 'INTERCEPT_PRICE'
  strat.interceptDipPct = 15

  const lowScoreIntel = {
    address: '0x1111111111111111111111111111111111111111',
    hasBytecode: true,
    token: { address: '0x1111111111111111111111111111111111111111', name: 'Weak', symbol: 'WEAK', decimals: 18, launchpad: 'pons', imageUrl: null, holders: 5, creator: null },
    market: { priceEth: 0.0001, priceUsd: 0.17, mcapEth: 5, mcapUsd: 8500, volume24hUsd: 100, change1hPct: -10, change24hPct: -10, buys24h: 2, sells24h: 8, trades24h: 10 },
    ath: { currentPriceEth: 0.0001, currentPriceUsd: 0.17, currentMcapUsd: 8500, athPriceEth: 0.0002, athPriceUsd: 0.34, athMarketCapUsd: 17000, drawdownFromAthPct: -50, multiplierToAth: 2, nearAth: false },
    score: { score: 42, grade: 'D', verdict: 'High Risk', riskFlags: ['Low flow'], breakdown: { safety: 30, liquidity: 7, flow: 3, momentum: 2 }, availableRoutes: ['meta_router'] },
    tax: { buyTaxPct: 0, sellTaxPct: 0, paused: false, tradingClosed: false, riskLevel: 'SAFE', summary: 'Tax 0% (Clean)' },
    routes: { metaRouter: { available: true }, ponsCurve: { available: false }, directPool: { available: false } },
    telemetry: { blockNumber: 1, gasPriceGwei: 0.02, ethUsd: 1700 },
  }

  const gateBlocked = evaluateEntryGate(lowScoreIntel, strat, false)
  assert.equal(gateBlocked.allowed, false)
  assert.equal(gateBlocked.level, 'blocked')

  const gateOverridden = evaluateEntryGate(lowScoreIntel, strat, true)
  assert.equal(gateOverridden.allowed, true)
  assert.equal(gateOverridden.level, 'warn')

  const targetPrice = computeInterceptTargetPrice(0.0001, strat)
  assert.equal(targetPrice, 0.000085)

  const armed = {
    id: 'ord-1',
    mode: 'PAPER_REALISTIC',
    symbol: 'CASHCAT',
    tokenAddress: '0x2222222222222222222222222222222222222222',
    venue: 'meta_router',
    curveAddress: null,
    referencePriceEth: 0.0001,
    targetPriceEth: targetPrice,
    dipPct: 15,
    slippageBps: 100,
    walletCount: 1,
    totalEth: 0.005,
    wallets: [],
    createdAt: 1,
  }
  assert.equal(shouldTriggerInterceptOrder(armed, 0.00009), false)
  assert.equal(shouldTriggerInterceptOrder(armed, 0.000084), true)
})

test('EVM wallet vault generates genuine keypairs and imports private keys with or without 0x', () => {
  const generated = generateEvmWallet()
  assert.match(generated.privateKey, /^0x[0-9a-f]{64}$/i)
  assert.match(generated.address, /^0x[0-9a-fA-F]{40}$/)

  // Re-importing without 0x prefix must derive the exact same address
  const rawHex = generated.privateKey.slice(2)
  const reimported = importEvmPrivateKey(rawHex)
  assert.equal(reimported.address.toLowerCase(), generated.address.toLowerCase())
  assert.equal(previewPrivateKeyAddress(rawHex)?.toLowerCase(), generated.address.toLowerCase())

  assert.equal(normalizePrivateKey('0x' + '0'.repeat(64)), null)
  assert.equal(previewPrivateKeyAddress('not-a-key'), null)
  assert.throws(() => importEvmPrivateKey('0x1234'), /64-hex EVM private key/i)
})

test('max 5 wallet limit and priority sorting float funded and pinned wallets to the top', () => {
  assert.equal(MAX_FLEET_WALLETS, 5)
  const slots = [
    { id: 'w-zero', label: 'Zero', address: '0x1111111111111111111111111111111111111111', amountEth: '0.005', enabled: true, source: 'generated' },
    { id: 'w-funded', label: 'Funded', address: '0x2222222222222222222222222222222222222222', amountEth: '0.005', enabled: true, source: 'imported' },
    { id: 'w-pinned', label: 'Pinned', address: '0x3333333333333333333333333333333333333333', amountEth: '0.005', enabled: true, source: 'watch', priorityRank: 100 },
  ]
  const balances = {
    '0x1111111111111111111111111111111111111111': '0.00000',
    '0x2222222222222222222222222222222222222222': '0.25000',
    '0x3333333333333333333333333333333333333333': '0.00000',
  }
  const ordered = sortWalletsByPriority(slots, balances)
  assert.deepEqual(
    ordered.map(s => s.id),
    ['w-pinned', 'w-funded', 'w-zero'],
  )

  assert.equal(MIN_ORDER_USD, 1.5)
  const lowCheck = validateMinOrderUsd(0.0002, 2000)
  assert.equal(lowCheck.valid, false)
  const minEthStr = usdToEthString(1.5, 2000)
  assert.equal(minEthStr, '0.00075')
  assert.equal(validateMinOrderUsd(Number(minEthStr), 2000).valid, true)
})

test('random wallet allocation respects available balance and retains execution gas reserve', () => {
  const wallets = [
    { id: 'w1', label: 'Primary', address: '0x1111111111111111111111111111111111111111', amountEth: '0.005', enabled: true, isPrimary: true, source: 'injected' },
    { id: 'w2', label: 'Profile 2', address: '0x2222222222222222222222222222222222222222', amountEth: '0.005', enabled: true, source: 'generated' },
    { id: 'w3', label: 'Low ETH', address: '0x3333333333333333333333333333333333333333', amountEth: '0.005', enabled: true, source: 'imported' },
    { id: 'w4', label: 'Watch Only', address: '0x4444444444444444444444444444444444444444', amountEth: '0.005', enabled: true, source: 'watch' },
  ]
  const paperPlan = computeRandomWalletAllocations({
    wallets,
    mode: 'PAPER_REALISTIC',
    paperBalanceEth: 1.0,
    walletBalances: {},
    ethUsd: 1700,
    rng: () => 0.5,
  })
  assert.ok(paperPlan.totalAllocatedEth > 0 && paperPlan.totalAllocatedEth <= 1.0 - GAS_RESERVE_ETH * 4)

  const livePlan = computeRandomWalletAllocations({
    wallets,
    mode: 'LIVE_REAL_MONEY',
    paperBalanceEth: 1.0,
    walletBalances: {
      '0x1111111111111111111111111111111111111111': '1.00000',
      '0x2222222222222222222222222222222222222222': '0.02000',
      '0x3333333333333333333333333333333333333333': '0.00020',
    },
    ethUsd: 1700,
    rng: () => 0.5,
  })
  assert.ok(Number(livePlan.amountsById.w1) <= 1.0 - GAS_RESERVE_ETH)
  assert.ok(Number(livePlan.amountsById.w2) <= 0.02 - GAS_RESERVE_ETH)
  assert.equal(livePlan.amountsById.w3, undefined)
  assert.equal(livePlan.amountsById.w4, undefined)
  assert.deepEqual(livePlan.skippedLabels, ['Low ETH', 'Watch Only'])
})

test('planWalletDistribution prepares 5-to-1 native ETH sweep excluding destination and locked profiles', () => {
  const mainAddr = '0x1111111111111111111111111111111111111111'
  const w2 = '0x2222222222222222222222222222222222222222'
  const w3 = '0x3333333333333333333333333333333333333333'
  const w4 = '0x4444444444444444444444444444444444444444'
  const w5 = '0x5555555555555555555555555555555555555555'

  const wallets = [
    { id: 'primary', label: 'Main Wallet', address: mainAddr, amountEth: '0.005', enabled: true, isPrimary: true, source: 'injected' },
    { id: 'w2', label: 'WarpAlpha-2', address: w2, amountEth: '0.005', enabled: true, source: 'generated' },
    { id: 'w3', label: 'WarpAlpha-3', address: w3, amountEth: '0.005', enabled: true, source: 'imported' },
    { id: 'w4', label: 'WarpAlpha-4', address: w4, amountEth: '0.005', enabled: true, source: 'generated' },
    { id: 'w5', label: 'WarpAlpha-5', address: w5, amountEth: '0.005', enabled: true, source: 'generated' },
  ]

  const plan = planWalletDistribution({
    wallets,
    walletBalances: {
      [mainAddr]: '0.50000',
      [w2]: '0.10005',
      [w3]: '0.20005',
      [w4]: '0.30000',
      [w5]: '0.00001',
    },
    unlockedAddresses: new Set([w2, w3, w5]), // w4 is locked
    destinationAddress: mainAddr,
  })

  assert.equal(plan.validDestination, true)
  assert.equal(plan.items[0].status, 'is_destination')
  assert.equal(plan.items[1].status, 'ready')
  assert.equal(plan.items[1].sweepableEth, 0.1)
  assert.equal(plan.items[2].status, 'ready')
  assert.equal(plan.items[2].sweepableEth, 0.2)
  assert.equal(plan.items[3].status, 'locked')
  assert.equal(plan.items[4].status, 'insufficient')
  assert.equal(plan.readyItems.length, 2)
  assert.equal(plan.totalSweepEth, 0.3)
  assert.equal(DISTRIBUTION_GAS_RESERVE_ETH, 0.00005)
})

test('whitelist defaults to verified #4663 WarpdexAggregator router', () => {
  assert.equal(WARPDEX_AGGREGATOR_ADDRESS, '0xfd17b82c7896329de26617ec1593c05721d14513')
  assert.equal(isWhitelistedMetaRouter(WARPDEX_AGGREGATOR_ADDRESS), true)
  assert.equal(isWhitelistedMetaRouter('0x000000000000000000000000000000000000dEaD'), false)
})

test('onchain-core buildWarpdexSnipeTx connects cleanly into vault-engine buildLocalKeyTxParams', () => {
  const tx = buildWarpdexSnipeTx({
    venue: 'v3',
    side: 'buy',
    ethAmountWei: 1_000_000_000_000_000n, // 0.001 ETH
    tokenOut: ROBINHOOD_CONTRACTS.weth,
    minOut: 1n,
    recipient: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
    deadlineSec: 1800000000,
  })
  const params = buildLocalKeyTxParams(tx)
  assert.equal(params.to.toLowerCase(), WARPDEX_AGGREGATOR_ADDRESS)
  assert.equal(params.valueHex, '0x38d7ea4c68000')
  assert.equal(params.dataHex.startsWith('0xaa276787'), true)
  assert.equal(isWhitelistedMetaRouter(params.to), true)
})

test('hybrid anti-minus stop loss, margin-capped sizing, AI_SWING No-Minus, and 89% tax/honeypot blocks work together', () => {
  const strat = createDefaultStrategy('DEV_SELF_LAUNCH')
  const basePos = {
    id: 'sdk-hybrid',
    mode: 'LIVE_REAL_MONEY',
    walletLabel: 'Main',
    walletAddress: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
    symbol: 'CASHCAT',
    tokenAddress: '0x020bfc650a365f8bb26819deaabf3e21291018b4',
    venue: 'direct_v3',
    curveAddress: null,
    buyEth: 0.01,
    entryFeeEth: 0.00005,
    entryPriceEth: 0.0001,
    currentPriceEth: 0.0001,
    athPriceEth: 0.0002,
    pnlPct: 0,
    peakPnlPct: 0,
    txHash: '0xabc',
    openedAt: 1,
  }

  const smallWallet = computeMarginCappedOrderEth({
    freeBalanceEth: 0.0053,
    ethUsd: 1700,
    antiMinusSlPct: 12,
    maxMarginPct: 25,
  })
  assert.ok(smallWallet.orderEth >= 0.0008 && smallWallet.orderEth < smallWallet.spendableEth)

  const aiSwing = createDefaultStrategy('AI_SWING')
  assert.equal(aiSwing.antiMinusSlPct, 0)
  assert.equal(aiSwing.targetTpPct, 35)
  const swingPeak = evaluatePositionAction(basePos, 0.000106, aiSwing)
  const gapDown = evaluatePositionAction(swingPeak.position, 0.000097, aiSwing)
  assert.equal(gapDown.sellReason, null)
  const bounceExit = evaluatePositionAction(gapDown.position, 0.000103, aiSwing)
  assert.equal(bounceExit.sellReason, 'TRAILING_LOCK_+3.5%')

  const pullbackScore = scoreFeedCandidateForScan({ change1hPct: -10, volume24hUsd: 80000, buys24h: 120, sells24h: 80 })
  const spikeScore = scoreFeedCandidateForScan({ change1hPct: 72, volume24hUsd: 300000, buys24h: 500, sells24h: 400 })
  assert.ok(pullbackScore > spikeScore)

  const dipIntel = {
    address: '0x020bfc650a365f8bb26819deaabf3e21291018b4',
    hasBytecode: true,
    token: { address: '0x020bfc650a365f8bb26819deaabf3e21291018b4', name: 'DipGem', symbol: 'DIP', decimals: 18, launchpad: 'pons', imageUrl: null, holders: 120, creator: null },
    market: { priceEth: 0.00008, priceUsd: 0.14, mcapEth: 80, mcapUsd: 140000, volume24hUsd: 25000, change1hPct: -6, change24hPct: 15, buys24h: 80, sells24h: 45, trades24h: 125 },
    ath: { currentPriceEth: 0.00008, currentPriceUsd: 0.14, currentMcapUsd: 140000, athPriceEth: 0.00012, athPriceUsd: 0.21, athMarketCapUsd: 210000, drawdownFromAthPct: -33.3, multiplierToAth: 1.5, nearAth: false },
    score: { score: 86, grade: 'A', verdict: 'Strong', riskFlags: [], breakdown: { safety: 30, liquidity: 20, flow: 20, momentum: 16 }, availableRoutes: ['direct_v3'] },
    tax: { buyTaxPct: 0, sellTaxPct: 0, paused: false, tradingClosed: false, riskLevel: 'SAFE', summary: 'Tax 0% (Clean)' },
    routes: { metaRouter: { available: false }, ponsCurve: { available: false }, directPool: { available: true } },
    telemetry: { blockNumber: 1, gasPriceGwei: 0.02, ethUsd: 1750 },
  }
  const blockedTax89 = evaluateEntryGate(
    { ...dipIntel, tax: { buyTaxPct: 0, sellTaxPct: 89, paused: false, tradingClosed: false, sellBlocked: false, riskLevel: 'HIGH_RISK', summary: 'Hidden 89%' } },
    strat,
    true,
  )
  assert.equal(blockedTax89.allowed, false)

  const honeyVerdict = evaluateBuyLowOpportunity(
    { ...dipIntel, tax: { ...dipIntel.tax, sellBlocked: true, riskLevel: 'HIGH_RISK', summary: 'Honeypot' } },
    strat,
    true,
  )
  assert.equal(honeyVerdict.eligible, false)
  assert.equal(honeyVerdict.zone, 'BLOCKED')

  // Micro-cap precision (toPrecision(10)), 5 bps tolerance, and 0.20% aggregator fee parity
  const microTarget = computeInterceptTargetPrice(0.0000000412345, { interceptDipPct: 10, customTargetPriceEth: '' })
  assert.ok(microTarget !== null && microTarget > 0)
  const microTolOrder = {
    id: 'ord-micro',
    mode: 'PAPER_REALISTIC',
    symbol: 'MICRO',
    tokenAddress: '0x2222222222222222222222222222222222222222',
    venue: 'pons_curve',
    curveAddress: null,
    referencePriceEth: 0.0000000412345,
    targetPriceEth: microTarget,
    dipPct: 10,
    slippageBps: 100,
    walletCount: 1,
    totalEth: 0.005,
    wallets: [],
    createdAt: 1,
  }
  assert.equal(shouldTriggerInterceptOrder(microTolOrder, microTarget * 1.0003), true)
  assert.equal(shouldTriggerInterceptOrder(microTolOrder, microTarget * 1.002), false)

  const paperFee = computeL2PaperFee(0.1, 0.02, 50)
  assert.equal(paperFee.aggregatorFeeEth, 0.0002)

  // Shooter wallet fleet selection: ALL, FIXED, RANDOM Min-Max
  const shooterPool = [1, 2, 3, 4, 5].map(i => ({
    id: `s${i}`,
    label: `Shooter #${i}`,
    address: `0x000000000000000000000000000000000000000${i}`,
    amountEth: '0.01',
    enabled: true,
  }))
  assert.equal(pickShooterWalletsForShot(shooterPool, { mode: 'ALL' }).length, 5)
  assert.equal(pickShooterWalletsForShot(shooterPool, { mode: 'FIXED', fixedCount: 3 }).length, 3)
  const rndShooters = pickShooterWalletsForShot(shooterPool, { mode: 'RANDOM', minCount: 2, maxCount: 4 }, () => 0.5)
  assert.ok(rndShooters.length >= 2 && rndShooters.length <= 4)

  // Amateur Autopilot readiness, drawdown circuit breaker, balance history & fleet security audit
  const safeStrat = applyAmateurProfileToStrategy('SAFE')
  assert.ok(safeStrat.minAiScore > AMATEUR_RISK_PROFILES.GROWTH.strategy.minAiScore)
  const blockedLive = evaluateAmateurRealReadiness({
    execMode: 'LIVE_REAL_MONEY',
    paperLocked: false,
    paperPracticeCount: 0,
    acknowledgedPaperNotice: false,
    walletConnected: true,
    unlockedSignerCount: 1,
    capitalEth: 1,
    ethUsd: 1500,
    openPositionsCount: 0,
    profileId: 'BALANCED',
  })
  assert.equal(blockedLive.canStart, false)

  const unlockedLive = evaluateAmateurRealReadiness({
    execMode: 'LIVE_REAL_MONEY',
    paperLocked: false,
    paperPracticeCount: MIN_PAPER_PRACTICE_TRADES,
    acknowledgedPaperNotice: false,
    walletConnected: true,
    unlockedSignerCount: 1,
    capitalEth: 0.5,
    ethUsd: 1500,
    openPositionsCount: 1,
    profileId: 'BALANCED',
    sessionPnlPct: -4,
  })
  assert.equal(unlockedLive.canStart, true)

  const hist = buildAmateurBalanceHistorySeries({
    startCapitalEth: 1.0,
    execMode: 'PAPER_REALISTIC',
    currentEquityEth: 1.12,
    closedTrades: [
      { id: 'c1', mode: 'PAPER_REALISTIC', walletLabel: 'W1', symbol: 'ALPHA', tokenAddress: '0x1', venue: 'pons_curve', buyEth: 0.1, returnedEth: 0.22, netPnlEth: 0.12, pnlPct: 120, reason: 'TP', txHash: '0x1', closedAt: 1000 },
    ],
  })
  assert.equal(hist.netChangeEth, 0.12)
  assert.equal(hist.points.length, 3)

  const fleetAudit = inspectFleetSecurityStatus({
    execMode: 'LIVE_REAL_MONEY',
    walletConnected: true,
    ethUsd: 1500,
    unlockedAddresses: ['0x0000000000000000000000000000000000000002'],
    walletBalances: {
      '0x0000000000000000000000000000000000000001': '0.5',
      '0x0000000000000000000000000000000000000002': '0.3',
    },
    wallets: shooterPool.slice(0, 2),
  })
  assert.equal(fleetAudit.armedSignerCount, 1)
  assert.equal(fleetAudit.lockedBotCount, 1)
})

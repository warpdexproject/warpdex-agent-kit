export type ExecutionMode = 'PAPER_REALISTIC' | 'LIVE_REAL_MONEY'
export type RouteMode = 'auto' | 'meta_router' | 'pons_curve' | 'direct_v3'
export type StrategyPresetId = 'DEV_SELF_LAUNCH' | 'PIGGYBACK' | 'CUSTOM'
export type EntryTriggerMode = 'INSTANT' | 'INTERCEPT_PRICE'

export const MAX_FLEET_WALLETS = 5
export const MIN_ORDER_USD = 1.5
export const GAS_RESERVE_ETH = 0.0005
export const DISTRIBUTION_GAS_RESERVE_ETH = 0.00005
export const ORDER_USD_PRESETS = [1.5, 5, 10, 25] as const

export function computeMinOrderEth(ethUsd: number | null): number {
  const refPrice = ethUsd && Number.isFinite(ethUsd) && ethUsd > 0 ? ethUsd : 1710
  return Number((MIN_ORDER_USD / refPrice).toFixed(6))
}

export function usdToEthString(usdAmount: number, ethUsd: number | null): string {
  const refPrice = ethUsd && Number.isFinite(ethUsd) && ethUsd > 0 ? ethUsd : 1710
  const minUsd = Math.max(MIN_ORDER_USD, usdAmount)
  return Number((minUsd / refPrice).toFixed(6)).toString()
}

export function validateMinOrderUsd(
  amountEth: number,
  ethUsd: number | null,
): { valid: boolean; usdValue: number; minEth: number } {
  const refPrice = ethUsd && Number.isFinite(ethUsd) && ethUsd > 0 ? ethUsd : 1710
  const amt = Number(amountEth) || 0
  const usdValue = Number((amt * refPrice).toFixed(2))
  const minEth = computeMinOrderEth(refPrice)
  return {
    valid: Number.isFinite(amt) && amt > 0 && usdValue + 0.005 >= MIN_ORDER_USD,
    usdValue,
    minEth,
  }
}

/**
 * Randomly stagger buy amounts across enabled wallets based on actual available funds,
 * always keeping a gas reserve per wallet so buy + sell transactions never fail for gas.
 */
export function computeRandomWalletAllocations({
  wallets,
  mode,
  paperBalanceEth,
  walletBalances,
  ethUsd,
  gasReserveEth = GAS_RESERVE_ETH,
  rng = Math.random,
}: {
  wallets: WalletSlot[]
  mode: ExecutionMode
  paperBalanceEth: number
  walletBalances: Record<string, string>
  ethUsd: number | null
  gasReserveEth?: number
  rng?: () => number
}): {
  amountsById: Record<string, string>
  totalAllocatedEth: number
  skippedLabels: string[]
} {
  const minEth = computeMinOrderEth(ethUsd)
  const reserve = Math.max(0.0002, Number(gasReserveEth) || GAS_RESERVE_ETH)
  const amountsById: Record<string, string> = {}
  const skippedLabels: string[] = []
  let totalAllocatedEth = 0

  if (mode === 'PAPER_REALISTIC') {
    const active = wallets.filter(w => w.enabled)
    if (active.length === 0) return { amountsById, totalAllocatedEth, skippedLabels }

    const totalReserve = Math.max(reserve * active.length, paperBalanceEth * 0.05)
    const spendable = Math.max(0, paperBalanceEth - totalReserve)
    if (spendable < minEth) {
      for (const w of active) skippedLabels.push(w.label)
      return { amountsById, totalAllocatedEth, skippedLabels }
    }

    const weights = active.map(() => 0.45 + rng() * 0.9)
    const weightSum = weights.reduce((a, b) => a + b, 0)
    // Scale to spend between 60% and 90% of safely spendable pool so random sizes vary naturally
    const usageRatio = 0.6 + rng() * 0.3
    const budget = Math.min(spendable, Math.max(minEth, spendable * usageRatio))

    let remaining = spendable
    active.forEach((slot, idx) => {
      if (remaining < minEth) {
        skippedLabels.push(slot.label)
        return
      }
      const rawSlice = (budget * weights[idx]) / weightSum
      const capped = Math.min(remaining, Math.max(minEth, rawSlice))
      const rounded = Number(capped.toFixed(5))
      amountsById[slot.id] = rounded.toString()
      remaining = Number((remaining - rounded).toFixed(6))
      totalAllocatedEth = Number((totalAllocatedEth + rounded).toFixed(5))
    })
    return { amountsById, totalAllocatedEth, skippedLabels }
  }

  // LIVE_REAL_MONEY: size each enabled signer wallet independently from its on-chain ETH balance minus gas reserve
  for (const slot of wallets) {
    if (!slot.enabled) continue
    const source = slot.source ?? (slot.isPrimary ? 'injected' : 'watch')
    if (source === 'watch') {
      skippedLabels.push(slot.label)
      continue
    }
    const bal = Number(walletBalances[slot.address.toLowerCase()] ?? 0) || 0
    const spendable = bal - reserve
    if (spendable < minEth) {
      skippedLabels.push(slot.label)
      continue
    }
    const factor = 0.35 + rng() * 0.5
    const candidate = Math.min(spendable, Math.max(minEth, spendable * factor))
    const rounded = Number(candidate.toFixed(5))
    amountsById[slot.id] = rounded.toString()
    totalAllocatedEth = Number((totalAllocatedEth + rounded).toFixed(5))
  }

  return { amountsById, totalAllocatedEth, skippedLabels }
}

export type WalletSource = 'injected' | 'generated' | 'imported' | 'watch'

export interface WalletSlot {
  id: string
  label: string
  address: string
  amountEth: string
  enabled: boolean
  isPrimary?: boolean
  source?: WalletSource
  priorityRank?: number
}

const SOURCE_WEIGHT: Record<WalletSource, number> = {
  injected: 3,
  generated: 2,
  imported: 2,
  watch: 1,
}

/**
 * Prioritize wallets automatically:
 * 1. Explicit user priority pins (highest priorityRank first)
 * 2. Funded on-chain ETH balance (> 0 ETH rises above zero-balance wallets, highest balance first)
 * 3. Capable signers (Connected / Generated / Imported) above Watch-only paper slots
 */
export function sortWalletsByPriority(
  slots: WalletSlot[],
  walletBalances: Record<string, string> = {},
): WalletSlot[] {
  return slots
    .map((slot, idx) => ({ slot, idx }))
    .sort((a, b) => {
      const aPin = a.slot.priorityRank ?? 0
      const bPin = b.slot.priorityRank ?? 0
      if (aPin !== bPin) return bPin - aPin

      const aBal = Number(walletBalances[a.slot.address.toLowerCase()] ?? 0) || 0
      const bBal = Number(walletBalances[b.slot.address.toLowerCase()] ?? 0) || 0
      const aFunded = aBal > 0 ? 1 : 0
      const bFunded = bBal > 0 ? 1 : 0
      if (aFunded !== bFunded) return bFunded - aFunded
      if (aBal !== bBal) return bBal - aBal

      const aWeight = SOURCE_WEIGHT[a.slot.source ?? (a.slot.isPrimary ? 'injected' : 'watch')]
      const bWeight = SOURCE_WEIGHT[b.slot.source ?? (b.slot.isPrimary ? 'injected' : 'watch')]
      if (aWeight !== bWeight) return bWeight - aWeight

      return a.idx - b.idx
    })
    .map(entry => entry.slot)
}

export interface AgentStrategyConfig {
  preset: StrategyPresetId
  entryMode: EntryTriggerMode
  minAiScore: number
  interceptDipPct: number
  customTargetPriceEth: string
  targetTpPct: number
  targetMcMultiplier: number
  slMode: 'TRAILING_PROFIT_ONLY' | 'FIXED_SL'
  fixedSlPct: number
  trailingActivationPct: number
  trailingFloorDropPct: number
  holdOnVolumeGrowth: boolean
  autoSellOnMigrated: boolean
  slippageBps: number
}

export interface TokenIntel {
  address: string
  hasBytecode: boolean
  token: {
    address: string
    name: string
    symbol: string
    decimals: number
    launchpad: string | null
    imageUrl: string | null
    holders: number | null
    creator: string | null
  }
  market: {
    priceEth: number | null
    priceUsd: number | null
    mcapEth: number | null
    mcapUsd: number | null
    volume24hUsd: number | null
    change1hPct: number | null
    change24hPct: number | null
    buys24h: number | null
    sells24h: number | null
    trades24h: number | null
  }
  ath: {
    currentPriceEth: number | null
    currentPriceUsd: number | null
    currentMcapUsd: number | null
    athPriceEth: number | null
    athPriceUsd: number | null
    athMarketCapUsd: number | null
    drawdownFromAthPct: number | null
    multiplierToAth: number | null
    nearAth: boolean
  }
  score: {
    score: number
    grade: 'A' | 'B' | 'C' | 'D' | 'F'
    verdict: string
    riskFlags: string[]
    breakdown: {
      safety: number
      liquidity: number
      flow: number
      momentum: number
    }
    availableRoutes: string[]
  }
  tax: {
    buyTaxPct: number
    sellTaxPct: number
    paused: boolean
    tradingClosed: boolean
    riskLevel: 'SAFE' | 'CAUTION' | 'HIGH_RISK'
    summary: string
  }
  routes: {
    metaRouter: { available: boolean; router?: string; estOutRaw?: string }
    ponsCurve: {
      available: boolean
      curveAddress?: string
      ethReserve?: number
      tokenReserve?: number
      priceEth?: number
    }
    directPool: { available: boolean; version?: string; fee?: number; poolAddress?: string }
  }
  telemetry: {
    blockNumber: number | null
    gasPriceGwei: number
    ethUsd: number | null
  }
  candles?: { time: number; priceEth: number }[]
}

export interface AgentPosition {
  id: string
  mode: ExecutionMode
  walletLabel: string
  walletAddress: string
  symbol: string
  tokenAddress: string
  venue: string
  curveAddress: string | null
  buyEth: number
  entryFeeEth: number
  entryPriceEth: number
  currentPriceEth: number
  athPriceEth: number | null
  pnlPct: number
  peakPnlPct: number
  txHash: string
  openedAt: number
  migrated?: boolean
}

export interface ArmedInterceptOrder {
  id: string
  mode: ExecutionMode
  symbol: string
  tokenAddress: string
  venue: string
  curveAddress: string | null
  referencePriceEth: number
  targetPriceEth: number
  dipPct: number
  slippageBps: number
  walletCount: number
  totalEth: number
  wallets: WalletSlot[]
  createdAt: number
}

export interface ClosedTrade {
  id: string
  mode: ExecutionMode
  walletLabel: string
  symbol: string
  tokenAddress: string
  venue: string
  buyEth: number
  returnedEth: number
  netPnlEth: number
  pnlPct: number
  reason: string
  txHash: string
  closedAt: number
}

export interface PurchaseHistoryEntry {
  id: string
  mode: ExecutionMode
  side: 'BUY' | 'SELL'
  walletLabel: string
  walletAddress: string
  walletSource: WalletSource
  symbol: string
  tokenAddress: string
  venue: string
  ethAmount: number
  usdAmount: number | null
  priceEth: number | null
  feeEth: number
  txHash: string
  status: 'CONFIRMED' | 'PAPER_FILLED' | 'FAILED'
  note: string
  timestamp: number
}

export interface WatchedDev {
  address: string
  label: string
  addedAt: number
  snipedCount: number
}

export interface DevAlert {
  id: string
  devAddress: string
  tokenAddress: string
  curveAddress: string | null
  venue: 'pons' | 'launchpad' | 'contract'
  txHash: string
  blockNumber: number
  triggerSource: string
  time: string
}

export const STRATEGY_PRESETS: Record<Exclude<StrategyPresetId, 'CUSTOM'>, Omit<AgentStrategyConfig, 'preset'>> = {
  DEV_SELF_LAUNCH: {
    entryMode: 'INSTANT',
    minAiScore: 65,
    interceptDipPct: 10,
    customTargetPriceEth: '',
    targetTpPct: 200,
    targetMcMultiplier: 3.0,
    slMode: 'TRAILING_PROFIT_ONLY',
    fixedSlPct: 25,
    trailingActivationPct: 10,
    trailingFloorDropPct: 7,
    holdOnVolumeGrowth: true,
    autoSellOnMigrated: true,
    slippageBps: 100,
  },
  PIGGYBACK: {
    entryMode: 'INSTANT',
    minAiScore: 70,
    interceptDipPct: 10,
    customTargetPriceEth: '',
    targetTpPct: 45,
    targetMcMultiplier: 1.5,
    slMode: 'TRAILING_PROFIT_ONLY',
    fixedSlPct: 20,
    trailingActivationPct: 10,
    trailingFloorDropPct: 7,
    holdOnVolumeGrowth: false,
    autoSellOnMigrated: false,
    slippageBps: 75,
  },
}

export function createDefaultStrategy(preset: Exclude<StrategyPresetId, 'CUSTOM'> = 'DEV_SELF_LAUNCH'): AgentStrategyConfig {
  return { preset, ...STRATEGY_PRESETS[preset] }
}

export function evaluateEntryGate(
  intel: TokenIntel | null,
  strategy: AgentStrategyConfig,
  overrideGate = false,
): { allowed: boolean; level: 'safe' | 'warn' | 'blocked'; reasons: string[] } {
  if (!intel) {
    return { allowed: false, level: 'blocked', reasons: ['Scan a token contract first to unlock AI safety & score validation.'] }
  }
  const reasons: string[] = []
  let hardBlock = false

  if (!intel.hasBytecode) {
    reasons.push('Contract has no deployed EVM bytecode on Robinhood Chain.')
    hardBlock = true
  }
  if (intel.tax.paused || intel.tax.tradingClosed) {
    reasons.push('Contract reports trading paused or closed.')
    hardBlock = true
  }
  if (intel.tax.riskLevel === 'HIGH_RISK') {
    reasons.push(`High tax / trap detected (${intel.tax.summary}).`)
    hardBlock = true
  }
  if (strategy.minAiScore > 0 && intel.score.score < strategy.minAiScore) {
    reasons.push(`AI Score ${intel.score.score}/100 is below your Min Score Gate (${strategy.minAiScore}).`)
  }
  if (intel.score.availableRoutes.length === 0) {
    reasons.push('No active liquidity route detected yet (Meta Router, Pons Curve, or Direct V3).')
  }

  if (reasons.length === 0) {
    return { allowed: true, level: 'safe', reasons: [] }
  }
  if (!hardBlock && overrideGate) {
    return { allowed: true, level: 'warn', reasons }
  }
  return { allowed: false, level: 'blocked', reasons }
}

export function computeInterceptTargetPrice(
  currentPriceEth: number | null,
  strategy: Pick<AgentStrategyConfig, 'interceptDipPct' | 'customTargetPriceEth'>,
): number | null {
  const custom = Number(strategy.customTargetPriceEth)
  if (strategy.customTargetPriceEth.trim() && Number.isFinite(custom) && custom > 0) {
    return custom
  }
  if (currentPriceEth !== null && Number.isFinite(currentPriceEth) && currentPriceEth > 0) {
    const dip = Math.max(1, Math.min(90, Number(strategy.interceptDipPct) || 10))
    return Number((currentPriceEth * (1 - dip / 100)).toFixed(12))
  }
  return null
}

export function shouldTriggerInterceptOrder(order: ArmedInterceptOrder, livePriceEth: number | null): boolean {
  if (livePriceEth === null || !Number.isFinite(livePriceEth) || livePriceEth <= 0) return false
  return livePriceEth <= order.targetPriceEth
}

export function computeL2PaperFee(amountEth: number, gasPriceGwei = 0.02, slippageBps = 50) {
  const amt = Math.max(0, Number(amountEth) || 0)
  const gwei = Math.max(0.001, Number(gasPriceGwei) || 0.02)
  const l2GasFeeEth = Number(((180000 * gwei) / 1e9).toFixed(8))
  const l1BlobFeeEth = 0.000004
  const dexSwapFeeEth = Number((amt * 0.003).toFixed(8))
  const totalFeeEth = Number((l2GasFeeEth + l1BlobFeeEth + dexSwapFeeEth).toFixed(7))
  const slippageImpact = Math.max(1, Math.min(2500, slippageBps)) / 10000
  return {
    gasPriceGwei: gwei,
    l2GasFeeEth,
    l1BlobFeeEth,
    dexSwapFeeEth,
    totalFeeEth,
    slippageImpact,
    netCostEth: Number((amt + totalFeeEth).toFixed(7)),
  }
}

export interface MultiWalletPaperResult {
  filled: AgentPosition[]
  rejected: { walletLabel: string; reason: string }[]
  remainingBalanceEth: number
  totalSpentEth: number
  totalFeesEth: number
}

/** Execute simulated multi-wallet concurrent buy across all active slots using live L2 fee & spot price. */
export async function simulateMultiWalletPaperBuy({
  wallets,
  paperBalanceEth,
  tokenAddress,
  symbol,
  venue,
  curveAddress = null,
  spotPriceEth,
  athPriceEth = null,
  ethUsd = null,
  gasPriceGwei = 0.02,
  blockNumber = 0,
  slippageBps = 75,
  now = Date.now(),
}: {
  wallets: WalletSlot[]
  paperBalanceEth: number
  tokenAddress: string
  symbol: string
  venue: string
  curveAddress?: string | null
  spotPriceEth: number | null
  athPriceEth?: number | null
  ethUsd?: number | null
  gasPriceGwei?: number
  blockNumber?: number
  slippageBps?: number
  now?: number
}): Promise<MultiWalletPaperResult> {
  const activeWallets = wallets.filter(w => w.enabled)
  const settled = await Promise.allSettled(
    activeWallets.map(async (wallet, idx) => {
      const amountEth = Number(wallet.amountEth)
      const minCheck = validateMinOrderUsd(amountEth, ethUsd)
      if (!minCheck.valid) {
        throw new Error(`Order below minimum $${MIN_ORDER_USD.toFixed(2)} USD (${minCheck.minEth} ETH)`)
      }
      const fee = computeL2PaperFee(amountEth, gasPriceGwei, slippageBps)
      const basePrice = spotPriceEth && spotPriceEth > 0 ? spotPriceEth : 0.00001
      const entryPriceEth = Number((basePrice * (1 + fee.slippageImpact)).toFixed(12))
      const pnlPct = Number((-fee.slippageImpact * 100 - 0.3).toFixed(2))
      const pos: AgentPosition = {
        id: `rh-paper-${now}-${idx}-${wallet.id}`,
        mode: 'PAPER_REALISTIC',
        walletLabel: wallet.label,
        walletAddress: wallet.address,
        symbol,
        tokenAddress,
        venue,
        curveAddress,
        buyEth: amountEth,
        entryFeeEth: fee.totalFeeEth,
        entryPriceEth,
        currentPriceEth: basePrice,
        athPriceEth,
        pnlPct,
        peakPnlPct: Math.max(0, pnlPct),
        txHash: `paper-blk-${blockNumber || now}-${idx + 1}`,
        openedAt: now + idx,
      }
      return { pos, fee }
    }),
  )

  let remaining = paperBalanceEth
  let totalSpentEth = 0
  let totalFeesEth = 0
  const filled: AgentPosition[] = []
  const rejected: { walletLabel: string; reason: string }[] = []

  settled.forEach((res, idx) => {
    const label = activeWallets[idx]?.label || `Wallet #${idx + 1}`
    if (res.status === 'rejected') {
      rejected.push({ walletLabel: label, reason: String(res.reason?.message || 'Simulation error') })
      return
    }
    const { pos, fee } = res.value
    if (remaining < fee.netCostEth) {
      rejected.push({
        walletLabel: label,
        reason: `Insufficient paper ETH (need ${fee.netCostEth.toFixed(5)}, have ${remaining.toFixed(5)})`,
      })
      return
    }
    remaining = Number((remaining - fee.netCostEth).toFixed(6))
    totalSpentEth = Number((totalSpentEth + pos.buyEth).toFixed(6))
    totalFeesEth = Number((totalFeesEth + fee.totalFeeEth).toFixed(7))
    filled.push(pos)
  })

  return { filled, rejected, remainingBalanceEth: remaining, totalSpentEth, totalFeesEth }
}

/** Evaluate open position against updated price & strategy guardrails (TP, Trailing Profit Lock, Auto-Sell Migrated). */
export function evaluatePositionAction(
  position: AgentPosition,
  nextPriceEth: number,
  strategy: AgentStrategyConfig,
  migrated = false,
): { position: AgentPosition; sellReason: string | null } {
  const validPrice = Number.isFinite(nextPriceEth) && nextPriceEth > 0 ? nextPriceEth : position.currentPriceEth
  const pnlPct =
    position.entryPriceEth > 0
      ? Number((((validPrice - position.entryPriceEth) / position.entryPriceEth) * 100).toFixed(2))
      : position.pnlPct
  const peakPnlPct = Math.max(position.peakPnlPct, pnlPct)
  const athPriceEth =
    position.athPriceEth !== null ? Math.max(position.athPriceEth, validPrice) : validPrice

  const updated: AgentPosition = {
    ...position,
    currentPriceEth: validPrice,
    athPriceEth,
    pnlPct,
    peakPnlPct,
    migrated: Boolean(migrated || position.migrated),
  }

  if (strategy.autoSellOnMigrated && migrated) {
    return { position: updated, sellReason: 'AUTO_SELL_MIGRATED' }
  }
  if (pnlPct >= strategy.targetTpPct && !strategy.holdOnVolumeGrowth) {
    return { position: updated, sellReason: `TAKE_PROFIT_+${strategy.targetTpPct}%` }
  }
  if (strategy.slMode === 'TRAILING_PROFIT_ONLY') {
    const lockFloor = peakPnlPct - strategy.trailingFloorDropPct
    if (peakPnlPct >= strategy.trailingActivationPct && pnlPct <= lockFloor && pnlPct > 0) {
      return { position: updated, sellReason: `TRAILING_LOCK_+${lockFloor.toFixed(1)}%` }
    }
  } else if (pnlPct <= -Math.abs(strategy.fixedSlPct)) {
    return { position: updated, sellReason: `STOP_LOSS_-${Math.abs(strategy.fixedSlPct)}%` }
  }
  if (pnlPct >= strategy.targetTpPct) {
    return { position: updated, sellReason: `TAKE_PROFIT_+${strategy.targetTpPct}%` }
  }
  return { position: updated, sellReason: null }
}

export function settleClosedPosition(
  position: AgentPosition,
  reason: string,
  gasPriceGwei = 0.02,
  now = Date.now(),
): ClosedTrade {
  const grossEth = Math.max(0, position.buyEth * (1 + position.pnlPct / 100))
  const exitFee = computeL2PaperFee(grossEth, gasPriceGwei, 50)
  const returnedEth = Math.max(0, Number((grossEth - exitFee.totalFeeEth).toFixed(6)))
  const netPnlEth = Number((returnedEth - position.buyEth - position.entryFeeEth).toFixed(6))
  return {
    id: `close-${now}-${position.id}`,
    mode: position.mode,
    walletLabel: position.walletLabel,
    symbol: position.symbol,
    tokenAddress: position.tokenAddress,
    venue: position.venue,
    buyEth: position.buyEth,
    returnedEth,
    netPnlEth,
    pnlPct: position.pnlPct,
    reason,
    txHash: `paper-sell-${now}`,
    closedAt: now,
  }
}

export type DistributionSourceStatus = 'ready' | 'locked' | 'insufficient' | 'is_destination' | 'empty_dest'

export interface DistributionSourcePlan {
  id: string
  label: string
  address: string
  isPrimary: boolean
  source: WalletSource
  balanceEth: number
  sweepableEth: number
  status: DistributionSourceStatus
  selected: boolean
}

export interface DistributionPlan {
  validDestination: boolean
  destinationAddress: string
  items: DistributionSourcePlan[]
  readyItems: DistributionSourcePlan[]
  selectedItems: DistributionSourcePlan[]
  totalSweepEth: number
}

/** Plan N-to-1 native ETH consolidation across funded & unlocked fleet wallets while retaining L2+L1 gas. */
export function planWalletDistribution({
  wallets,
  walletBalances,
  unlockedAddresses,
  destinationAddress,
  selectedIds,
  primaryConnected = true,
}: {
  wallets: WalletSlot[]
  walletBalances: Record<string, string>
  unlockedAddresses: Set<string> | Record<string, string>
  destinationAddress: string
  selectedIds?: Set<string>
  primaryConnected?: boolean
}): DistributionPlan {
  const cleanDest = destinationAddress.trim().toLowerCase()
  const validDestination = /^0x[a-f0-9]{40}$/.test(cleanDest)
  const hasKey = (addr: string) =>
    unlockedAddresses instanceof Set ? unlockedAddresses.has(addr) : Boolean(unlockedAddresses[addr])

  const items: DistributionSourcePlan[] = wallets.map(slot => {
    const addrLow = slot.address.toLowerCase()
    const source: WalletSource = slot.source ?? (slot.isPrimary ? 'injected' : 'generated')
    const balanceEth = Number(walletBalances[addrLow] ?? 0) || 0
    const rawSweepable = Math.max(0, Number((balanceEth - DISTRIBUTION_GAS_RESERVE_ETH).toFixed(6)))
    const canSign = slot.isPrimary ? primaryConnected && /^0x[a-f0-9]{40}$/.test(addrLow) : hasKey(addrLow)

    let status: DistributionSourceStatus
    if (validDestination && addrLow === cleanDest) {
      status = 'is_destination'
    } else if (!canSign) {
      status = 'locked'
    } else if (rawSweepable <= 0) {
      status = 'insufficient'
    } else if (!validDestination) {
      status = 'empty_dest'
    } else {
      status = 'ready'
    }

    const eligible = status === 'ready'
    const selected = eligible && (selectedIds ? selectedIds.has(slot.id) : true)

    return {
      id: slot.id,
      label: slot.label,
      address: slot.address,
      isPrimary: Boolean(slot.isPrimary),
      source,
      balanceEth,
      sweepableEth: status === 'is_destination' || status === 'insufficient' ? 0 : rawSweepable,
      status,
      selected,
    }
  })

  const readyItems = items.filter(i => i.status === 'ready')
  const selectedItems = items.filter(i => i.selected && i.sweepableEth > 0)
  const totalSweepEth = Number(selectedItems.reduce((sum, i) => sum + i.sweepableEth, 0).toFixed(6))

  return {
    validDestination,
    destinationAddress: cleanDest,
    items,
    readyItems,
    selectedItems,
    totalSweepEth,
  }
}

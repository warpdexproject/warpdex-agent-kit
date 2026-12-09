export type ExecutionMode = 'PAPER_REALISTIC' | 'LIVE_REAL_MONEY'
export type RouteMode = 'auto' | 'meta_router' | 'pons_curve' | 'direct_v3'
export type StrategyPresetId = 'DEV_SELF_LAUNCH' | 'PIGGYBACK' | 'AI_SWING' | 'CUSTOM'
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
 * Size an entry safely from free balance minus gas reserve, existing open exposure,
 * max margin allocation percentage, and SL-adjusted equity risk.
 */
export function computeMarginCappedOrderEth({
  freeBalanceEth,
  ethUsd,
  antiMinusSlPct = 12,
  maxMarginPct = 25,
  maxEquityRiskPct = 3,
  openExposureEth = 0,
  gasReserveEth = GAS_RESERVE_ETH,
}: {
  freeBalanceEth: number
  ethUsd: number | null
  antiMinusSlPct?: number
  maxMarginPct?: number
  maxEquityRiskPct?: number
  openExposureEth?: number
  gasReserveEth?: number
}): { orderEth: number; spendableEth: number; maxRiskEth: number } {
  const reserve = Math.max(0.0002, Number(gasReserveEth) || GAS_RESERVE_ETH)
  const bal = Math.max(0, Number(freeBalanceEth) || 0)
  const exposure = Math.max(0, Number(openExposureEth) || 0)
  const spendableEth = Math.max(0, Number((bal - reserve).toFixed(6)))
  const netFreeAfterExposure = Math.max(0, Number((bal - reserve - exposure * 0.5).toFixed(6)))
  const minEth = computeMinOrderEth(ethUsd)

  if (spendableEth < minEth) {
    return { orderEth: 0, spendableEth, maxRiskEth: 0 }
  }

  const boundedMarginPct = Math.max(5, Math.min(100, Number(maxMarginPct) || 25))
  const marginCap = netFreeAfterExposure * (boundedMarginPct / 100)
  const slPct = Math.max(0, Number(antiMinusSlPct) || 0)
  const riskPct = Math.max(1, Math.min(25, Number(maxEquityRiskPct) || 3))
  const slRiskCap = slPct > 0 ? bal * (riskPct / slPct) : marginCap

  const boundedTarget = Math.min(spendableEth, Math.max(marginCap > 0 ? marginCap : spendableEth, 0), slRiskCap)
  const orderEth = boundedTarget >= minEth ? Number(boundedTarget.toFixed(6)) : minEth
  const effectiveSlFraction = slPct > 0 ? slPct / 100 : 1
  const maxRiskEth = Number((orderEth * effectiveSlFraction).toFixed(6))
  return {
    orderEth: Math.min(spendableEth, orderEth),
    spendableEth,
    maxRiskEth,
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
  maxMarginPct = 25,
  antiMinusSlPct = 12,
  openExposureByAddr = {},
  rng = Math.random,
}: {
  wallets: WalletSlot[]
  mode: ExecutionMode
  paperBalanceEth: number
  walletBalances: Record<string, string>
  ethUsd: number | null
  gasReserveEth?: number
  maxMarginPct?: number
  antiMinusSlPct?: number
  openExposureByAddr?: Record<string, number>
  rng?: () => number
}): {
  amountsById: Record<string, string>
  totalAllocatedEth: number
  skippedLabels: string[]
} {
  const minEth = computeMinOrderEth(ethUsd)
  const reserve = Math.max(0.0002, Number(gasReserveEth) || GAS_RESERVE_ETH)
  const marginPct = Math.max(5, Math.min(100, Number(maxMarginPct) || 25))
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
    // Combine margin cap across total budget so drawdowns stay bounded relative to equity
    const usageRatio = Math.min(marginPct / 100, 0.6 + rng() * 0.3)
    const budget = Math.min(spendable, Math.max(minEth * active.length, spendable * usageRatio))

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

  // LIVE_REAL_MONEY: size each enabled signer wallet independently with margin cap + SL risk + gas reserve
  for (const slot of wallets) {
    if (!slot.enabled) continue
    const source = slot.source ?? (slot.isPrimary ? 'injected' : 'watch')
    if (source === 'watch') {
      skippedLabels.push(slot.label)
      continue
    }
    const addrLower = slot.address.toLowerCase()
    const bal = Number(walletBalances[addrLower] ?? 0) || 0
    const openExposureEth = openExposureByAddr[addrLower] ?? 0
    const safeCap = computeMarginCappedOrderEth({
      freeBalanceEth: bal,
      ethUsd,
      antiMinusSlPct,
      maxMarginPct: marginPct,
      openExposureEth,
      gasReserveEth: reserve,
    })
    if (safeCap.orderEth < minEth) {
      skippedLabels.push(slot.label)
      continue
    }
    const factor = 0.65 + rng() * 0.35
    const candidate = Math.min(safeCap.spendableEth, Math.max(minEth, safeCap.orderEth * factor))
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
  antiMinusSlPct: number
  feeBufferPct: number
  maxMarginPct: number
  buyLowOnly?: boolean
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
    sellBlocked?: boolean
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
    antiMinusSlPct: 12,
    feeBufferPct: 1.5,
    maxMarginPct: 25,
    buyLowOnly: true,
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
    antiMinusSlPct: 10,
    feeBufferPct: 1.5,
    maxMarginPct: 20,
    buyLowOnly: true,
    trailingActivationPct: 10,
    trailingFloorDropPct: 7,
    holdOnVolumeGrowth: false,
    autoSellOnMigrated: false,
    slippageBps: 75,
  },
  AI_SWING: {
    entryMode: 'INSTANT',
    minAiScore: 68,
    interceptDipPct: 8,
    customTargetPriceEth: '',
    targetTpPct: 35,
    targetMcMultiplier: 1.4,
    slMode: 'TRAILING_PROFIT_ONLY',
    fixedSlPct: 20,
    antiMinusSlPct: 0,
    feeBufferPct: 2.0,
    maxMarginPct: 25,
    buyLowOnly: true,
    trailingActivationPct: 5,
    trailingFloorDropPct: 2.5,
    holdOnVolumeGrowth: false,
    autoSellOnMigrated: true,
    slippageBps: 100,
  },
}

/** Rank scanner feed candidates so deep-pullback + active healthy two-sided flow tokens are inspected first. */
export function scoreFeedCandidateForScan(item: {
  change1hPct?: number | null
  priceChange1hPct?: number | null
  change24hPct?: number | null
  volume24hUsd?: number | null
  buys24h?: number | null
  sells24h?: number | null
}): number {
  const chg1h = Number(item.change1hPct ?? item.priceChange1hPct ?? 0) || 0
  const vol = Number(item.volume24hUsd ?? 0) || 0
  const buys = Number(item.buys24h ?? 0) || 0
  const sells = Number(item.sells24h ?? 0) || 0
  const totalTrades = buys + sells
  let rank = Math.min(25, Math.log10(Math.max(100, vol)) * 4)
  // Favor healthy pullbacks (-20% to +15%) or early curls over extended >+55% vertical pumps or steep crashes
  if (chg1h >= -20 && chg1h <= 15) rank += 30
  else if (chg1h > 55) rank -= 35
  else if (chg1h < -45) rank -= 22
  else if (chg1h < -35) rank -= 10
  // Penalize dead pools & zero-sell honeypot patterns; reward two-sided healthy accumulation
  if (totalTrades > 0 && totalTrades < 4) rank -= 20
  if (buys >= 8 && sells === 0) rank -= 30
  if (buys >= 5 && sells >= 2) {
    const buyRatio = buys / Math.max(1, totalTrades)
    if (buyRatio >= 0.5 && buyRatio <= 0.85) rank += 14
    else if (buyRatio > 0.45) rank += 6
  } else if (buys > 0 && buys >= sells) {
    rank += 10
  }
  return rank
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
    return { allowed: false, level: 'blocked', reasons: ['Scan a token contract first to unlock safety & score validation.'] }
  }
  const reasons: string[] = []
  let hardBlock = false

  if (!intel.hasBytecode) {
    reasons.push('Contract has no deployed EVM bytecode on Robinhood Chain.')
    hardBlock = true
  }
  if (intel.tax.paused || intel.tax.tradingClosed || intel.tax.sellBlocked) {
    reasons.push(intel.tax.sellBlocked ? 'Honeypot trap detected: sell route is blocked/unavailable.' : 'Contract reports trading paused or closed.')
    hardBlock = true
  }
  const buyTaxPct = Number(intel.tax.buyTaxPct) || 0
  const sellTaxPct = Number(intel.tax.sellTaxPct) || 0
  const roundTripTaxPct = buyTaxPct + sellTaxPct
  const taxUnverified = /unverified|skipped/i.test(intel.tax.summary || '')
  if (
    intel.tax.riskLevel === 'HIGH_RISK' ||
    intel.score.grade === 'F' ||
    buyTaxPct > 15 ||
    sellTaxPct > 15 ||
    roundTripTaxPct > 20
  ) {
    reasons.push(`High tax / trap detected (${intel.tax.summary}).`)
    hardBlock = true
  } else if (buyTaxPct > 4 || sellTaxPct > 4 || roundTripTaxPct > 6) {
    reasons.push(`Combined round-trip tax ${roundTripTaxPct.toFixed(1)}% exceeds safe entry threshold (max 4% each / 6% RT).`)
  } else if (taxUnverified) {
    reasons.push('Tax verification incomplete (RPC slow) — wait for clean tax audit.')
  }
  if (strategy.minAiScore > 0 && intel.score.score < strategy.minAiScore) {
    reasons.push(`Quant Score ${intel.score.score}/100 is below your Min Score Gate (${strategy.minAiScore}).`)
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

export interface BuyLowVerdict {
  eligible: boolean
  zone: 'DEEP_DIP' | 'PULLBACK_BUY' | 'EARLY_MOMENTUM' | 'OVEREXTENDED_TOP' | 'FALLING_KNIFE' | 'BLOCKED'
  upsideToAthPct: number | null
  reason: string
}

/**
 * Evaluate whether a scanned token is in an attractive Buy-Low / healthy-flow entry zone
 * instead of chasing an extended top or illiquid trap.
 */
export function evaluateBuyLowOpportunity(
  intel: TokenIntel | null,
  strategy: AgentStrategyConfig,
  overrideGate = false,
): BuyLowVerdict {
  const gate = evaluateEntryGate(intel, strategy, overrideGate)
  if (!intel || !gate.allowed) {
    return {
      eligible: false,
      zone: 'BLOCKED',
      upsideToAthPct: null,
      reason: gate.reasons[0] ?? 'Safety gate blocked.',
    }
  }

  const drawdown = intel.ath.drawdownFromAthPct
  const multAth = intel.ath.multiplierToAth
  const upsideToAthPct = multAth !== null && multAth > 1 ? Number(((multAth - 1) * 100).toFixed(1)) : null
  const chg1h = intel.market.change1hPct
  const buys = intel.market.buys24h
  const sells = intel.market.sells24h
  const liquidityScore = intel.score.breakdown.liquidity
  const flowScore = intel.score.breakdown.flow
  const roundTripTaxPct = (Number(intel.tax.buyTaxPct) || 0) + (Number(intel.tax.sellTaxPct) || 0)
  const trades24h = intel.market.trades24h ?? ((buys ?? 0) + (sells ?? 0))

  if (strategy.buyLowOnly === false) {
    return {
      eligible: true,
      zone: drawdown !== null && drawdown <= -10 ? 'PULLBACK_BUY' : 'EARLY_MOMENTUM',
      upsideToAthPct,
      reason: `Score ${intel.score.score}/100 passed Safety Gate.`,
    }
  }

  // Protect net EV against excessive round-trip entry/exit taxes & zero-sell / sell-wall dumps
  if (roundTripTaxPct > 4) {
    return {
      eligible: false,
      zone: 'BLOCKED',
      upsideToAthPct,
      reason: `Combined ${roundTripTaxPct.toFixed(1)}% tax erodes profit buffer — skipping.`,
    }
  }
  if (/unverified|skipped/i.test(intel.tax.summary || '')) {
    return {
      eligible: false,
      zone: 'BLOCKED',
      upsideToAthPct,
      reason: 'Tax probe incomplete — waiting for clean RPC/router tax confirmation.',
    }
  }
  if (buys !== null && sells !== null && buys >= 6 && sells === 0) {
    return {
      eligible: false,
      zone: 'BLOCKED',
      upsideToAthPct,
      reason: `Zero verified sells (${buys}B / 0S) — unproven sellability, skipping.`,
    }
  }
  if (buys !== null && sells !== null && buys + sells >= 15 && sells > buys * 1.9) {
    return {
      eligible: false,
      zone: 'FALLING_KNIFE',
      upsideToAthPct,
      reason: `Heavy sell pressure (${buys}B vs ${sells}S) — avoiding dump absorption.`,
    }
  }

  // Avoid illiquid traps or dead ghost pools except fresh Pons curves with active reserve
  if ((liquidityScore < 8 || trades24h < 4) && !intel.routes.ponsCurve.available) {
    return {
      eligible: false,
      zone: 'BLOCKED',
      upsideToAthPct,
      reason:
        trades24h < 4
          ? `Insufficient organic flow (${trades24h} trades) — waiting for active volume.`
          : `Liquidity score ${liquidityScore}/25 too thin (high slippage/loss risk).`,
    }
  }

  // Do not chase extended vertical pumps right at ATH
  if ((chg1h !== null && chg1h > 30 && (intel.ath.nearAth || (drawdown !== null && drawdown > -6))) || (chg1h !== null && chg1h > 55)) {
    return {
      eligible: false,
      zone: 'OVEREXTENDED_TOP',
      upsideToAthPct,
      reason: `Price already pumped +${chg1h?.toFixed(1)}% near ATH peak — wait for pullback.`,
    }
  }

  // Analyze recent candle structure for support stabilization vs falling knife
  const cs = (intel.candles ?? []).filter(c => Number.isFinite(c.priceEth) && c.priceEth > 0)
  let candleLocalDipPct = 0
  let candleBouncingUp = true
  if (cs.length >= 5) {
    const window = cs.slice(-10)
    const cur = window[window.length - 1].priceEth
    const prev = window[window.length - 2].priceEth
    const avgLast3 = window.slice(-3).reduce((sum, c) => sum + c.priceEth, 0) / 3
    const localHigh = Math.max(...window.map(c => c.priceEth))
    const localLow = Math.min(...window.slice(-6).map(c => c.priceEth))
    candleLocalDipPct = localHigh > 0 ? ((cur - localHigh) / localHigh) * 100 : 0
    const offLowPct = localLow > 0 ? ((cur - localLow) / localLow) * 100 : 0
    candleBouncingUp = (cur >= prev * 0.996 && cur >= avgLast3 * 0.995) || offLowPct <= 3.5
  }

  // Avoid heavy sell-dominated bleed unless flow & candle bounce stabilize
  if (buys !== null && sells !== null && sells > buys * 1.8 && (chg1h === null || chg1h < -12) && !candleBouncingUp) {
    return {
      eligible: false,
      zone: 'FALLING_KNIFE',
      upsideToAthPct,
      reason: `Sell pressure dominant (${sells}S vs ${buys}B) & candles not bouncing yet — holding entry.`,
    }
  }

  if (drawdown !== null && drawdown <= -15 && candleBouncingUp) {
    return {
      eligible: true,
      zone: 'DEEP_DIP',
      upsideToAthPct,
      reason: `Deep dip entry (${drawdown.toFixed(1)}% below ATH${upsideToAthPct ? `, +${upsideToAthPct}% upside to ATH` : ''}) · Score ${intel.score.score}/100.`,
    }
  }

  if ((drawdown !== null && drawdown <= -3) || candleLocalDipPct <= -2.5 || (upsideToAthPct !== null && upsideToAthPct >= 5)) {
    if (!candleBouncingUp && chg1h !== null && chg1h < -15) {
      return {
        eligible: false,
        zone: 'FALLING_KNIFE',
        upsideToAthPct,
        reason: `Pullback ${drawdown !== null ? `${drawdown.toFixed(1)}%` : ''} still sliding — awaiting bounce confirmation.`,
      }
    }
    return {
      eligible: true,
      zone: 'PULLBACK_BUY',
      upsideToAthPct,
      reason: `Healthy pullback entry (${drawdown !== null ? `${drawdown.toFixed(1)}%` : 'discounted'} vs ATH) · Score ${intel.score.score}/100.`,
    }
  }

  if (intel.routes.ponsCurve.available || (flowScore >= 12 && candleBouncingUp && (chg1h === null || (chg1h >= -8 && chg1h <= 22)))) {
    return {
      eligible: true,
      zone: 'EARLY_MOMENTUM',
      upsideToAthPct,
      reason: `Healthy early momentum (Flow ${flowScore}/25, Tax 0%) · Score ${intel.score.score}/100.`,
    }
  }

  return {
    eligible: false,
    zone: 'OVEREXTENDED_TOP',
    upsideToAthPct,
    reason: `No ATH discount yet (ATH ${drawdown !== null ? `${drawdown.toFixed(1)}%` : 'nearby'}) — scanning next token.`,
  }
}

export function computeInterceptTargetPrice(
  currentPriceEth: number | null,
  strategy: Pick<AgentStrategyConfig, 'interceptDipPct' | 'customTargetPriceEth'>,
): number | null {
  const custom = Number(strategy.customTargetPriceEth)
  if (strategy.customTargetPriceEth.trim() && Number.isFinite(custom) && custom > 0) {
    return Number(custom.toPrecision(10))
  }
  if (currentPriceEth !== null && Number.isFinite(currentPriceEth) && currentPriceEth > 0) {
    const dip = Math.max(0.5, Math.min(90, Number(strategy.interceptDipPct) || 10))
    return Number((currentPriceEth * (1 - dip / 100)).toPrecision(10))
  }
  return null
}

export function shouldTriggerInterceptOrder(order: ArmedInterceptOrder, livePriceEth: number | null): boolean {
  if (livePriceEth === null || !Number.isFinite(livePriceEth) || livePriceEth <= 0) return false
  if (!Number.isFinite(order.targetPriceEth) || order.targetPriceEth <= 0) return false
  // Allow tiny 5 bps floating tolerance around exact limit target without triggering prematurely
  return livePriceEth <= order.targetPriceEth * 1.0005
}

export function computeL2PaperFee(amountEth: number, gasPriceGwei = 0.02, slippageBps = 50) {
  const amt = Math.max(0, Number(amountEth) || 0)
  const gwei = Math.max(0.001, Number(gasPriceGwei) || 0.02)
  const l2GasFeeEth = Number(((180000 * gwei) / 1e9).toFixed(8))
  const l1BlobFeeEth = 0.000004
  const dexSwapFeeEth = Number((amt * 0.003).toFixed(8))
  // Match WarpdexAggregator on-chain 20 bps (0.20%) fee so Paper PnL mirrors Real #4663 fees
  const aggregatorFeeEth = Number((amt * 0.002).toFixed(8))
  const totalFeeEth = Number((l2GasFeeEth + l1BlobFeeEth + dexSwapFeeEth + aggregatorFeeEth).toFixed(7))
  const slippageImpact = Math.max(1, Math.min(2500, slippageBps)) / 10000
  return {
    gasPriceGwei: gwei,
    l2GasFeeEth,
    l1BlobFeeEth,
    dexSwapFeeEth,
    aggregatorFeeEth,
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
      const simulatedFillImpact = Math.min(fee.slippageImpact, 0.0025)
      const entryPriceEth = Number((basePrice * (1 + simulatedFillImpact)).toFixed(12))
      const pnlPct = Number((-simulatedFillImpact * 100).toFixed(2))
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
  const hardCeilingPct = strategy.targetTpPct * 1.6
  if (pnlPct >= strategy.targetTpPct && (!strategy.holdOnVolumeGrowth || pnlPct >= hardCeilingPct)) {
    return { position: updated, sellReason: `TAKE_PROFIT_+${strategy.targetTpPct}%` }
  }
  if (strategy.slMode === 'TRAILING_PROFIT_ONLY') {
    const antiMinusSl = Math.max(0, Number(strategy.antiMinusSlPct ?? 0))
    // Protect against flash crashes directly to stop loss even after passing trailing activation
    if (antiMinusSl > 0 && pnlPct <= -antiMinusSl) {
      return { position: updated, sellReason: `ANTI_MINUS_SL_-${antiMinusSl}%` }
    }
    const feeSafeMinFloor = Math.max(0.5, Number(strategy.feeBufferPct ?? 1.5))
    const dynamicDrop =
      strategy.holdOnVolumeGrowth && peakPnlPct >= strategy.targetTpPct
        ? Math.min(strategy.trailingFloorDropPct, 4)
        : strategy.trailingFloorDropPct
    const lockFloor = Math.max(feeSafeMinFloor, peakPnlPct - dynamicDrop)
    // In strict No-Minus mode (antiMinusSl === 0), never realize a losing exit on a trailing gap below feeSafeMinFloor
    const allowTrailingLock = pnlPct >= feeSafeMinFloor || (antiMinusSl > 0 && pnlPct >= 0)
    if (peakPnlPct >= strategy.trailingActivationPct && pnlPct <= lockFloor && allowTrailingLock) {
      return { position: updated, sellReason: `TRAILING_LOCK_+${lockFloor.toFixed(1)}%` }
    }
    if (antiMinusSl > 0 && peakPnlPct >= strategy.trailingActivationPct && pnlPct < 0) {
      return { position: updated, sellReason: `ANTI_MINUS_SL_${pnlPct.toFixed(1)}%` }
    }
  } else if (pnlPct <= -Math.abs(strategy.fixedSlPct)) {
    return { position: updated, sellReason: `STOP_LOSS_-${Math.abs(strategy.fixedSlPct)}%` }
  }
  if (pnlPct >= strategy.targetTpPct && !strategy.holdOnVolumeGrowth) {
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

export type SnipeShotCountMode = 'ALL' | 'FIXED' | 'RANDOM'

export interface SnipeShotCountConfig {
  mode: SnipeShotCountMode
  fixedCount: number
  minCount: number
  maxCount: number
}

/** Pick either all armed wallets, a fixed count, or a randomized Min-Max subset of shooter wallets per snipe. */
export function pickShooterWalletsForShot(
  armedWallets: WalletSlot[],
  config?: Partial<SnipeShotCountConfig> | null,
  rng: () => number = Math.random,
): WalletSlot[] {
  const pool = armedWallets.filter(Boolean)
  if (pool.length === 0) return []
  const mode: SnipeShotCountMode = config?.mode ?? 'ALL'
  if (mode === 'ALL') return pool
  if (mode === 'FIXED') {
    const k = Math.max(1, Math.min(pool.length, Math.round(Number(config?.fixedCount) || 1)))
    return pool.slice(0, k)
  }
  const rawMin = Math.round(Number(config?.minCount) || 1)
  const rawMax = Math.round(Number(config?.maxCount) || pool.length)
  const lo = Math.max(1, Math.min(pool.length, Math.min(rawMin, rawMax)))
  const hi = Math.max(lo, Math.min(pool.length, Math.max(rawMin, rawMax)))
  const span = hi - lo + 1
  const r = Math.min(0.999999999, Math.max(0, rng()))
  const targetCount = lo + Math.floor(r * span)
  const shuffled = [...pool]
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.min(0.999999999, Math.max(0, rng())) * (i + 1))
    const tmp = shuffled[i]
    shuffled[i] = shuffled[j]
    shuffled[j] = tmp
  }
  return shuffled.slice(0, targetCount)
}

export interface SmartWalletTokenBrief {
  address: string
  symbol: string
  launchpad: string | null
  imageUrl: string | null
  name?: string
  mcapUsd?: number | null
  volumeUsd?: number | null
  graduated?: boolean
  isTrap?: boolean
}

export interface HistoricalSeriesPoint {
  label: string
  symbol: string
  venue: string
  side?: 'buy' | 'sell'
  valueEth?: number
  cumValueEth?: number
  cumValueUsd: number
  mcapUsd?: number
  volumeUsd?: number
  graduated?: boolean
  isTrap?: boolean
}

export interface SmartCopyTraderProfile {
  address: string
  role: 'COPY_TRADER'
  walletKind?: 'EOA' | 'CONTRACT'
  copyScore: number
  copyGrade: string
  winRatePct: number | null
  roiPct?: number | null
  realizedUsd: number | null
  unrealizedUsd: number | null
  pnlUsd: number | null
  worthUsd: number | null
  worthEth: number | null
  volumeUsd: number | null
  tradeCount: number
  buys: number
  sells: number
  ponsTradesCount: number
  ponsHoldingsCount: number
  venues?: string[]
  isContract: boolean
  lastActive: string | null
  badges: string[]
  riskFlags: string[]
  topTokens: SmartWalletTokenBrief[]
  historicalSeries?: HistoricalSeriesPoint[]
}

export interface SmartPonsDevProfile {
  address: string
  role: 'DEV'
  walletKind?: 'EOA' | 'CONTRACT'
  isContract?: boolean
  devScore: number
  devGrade: string
  verdict: string
  launchCount: number
  healthyCount: number
  graduatedCount: number
  trapCount: number
  venues?: string[]
  bestMcapUsd: number | null
  totalVolumeUsd: number | null
  badges: string[]
  riskFlags: string[]
  tokens: SmartWalletTokenBrief[]
  historicalSeries?: HistoricalSeriesPoint[]
}

export type SmartWalletSnapshot = Partial<Omit<SmartCopyTraderProfile, 'role'>> &
  Partial<Omit<SmartPonsDevProfile, 'role'>> & {
    role?: 'DEV' | 'COPY_TRADER' | 'BOTH'
  }

export interface SavedSmartWallet {
  id: string
  ownerAddress: string
  walletAddress: string
  role: 'DEV' | 'COPY_TRADER' | 'BOTH'
  walletKind: 'EOA' | 'CONTRACT'
  label: string
  score: number
  grade: string
  venues: string[]
  snapshot: SmartWalletSnapshot
  lastScannedAt: string
  updatedAt: string
}

export interface WatchedCopyTrader {
  address: string
  label: string
  addedAt: number
  paused?: boolean
}

export interface CopyTradeSignal {
  id: string
  traderAddress: string
  tokenAddress: string
  symbol?: string
  side: 'buy' | 'sell'
  venue: string
  txHash: string
  blockNumber: number
  ethAmountApprox: number | null
  source: 'COPY_TRADER_SIGNAL'
  status?: 'DETECTED' | 'PAPER_FILLED' | 'EXECUTED_AGGREGATOR' | 'SOLD_AGGREGATOR' | 'VETOED' | 'SKIPPED'
  note?: string
  execTxHash?: string | null
  time?: string
}

export interface CopyTradeConfig {
  mirrorBuys: boolean
  mirrorSells: boolean
  enforceAiSafetyGate: boolean
}

/** Decide whether a detected Copy-Trader swap signal should buy, exit, or be vetoed by rule-based safety gates. */
export function evaluateCopyTradeSignal({
  signal,
  config,
  intel,
  hasOpenPositionForToken = false,
  openPositionsInMode = 0,
  overrideGate = false,
  strategy,
}: {
  signal: Pick<CopyTradeSignal, 'side' | 'tokenAddress'>
  config: CopyTradeConfig
  intel: TokenIntel | null
  hasOpenPositionForToken?: boolean
  openPositionsInMode?: number
  overrideGate?: boolean
  strategy: AgentStrategyConfig
}): { action: 'BUY' | 'SELL' | 'VETOED' | 'SKIP'; reason: string } {
  if (signal.side === 'sell') {
    if (!config.mirrorSells) {
      return { action: 'SKIP', reason: 'Mirror Sells is turned OFF (holding to Strategy TP/SL).' }
    }
    if (!hasOpenPositionForToken) {
      return { action: 'SKIP', reason: 'No matching open position in active mode to mirror exit.' }
    }
    return { action: 'SELL', reason: 'Copied wallet exited — mirroring sell through WarpdexAggregator.' }
  }

  if (!config.mirrorBuys) {
    return { action: 'SKIP', reason: 'Mirror Buys is turned OFF.' }
  }
  if (hasOpenPositionForToken) {
    return { action: 'SKIP', reason: 'Position already open for this token.' }
  }
  if (openPositionsInMode >= 3) {
    return { action: 'SKIP', reason: 'Max 3 active positions in current mode reached.' }
  }
  if (!config.enforceAiSafetyGate) {
    return { action: 'BUY', reason: 'Safety Gate bypassed — routing Copy Buy through WarpdexAggregator.' }
  }
  const gate = evaluateEntryGate(intel, strategy, overrideGate)
  if (!gate.allowed) {
    return { action: 'VETOED', reason: gate.reasons[0] ?? 'Blocked by Tax & Honeypot Safety Gate.' }
  }
  return {
    action: 'BUY',
    reason: `Passed Safety Gate (${intel?.score.score ?? 0}/100 · ${intel?.tax.summary ?? 'Tax Clean'}) — routing via WarpdexAggregator.`,
  }
}

export type AmateurRiskProfileId = 'SAFE' | 'BALANCED' | 'GROWTH'
export type TerminalExperienceMode = 'simple' | 'advanced'

export const AMATEUR_CAPITAL_PRESETS = [0.1, 0.5, 1, 2] as const
export const MIN_PAPER_PRACTICE_TRADES = 2

export interface AmateurRiskProfileSpec {
  id: AmateurRiskProfileId
  label: string
  badge: string
  subtitle: string
  maxConcurrentPositions: number
  dailyDrawdownStopPct: number
  strategy: AgentStrategyConfig
}

export const AMATEUR_RISK_PROFILES: Record<AmateurRiskProfileId, AmateurRiskProfileSpec> = {
  SAFE: {
    id: 'SAFE',
    label: 'Safe Guard',
    badge: 'Low Risk',
    subtitle: 'Strict tax/rug veto, small per-trade size, no-minus floor lock, max 2 open slots.',
    maxConcurrentPositions: 2,
    dailyDrawdownStopPct: 10,
    strategy: {
      preset: 'CUSTOM',
      entryMode: 'INSTANT',
      minAiScore: 76,
      interceptDipPct: 10,
      customTargetPriceEth: '',
      targetTpPct: 25,
      targetMcMultiplier: 1.3,
      slMode: 'TRAILING_PROFIT_ONLY',
      fixedSlPct: 10,
      antiMinusSlPct: 0,
      feeBufferPct: 1.5,
      maxMarginPct: 15,
      buyLowOnly: true,
      trailingActivationPct: 5,
      trailingFloorDropPct: 2.5,
      holdOnVolumeGrowth: false,
      autoSellOnMigrated: true,
      slippageBps: 75,
    },
  },
  BALANCED: {
    id: 'BALANCED',
    label: 'Balanced Autopilot',
    badge: 'Recommended',
    subtitle: 'Automated scan + trailing profit lock (+10%/-7%), up to 3 diversified slots.',
    maxConcurrentPositions: 3,
    dailyDrawdownStopPct: 15,
    strategy: {
      preset: 'PIGGYBACK',
      ...STRATEGY_PRESETS.PIGGYBACK,
      autoSellOnMigrated: true,
      maxMarginPct: 20,
    },
  },
  GROWTH: {
    id: 'GROWTH',
    label: 'Momentum Growth',
    badge: 'Higher Upside',
    subtitle: 'Captures faster moves (+120% TP target), dynamic sizing, up to 4 concurrent slots.',
    maxConcurrentPositions: 4,
    dailyDrawdownStopPct: 22,
    strategy: {
      preset: 'DEV_SELF_LAUNCH',
      ...STRATEGY_PRESETS.DEV_SELF_LAUNCH,
      targetTpPct: 120,
      antiMinusSlPct: 12,
      maxMarginPct: 25,
      slippageBps: 100,
    },
  },
}

/** Return an isolated strategy config for the selected Amateur risk profile. */
export function applyAmateurProfileToStrategy(profileId: AmateurRiskProfileId): AgentStrategyConfig {
  const spec = AMATEUR_RISK_PROFILES[profileId] ?? AMATEUR_RISK_PROFILES.BALANCED
  return { ...spec.strategy }
}

/** Evaluate whether Amateur Autopilot is ready to start in Paper or Real Money mode. */
export function evaluateAmateurRealReadiness({
  execMode,
  paperLocked,
  paperPracticeCount,
  acknowledgedPaperNotice,
  walletConnected,
  unlockedSignerCount,
  capitalEth,
  ethUsd,
  openPositionsCount,
  profileId = 'BALANCED',
  sessionPnlPct = 0,
}: {
  execMode: ExecutionMode
  paperLocked: boolean
  paperPracticeCount: number
  acknowledgedPaperNotice: boolean
  walletConnected: boolean
  unlockedSignerCount: number
  capitalEth: number
  ethUsd: number | null
  openPositionsCount: number
  profileId?: AmateurRiskProfileId
  sessionPnlPct?: number
}): {
  paperVerified: boolean
  paperGatePassed: boolean
  drawdownTripped: boolean
  slotsFull: boolean
  liveSignerReady: boolean
  hasEnoughCapital: boolean
  maxConcurrentPositions: number
  dailyDrawdownStopPct: number
  canStart: boolean
  nextActionHint: string
} {
  const profile = AMATEUR_RISK_PROFILES[profileId] ?? AMATEUR_RISK_PROFILES.BALANCED
  const paperVerified = paperPracticeCount >= MIN_PAPER_PRACTICE_TRADES
  const paperGatePassed = paperVerified || acknowledgedPaperNotice
  const drawdownTripped = Number.isFinite(sessionPnlPct) && sessionPnlPct <= -Math.abs(profile.dailyDrawdownStopPct)
  const slotsFull = openPositionsCount >= profile.maxConcurrentPositions
  const liveSignerReady = unlockedSignerCount > 0
  const minEthRequired = Number((computeMinOrderEth(ethUsd) + GAS_RESERVE_ETH).toFixed(6))
  const hasEnoughCapital = Number(capitalEth) >= minEthRequired

  if (drawdownTripped) {
    return {
      paperVerified,
      paperGatePassed,
      drawdownTripped,
      slotsFull,
      liveSignerReady,
      hasEnoughCapital,
      maxConcurrentPositions: profile.maxConcurrentPositions,
      dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
      canStart: false,
      nextActionHint: `Daily circuit breaker triggered (-${profile.dailyDrawdownStopPct}% drawdown guard). Review results in Paper before resuming.`,
    }
  }

  if (execMode === 'PAPER_REALISTIC') {
    if (paperLocked) {
      return {
        paperVerified,
        paperGatePassed,
        drawdownTripped,
        slotsFull,
        liveSignerReady,
        hasEnoughCapital,
        maxConcurrentPositions: profile.maxConcurrentPositions,
        dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
        canStart: false,
        nextActionHint: 'Connect wallet & set your @username profile to unlock Paper Simulation.',
      }
    }
    if (!hasEnoughCapital) {
      return {
        paperVerified,
        paperGatePassed,
        drawdownTripped,
        slotsFull,
        liveSignerReady,
        hasEnoughCapital,
        maxConcurrentPositions: profile.maxConcurrentPositions,
        dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
        canStart: false,
        nextActionHint: `Set at least ${minEthRequired} ETH Paper capital (e.g. 0.5 ETH or 1 ETH).`,
      }
    }
    return {
      paperVerified,
      paperGatePassed,
      drawdownTripped,
      slotsFull,
      liveSignerReady,
      hasEnoughCapital,
      maxConcurrentPositions: profile.maxConcurrentPositions,
      dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
      canStart: true,
      nextActionHint: `Ready — ${profile.label} will trade up to ${profile.maxConcurrentPositions} slots automatically with zero real ETH spent.`,
    }
  }

  // LIVE_REAL_MONEY checks
  if (!paperGatePassed) {
    return {
      paperVerified,
      paperGatePassed,
      drawdownTripped,
      slotsFull,
      liveSignerReady,
      hasEnoughCapital,
      maxConcurrentPositions: profile.maxConcurrentPositions,
      dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
      canStart: false,
      nextActionHint: `Complete at least ${MIN_PAPER_PRACTICE_TRADES} Paper Simulation trades (or confirm risk acknowledgement) before Live Autopilot.`,
    }
  }
  if (!walletConnected && !liveSignerReady) {
    return {
      paperVerified,
      paperGatePassed,
      drawdownTripped,
      slotsFull,
      liveSignerReady,
      hasEnoughCapital,
      maxConcurrentPositions: profile.maxConcurrentPositions,
      dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
      canStart: false,
      nextActionHint: 'Connect your EVM wallet or unlock a Session Bot Wallet first.',
    }
  }
  if (!hasEnoughCapital) {
    return {
      paperVerified,
      paperGatePassed,
      drawdownTripped,
      slotsFull,
      liveSignerReady,
      hasEnoughCapital,
      maxConcurrentPositions: profile.maxConcurrentPositions,
      dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
      canStart: false,
      nextActionHint: `Fund at least ${minEthRequired} ETH in your active wallet / Session Bot Wallet before starting.`,
    }
  }
  return {
    paperVerified,
    paperGatePassed,
    drawdownTripped,
    slotsFull,
    liveSignerReady,
    hasEnoughCapital,
    maxConcurrentPositions: profile.maxConcurrentPositions,
    dailyDrawdownStopPct: profile.dailyDrawdownStopPct,
    canStart: true,
    nextActionHint: liveSignerReady
      ? `Full-Auto Session Signer ready — ${profile.label} executes hands-free with strict anti-rug veto.`
      : 'Wallet connected — create or unlock a Session Bot Wallet for hands-free autopilot without pop-ups.',
  }
}

export interface BalanceHistoryPoint {
  label: string
  equityEth: number
  deltaEth: number
  timestamp: number
}

export interface BalanceHistorySummary {
  startEth: number
  peakEth: number
  lowEth: number
  currentEth: number
  netChangeEth: number
  netChangePct: number
  points: BalanceHistoryPoint[]
}

/** Reconstruct chronological balance history from starting capital, closed trades, and live mark equity. */
export function buildAmateurBalanceHistorySeries({
  startCapitalEth,
  closedTrades,
  currentEquityEth,
  execMode,
}: {
  startCapitalEth: number
  closedTrades: ClosedTrade[]
  currentEquityEth: number
  execMode: ExecutionMode
}): BalanceHistorySummary {
  const safeCurrent = Number(Math.max(0, Number.isFinite(currentEquityEth) ? currentEquityEth : 0).toFixed(6))
  const modeTrades = closedTrades
    .filter(t => t.mode === execMode)
    .slice()
    .sort((a, b) => a.closedAt - b.closedAt)
  const realizedTotal = modeTrades.reduce((s, t) => s + (Number(t.netPnlEth) || 0), 0)
  const inferredStart =
    startCapitalEth > 0
      ? startCapitalEth
      : Math.max(0, safeCurrent - realizedTotal)
  const startEth = Number(Math.max(0, Number.isFinite(inferredStart) ? inferredStart : 0).toFixed(6))

  const points: BalanceHistoryPoint[] = [
    {
      label: 'Start',
      equityEth: startEth,
      deltaEth: 0,
      timestamp: modeTrades[0]?.closedAt ? modeTrades[0].closedAt - 1000 : Date.now() - 60_000,
    },
  ]

  let running = startEth
  for (const t of modeTrades.slice(-30)) {
    const delta = Number(t.netPnlEth) || 0
    running = Number(Math.max(0, running + delta).toFixed(6))
    points.push({
      label: `$${t.symbol}`,
      equityEth: running,
      deltaEth: Number(delta.toFixed(6)),
      timestamp: t.closedAt,
    })
  }

  points.push({
    label: 'Live',
    equityEth: safeCurrent,
    deltaEth: Number((safeCurrent - running).toFixed(6)),
    timestamp: Date.now(),
  })

  let peakEth = startEth
  let lowEth = startEth
  for (const pt of points) {
    if (pt.equityEth > peakEth) peakEth = pt.equityEth
    if (pt.equityEth < lowEth) lowEth = pt.equityEth
  }
  const netChangeEth = Number((safeCurrent - startEth).toFixed(6))
  const netChangePct = startEth > 0 ? Number(((netChangeEth / startEth) * 100).toFixed(2)) : 0

  return {
    startEth,
    peakEth: Number(peakEth.toFixed(6)),
    lowEth: Number(lowEth.toFixed(6)),
    currentEth: safeCurrent,
    netChangeEth,
    netChangePct,
    points,
  }
}

export type FleetWalletSecurityState =
  | 'READY_AUTO'
  | 'READY_METAMASK'
  | 'PAPER_ARMED'
  | 'LOCKED_PK'
  | 'LOW_GAS'
  | 'DISABLED'

export interface FleetWalletSecurityRow {
  id: string
  label: string
  address: string
  enabled: boolean
  isPrimary: boolean
  status: FleetWalletSecurityState
  rawBalEth: number
  spendableEth: number
}

/** Audit every configured wallet slot against mode permissions, unlocked signers, and gas reserves. */
export function inspectFleetSecurityStatus({
  wallets,
  execMode,
  walletConnected,
  walletBalances,
  unlockedAddresses,
  ethUsd,
  paperBalanceEth = 0,
}: {
  wallets: WalletSlot[]
  execMode: ExecutionMode
  walletConnected: boolean
  walletBalances: Record<string, string>
  unlockedAddresses: string[]
  ethUsd: number | null
  paperBalanceEth?: number
}): {
  enabledCount: number
  armedSignerCount: number
  lockedBotCount: number
  lowGasCount: number
  totalSpendableEth: number
  rows: FleetWalletSecurityRow[]
} {
  const unlockedSet = new Set(unlockedAddresses.map(a => a.toLowerCase()))
  const minEthRequired = Number((computeMinOrderEth(ethUsd) + GAS_RESERVE_ETH).toFixed(6))
  let enabledCount = 0
  let armedSignerCount = 0
  let lockedBotCount = 0
  let lowGasCount = 0
  let totalSpendableEth = 0

  const rows: FleetWalletSecurityRow[] = wallets.slice(0, MAX_FLEET_WALLETS).map(slot => {
    const addrLower = slot.address.toLowerCase()
    const rawBalEth = Number(walletBalances[addrLower] ?? 0) || 0
    const spendableEth =
      execMode === 'PAPER_REALISTIC'
        ? Math.max(0, Number((Number(slot.amountEth) || 0).toFixed(6)))
        : Math.max(0, Number((rawBalEth - GAS_RESERVE_ETH).toFixed(6)))

    if (!slot.enabled) {
      return {
        id: slot.id,
        label: slot.label,
        address: slot.address,
        enabled: false,
        isPrimary: Boolean(slot.isPrimary),
        status: 'DISABLED',
        rawBalEth,
        spendableEth: 0,
      }
    }

    enabledCount += 1
    if (execMode === 'PAPER_REALISTIC') {
      armedSignerCount += 1
      totalSpendableEth = Number(Math.max(totalSpendableEth, Math.max(0, paperBalanceEth - GAS_RESERVE_ETH)).toFixed(6))
      return {
        id: slot.id,
        label: slot.label,
        address: slot.address,
        enabled: true,
        isPrimary: Boolean(slot.isPrimary),
        status: 'PAPER_ARMED',
        rawBalEth: paperBalanceEth,
        spendableEth,
      }
    }

    const hasLocalPk = unlockedSet.has(addrLower)
    if (!slot.isPrimary && !hasLocalPk) {
      lockedBotCount += 1
      return {
        id: slot.id,
        label: slot.label,
        address: slot.address,
        enabled: true,
        isPrimary: false,
        status: 'LOCKED_PK',
        rawBalEth,
        spendableEth: 0,
      }
    }

    if (slot.isPrimary && !walletConnected && !hasLocalPk) {
      lockedBotCount += 1
      return {
        id: slot.id,
        label: slot.label,
        address: slot.address,
        enabled: true,
        isPrimary: true,
        status: 'LOCKED_PK',
        rawBalEth,
        spendableEth: 0,
      }
    }

    if (rawBalEth < minEthRequired) {
      lowGasCount += 1
      return {
        id: slot.id,
        label: slot.label,
        address: slot.address,
        enabled: true,
        isPrimary: Boolean(slot.isPrimary),
        status: 'LOW_GAS',
        rawBalEth,
        spendableEth,
      }
    }

    totalSpendableEth = Number((totalSpendableEth + spendableEth).toFixed(6))
    if (hasLocalPk) {
      armedSignerCount += 1
      return {
        id: slot.id,
        label: slot.label,
        address: slot.address,
        enabled: true,
        isPrimary: Boolean(slot.isPrimary),
        status: 'READY_AUTO',
        rawBalEth,
        spendableEth,
      }
    }

    return {
      id: slot.id,
      label: slot.label,
      address: slot.address,
      enabled: true,
      isPrimary: true,
      status: 'READY_METAMASK',
      rawBalEth,
      spendableEth,
    }
  })

  return {
    enabledCount,
    armedSignerCount,
    lockedBotCount,
    lowGasCount,
    totalSpendableEth,
    rows,
  }
}

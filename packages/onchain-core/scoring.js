import { ROBINHOOD_CONTRACTS, ROBINHOOD_TOPICS } from './contracts.js'

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
const addr = v => (typeof v === 'string' && /^0x[0-9a-f]{40}$/i.test(v) ? v.toLowerCase() : null)

/** Compute current vs ATH metrics without inventing missing fields. */
export function computeAthMetrics({
  priceEth = null,
  priceUsd = null,
  mcapEth = null,
  mcapUsd = null,
  athEth = null,
  athMarketCapUsd = null,
  ethUsd = null,
}) {
  const curPrice = num(priceEth)
  const athPrice = num(athEth)
  const curMcapEth = num(mcapEth)
  const effectiveAth = curPrice !== null && athPrice !== null ? Math.max(curPrice, athPrice) : athPrice

  const athPriceUsd = effectiveAth !== null && num(ethUsd) !== null ? Number((effectiveAth * ethUsd).toFixed(10)) : null
  const derivedAthMcapUsd =
    num(athMarketCapUsd) !== null
      ? athMarketCapUsd
      : curPrice !== null && curPrice > 0 && num(mcapUsd) !== null && effectiveAth !== null
        ? Number((mcapUsd * (effectiveAth / curPrice)).toFixed(2))
        : curMcapEth !== null && curPrice !== null && curPrice > 0 && effectiveAth !== null && num(ethUsd) !== null
          ? Number((curMcapEth * (effectiveAth / curPrice) * ethUsd).toFixed(2))
          : null

  const drawdownFromAthPct =
    curPrice !== null && curPrice > 0 && effectiveAth !== null && effectiveAth > 0
      ? Number((((curPrice - effectiveAth) / effectiveAth) * 100).toFixed(2))
      : null

  const multiplierToAth =
    curPrice !== null && curPrice > 0 && effectiveAth !== null && effectiveAth > 0
      ? Number((effectiveAth / curPrice).toFixed(2))
      : null

  return {
    currentPriceEth: curPrice,
    currentPriceUsd: num(priceUsd),
    currentMcapUsd: num(mcapUsd),
    athPriceEth: effectiveAth,
    athPriceUsd,
    athMarketCapUsd: derivedAthMcapUsd,
    drawdownFromAthPct,
    multiplierToAth,
    nearAth: drawdownFromAthPct !== null ? drawdownFromAthPct >= -15 : false,
  }
}

/** Deterministic 0-100 token quality & snipeability score from verified on-chain + market signals. */
export function scoreTokenIntel({
  hasBytecode = false,
  taxInfo = null,
  mcapUsd = null,
  ponsCurve = null,
  metaRouterAvailable = false,
  directPoolAvailable = false,
  buys24h = null,
  sells24h = null,
  trades24h = null,
  holders = null,
  change1hPercent = null,
  athMetrics = null,
}) {
  const riskFlags = []

  // 1. Contract & Tax Safety (0..30)
  let safety = 0
  if (hasBytecode) safety += 10
  else riskFlags.push('Contract bytecode unavailable')

  const isPaused = taxInfo?.paused === true
  const isClosed = taxInfo?.tradingClosed === true
  const isSellBlocked = taxInfo?.sellBlocked === true
  if (hasBytecode && !isPaused && !isClosed && !isSellBlocked) safety += 10
  else if (isSellBlocked) riskFlags.push('Honeypot risk: Sell route unavailable')
  else if (isPaused || isClosed) riskFlags.push('Trading paused or not open')

  const buyTax = num(taxInfo?.buyTaxPct) ?? 0
  const sellTax = num(taxInfo?.sellTaxPct) ?? 0
  const maxTax = Math.max(buyTax, sellTax)
  const totalTax = buyTax + sellTax
  const taxUnverified = Boolean(taxInfo?.taxUnverified)
  if (hasBytecode) {
    if (isSellBlocked || maxTax > 15 || totalTax > 20) {
      riskFlags.push(`High tax / trap risk (${buyTax}%/${sellTax}%)`)
    } else if (taxUnverified) {
      safety += 3
      riskFlags.push('Tax verification incomplete (RPC slow)')
    } else if (maxTax <= 2 && totalTax <= 4) safety += 10
    else if (maxTax <= 5 && totalTax <= 8) safety += 6
    else {
      safety += 2
      riskFlags.push(`Elevated tax (${buyTax}%/${sellTax}%)`)
    }
  }

  // 2. Liquidity & Route Depth (0..25)
  let liquidity = 0
  const hasRoute = metaRouterAvailable || Boolean(ponsCurve) || directPoolAvailable
  if (hasRoute) liquidity += 10
  else riskFlags.push('No active liquidity route detected')

  const capVal = num(mcapUsd) ?? 0
  const curveEth = num(ponsCurve?.ethReserve) ?? 0
  if (capVal >= 100000 || curveEth >= 3) liquidity += 15
  else if (capVal >= 25000 || curveEth >= 1) liquidity += 11
  else if (capVal >= 5000 || curveEth >= 0.25) liquidity += 7
  else if (hasRoute) liquidity += 3

  // 3. Order Flow & Holder Participation (0..25)
  let flow = 0
  const buys = num(buys24h) ?? 0
  const sells = num(sells24h) ?? 0
  const totalBs = buys + sells
  const trades = num(trades24h) ?? totalBs
  if (trades >= 100) flow += 10
  else if (trades >= 25) flow += 7
  else if (trades >= 5) flow += 4

  if (totalBs > 0) {
    const buyRatio = buys / totalBs
    if (buys >= 8 && sells === 0) {
      flow = 0
      riskFlags.push('Zero verified sells despite active buys (honeypot caution)')
    } else if (totalBs >= 15 && sells > buys * 2.0) {
      flow = Math.min(flow, 2)
      riskFlags.push(`Extreme sell pressure (${buys}B/${sells}S)`)
    } else if (buyRatio >= 0.52) flow += 8
    else if (buyRatio >= 0.4) flow += 5
    else {
      flow += 2
      riskFlags.push('Sell-heavy order flow')
    }
  }

  const holderCount = num(holders) ?? 0
  if (holderCount >= 100) flow += 7
  else if (holderCount >= 25) flow += 5
  else if (holderCount >= 5) flow += 2

  // 4. Momentum & ATH Room (0..20)
  let momentum = 0
  const ch1h = num(change1hPercent)
  if (ch1h !== null) {
    if (ch1h >= 5 && ch1h <= 250) momentum += 12
    else if (ch1h > 250) momentum += 9
    else if (ch1h >= -15) momentum += 6
    else momentum += 2
  } else if (hasRoute) {
    momentum += 6
  }

  const dd = num(athMetrics?.drawdownFromAthPct)
  if (dd !== null) {
    if (dd >= -35 && dd <= -5) momentum += 8
    else if (dd > -5) momentum += 6
    else if (dd >= -65) momentum += 4
    else momentum += 2
  } else if (hasRoute) {
    momentum += 5
  }

  const rawTotal = clamp(Math.round(safety + liquidity + flow + momentum), 0, 100)
  const isZeroSellSuspicious = buys >= 8 && sells === 0
  const isHardF = isPaused || isClosed || isSellBlocked || maxTax > 15 || totalTax > 20 || !hasBytecode
  const total = isHardF
    ? clamp(Math.min(rawTotal, 24), 0, 24)
    : maxTax > 4 || totalTax > 6 || isZeroSellSuspicious || (totalBs >= 15 && sells > buys * 2.0)
      ? Math.min(rawTotal, 54)
      : rawTotal
  const grade =
    isHardF
      ? 'F'
      : total >= 80
        ? 'A'
        : total >= 64
          ? 'B'
          : total >= 46
            ? 'C'
            : total >= 30
              ? 'D'
              : 'F'

  const verdict =
    grade === 'A'
      ? 'Strong Setup'
      : grade === 'B'
        ? 'Tradable'
        : grade === 'C'
          ? 'Speculative'
          : 'High Risk'

  const availableRoutes = [
    ...(metaRouterAvailable ? ['meta_router'] : []),
    ...(ponsCurve ? ['pons_curve'] : []),
    ...(directPoolAvailable ? ['direct_v3'] : []),
  ]

  return {
    score: total,
    grade,
    verdict,
    riskFlags,
    breakdown: {
      safety: clamp(Math.round(safety), 0, 30),
      liquidity: clamp(Math.round(liquidity), 0, 25),
      flow: clamp(Math.round(flow), 0, 25),
      momentum: clamp(Math.round(momentum), 0, 20),
    },
    availableRoutes,
  }
}

/** Realistic Robinhood L2 paper execution fee estimate using live gas + Arbitrum L1 blob cost + pool fee. */
export function computePaperExecutionFee({ amountEth, gasPriceGwei = 0.02, slippageBps = 50, feeBps = 30 }) {
  const amt = Math.max(0, Number(amountEth) || 0)
  const gwei = Math.max(0.001, Number(gasPriceGwei) || 0.02)
  const l2GasFeeEth = Number(((180000 * gwei) / 1e9).toFixed(8))
  const l1BlobFeeEth = 0.000004
  const dexSwapFeeEth = Number(((amt * feeBps) / 10000).toFixed(8))
  const totalFeeEth = Number((l2GasFeeEth + l1BlobFeeEth + dexSwapFeeEth).toFixed(7))
  const slippageRatio = clamp(Number(slippageBps) || 50, 1, 2000) / 10000
  return {
    gasPriceGwei: gwei,
    l2GasFeeEth,
    l1BlobFeeEth,
    dexSwapFeeEth,
    totalFeeEth,
    slippageRatio,
    netCostEth: Number((amt + totalFeeEth).toFixed(7)),
  }
}

/** Extract dev launches, Pons curve deployments, and new DEX pools from a block + receipts. */
export function extractDevLaunchesFromBlock({
  blockNumber,
  transactions = [],
  receiptsByHash = new Map(),
  watchDevs = [],
  watchContracts = [ROBINHOOD_CONTRACTS.ponsFactory, ROBINHOOD_CONTRACTS.ponsRouter],
  ignoreTokens = [
    '0x0000000000000000000000000000000000000000',
    ROBINHOOD_CONTRACTS.native,
    ROBINHOOD_CONTRACTS.weth,
    ROBINHOOD_CONTRACTS.usdg,
    ROBINHOOD_CONTRACTS.v3Router02,
    ROBINHOOD_CONTRACTS.universalRouter,
    ROBINHOOD_CONTRACTS.v3Factory,
    ROBINHOOD_CONTRACTS.v4PoolManager,
    ROBINHOOD_CONTRACTS.ponsFactory,
    ROBINHOOD_CONTRACTS.ponsRouter,
    ROBINHOOD_CONTRACTS.ponsV2Hook,
  ],
}) {
  const devs = [...new Set(watchDevs.map(addr).filter(Boolean))]
  const devSet = new Set(devs)
  const factorySet = new Set(watchContracts.map(addr).filter(Boolean))
  const ignoredBase = new Set(ignoreTokens.map(addr).filter(Boolean))
  const alerts = []

  for (const tx of transactions) {
    const hash = typeof tx?.hash === 'string' ? tx.hash.toLowerCase() : null
    if (!hash) continue
    const from = addr(tx.from)
    const to = addr(tx.to)
    let matchedDev = from && devSet.has(from) ? from : null
    let triggerSource = matchedDev ? 'DIRECT_DEV_TX' : null

    if (!matchedDev && to && factorySet.has(to) && typeof tx.input === 'string' && tx.input.length > 10) {
      const inputLow = tx.input.toLowerCase()
      const embedded = devs.find(d => inputLow.includes(d.slice(2)))
      if (embedded) {
        matchedDev = embedded
        triggerSource = 'RELAYER_LAUNCHPAD'
      }
    }

    const receipt = receiptsByHash.get(hash)
    if (!receipt || !Array.isArray(receipt.logs)) continue

    if (!matchedDev) {
      for (const log of receipt.logs) {
        const topicsLow = (log.topics || []).map(t => String(t).toLowerCase())
        const dataLow = String(log.data || '').toLowerCase()
        const blob = topicsLow.join(' ') + ' ' + dataLow
        const embedded = devs.find(d => blob.includes(d.slice(2)))
        if (embedded) {
          matchedDev = embedded
          triggerSource = 'LOG_EVENT_MATCH'
          break
        }
      }
    }

    if (!matchedDev) continue

    const ponsLaunches = []
    const tokenCandidates = []
    const ignored = new Set([...ignoredBase, matchedDev])

    for (const log of receipt.logs) {
      const topic0 = String(log.topics?.[0] || '').toLowerCase()
      const logAddr = addr(log.address)
      if (topic0 === ROBINHOOD_TOPICS.ponsTokenLaunched && log.topics?.length >= 3) {
        const tokenAddress = addr('0x' + String(log.topics[1]).slice(-40))
        const curveAddress = addr('0x' + String(log.topics[2]).slice(-40))
        if (curveAddress) ignored.add(curveAddress)
        if (tokenAddress && !ignored.has(tokenAddress)) {
          ponsLaunches.push({ tokenAddress, curveAddress })
          if (!tokenCandidates.includes(tokenAddress)) tokenCandidates.push(tokenAddress)
        }
      } else if (topic0 === ROBINHOOD_TOPICS.erc20Transfer && log.topics?.length >= 2) {
        const sender = addr('0x' + String(log.topics[1]).slice(-40))
        if (sender === '0x0000000000000000000000000000000000000000' && logAddr && !ignored.has(logAddr)) {
          if (!tokenCandidates.includes(logAddr)) tokenCandidates.push(logAddr)
        }
      } else if (
        (topic0 === ROBINHOOD_TOPICS.uniswapV2PairCreated || topic0 === ROBINHOOD_TOPICS.uniswapV3PoolCreated) &&
        log.topics?.length >= 3
      ) {
        for (const tp of [log.topics[1], log.topics[2]]) {
          const cand = addr('0x' + String(tp).slice(-40))
          if (cand && !ignored.has(cand) && !tokenCandidates.includes(cand)) tokenCandidates.push(cand)
        }
      } else if (topic0 === ROBINHOOD_TOPICS.uniswapV4Initialize && log.topics?.length >= 4) {
        for (const tp of [log.topics[2], log.topics[3]]) {
          const cand = addr('0x' + String(tp).slice(-40))
          if (cand && !ignored.has(cand) && !tokenCandidates.includes(cand)) tokenCandidates.push(cand)
        }
      }
    }

    if (!to && receipt.contractAddress) {
      const deployedAddr = addr(receipt.contractAddress)
      if (deployedAddr && !ignored.has(deployedAddr) && !tokenCandidates.includes(deployedAddr)) {
        tokenCandidates.push(deployedAddr)
      }
    }

    if (tokenCandidates.length === 0) {
      for (const log of receipt.logs) {
        const logAddr = addr(log.address)
        if (!logAddr || !factorySet.has(logAddr)) continue
        for (const tp of (log.topics || []).slice(1)) {
          const cand = addr('0x' + String(tp).slice(-40))
          if (cand && !ignored.has(cand) && !tokenCandidates.includes(cand)) tokenCandidates.push(cand)
        }
      }
    }

    if (tokenCandidates.length > 0 || ponsLaunches.length > 0) {
      alerts.push({
        id: `${hash}:${tokenCandidates[0] || ponsLaunches[0]?.tokenAddress}`,
        devAddress: matchedDev,
        tokenAddress: ponsLaunches[0]?.tokenAddress || tokenCandidates[0],
        curveAddress: ponsLaunches[0]?.curveAddress || null,
        tokenCandidates,
        ponsLaunches,
        venue: ponsLaunches.length > 0 ? 'pons' : to && factorySet.has(to) ? 'launchpad' : 'contract',
        txHash: hash,
        blockNumber,
        triggerSource,
      })
    }
  }

  return alerts
}

/** Score a Robinhood Chain (#4663) trader wallet across all launchpads & DEXs for Copy-Trade eligibility (0-100). */
export function analyzeTraderProfileForCopy({
  address: rawAddress,
  portfolio = null,
  leaderboardRow = null,
  isContract = null,
}) {
  const walletAddress = addr(rawAddress ?? portfolio?.address ?? leaderboardRow?.address)
  if (!walletAddress) return null

  const holdings = Array.isArray(portfolio?.holdings) ? portfolio.holdings : []
  const trades = Array.isArray(portfolio?.trades) ? portfolio.trades : []
  const valuedHoldings = holdings.filter(h => num(h.pnlUsd) !== null)
  const winningHoldings = valuedHoldings.filter(h => Number(h.pnlUsd) > 0)

  const buys = num(portfolio?.buys) ?? num(leaderboardRow?.buys) ?? trades.filter(t => t.side === 'buy').length
  const sells = num(portfolio?.sells) ?? num(leaderboardRow?.sells) ?? trades.filter(t => t.side === 'sell').length
  const tradeCount = num(portfolio?.tradeCount) ?? num(leaderboardRow?.trades) ?? buys + sells

  const pnlUsd = num(portfolio?.pnlUsd)
  const realizedUsd = num(portfolio?.realizedUsd)
  const unrealizedUsd = num(portfolio?.unrealizedUsd)
  const volumeUsd = num(portfolio?.volumeUsd) ?? num(leaderboardRow?.volumeUsd)
  const worthUsd = num(portfolio?.holdingsUsd) ?? num(leaderboardRow?.worthUsd)
  const worthEth = num(portfolio?.holdingsEth) ?? num(leaderboardRow?.worthEth)
  const ethUsd = num(portfolio?.ethUsd) ?? 1450

  const ponsHoldings = holdings.filter(h => h.launchpad === 'pons')
  const ponsTrades = trades.filter(t => t.launchpad === 'pons')
  const ponsActivityCount = ponsHoldings.length + ponsTrades.length

  const venueSet = new Set()
  for (const row of [...holdings, ...trades, ...(leaderboardRow?.top ?? [])]) {
    if (typeof row?.launchpad === 'string' && row.launchpad.trim()) {
      venueSet.add(row.launchpad.trim().toLowerCase())
    }
  }
  const venues = [...venueSet]

  const winRatePct =
    valuedHoldings.length > 0 ? Number(((winningHoldings.length / valuedHoldings.length) * 100).toFixed(1)) : null
  const walletIsContract = isContract !== null ? Boolean(isContract) : Boolean(portfolio?.isContract)
  const walletKind = walletIsContract ? 'CONTRACT' : 'EOA'

  const effectivePnl = realizedUsd ?? pnlUsd
  const roiPct =
    effectivePnl !== null && volumeUsd !== null && volumeUsd > 0
      ? Number(((effectivePnl / volumeUsd) * 100).toFixed(2))
      : null

  let score = 38
  const badges = [walletKind === 'EOA' ? 'EOA Wallet' : 'Contract']
  const riskFlags = []

  // 1. Profit realization & ROI efficiency (up to +36)
  if (effectivePnl !== null) {
    if (effectivePnl >= 1000) {
      score += 26
      badges.push('High Profit')
    } else if (effectivePnl >= 100) {
      score += 18
      badges.push('Profitable')
    } else if (effectivePnl > 0) {
      score += 11
      badges.push('Net Positive')
    } else if (effectivePnl < -250) {
      score -= 18
      riskFlags.push('Negative Realized PnL')
    } else if (effectivePnl < 0) {
      score -= 8
    }
  }
  if (roiPct !== null) {
    if (roiPct >= 5) score += 8
    else if (roiPct <= -10) score -= 8
  }

  // 2. Win consistency across valued tokens (up to +18)
  if (winRatePct !== null) {
    if (winRatePct >= 65 && valuedHoldings.length >= 2) {
      score += 18
      badges.push(`${winRatePct}% Win Rate`)
    } else if (winRatePct >= 50) {
      score += 10
    } else if (winRatePct < 25 && valuedHoldings.length >= 3) {
      score -= 10
      riskFlags.push('Low Hit Rate')
    }
  }

  // 3. Multi-venue activity, two-way exit discipline & EOA vs Contract tuning
  if (ponsActivityCount >= 3) {
    score += 8
    badges.push('Pons Native')
  } else if (venues.length >= 2) {
    score += 6
    badges.push('Multi-DEX')
  }
  if (buys >= 3 && sells >= 2) {
    score += 7
    badges.push('Two-Way Exit')
  } else if (buys >= 8 && sells === 0) {
    score -= 7
    riskFlags.push('Rarely Realizes Sells')
  }
  if ((volumeUsd ?? 0) >= 5000) {
    score += 5
    badges.push('High Volume')
  }
  if (walletIsContract) {
    score -= 22
    riskFlags.push('Smart Contract / Bot (Non-EOA)')
  }

  const copyScore = clamp(Math.round(score), 0, 100)
  const copyGrade = copyScore >= 80 ? 'A' : copyScore >= 64 ? 'B' : copyScore >= 46 ? 'C' : copyScore >= 30 ? 'D' : 'F'

  const topTokenMap = new Map()
  for (const row of [...holdings, ...(leaderboardRow?.top ?? [])]) {
    const tAddr = addr(row?.address)
    if (!tAddr || topTokenMap.has(tAddr)) continue
    topTokenMap.set(tAddr, {
      address: tAddr,
      symbol: row.symbol || tAddr.slice(0, 6),
      launchpad: row.launchpad ?? null,
      imageUrl: row.imageUrl ?? null,
    })
    if (topTokenMap.size >= 4) break
  }

  // Chronological trade cashflow curve for Historical Chart (oldest -> newest)
  const chronologicalTrades = [...trades]
    .filter(t => t && (t.side === 'buy' || t.side === 'sell') && num(t.baseEth) !== null)
    .sort((a, b) => Date.parse(a.at || '') - Date.parse(b.at || ''))
    .slice(-24)
  let runningEth = 0
  const historicalSeries = chronologicalTrades.map((t, idx) => {
    const base = Number(t.baseEth) || 0
    const deltaEth = t.side === 'sell' ? base : -base
    runningEth = Number((runningEth + deltaEth).toFixed(6))
    const d = t.at ? new Date(t.at) : null
    const label = d && !Number.isNaN(d.getTime())
      ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : `#${idx + 1}`
    return {
      label,
      symbol: t.symbol || 'TOKEN',
      venue: t.launchpad || 'dex',
      side: t.side,
      valueEth: Number(deltaEth.toFixed(6)),
      cumValueEth: runningEth,
      cumValueUsd: Number((runningEth * ethUsd).toFixed(2)),
    }
  })

  return {
    address: walletAddress,
    role: 'COPY_TRADER',
    walletKind,
    isContract: walletIsContract,
    copyScore,
    copyGrade,
    winRatePct,
    roiPct,
    realizedUsd,
    unrealizedUsd,
    pnlUsd,
    worthUsd,
    worthEth,
    volumeUsd,
    tradeCount,
    buys,
    sells,
    ponsTradesCount: ponsTrades.length,
    ponsHoldingsCount: ponsHoldings.length,
    venues,
    lastActive: portfolio?.lastActive ?? leaderboardRow?.lastActive ?? null,
    badges: badges.slice(0, 4),
    riskFlags,
    topTokens: [...topTokenMap.values()],
    historicalSeries,
  }
}

/** Evaluate a Pons / Multi-DEX creator wallet across all tokens it deployed (0-100 Dev Trust Score). */
export function analyzePonsDevProfile({ devAddress: rawDev, launchedTokens = [], isContract = null }) {
  const devAddress = addr(rawDev)
  if (!devAddress || !Array.isArray(launchedTokens) || launchedTokens.length === 0) return null

  let healthyCount = 0
  let trapCount = 0
  let graduatedCount = 0
  let totalVolumeUsd = 0
  let bestMcapUsd = 0
  const venueSet = new Set()
  const badges = []
  const riskFlags = []

  const normalizedTokens = launchedTokens.slice(0, 12).map(t => {
    const scoreVal = num(t.score) ?? null
    const mcap = num(t.mcapUsd) ?? 0
    const vol = num(t.volumeUsd) ?? 0
    const venue = typeof t.launchpad === 'string' && t.launchpad.trim() ? t.launchpad.trim().toLowerCase() : 'pons'
    venueSet.add(venue)
    const buys = num(t.buys24h)
    const sells = num(t.sells24h)
    const dumpOrDead = buys !== null && sells !== null && ((buys >= 8 && sells === 0) || (buys + sells >= 15 && sells > buys * 2.5))
    const isTrap = Boolean(t.isTrap || t.grade === 'F' || (scoreVal !== null && scoreVal < 35) || dumpOrDead)
    const isGraduated = Boolean(t.graduated || t.directPoolAvailable || (venue !== 'pons' && venue !== ''))
    if (isTrap) trapCount += 1
    else healthyCount += 1
    if (isGraduated) graduatedCount += 1
    totalVolumeUsd += vol
    if (mcap > bestMcapUsd) bestMcapUsd = mcap
    return {
      address: addr(t.address) || t.address,
      symbol: t.symbol || 'TOKEN',
      name: t.name || t.symbol || 'Token',
      launchpad: venue,
      imageUrl: t.imageUrl ?? null,
      mcapUsd: num(t.mcapUsd),
      volumeUsd: num(t.volumeUsd),
      score: scoreVal,
      grade: t.grade ?? null,
      graduated: isGraduated,
      isTrap,
    }
  })

  const venues = [...venueSet]
  const walletIsContract = Boolean(isContract)
  const walletKind = walletIsContract ? 'CONTRACT' : 'EOA'

  let score = 45
  score += Math.min(26, healthyCount * 12)
  score += Math.min(18, graduatedCount * 12)
  score -= Math.min(45, trapCount * 25)
  if (bestMcapUsd >= 100_000) {
    score += 12
    badges.push('$100K+ MCap Launch')
  } else if (bestMcapUsd >= 25_000) {
    score += 6
    badges.push('$25K+ MCap Launch')
  }
  if (venues.includes('pons')) badges.push('Pons Launch')
  if (venues.some(v => v !== 'pons')) badges.push(venues.find(v => v !== 'pons')?.toUpperCase() || 'DEX')
  if (graduatedCount > 0) badges.push('Pool Active')
  if (healthyCount >= 2 && trapCount === 0 && !walletIsContract) badges.push('Clean Track Record')
  if (trapCount > 0) riskFlags.push(`${trapCount} flagged/low-score token(s)`)

  if (walletIsContract) {
    score -= 20
    badges.unshift('Contract / Factory')
    riskFlags.push('Contract or Factory deployer (non-EOA)')
  } else {
    badges.unshift('EOA Dev')
  }

  const devScore = clamp(Math.round(score), 0, 100)
  const devGrade = devScore >= 80 ? 'A' : devScore >= 64 ? 'B' : devScore >= 46 ? 'C' : devScore >= 30 ? 'D' : 'F'
  const verdict = walletIsContract
    ? 'Contract / Factory'
    : trapCount > 0
      ? 'Caution Deployer'
      : devScore >= 75
        ? 'Verified EOA Builder'
        : devScore >= 55
          ? 'Active Dev EOA'
          : 'Early Dev EOA'

  let cumVol = 0
  const historicalSeries = normalizedTokens.map(tok => {
    const vol = tok.volumeUsd ?? 0
    cumVol = Number((cumVol + vol).toFixed(2))
    return {
      label: `$${tok.symbol}`,
      symbol: tok.symbol,
      venue: tok.launchpad,
      mcapUsd: tok.mcapUsd ?? 0,
      volumeUsd: vol,
      cumValueUsd: cumVol,
      graduated: tok.graduated,
      isTrap: tok.isTrap,
    }
  })

  return {
    address: devAddress,
    role: 'DEV',
    walletKind,
    isContract: walletIsContract,
    devScore,
    devGrade,
    verdict,
    launchCount: normalizedTokens.length,
    healthyCount,
    graduatedCount,
    trapCount,
    venues,
    bestMcapUsd: bestMcapUsd > 0 ? Number(bestMcapUsd.toFixed(2)) : null,
    totalVolumeUsd: totalVolumeUsd > 0 ? Number(totalVolumeUsd.toFixed(2)) : null,
    badges: badges.slice(0, 4),
    riskFlags,
    tokens: normalizedTokens,
    historicalSeries,
  }
}

/** Detect BUY and SELL swaps executed by watched Copy-Trader wallets inside a #4663 block. */
export function extractCopyTraderSignalsFromBlock({
  blockNumber,
  transactions = [],
  receiptsByHash = new Map(),
  watchTraders = [],
  ignoreTokens = [
    '0x0000000000000000000000000000000000000000',
    ROBINHOOD_CONTRACTS.native,
    ROBINHOOD_CONTRACTS.weth,
    ROBINHOOD_CONTRACTS.usdg,
    ROBINHOOD_CONTRACTS.v3Router02,
    ROBINHOOD_CONTRACTS.universalRouter,
    ROBINHOOD_CONTRACTS.v3Factory,
    ROBINHOOD_CONTRACTS.v4PoolManager,
    ROBINHOOD_CONTRACTS.ponsFactory,
    ROBINHOOD_CONTRACTS.ponsRouter,
    ROBINHOOD_CONTRACTS.ponsV2Hook,
    ROBINHOOD_CONTRACTS.warpdexAggregator,
  ],
}) {
  const watched = new Set(watchTraders.map(addr).filter(Boolean))
  if (watched.size === 0) return []
  const ignored = new Set(ignoreTokens.map(addr).filter(Boolean))
  const knownVenues = new Set([
    addr(ROBINHOOD_CONTRACTS.warpdexAggregator),
    addr(ROBINHOOD_CONTRACTS.ponsFactory),
    addr(ROBINHOOD_CONTRACTS.ponsRouter),
    addr(ROBINHOOD_CONTRACTS.v3Router02),
    addr(ROBINHOOD_CONTRACTS.universalRouter),
    addr(ROBINHOOD_CONTRACTS.metaRouter),
  ])

  const signals = []
  for (const tx of transactions) {
    const hash = typeof tx?.hash === 'string' ? tx.hash.toLowerCase() : null
    if (!hash) continue
    const from = addr(tx.from)
    const to = addr(tx.to)
    if (!from || !watched.has(from)) continue
    if (to && !knownVenues.has(to) && (!tx.input || tx.input === '0x')) continue

    const receipt = receiptsByHash.get(hash)
    if (!receipt || receipt.status === '0x0' || receipt.status === 0 || !Array.isArray(receipt.logs)) continue

    let boughtToken = null
    let soldToken = null
    let transferCount = 0
    for (const log of receipt.logs) {
      const logAddr = addr(log.address)
      const topic0 = String(log.topics?.[0] || '').toLowerCase()
      if (topic0 !== ROBINHOOD_TOPICS.erc20Transfer || (log.topics?.length ?? 0) < 3) continue
      if (!logAddr || ignored.has(logAddr)) continue
      transferCount += 1
      const sender = addr('0x' + String(log.topics[1]).slice(-40))
      const recipient = addr('0x' + String(log.topics[2]).slice(-40))
      if (recipient === from && !boughtToken) boughtToken = logAddr
      if (sender === from && !soldToken) soldToken = logAddr
    }

    if (transferCount === 0) continue
    const ethValueWei = tx.value ? BigInt(tx.value) : 0n
    const side = boughtToken ? 'buy' : soldToken ? 'sell' : null
    const tokenAddress = boughtToken || soldToken
    if (!side || !tokenAddress) continue

    const venue =
      to === addr(ROBINHOOD_CONTRACTS.warpdexAggregator)
        ? 'aggregator'
        : to === addr(ROBINHOOD_CONTRACTS.ponsRouter) || to === addr(ROBINHOOD_CONTRACTS.ponsFactory)
          ? 'pons'
          : to === addr(ROBINHOOD_CONTRACTS.v3Router02) || to === addr(ROBINHOOD_CONTRACTS.universalRouter)
            ? 'uniswap_v3'
            : 'meta_router'

    signals.push({
      id: `${hash}:${from}:${tokenAddress}:${side}`,
      traderAddress: from,
      tokenAddress,
      side,
      venue,
      txHash: hash,
      blockNumber,
      ethAmountApprox: ethValueWei > 0n ? Number((Number(ethValueWei) / 1e18).toFixed(5)) : null,
      source: 'COPY_TRADER_SIGNAL',
    })
  }
  return signals
}

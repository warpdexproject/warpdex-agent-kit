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

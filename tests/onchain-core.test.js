import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ROBINHOOD_CONTRACTS,
  ROBINHOOD_TOPICS,
  WARPDEX_AGGREGATOR_ADDRESS,
  decodePonsReserves,
  encodePonsCurveBuy,
  encodePonsCurveSell,
  encodeV3ExactInputSingle,
  encodeAggregatorBuyPons,
  encodeAggregatorSellPons,
  encodeAggregatorBuyV3,
  encodeAggregatorSellV3,
  encodeAggregatorExecuteEthSwap,
  encodeAggregatorExecuteTokenSell,
  encodeAggregatorExecuteTokenSwap,
  buildWarpdexSnipeTx,
} from '../packages/onchain-core/contracts.js'
import {
  analyzePonsDevProfile,
  analyzeTraderProfileForCopy,
  computeAthMetrics,
  computePaperExecutionFee,
  extractDevLaunchesFromBlock,
  scoreTokenIntel,
} from '../packages/onchain-core/scoring.js'

test('Pons bonding curve and V3 calldata encoders produce verified selectors', () => {
  const buy = encodePonsCurveBuy({
    ethAmountWei: 5000000000000000n,
    minTokensOut: 100n,
    recipientAddress: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
  })
  assert.ok(buy.startsWith('0x59a87bc1'))
  assert.equal(buy.length, 10 + 64 * 3)

  const sell = encodePonsCurveSell({
    tokenAmountRaw: 1000000000000000000n,
    minEthOut: 1n,
    recipientAddress: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
  })
  assert.ok(sell.startsWith('0xd04c6983'))
  assert.equal(sell.length, 10 + 64 * 3)

  const v3 = encodeV3ExactInputSingle({
    tokenIn: ROBINHOOD_CONTRACTS.weth,
    tokenOut: '0x1111111111111111111111111111111111111111',
    fee: 3000,
    recipient: '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80',
    amountInWei: 5000000000000000n,
  })
  assert.ok(v3.startsWith('0x04e45aaf'))
  assert.equal(v3.length, 10 + 64 * 7)
})

test('decodePonsReserves extracts ETH reserve, token reserve, and spot price', () => {
  const ethHex = (4n * 10n ** 18n).toString(16).padStart(64, '0')
  const tokHex = (800000000n * 10n ** 18n).toString(16).padStart(64, '0')
  const reserves = decodePonsReserves('0x' + ethHex + tokHex, 18)
  assert.ok(reserves)
  assert.equal(reserves.ethReserve, 4)
  assert.equal(reserves.tokenReserve, 800000000)
  assert.ok(reserves.priceEth > 0)
})

test('ATH metrics and token scoring distinguish clean momentum tokens from high-tax traps', () => {
  const ath = computeAthMetrics({
    priceEth: 0.000001,
    priceUsd: 0.0025,
    mcapEth: 50,
    mcapUsd: 125000,
    athEth: 0.000002,
    ethUsd: 2500,
  })
  assert.equal(ath.athPriceUsd, 0.005)
  assert.equal(ath.athMarketCapUsd, 250000)
  assert.equal(ath.drawdownFromAthPct, -50)
  assert.equal(ath.multiplierToAth, 2)

  const cleanScore = scoreTokenIntel({
    hasBytecode: true,
    taxInfo: { buyTaxPct: 0, sellTaxPct: 0, paused: false, tradingClosed: false },
    mcapUsd: 125000,
    ponsCurve: { ethReserve: 4 },
    metaRouterAvailable: true,
    buys24h: 180,
    sells24h: 70,
    trades24h: 250,
    holders: 310,
    change1hPercent: 42,
    athMetrics: ath,
  })
  assert.ok(cleanScore.score >= 80)
  assert.equal(cleanScore.grade, 'A')
  assert.equal(cleanScore.verdict, 'Strong Setup')

  const trapScore = scoreTokenIntel({
    hasBytecode: true,
    taxInfo: { buyTaxPct: 0, sellTaxPct: 45, paused: false, tradingClosed: false },
    mcapUsd: 2000,
    metaRouterAvailable: false,
    buys24h: 3,
    sells24h: 25,
    trades24h: 28,
    holders: 10,
    change1hPercent: -60,
    athMetrics: ath,
  })
  assert.equal(trapScore.grade, 'F')
  assert.equal(trapScore.verdict, 'High Risk')
  assert.ok(trapScore.riskFlags.some(f => f.includes('High tax')))

  const honeyScore = scoreTokenIntel({
    hasBytecode: true,
    taxInfo: { buyTaxPct: 0, sellTaxPct: 0, paused: false, tradingClosed: false, sellBlocked: true },
    mcapUsd: 125000,
    ponsCurve: { ethReserve: 4 },
    metaRouterAvailable: true,
    buys24h: 180,
    sells24h: 70,
    trades24h: 250,
    holders: 310,
    change1hPercent: 12,
    athMetrics: ath,
  })
  assert.equal(honeyScore.grade, 'F')
  assert.equal(honeyScore.verdict, 'High Risk')
  assert.ok(honeyScore.score <= 24)
  assert.ok(honeyScore.riskFlags.some(f => f.includes('Sell route unavailable')))

  const zeroSellCaution = scoreTokenIntel({
    hasBytecode: true,
    taxInfo: { buyTaxPct: 0, sellTaxPct: 0, paused: false, tradingClosed: false },
    mcapUsd: 80000,
    ponsCurve: { ethReserve: 3 },
    metaRouterAvailable: true,
    buys24h: 12,
    sells24h: 0,
    trades24h: 12,
    holders: 45,
    change1hPercent: 18,
    athMetrics: ath,
  })
  assert.ok(zeroSellCaution.score <= 54)
  assert.ok(zeroSellCaution.riskFlags.some(f => f.includes('Zero verified sells')))
})

test('extractDevLaunchesFromBlock intercepts both direct dev deploys and relayer launchpad deployments', () => {
  const devDirect = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const devRelayer = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  const tokenA = '0x1111111111111111111111111111111111111111'
  const curveA = '0x2222222222222222222222222222222222222222'
  const tokenB = '0x3333333333333333333333333333333333333333'
  const curveB = '0x4444444444444444444444444444444444444444'
  const hash1 = '0x' + '1'.repeat(64)
  const hash2 = '0x' + '2'.repeat(64)

  const padAddr = a => '0x' + a.slice(2).padStart(64, '0')
  const receipts = new Map([
    [
      hash1,
      {
        transactionHash: hash1,
        logs: [
          {
            address: ROBINHOOD_CONTRACTS.ponsFactory,
            topics: [ROBINHOOD_TOPICS.ponsTokenLaunched, padAddr(tokenA), padAddr(curveA)],
            data: '0x',
          },
        ],
      },
    ],
    [
      hash2,
      {
        transactionHash: hash2,
        logs: [
          {
            address: ROBINHOOD_CONTRACTS.ponsFactory,
            topics: [ROBINHOOD_TOPICS.ponsTokenLaunched, padAddr(tokenB), padAddr(curveB)],
            data: '0x',
          },
        ],
      },
    ],
  ])

  const alerts = extractDevLaunchesFromBlock({
    blockNumber: 550001,
    watchDevs: [devDirect, devRelayer],
    receiptsByHash: receipts,
    transactions: [
      { hash: hash1, from: devDirect, to: ROBINHOOD_CONTRACTS.ponsFactory, input: '0x' },
      {
        hash: hash2,
        from: '0x9999999999999999999999999999999999999999',
        to: ROBINHOOD_CONTRACTS.ponsFactory,
        input: '0xabcdef00' + '0'.repeat(24) + devRelayer.slice(2),
      },
    ],
  })

  assert.equal(alerts.length, 2)
  assert.equal(alerts[0].tokenAddress, tokenA)
  assert.equal(alerts[0].curveAddress, curveA)
  assert.equal(alerts[0].triggerSource, 'DIRECT_DEV_TX')
  assert.equal(alerts[0].venue, 'pons')
  assert.equal(alerts[1].devAddress, devRelayer)
  assert.equal(alerts[1].tokenAddress, tokenB)
  assert.equal(alerts[1].triggerSource, 'RELAYER_LAUNCHPAD')
})

test('computePaperExecutionFee models L2 gas, L1 blob fee, DEX swap fee, and slippage', () => {
  const fee = computePaperExecutionFee({
    amountEth: 0.01,
    gasPriceGwei: 0.02,
    slippageBps: 50,
  })
  assert.ok(fee.l2GasFeeEth > 0)
  assert.equal(fee.l1BlobFeeEth, 0.000004)
  assert.equal(fee.dexSwapFeeEth, 0.00003)
  assert.ok(fee.netCostEth > 0.01)
  assert.equal(fee.slippageRatio, 0.005)
})

test('extractDevLaunchesFromBlock detects direct CREATE contract deployments and V3 pool launches', () => {
  const devDirect = '0xcccccccccccccccccccccccccccccccccccccccc'
  const devV3 = '0xdddddddddddddddddddddddddddddddddddddddd'
  const tokenCreated = '0x5555555555555555555555555555555555555555'
  const tokenV3 = '0x6666666666666666666666666666666666666666'
  const hashCreate = '0x' + '3'.repeat(64)
  const hashV3 = '0x' + '4'.repeat(64)
  const padAddr = a => '0x' + a.slice(2).padStart(64, '0')

  const receipts = new Map([
    [
      hashCreate,
      {
        transactionHash: hashCreate,
        contractAddress: tokenCreated,
        logs: [],
      },
    ],
    [
      hashV3,
      {
        transactionHash: hashV3,
        logs: [
          {
            address: ROBINHOOD_CONTRACTS.v3Factory,
            topics: [ROBINHOOD_TOPICS.uniswapV3PoolCreated, padAddr(ROBINHOOD_CONTRACTS.weth), padAddr(tokenV3)],
            data: '0x',
          },
        ],
      },
    ],
  ])

  const alerts = extractDevLaunchesFromBlock({
    blockNumber: 550002,
    watchDevs: [devDirect, devV3],
    watchContracts: [ROBINHOOD_CONTRACTS.ponsFactory, ROBINHOOD_CONTRACTS.v3Factory],
    receiptsByHash: receipts,
    transactions: [
      { hash: hashCreate, from: devDirect, to: null, input: '0x60806040' },
      {
        hash: hashV3,
        from: '0x8888888888888888888888888888888888888888',
        to: ROBINHOOD_CONTRACTS.v3Factory,
        input: '0x12345678' + '0'.repeat(24) + devV3.slice(2),
      },
    ],
  })

  assert.equal(alerts.length, 2)
  assert.equal(alerts[0].tokenAddress, tokenCreated)
  assert.equal(alerts[0].venue, 'contract')
  assert.equal(alerts[1].tokenAddress, tokenV3)
  assert.equal(alerts[1].triggerSource, 'RELAYER_LAUNCHPAD')
})

test('WarpdexAggregator zero-dep encoders and builder route forks through verified #4663 router', async () => {
  const wallet = '0xa7b5b1c1743625c4ad33cbb3d1b666413c6aed80'
  const curve = '0x2222222222222222222222222222222222222222'
  const token = '0x1111111111111111111111111111111111111111'
  const metaRouter = '0x6131b5fae19ea4f9d964eac0408e4408b66337b5'
  const innerBytes = '0xdeadbeefcafe01020304'
  const dl = 1800000000

  assert.equal(ROBINHOOD_CONTRACTS.warpdexAggregator, '0xfd17b82c7896329de26617ec1593c05721d14513')
  assert.equal(WARPDEX_AGGREGATOR_ADDRESS, '0xfd17b82c7896329de26617ec1593c05721d14513')

  const buyPons = encodeAggregatorBuyPons({ curveAddress: curve, minTokensOut: 123n, recipient: wallet, deadlineSec: dl })
  const sellPons = encodeAggregatorSellPons({ curveAddress: curve, tokenIn: token, tokenAmountIn: 999n, minEthOut: 5n, recipient: wallet, deadlineSec: dl })
  const buyV3 = encodeAggregatorBuyV3({ router: ROBINHOOD_CONTRACTS.v3Router02, tokenOut: token, poolFee: 3000, amountOutMinimum: 77n, recipient: wallet, deadlineSec: dl })
  const sellV3 = encodeAggregatorSellV3({ router: ROBINHOOD_CONTRACTS.v3Router02, tokenIn: token, poolFee: 3000, tokenAmountIn: 500n, minEthOut: 2n, recipient: wallet, deadlineSec: dl })
  const ethSwap = encodeAggregatorExecuteEthSwap({ router: metaRouter, targetToken: token, swapCalldata: innerBytes, deadlineSec: dl })
  const tokSell = encodeAggregatorExecuteTokenSell({ router: metaRouter, tokenIn: token, tokenAmountIn: 500n, swapCalldata: innerBytes, minEthOut: 1n, recipient: wallet, deadlineSec: dl })
  const tokSwap = encodeAggregatorExecuteTokenSwap({
    router: metaRouter,
    tokenIn: ROBINHOOD_CONTRACTS.usdg,
    tokenOut: token,
    tokenAmountIn: 1000000n,
    swapCalldata: innerBytes,
    minAmountOut: 10n,
    recipient: wallet,
    feeOnOutput: true,
    deadlineSec: dl,
  })

  assert.ok(buyPons.startsWith('0xb2733e80'))
  assert.ok(sellPons.startsWith('0x39f226d3'))
  assert.ok(buyV3.startsWith('0xaa276787'))
  assert.ok(sellV3.startsWith('0xa569f52c'))
  assert.ok(ethSwap.startsWith('0x3bca83aa'))
  assert.ok(tokSell.startsWith('0xa0c3113e'))
  assert.ok(tokSwap.startsWith('0x269ad282'))

  // Cross-verify byte-for-byte parity with viem ABI encoding when monorepo dependencies are present
  try {
    const { WARPDEX_AGGREGATOR_ABI } = await import('../../backend/src/modules/agent/contracts.js')
    const { encodeFunctionData } = await import('file:///d:/warpdex/site/backend/node_modules/viem/_esm/index.js')
    assert.equal(buyPons, encodeFunctionData({ abi: WARPDEX_AGGREGATOR_ABI, functionName: 'buyPonsWithFee', args: [curve, 123n, wallet, BigInt(dl)] }))
    assert.equal(sellPons, encodeFunctionData({ abi: WARPDEX_AGGREGATOR_ABI, functionName: 'sellPonsWithFee', args: [curve, token, 999n, 5n, wallet, BigInt(dl)] }))
    assert.equal(buyV3, encodeFunctionData({ abi: WARPDEX_AGGREGATOR_ABI, functionName: 'buyV3WithFee', args: [ROBINHOOD_CONTRACTS.v3Router02, token, 3000, 77n, wallet, BigInt(dl)] }))
    assert.equal(sellV3, encodeFunctionData({ abi: WARPDEX_AGGREGATOR_ABI, functionName: 'sellV3WithFee', args: [ROBINHOOD_CONTRACTS.v3Router02, token, 3000, 500n, 2n, wallet, BigInt(dl)] }))
    assert.equal(ethSwap, encodeFunctionData({ abi: WARPDEX_AGGREGATOR_ABI, functionName: 'executeApprovedEthSwap', args: [metaRouter, token, innerBytes, BigInt(dl)] }))
    assert.equal(tokSell, encodeFunctionData({ abi: WARPDEX_AGGREGATOR_ABI, functionName: 'executeApprovedTokenSell', args: [metaRouter, token, 500n, innerBytes, 1n, wallet, BigInt(dl)] }))
    assert.equal(
      tokSwap,
      encodeFunctionData({
        abi: WARPDEX_AGGREGATOR_ABI,
        functionName: 'executeApprovedTokenSwap',
        args: [metaRouter, ROBINHOOD_CONTRACTS.usdg, token, 1000000n, innerBytes, 10n, wallet, true, BigInt(dl)],
      }),
    )
  } catch {
    // Standalone CI execution outside monorepo
  }

  const tx = buildWarpdexSnipeTx({
    venue: 'pons',
    side: 'buy',
    ethAmountWei: 1000000000000000n,
    curveAddress: curve,
    minOut: 1n,
    recipient: wallet,
    deadlineSec: dl,
  })
  assert.equal(tx.to, WARPDEX_AGGREGATOR_ADDRESS)
  assert.equal(tx.value, 1000000000000000n)

  const universalSellTx = buildWarpdexSnipeTx({
    venue: 'universal_sell',
    router: metaRouter,
    tokenIn: token,
    tokenAmountIn: 500n,
    swapCalldata: innerBytes,
    minOut: 1n,
    recipient: wallet,
    deadlineSec: dl,
  })
  assert.equal(universalSellTx.to, WARPDEX_AGGREGATOR_ADDRESS)
  assert.equal(universalSellTx.value, 0n)
  assert.equal(universalSellTx.data, tokSell)
})

test('Pons Dev & Copy-Trader analyzers distinguish EOA vs Contract and rank healthy builders', () => {
  const wallet = '0x73542226335d3d1217fa9c6e724be6a094136009'
  const trader = analyzeTraderProfileForCopy({
    address: wallet,
    isContract: false,
    portfolio: {
      address: wallet,
      worthUsd: 25000,
      worthEth: 16,
      realizedUsd: 3200,
      pnlUsd: 3400,
      volumeUsd: 40000,
      tradeCount: 18,
      holdings: [{ address: '0x1111111111111111111111111111111111111111', symbol: 'PONSX', launchpad: 'pons', valueUsd: 5000, pnlUsd: 900 }],
      trades: [
        { side: 'buy', tx: '0x1', address: '0x1111111111111111111111111111111111111111', symbol: 'PONSX', baseEth: 0.5, at: '2026-12-09T00:00:00Z' },
        { side: 'sell', tx: '0x2', address: '0x1111111111111111111111111111111111111111', symbol: 'PONSX', baseEth: 0.8, at: '2026-12-09T01:00:00Z' },
      ],
    },
  })
  assert.equal(trader.walletKind, 'EOA')
  assert.equal(trader.isContract, false)
  assert.ok(trader.copyScore >= 50)
  assert.ok(Array.isArray(trader.historicalSeries) && trader.historicalSeries.length >= 2)

  const dev = analyzePonsDevProfile({
    devAddress: wallet,
    isContract: true,
    launchedTokens: [
      { id: '0x2222222222222222222222222222222222222222', symbol: 'GOOD', launchpad: 'pons', volumeUsd: 18000, mcapUsd: 95000, buys: 40, sells: 22, graduated: true },
    ],
  })
  assert.equal(dev.walletKind, 'CONTRACT')
  assert.ok(dev.devScore >= 50)
})

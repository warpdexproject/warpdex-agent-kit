// Official verified Robinhood Mainnet (Chain ID 4663) addresses & EVM event topics.

export const ROBINHOOD_CHAIN_ID = 4663

export const WARPDEX_AGGREGATOR_ADDRESS = '0xfd17b82c7896329de26617ec1593c05721d14513'

export const ROBINHOOD_CONTRACTS = Object.freeze({
  native: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
  weth: '0x0bd7d308f8e1639fab988df18a8011f41eacad73',
  usdg: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
  v3Router02: '0xcaf681a66d020601342297493863e78c959e5cb2',
  universalRouter: '0x8876789976decbfcbbbe364623c63652db8c0904',
  v3Factory: '0x1f7d7550b1b028f7571e69a784071f0205fd2efa',
  v4PoolManager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
  ponsFactory: '0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e',
  ponsRouter: '0xe33e9e479df8802cb0866d5d05258bec4cf62948',
  ponsV2Hook: '0xe5e702641ea86f4ae6cc3cdaed2b886f976be044',
  warpdexAggregator: WARPDEX_AGGREGATOR_ADDRESS,
})

export const ROBINHOOD_TOPICS = Object.freeze({
  uniswapV2PairCreated: '0x0d3648bd0f6ba80134a33ba9275ac585d9d315f0ad8355cddefde31afa28d0e9',
  uniswapV3PoolCreated: '0x783cca1c0412dd0d695e784568c96da2e9c22ff989357a2e8b1d9b2b4e6b7118',
  uniswapV4Initialize: '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438',
  ponsTokenLaunched: '0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607',
  erc20Transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
})

const pad32 = hex => hex.replace(/^0x/i, '').toLowerCase().padStart(64, '0')
const wordUint = value => BigInt(value).toString(16).padStart(64, '0')

/** Encode Pons V2 Bonding Curve buy(uint256 ethAmountIn, uint256 minTokensOut, address recipient). */
export function encodePonsCurveBuy({ ethAmountWei, minTokensOut = 0n, recipientAddress }) {
  return '0x59a87bc1' + wordUint(ethAmountWei) + wordUint(minTokensOut) + pad32(recipientAddress)
}

/** Encode Pons V2 Bonding Curve sell(uint256 tokensIn, uint256 minEthOut, address recipient). */
export function encodePonsCurveSell({ tokenAmountRaw, minEthOut = 0n, recipientAddress }) {
  return '0xd04c6983' + wordUint(tokenAmountRaw) + wordUint(minEthOut) + pad32(recipientAddress)
}

/** Encode Uniswap V3 SwapRouter02 exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)). */
export function encodeV3ExactInputSingle({
  tokenIn,
  tokenOut,
  fee = 3000,
  recipient,
  amountInWei,
  amountOutMinimum = 0n,
}) {
  return (
    '0x04e45aaf' +
    pad32(tokenIn) +
    pad32(tokenOut) +
    wordUint(fee) +
    pad32(recipient) +
    wordUint(amountInWei) +
    wordUint(amountOutMinimum) +
    pad32('0')
  )
}

/** Encode Uniswap V2 swapExactETHForTokensSupportingFeeOnTransferTokens. */
export function encodeV2SwapExactEthForTokens({
  wethAddress,
  tokenAddress,
  recipientAddress,
  deadlineSec,
  amountOutMin = 0n,
}) {
  return (
    '0xb6f9de95' +
    wordUint(amountOutMin) +
    wordUint(0x80) +
    pad32(recipientAddress) +
    wordUint(deadlineSec) +
    wordUint(2) +
    pad32(wethAddress) +
    pad32(tokenAddress)
  )
}

/** Decode Pons Bonding Curve getReserves() (0x0902f1ac) output. */
export function decodePonsReserves(reservesHex, tokenDecimals = 18) {
  if (typeof reservesHex !== 'string' || !reservesHex.startsWith('0x') || reservesHex.length < 130) {
    return null
  }
  try {
    const clean = reservesHex.slice(2)
    const w0 = BigInt('0x' + clean.slice(0, 64))
    const w1 = BigInt('0x' + clean.slice(64, 128))
    if (w0 <= 0n || w1 <= 0n) return null
    const ethWei = w0 < w1 ? w0 : w1
    const tokRaw = w0 < w1 ? w1 : w0
    const ethReserve = Number(ethWei) / 1e18
    const tokenReserve = Number(tokRaw) / 10 ** tokenDecimals
    const priceEth = tokenReserve > 0 ? ethReserve / tokenReserve : null
    if (!Number.isFinite(ethReserve) || !Number.isFinite(tokenReserve) || !priceEth) return null
    return {
      version: 'PONS/CURVE',
      ethReserve,
      tokenReserve,
      priceEth,
    }
  } catch {
    return null
  }
}

function encodeBytesTail(bytesHex) {
  const clean = String(bytesHex || '0x').replace(/^0x/i, '').toLowerCase()
  if (clean.length % 2 !== 0 || (clean.length > 0 && !/^[0-9a-f]+$/.test(clean))) {
    throw new Error('Invalid hex bytes payload.')
  }
  const byteLen = clean.length / 2
  const paddedWordsLen = Math.ceil(byteLen / 32) * 64
  return wordUint(byteLen) + clean.padEnd(paddedWordsLen, '0')
}

/** Zero-dep WarpdexAggregator buyPonsWithFee(address curve, uint256 minTokensOut, address recipient, uint256 deadline). */
export function encodeAggregatorBuyPons({ curveAddress, minTokensOut = 0n, recipient, deadlineSec }) {
  return '0xb2733e80' + pad32(curveAddress) + wordUint(minTokensOut) + pad32(recipient) + wordUint(deadlineSec)
}

/** Zero-dep WarpdexAggregator sellPonsWithFee(address curve, address tokenIn, uint256 tokenAmountIn, uint256 minEthOut, address recipient, uint256 deadline). */
export function encodeAggregatorSellPons({ curveAddress, tokenIn, tokenAmountIn, minEthOut = 0n, recipient, deadlineSec }) {
  return (
    '0x39f226d3' +
    pad32(curveAddress) +
    pad32(tokenIn) +
    wordUint(tokenAmountIn) +
    wordUint(minEthOut) +
    pad32(recipient) +
    wordUint(deadlineSec)
  )
}

/** Zero-dep WarpdexAggregator buyV3WithFee(address router, address tokenOut, uint24 poolFee, uint256 amountOutMinimum, address recipient, uint256 deadline). */
export function encodeAggregatorBuyV3({ router, tokenOut, poolFee = 3000, amountOutMinimum = 0n, recipient, deadlineSec }) {
  return (
    '0xaa276787' +
    pad32(router) +
    pad32(tokenOut) +
    wordUint(poolFee) +
    wordUint(amountOutMinimum) +
    pad32(recipient) +
    wordUint(deadlineSec)
  )
}

/** Zero-dep WarpdexAggregator sellV3WithFee(address router, address tokenIn, uint24 poolFee, uint256 tokenAmountIn, uint256 minEthOut, address recipient, uint256 deadline). */
export function encodeAggregatorSellV3({ router, tokenIn, poolFee = 3000, tokenAmountIn, minEthOut = 0n, recipient, deadlineSec }) {
  return (
    '0xa569f52c' +
    pad32(router) +
    pad32(tokenIn) +
    wordUint(poolFee) +
    wordUint(tokenAmountIn) +
    wordUint(minEthOut) +
    pad32(recipient) +
    wordUint(deadlineSec)
  )
}

/** Zero-dep WarpdexAggregator executeApprovedEthSwap(address router, address targetToken, bytes swapCalldata, uint256 deadline). */
export function encodeAggregatorExecuteEthSwap({ router, targetToken, swapCalldata, deadlineSec }) {
  return (
    '0x3bca83aa' +
    pad32(router) +
    pad32(targetToken) +
    wordUint(0x80) +
    wordUint(deadlineSec) +
    encodeBytesTail(swapCalldata)
  )
}

/** Zero-dep WarpdexAggregator executeApprovedTokenSell(address router, address tokenIn, uint256 tokenAmountIn, bytes swapCalldata, uint256 minEthOut, address recipient, uint256 deadline). */
export function encodeAggregatorExecuteTokenSell({
  router,
  tokenIn,
  tokenAmountIn,
  swapCalldata,
  minEthOut = 0n,
  recipient,
  deadlineSec,
}) {
  return (
    '0xa0c3113e' +
    pad32(router) +
    pad32(tokenIn) +
    wordUint(tokenAmountIn) +
    wordUint(0xe0) +
    wordUint(minEthOut) +
    pad32(recipient) +
    wordUint(deadlineSec) +
    encodeBytesTail(swapCalldata)
  )
}

/** Zero-dep WarpdexAggregator executeApprovedTokenSwap(address router, address tokenIn, address tokenOut, uint256 tokenAmountIn, bytes swapCalldata, uint256 minAmountOut, address recipient, bool feeOnOutput, uint256 deadline). */
export function encodeAggregatorExecuteTokenSwap({
  router,
  tokenIn,
  tokenOut,
  tokenAmountIn,
  swapCalldata,
  minAmountOut = 0n,
  recipient,
  feeOnOutput = false,
  deadlineSec,
}) {
  return (
    '0x269ad282' +
    pad32(router) +
    pad32(tokenIn) +
    pad32(tokenOut) +
    wordUint(tokenAmountIn) +
    wordUint(0x120) +
    wordUint(minAmountOut) +
    pad32(recipient) +
    wordUint(feeOnOutput ? 1 : 0) +
    wordUint(deadlineSec) +
    encodeBytesTail(swapCalldata)
  )
}

/** High-level builder returning { to: WarpdexAggregator, valueWei, data } for external SDK bots & forks. */
export function buildWarpdexSnipeTx({
  venue,
  side = 'buy',
  ethAmountWei = 0n,
  tokenIn,
  tokenOut,
  tokenAmountIn = 0n,
  curveAddress,
  router = ROBINHOOD_CONTRACTS.v3Router02,
  poolFee = 3000,
  minOut = 0n,
  swapCalldata,
  feeOnOutput = false,
  recipient,
  deadlineSec = Math.floor(Date.now() / 1000) + 180,
}) {
  const to = WARPDEX_AGGREGATOR_ADDRESS
  if (venue === 'pons') {
    const data =
      side === 'sell'
        ? encodeAggregatorSellPons({ curveAddress, tokenIn, tokenAmountIn, minEthOut: minOut, recipient, deadlineSec })
        : encodeAggregatorBuyPons({ curveAddress, minTokensOut: minOut, recipient, deadlineSec })
    return { to, value: side === 'sell' ? 0n : BigInt(ethAmountWei), data }
  }
  if (venue === 'v3') {
    const data =
      side === 'sell'
        ? encodeAggregatorSellV3({ router, tokenIn, poolFee, tokenAmountIn, minEthOut: minOut, recipient, deadlineSec })
        : encodeAggregatorBuyV3({ router, tokenOut, poolFee, amountOutMinimum: minOut, recipient, deadlineSec })
    return { to, value: side === 'sell' ? 0n : BigInt(ethAmountWei), data }
  }
  if (venue === 'universal_eth') {
    if (side === 'sell') {
      return {
        to,
        value: 0n,
        data: encodeAggregatorExecuteTokenSell({
          router,
          tokenIn,
          tokenAmountIn,
          swapCalldata,
          minEthOut: minOut,
          recipient,
          deadlineSec,
        }),
      }
    }
    return {
      to,
      value: BigInt(ethAmountWei),
      data: encodeAggregatorExecuteEthSwap({ router, targetToken: tokenOut, swapCalldata, deadlineSec }),
    }
  }
  if (venue === 'universal_sell') {
    return {
      to,
      value: 0n,
      data: encodeAggregatorExecuteTokenSell({
        router,
        tokenIn,
        tokenAmountIn,
        swapCalldata,
        minEthOut: minOut,
        recipient,
        deadlineSec,
      }),
    }
  }
  if (venue === 'universal_token') {
    return {
      to,
      value: 0n,
      data: encodeAggregatorExecuteTokenSwap({
        router,
        tokenIn,
        tokenOut,
        tokenAmountIn,
        swapCalldata,
        minAmountOut: minOut,
        recipient,
        feeOnOutput,
        deadlineSec,
      }),
    }
  }
  throw new Error('Unsupported WarpDEX venue: ' + String(venue))
}

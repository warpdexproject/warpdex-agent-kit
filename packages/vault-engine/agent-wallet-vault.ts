import { createPublicClient, createWalletClient, defineChain, formatEther, http, isAddress } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

export type HexString = `0x${string}`

export interface EvmKeypair {
  address: string
  privateKey: HexString
}

export const ROBINHOOD_CHAIN_ID = 4663
export const DEFAULT_ROBINHOOD_RPC_URL = 'https://rpc.mainnet.chain.robinhood.com'
export const DEFAULT_ROBINHOOD_EXPLORER_URL = 'https://robin.etherscan.io'

export const WARPDEX_AGGREGATOR_ADDRESS = '0xfd17b82c7896329de26617ec1593c05721d14513'

const META_ROUTER_WHITELIST = new Set([
  WARPDEX_AGGREGATOR_ADDRESS,
  '0x6131b5fae19ea4f9d964eac0408e4408b66337b5',
  '0x6868d319c8c9a78f7d39dc3602c5c917315132d7',
])

export function createRobinhoodChain(
  rpcUrl = DEFAULT_ROBINHOOD_RPC_URL,
  explorerUrl = DEFAULT_ROBINHOOD_EXPLORER_URL,
) {
  return defineChain({
    id: ROBINHOOD_CHAIN_ID,
    name: 'Robinhood Mainnet',
    nativeCurrency: {
      name: 'Ether',
      symbol: 'ETH',
      decimals: 18,
    },
    rpcUrls: {
      default: {
        http: [rpcUrl],
      },
    },
    blockExplorers: {
      default: {
        name: 'Robinhood Explorer',
        url: explorerUrl,
      },
    },
  })
}

export const ROBINHOOD_CHAIN = createRobinhoodChain()

export function normalizePrivateKey(raw: string): HexString | null {
  const cleaned = raw.trim().replace(/^0x/i, '')
  if (!/^[0-9a-f]{64}$/i.test(cleaned)) return null
  if (/^0+$/.test(cleaned)) return null
  return `0x${cleaned.toLowerCase()}`
}

export function generateEvmWallet(): EvmKeypair {
  const privateKey = generatePrivateKey()
  const account = privateKeyToAccount(privateKey)
  return {
    address: account.address,
    privateKey,
  }
}

export function importEvmPrivateKey(raw: string): EvmKeypair {
  const normalized = normalizePrivateKey(raw)
  if (!normalized) {
    throw new Error('Enter a valid 64-hex EVM private key (with or without 0x).')
  }
  const account = privateKeyToAccount(normalized)
  return {
    address: account.address,
    privateKey: normalized,
  }
}

export function previewPrivateKeyAddress(raw: string): string | null {
  try {
    const normalized = normalizePrivateKey(raw)
    if (!normalized) return null
    return privateKeyToAccount(normalized).address
  } catch {
    return null
  }
}

export function createWalletBackupPayload(wallet: {
  label: string
  address: string
  privateKey: string
  network?: string
  chainId?: number
}): string {
  return JSON.stringify(
    {
      network: wallet.network ?? 'Robinhood Mainnet',
      chainId: wallet.chainId ?? ROBINHOOD_CHAIN_ID,
      label: wallet.label,
      address: wallet.address,
      privateKey: wallet.privateKey,
      exportedAt: new Date().toISOString(),
    },
    null,
    2,
  )
}

export async function readNativeEthBalances(
  addresses: string[],
  rpcUrl = DEFAULT_ROBINHOOD_RPC_URL,
): Promise<Record<string, string>> {
  const unique = [...new Set(addresses.filter(a => isAddress(a)).map(a => a.toLowerCase()))]
  if (unique.length === 0) return {}

  const chain = createRobinhoodChain(rpcUrl)
  const client = createPublicClient({
    chain,
    transport: http(rpcUrl, { timeout: 6000, retryCount: 0 }),
  })

  const settled = await Promise.allSettled(
    unique.map(async addr => {
      const wei = await client.getBalance({ address: addr as HexString })
      const formatted = Number(formatEther(wei))
      return [addr, Number.isFinite(formatted) ? formatted.toFixed(5) : '0.00000'] as const
    }),
  )

  const out: Record<string, string> = {}
  for (const res of settled) {
    if (res.status === 'fulfilled') {
      out[res.value[0]] = res.value[1]
    }
  }
  return out
}

export function isWhitelistedMetaRouter(routerAddress: string): boolean {
  return META_ROUTER_WHITELIST.has(routerAddress.trim().toLowerCase())
}

export async function sendLocalKeyTransaction({
  privateKey,
  to,
  valueHex,
  dataHex,
  rpcUrl = DEFAULT_ROBINHOOD_RPC_URL,
}: {
  privateKey: HexString
  to: string
  valueHex: string
  dataHex: string
  rpcUrl?: string
}): Promise<HexString> {
  if (!isAddress(to)) throw new Error('Invalid destination contract address.')
  if (!/^0x[0-9a-f]*$/i.test(dataHex)) throw new Error('Invalid transaction calldata.')
  const normalizedKey = normalizePrivateKey(privateKey)
  if (!normalizedKey) throw new Error('Invalid local signer private key.')

  const account = privateKeyToAccount(normalizedKey)
  const chain = createRobinhoodChain(rpcUrl)
  const publicClient = createPublicClient({
    chain,
    transport: http(rpcUrl, { timeout: 10000, retryCount: 0 }),
  })
  const walletClient = createWalletClient({
    account,
    chain,
    transport: http(rpcUrl, { timeout: 15000, retryCount: 0 }),
  })

  const valueWei = /^0x[0-9a-f]+$/i.test(valueHex) ? BigInt(valueHex) : BigInt(valueHex || '0')
  const balanceWei = await publicClient.getBalance({ address: account.address })
  if (balanceWei <= valueWei) {
    throw new Error(`Insufficient ETH in ${account.address.slice(0, 8)}... for swap + L2 gas.`)
  }

  return await walletClient.sendTransaction({
    account,
    chain,
    to: to as HexString,
    value: valueWei,
    data: dataHex as HexString,
  })
}

export async function sweepLocalKeyNativeEth({
  privateKey,
  to,
  reserveEth = 0.00005,
  rpcUrl = DEFAULT_ROBINHOOD_RPC_URL,
}: {
  privateKey: HexString
  to: string
  reserveEth?: number
  rpcUrl?: string
}): Promise<{ txHash: HexString; sentEth: number }> {
  if (!isAddress(to)) throw new Error('Invalid destination EVM address.')
  const normalizedKey = normalizePrivateKey(privateKey)
  if (!normalizedKey) throw new Error('Invalid local signer private key.')

  const account = privateKeyToAccount(normalizedKey)
  if (account.address.toLowerCase() === to.trim().toLowerCase()) {
    throw new Error('Source wallet matches destination address.')
  }

  const chain = createRobinhoodChain(rpcUrl)
  const publicClient = createPublicClient({
    chain,
    transport: http(rpcUrl, { timeout: 10000, retryCount: 0 }),
  })
  const walletClient = createWalletClient({
    account,
    chain,
    transport: http(rpcUrl, { timeout: 15000, retryCount: 0 }),
  })

  const [balanceWei, gasPrice] = await Promise.all([
    publicClient.getBalance({ address: account.address }),
    publicClient.getGasPrice().catch(() => 20_000_000n),
  ])
  const dynamicBufferWei = gasPrice * 21_000n * 3n + 10_000_000_000_000n
  const floorWei = BigInt(Math.max(10_000_000_000_000, Math.floor(reserveEth * 1e18)))
  const reserveWei = dynamicBufferWei > floorWei ? dynamicBufferWei : floorWei

  if (balanceWei <= reserveWei) {
    throw new Error(`Balance too low in ${account.address.slice(0, 8)}... to cover L2+L1 transfer gas.`)
  }
  const sendWei = balanceWei - reserveWei
  const txHash = await walletClient.sendTransaction({
    account,
    chain,
    to: to as HexString,
    value: sendWei,
  })
  return {
    txHash,
    sentEth: Number(Number(formatEther(sendWei)).toFixed(6)),
  }
}

export async function sweepInjectedNativeEth({
  provider,
  from,
  to,
  reserveEth = 0.00005,
  rpcUrl = DEFAULT_ROBINHOOD_RPC_URL,
}: {
  provider: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }
  from: string
  to: string
  reserveEth?: number
  rpcUrl?: string
}): Promise<{ txHash: string; sentEth: number }> {
  if (!isAddress(from) || !isAddress(to)) throw new Error('Invalid source or destination address.')
  if (from.trim().toLowerCase() === to.trim().toLowerCase()) {
    throw new Error('Source wallet matches destination address.')
  }

  const chain = createRobinhoodChain(rpcUrl)
  const publicClient = createPublicClient({
    chain,
    transport: http(rpcUrl, { timeout: 10000, retryCount: 0 }),
  })
  const [balanceWei, gasPrice] = await Promise.all([
    publicClient.getBalance({ address: from as HexString }),
    publicClient.getGasPrice().catch(() => 20_000_000n),
  ])
  const dynamicBufferWei = gasPrice * 21_000n * 3n + 10_000_000_000_000n
  const floorWei = BigInt(Math.max(10_000_000_000_000, Math.floor(reserveEth * 1e18)))
  const reserveWei = dynamicBufferWei > floorWei ? dynamicBufferWei : floorWei

  if (balanceWei <= reserveWei) {
    throw new Error(`Connected wallet balance too low to cover transfer gas.`)
  }
  const sendWei = balanceWei - reserveWei
  const hash = await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from, to, value: '0x' + sendWei.toString(16) }],
  })
  return {
    txHash: String(hash),
    sentEth: Number(Number(formatEther(sendWei)).toFixed(6)),
  }
}

/**
 * Convert a transaction object `{ to, value, data }` (e.g. from `buildWarpdexSnipeTx`)
 * into normalized `{ to, valueHex, dataHex }` parameters for `sendLocalKeyTransaction`.
 */
export function buildLocalKeyTxParams(tx: {
  to: string
  value?: bigint | string | number
  data: string
}): { to: HexString; valueHex: HexString; dataHex: HexString } {
  if (!isAddress(tx.to)) throw new Error('Invalid destination contract address.')
  if (!/^0x[0-9a-f]*$/i.test(tx.data)) throw new Error('Invalid transaction calldata.')
  const rawValue = tx.value ?? 0n
  const valueWei =
    typeof rawValue === 'bigint'
      ? rawValue
      : typeof rawValue === 'number'
        ? BigInt(Math.trunc(rawValue))
        : BigInt(rawValue || '0')
  if (valueWei < 0n) throw new Error('Transaction value cannot be negative.')
  return {
    to: tx.to as HexString,
    valueHex: ('0x' + valueWei.toString(16)) as HexString,
    dataHex: tx.data as HexString,
  }
}

/**
 * Execute a built WarpDEX transaction payload (`{ to, value, data }`) directly
 * with an in-memory private key on Robinhood Mainnet (#4663).
 */
export async function executeWarpdexTx({
  privateKey,
  tx,
  rpcUrl = DEFAULT_ROBINHOOD_RPC_URL,
}: {
  privateKey: HexString
  tx: { to: string; value?: bigint | string | number; data: string }
  rpcUrl?: string
}): Promise<HexString> {
  const params = buildLocalKeyTxParams(tx)
  return await sendLocalKeyTransaction({
    privateKey,
    to: params.to,
    valueHex: params.valueHex,
    dataHex: params.dataHex,
    rpcUrl,
  })
}

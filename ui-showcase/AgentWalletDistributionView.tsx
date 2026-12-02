import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitFork,
  KeyRound,
  RefreshCw,
  Rocket,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react'
import { NETWORK } from '@/config/network'
import { usd } from '@/shared/lib/format'
import {
  DISTRIBUTION_GAS_RESERVE_ETH,
  type DistributionSourcePlan,
  type WalletSlot,
  planWalletDistribution,
} from '../agent-engine'
import { EthSymbol } from './EthSymbol'
import { HelpTip } from './HelpTip'

const NODE_COLORS = ['#3b82f6', '#10b981', '#a855f7', '#f59e0b', '#ef4444'] as const

export interface DistributionTxResult {
  walletId: string
  walletLabel: string
  fromAddress: string
  toAddress: string
  sentEth: number
  status: 'SUCCESS' | 'FAILED'
  txHash?: string
  error?: string
  timestamp: number
}

export function AgentWalletDistributionView({
  wallets,
  walletBalances,
  walletKeys,
  balancesLoading,
  connectedAddress,
  walletConnected,
  wrongChain,
  ethUsd,
  gasPriceGwei,
  busy,
  txResults,
  onRefreshBalances,
  onConnectWallet,
  onSwitchChain,
  onUnlockWallet,
  onExecuteSweep,
}: {
  wallets: WalletSlot[]
  walletBalances: Record<string, string>
  walletKeys: Record<string, string>
  balancesLoading: boolean
  connectedAddress: string | null
  walletConnected: boolean
  wrongChain: boolean
  ethUsd: number | null
  gasPriceGwei: number
  busy: boolean
  txResults: DistributionTxResult[]
  onRefreshBalances: () => void
  onConnectWallet: () => void
  onSwitchChain: () => void
  onUnlockWallet: (wallet: WalletSlot) => void
  onExecuteSweep: (params: { destinationAddress: string; sources: DistributionSourcePlan[] }) => Promise<void>
}) {
  const [destMode, setDestMode] = useState<'connected' | 'custom'>(() =>
    connectedAddress ? 'connected' : 'custom',
  )
  const [customDest, setCustomDest] = useState('')
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set())
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [copiedDest, setCopiedDest] = useState(false)

  const resolvedDestination =
    destMode === 'connected' && connectedAddress ? connectedAddress : customDest.trim()

  const selectedIds = useMemo(() => {
    const next = new Set<string>()
    for (const w of wallets) {
      if (!excludedIds.has(w.id)) next.add(w.id)
    }
    return next
  }, [wallets, excludedIds])

  const plan = useMemo(
    () =>
      planWalletDistribution({
        wallets,
        walletBalances,
        unlockedAddresses: walletKeys,
        destinationAddress: resolvedDestination,
        selectedIds,
        primaryConnected: walletConnected,
      }),
    [wallets, walletBalances, walletKeys, resolvedDestination, selectedIds, walletConnected],
  )

  const destBalEth = plan.validDestination
    ? Number(walletBalances[plan.destinationAddress] ?? 0) || 0
    : 0
  const projectedDestEth = Number((destBalEth + plan.totalSweepEth).toFixed(6))
  const totalSelectedCount = plan.selectedItems.length
  const totalReadyCount = plan.readyItems.length

  // Match SVG coordinate space height dynamically so bezier ports align with wallet bubbles cleanly
  const rowCount = Math.max(1, plan.items.length)
  const svgHeight = Math.max(240, rowCount * 88)

  function toggleSource(id: string) {
    setExcludedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function handleCopyDest() {
    if (!plan.validDestination || typeof navigator === 'undefined' || !navigator.clipboard) return
    void navigator.clipboard.writeText(plan.destinationAddress)
    setCopiedDest(true)
    window.setTimeout(() => setCopiedDest(false), 1400)
  }

  const hasInjectedSource = plan.selectedItems.some(i => i.isPrimary)
  const canSweep = !busy && plan.validDestination && totalSelectedCount > 0 && (!hasInjectedSource || !wrongChain)

  return (
    <div className="agent-dist-wrap">
      {/* Irreversible Non-Custodial Warning Banner */}
      <div className="agent-dist-warning" role="alert">
        <AlertTriangle size={17} className="text-[#f59e0b] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 text-xs leading-relaxed">
          <b>Irreversible On-Chain Consolidation Warning:</b> 1-Click Distribution sends native <b>ETH</b> on{' '}
          <b>Robinhood Mainnet (#4663)</b> from all selected &amp; unlocked fleet wallets directly into your chosen{' '}
          <b>Main / Custom Destination</b> wallet (retaining ~<b>{DISTRIBUTION_GAS_RESERVE_ETH} ETH</b> L2+L1 gas
          per transfer). Double-check the destination address — blockchain transactions cannot be reversed, and
          WarpDEX is not liable for transfers sent to an incorrect address.
        </div>
      </div>

      {/* Header Controls & Destination Selector */}
      <section className="agent-card" aria-label="Wallet Distribution Control Center">
        <div className="agent-card-head">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <GitFork size={17} className="text-brand shrink-0" />
              <h2>Wallet Distribution · 1-Click Consolidation Flow</h2>
              <span className="agent-exec-mode-badge is-live">ROBINHOOD MAINNET (#4663)</span>
              <HelpTip
                title="How Wallet Distribution Works"
                text="Collect native ETH from up to 5 trading wallets back into your Main Connected Wallet or any custom 0x address in one concurrent batch. Locked DB profiles show Unlock PK so you can decrypt their RAM signer right here."
              />
            </div>
            <p>
              Real-time n8n topology mapping — track exactly which source wallets consolidate into your Main or Custom Wallet.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              className="agent-chip-btn !h-8 !px-3"
              disabled={balancesLoading}
              onClick={onRefreshBalances}>
              <RefreshCw size={12} className={balancesLoading ? 'animate-spin' : ''} /> Refresh ETH
            </button>
          </div>
        </div>

        {/* n8n Visual Mapping Topology: 5 Source Bubbles -> Animated SVG Curves -> Destination Hub */}
        <div className="agent-dist-board">
          {/* LEFT: Source Wallet Nodes */}
          <div className="agent-dist-col-sources" aria-label="Source wallets">
            <div className="agent-dist-col-title">
              <span>Source Wallets ({plan.items.length}/5)</span>
              <small>{totalReadyCount} funded &amp; ready</small>
            </div>

            <div className="agent-dist-source-list">
              {plan.items.map((item, idx) => {
                const color = NODE_COLORS[idx % NODE_COLORS.length]
                const activeFlow = item.selected && item.status === 'ready'
                const latestTx = txResults.find(r => r.fromAddress.toLowerCase() === item.address.toLowerCase())

                return (
                  <div
                    key={item.id}
                    className={
                      'agent-dist-node ' +
                      (activeFlow ? 'is-active ' : '') +
                      (item.status === 'is_destination' ? 'is-target' : '')
                    }
                    style={{ '--node-color': color } as React.CSSProperties}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          disabled={item.status !== 'ready'}
                          onChange={() => toggleSource(item.id)}
                          aria-label={`Include ${item.label} in sweep`}
                          className="accent-[var(--blue)] cursor-pointer shrink-0"
                        />
                        <span
                          className="agent-dist-dot"
                          style={{ backgroundColor: color, boxShadow: activeFlow ? `0 0 10px ${color}` : 'none' }}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="text-xs truncate">
                              #{idx + 1} {item.label}
                            </strong>
                            {item.status === 'is_destination' && (
                              <span className="agent-dist-pill is-dest">TARGET HUB</span>
                            )}
                            {item.status === 'ready' && (
                              <span className="agent-dist-pill is-ready">READY</span>
                            )}
                            {item.status === 'locked' && (
                              <span className="agent-dist-pill is-locked">LOCKED</span>
                            )}
                            {item.status === 'insufficient' && (
                              <span className="agent-dist-pill is-empty">EMPTY / GAS ONLY</span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-muted truncate">
                            {item.address.slice(0, 8)}…{item.address.slice(-6)}
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-xs font-bold font-mono inline-flex items-center gap-1">
                          <EthSymbol size={11} /> {item.balanceEth.toFixed(5)}
                        </div>
                        <div className="text-[10.5px] font-mono text-muted">
                          {item.status === 'ready'
                            ? `Send ${item.sweepableEth.toFixed(5)} ETH`
                            : item.status === 'is_destination'
                              ? 'Receiving ETH'
                              : item.status === 'locked'
                                ? 'Key required'
                                : 'No excess ETH'}
                        </div>
                      </div>
                    </div>

                    {item.status === 'locked' && !item.isPrimary && (
                      <div className="mt-2 pt-2 border-t border-line/70 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[#f59e0b]">
                          Unlock private key in session RAM to include this wallet.
                        </span>
                        <button
                          type="button"
                          className="agent-chip-btn text-[#f59e0b] border-[#f59e0b]/40 shrink-0"
                          onClick={() => {
                            const orig = wallets.find(w => w.id === item.id)
                            if (orig) onUnlockWallet(orig)
                          }}>
                          <KeyRound size={11} /> Unlock PK
                        </button>
                      </div>
                    )}

                    {item.isPrimary && !walletConnected && (
                      <div className="mt-2 pt-2 border-t border-line/70 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-muted">Connect wallet to use as source or target.</span>
                        <button type="button" className="agent-chip-btn text-brand" onClick={onConnectWallet}>
                          <Wallet size={11} /> Connect
                        </button>
                      </div>
                    )}

                    {latestTx && (
                      <div
                        className={
                          'mt-2 pt-1.5 border-t border-line/70 flex items-center justify-between gap-2 text-[11px] ' +
                          (latestTx.status === 'SUCCESS' ? 'text-up' : 'text-down')
                        }>
                        {latestTx.status === 'SUCCESS' ? (
                          <>
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <CheckCircle2 size={12} /> Sent {latestTx.sentEth.toFixed(5)} ETH
                            </span>
                            {latestTx.txHash && (
                              <a
                                href={`${NETWORK.explorerUrl}/tx/${latestTx.txHash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-mono hover:underline">
                                {latestTx.txHash.slice(0, 8)}… <ExternalLink size={10} />
                              </a>
                            )}
                          </>
                        ) : (
                          <span className="truncate">{latestTx.error ?? 'Transfer failed'}</span>
                        )}
                      </div>
                    )}

                    {/* Right-side output port dot (desktop n8n connector) */}
                    <span
                      className="agent-dist-port-out"
                      style={{
                        borderColor: activeFlow ? color : 'var(--line)',
                        backgroundColor: activeFlow ? color : 'var(--bg)',
                      }}
                      aria-hidden="true"
                    />
                  </div>
                )
              })}
            </div>
          </div>

          {/* CENTER: n8n Animated Bezier Flow Pipes */}
          <div className="agent-dist-pipes" aria-hidden="true">
            <svg viewBox={`0 0 260 ${svgHeight}`} preserveAspectRatio="none" className="agent-dist-svg">
              <defs>
                {NODE_COLORS.map((c, idx) => (
                  <filter key={idx} id={`glow-${idx}`} x="-20%" y="-20%" width="140%" height="140%">
                    <feGaussianBlur stdDeviation="2.5" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                ))}
              </defs>
              {plan.items.map((item, idx) => {
                const color = NODE_COLORS[idx % NODE_COLORS.length]
                const y1 = Math.round(((idx + 0.5) / rowCount) * svgHeight)
                const y2 = Math.round(svgHeight / 2)
                const pathD = `M 4 ${y1} C 115 ${y1}, 145 ${y2}, 256 ${y2}`
                const isFlowing = item.selected && item.status === 'ready'
                const isDest = item.status === 'is_destination'

                return (
                  <g key={item.id}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={isFlowing ? color : 'rgba(148, 163, 184, 0.25)'}
                      strokeWidth={isFlowing ? 3 : 1.5}
                      strokeDasharray={isFlowing ? '8 6' : isDest ? '2 6' : '5 5'}
                      className={isFlowing ? 'agent-dist-flow-path' : ''}
                      filter={isFlowing ? `url(#glow-${idx % NODE_COLORS.length})` : undefined}
                    />
                    {isFlowing && (
                      <circle r="4.2" fill={color} filter={`url(#glow-${idx % NODE_COLORS.length})`}>
                        <animateMotion dur={`${1.4 + idx * 0.18}s`} repeatCount="indefinite" path={pathD} />
                      </circle>
                    )}
                  </g>
                )
              })}
            </svg>
            <div className="agent-dist-pipe-badge">
              <span>{totalSelectedCount > 0 ? `${totalSelectedCount} Stream${totalSelectedCount > 1 ? 's' : ''} Active` : 'Idle Routing'}</span>
              <ArrowRight size={13} className={totalSelectedCount > 0 ? 'text-up' : 'text-muted'} />
            </div>
          </div>

          {/* RIGHT: Destination Main / Custom Wallet Hub */}
          <div className="agent-dist-col-dest" aria-label="Destination wallet">
            <div className="agent-dist-col-title">
              <span>Destination Hub</span>
              <small>Receiving 1-Click Sweep</small>
            </div>

            <div className={'agent-dist-dest-card ' + (totalSelectedCount > 0 ? 'is-receiving' : '')}>
              <span className="agent-dist-port-in" aria-hidden="true" />

              <div className="agent-tabs w-full" role="group" aria-label="Choose distribution destination">
                <button
                  type="button"
                  className="flex-1"
                  aria-pressed={destMode === 'connected'}
                  onClick={() => setDestMode('connected')}>
                  Main Wallet (Connected)
                </button>
                <button
                  type="button"
                  className="flex-1"
                  aria-pressed={destMode === 'custom'}
                  onClick={() => setDestMode('custom')}>
                  Custom Address
                </button>
              </div>

              {destMode === 'connected' ? (
                connectedAddress ? (
                  <div className="agent-dist-target-box">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-brand inline-flex items-center gap-1">
                        <Wallet size={12} /> Connected Main Wallet
                      </span>
                      <button type="button" className="agent-chip-btn" onClick={handleCopyDest}>
                        {copiedDest ? <Check size={10} className="text-up" /> : <Copy size={10} />} Copy
                      </button>
                    </div>
                    <code className="block mt-1 text-xs font-mono break-all text-ink">{connectedAddress}</code>
                  </div>
                ) : (
                  <div className="agent-dist-target-box">
                    <p className="text-xs text-muted">No wallet connected yet.</p>
                    <button type="button" className="btn btn-primary !h-8 text-xs mt-2 w-full" onClick={onConnectWallet}>
                      <Wallet size={13} /> Connect Main Wallet
                    </button>
                  </div>
                )
              ) : (
                <div className="grid gap-1.5">
                  <label htmlFor="dist-custom-addr" className="text-[11px] font-semibold text-ink">
                    Enter Destination EVM Address (0x...)
                  </label>
                  <input
                    id="dist-custom-addr"
                    type="text"
                    value={customDest}
                    onChange={e => setCustomDest(e.target.value)}
                    placeholder="0x... receiving main wallet or cold vault"
                    className="agent-mini-input w-full font-mono"
                    spellCheck={false}
                  />
                  {customDest.trim().length > 0 && !plan.validDestination && (
                    <small className="text-[11px] text-down font-semibold">
                      Enter a valid 42-character 0x... EVM address.
                    </small>
                  )}
                </div>
              )}

              <div className="agent-params mt-3">
                <div className="agent-param">
                  <span>Current Target ETH</span>
                  <b className="font-mono">{destBalEth.toFixed(5)} ETH</b>
                  <small className="text-[11px] text-muted">{ethUsd ? usd(destBalEth * ethUsd) : 'Robinhood L2'}</small>
                </div>
                <div className="agent-param">
                  <span>Incoming 1-Click Sweep</span>
                  <b className={plan.totalSweepEth > 0 ? 'text-up font-mono' : 'font-mono'}>
                    +{plan.totalSweepEth.toFixed(5)} ETH
                  </b>
                  <small className="text-[11px] text-muted">
                    {ethUsd && plan.totalSweepEth > 0 ? `≈ ${usd(plan.totalSweepEth * ethUsd)}` : `${totalSelectedCount} source wallet(s)`}
                  </small>
                </div>
              </div>

              <div className="rounded-xl border border-line bg-bg px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                <span className="text-muted">Projected Balance After Sweep</span>
                <strong className="font-mono text-ink">{projectedDestEth.toFixed(5)} ETH</strong>
              </div>

              {hasInjectedSource && wrongChain ? (
                <button type="button" className="btn btn-primary !h-10 text-xs w-full mt-2" onClick={onSwitchChain}>
                  Switch to Robinhood Mainnet (#4663)
                </button>
              ) : (
                <button
                  type="button"
                  className="btn agent-btn-live !h-10 text-xs w-full mt-2"
                  disabled={!canSweep}
                  onClick={() => setConfirmOpen(true)}>
                  <Rocket size={14} />{' '}
                  {busy
                    ? 'Broadcasting ETH Transfers…'
                    : `Sweep ${totalSelectedCount} Funded Wallet${totalSelectedCount === 1 ? '' : 's'} (+${plan.totalSweepEth.toFixed(4)} ETH)`}
                </button>
              )}

              <small className="text-[11px] text-muted leading-snug block mt-1.5">
                Gas est. ~{gasPriceGwei} Gwei · Retains {DISTRIBUTION_GAS_RESERVE_ETH} ETH buffer per source so swaps/sweeps never fail for gas.
              </small>
            </div>
          </div>
        </div>
      </section>

      {/* Distribution Execution Log */}
      {txResults.length > 0 && (
        <section className="agent-card" aria-label="Distribution transaction ledger">
          <div className="agent-card-head">
            <div>
              <h2>Distribution Ledger ({txResults.length})</h2>
              <p>On-chain consolidation receipts &amp; Robinhood Explorer verification links</p>
            </div>
          </div>
          <div className="grid gap-1.5">
            {txResults.map((tx, idx) => (
              <div key={`${tx.fromAddress}-${tx.timestamp}-${idx}`} className="agent-pos-row">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={'agent-side-tag ' + (tx.status === 'SUCCESS' ? 'is-buy' : 'is-failed')}>
                      {tx.status}
                    </span>
                    <strong className="text-xs">{tx.walletLabel}</strong>
                    <span className="text-[11px] font-mono text-muted">
                      {tx.fromAddress.slice(0, 6)}…{tx.fromAddress.slice(-4)} → {tx.toAddress.slice(0, 6)}…
                      {tx.toAddress.slice(-4)}
                    </span>
                  </div>
                  {tx.error && <div className="text-[11px] text-down mt-0.5">{tx.error}</div>}
                </div>
                <div className="text-right shrink-0">
                  <div className="text-xs font-bold font-mono">{tx.sentEth.toFixed(5)} ETH</div>
                  {tx.txHash ? (
                    <a
                      href={`${NETWORK.explorerUrl}/tx/${tx.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-brand hover:underline font-mono">
                      {tx.txHash.slice(0, 8)}… <ExternalLink size={10} />
                    </a>
                  ) : (
                    <span className="text-[10.5px] text-muted">{new Date(tx.timestamp).toLocaleTimeString()}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Yes/No Self-Custody Sweep Confirmation Modal */}
      {confirmOpen && (
        <div className="agent-modal-backdrop" role="presentation" onClick={() => !busy && setConfirmOpen(false)}>
          <div
            className="agent-modal-card"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Wallet Distribution Transfer"
            onClick={e => e.stopPropagation()}>
            <div className="agent-modal-head">
              <div className="flex items-center gap-2">
                <ShieldAlert size={17} className="text-[#f59e0b]" />
                <h3>Confirm ETH Consolidation Transfer</h3>
              </div>
              <button
                type="button"
                className="icon-btn !size-7"
                aria-label="Close confirmation"
                disabled={busy}
                onClick={() => setConfirmOpen(false)}>
                <X size={15} />
              </button>
            </div>

            <div className="agent-disclaimer-box" role="alert">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-[#f59e0b]" />
              <span>
                <b>Final Security Check:</b> You are sending <b>{plan.totalSweepEth.toFixed(5)} ETH</b>
                {ethUsd ? ` (${usd(plan.totalSweepEth * ethUsd)})` : ''} across{' '}
                <b>{plan.selectedItems.length}</b> wallet(s) to{' '}
                <code className="font-mono text-ink">{plan.destinationAddress}</code> on Robinhood Mainnet (#4663).
                On-chain transfers are permanent and irreversible.
              </span>
            </div>

            <div className="grid gap-1.5 max-h-48 overflow-y-auto">
              {plan.selectedItems.map(src => (
                <div key={src.id} className="agent-pos-row !py-2">
                  <div className="min-w-0">
                    <strong className="text-xs">{src.label}</strong>
                    <div className="text-[10.5px] font-mono text-muted">
                      {src.address.slice(0, 8)}…{src.address.slice(-6)}
                    </div>
                  </div>
                  <span className="text-xs font-bold font-mono text-up">~{src.sweepableEth.toFixed(5)} ETH</span>
                </div>
              ))}
            </div>

            <div className="agent-modal-actions">
              <button
                type="button"
                className="btn btn-outline !h-9 text-xs flex-1"
                disabled={busy}
                onClick={() => setConfirmOpen(false)}>
                No, Cancel
              </button>
              <button
                type="button"
                className="btn agent-btn-live !h-9 text-xs flex-1"
                disabled={busy}
                onClick={async () => {
                  setConfirmOpen(false)
                  await onExecuteSweep({
                    destinationAddress: plan.destinationAddress,
                    sources: plan.selectedItems,
                  })
                }}>
                <Rocket size={13} /> Yes, Broadcast {plan.selectedItems.length} Transfer{plan.selectedItems.length > 1 ? 's' : ''}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

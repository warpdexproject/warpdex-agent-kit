import { CheckCircle2, Cpu, Crosshair, History, ShieldCheck, Users } from 'lucide-react'
import type { AgentStrategyConfig, ExecutionMode, RouteMode, TokenIntel, WalletSlot } from '../agent-engine'
import { evaluateEntryGate, validateMinOrderUsd } from '../agent-engine'

export function AgentWorkflowCanvas({
  intel,
  strategy,
  overrideGate,
  routeMode,
  execMode,
  ethUsd,
  wallets,
  historyCount,
  securityKeyCount,
  devMonitorRunning,
  onJumpTo,
}: {
  intel: TokenIntel | null
  strategy: AgentStrategyConfig
  overrideGate: boolean
  routeMode: RouteMode
  execMode: ExecutionMode
  ethUsd: number | null
  wallets: WalletSlot[]
  historyCount: number
  securityKeyCount: number
  devMonitorRunning: boolean
  onJumpTo: (sectionId: string) => void
}) {
  const gate = evaluateEntryGate(intel, strategy, overrideGate)
  const activeWallets = wallets.filter(w => w.enabled)
  const totalEth = activeWallets.reduce((sum, w) => sum + (Number(w.amountEth) || 0), 0)
  const totalUsd = validateMinOrderUsd(totalEth, ethUsd).usdValue
  const isLive = execMode === 'LIVE_REAL_MONEY'

  const venueName =
    routeMode === 'auto'
      ? 'Auto Smart Route'
      : routeMode === 'pons_curve'
        ? 'Pons Curve'
        : routeMode === 'direct_v3'
          ? 'Uniswap V3'
          : 'WARPDEX Meta'

  const nodes = [
    {
      id: 'scan',
      target: 'agent-node-scan',
      step: '1. TRIGGER / SCAN',
      title: intel ? `$${intel.token.symbol} Scanned` : 'Scan Token or Dev',
      detail: devMonitorRunning ? 'Dev Watch LIVE + Manual CA' : 'Token CA / Quick Picks',
      status: intel ? ('done' as const) : ('idle' as const),
      icon: Crosshair,
    },
    {
      id: 'gate',
      target: 'agent-node-scan',
      step: '2. AI SAFETY GATE',
      title: !intel
        ? 'Awaiting Token'
        : gate.allowed
          ? `Passed (${intel.score.score}/100)`
          : 'Entry Blocked',
      detail: strategy.minAiScore > 0 ? `Min Score ${strategy.minAiScore}+ · Tax Audit` : 'Tax & Contract Audit',
      status: !intel ? ('idle' as const) : gate.allowed ? ('done' as const) : ('warn' as const),
      icon: ShieldCheck,
    },
    {
      id: 'order',
      target: 'agent-node-trigger',
      step: '3. ORDER & ROUTE',
      title:
        strategy.entryMode === 'INSTANT'
          ? `Instant · ${venueName}`
          : `Dip -${strategy.interceptDipPct}% · ${venueName}`,
      detail: `TP +${strategy.targetTpPct}% · ${strategy.slMode === 'TRAILING_PROFIT_ONLY' ? 'Trail Lock' : `Fixed -${strategy.fixedSlPct}%`}`,
      status: intel && gate.allowed ? ('active' as const) : ('idle' as const),
      icon: Cpu,
    },
    {
      id: 'wallets',
      target: 'agent-node-trigger',
      step: '4. WALLET FLEET',
      title: `${activeWallets.length}/${wallets.length} Wallets · $${totalUsd.toFixed(2)}`,
      detail: isLive ? 'Real EVM ETH Signers' : 'Paper Pool (Virtual ETH)',
      status: activeWallets.length > 0 ? ('active' as const) : ('warn' as const),
      icon: Users,
    },
    {
      id: 'ledger',
      target: 'agent-node-ledger',
      step: '5. HISTORY & SECURITY',
      title: `${historyCount} Recorded Order${historyCount === 1 ? '' : 's'}`,
      detail: securityKeyCount > 0 ? `RAM Vault (${securityKeyCount} Local Key)` : 'Non-Custodial Guarded',
      status: historyCount > 0 ? ('done' as const) : ('idle' as const),
      icon: History,
    },
  ]

  const readySteps = nodes.filter(n => n.status === 'done' || n.status === 'active').length
  const progressPct = Math.round((readySteps / nodes.length) * 100)

  return (
    <section
      className={'agent-n8n-canvas ' + (isLive ? 'is-live' : '')}
      aria-label="Autonomous Trading Workflow Map">
      <div className="agent-n8n-head">
        <div className="flex flex-wrap items-center gap-2">
          <span className="agent-n8n-pill">WORKFLOW BLUEPRINT</span>
          <b>Scan → AI Gate → Order &amp; Route → Multi-Wallet → History &amp; Audit</b>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
          <span className="agent-n8n-meter">
            <i style={{ width: `${progressPct}%` }} />
          </span>
          <span className="font-semibold text-ink">
            {readySteps}/{nodes.length} Ready ({progressPct}%)
          </span>
          <span className="text-muted">Click node to jump</span>
        </div>
      </div>

      <div className="agent-n8n-flow">
        {nodes.map((node, idx) => {
          const Icon = node.icon
          const linkActive = node.status === 'done' || node.status === 'active'
          return (
            <div className="agent-n8n-item" key={node.id}>
              <button
                type="button"
                className={`agent-n8n-node is-${node.status}`}
                onClick={() => onJumpTo(node.target)}>
                <div className="agent-n8n-node-top">
                  <span>{node.step}</span>
                  {node.status === 'done' ? (
                    <CheckCircle2 size={13} className="text-up shrink-0" />
                  ) : (
                    <Icon size={13} className="text-brand shrink-0" />
                  )}
                </div>
                <strong>{node.title}</strong>
                <small>{node.detail}</small>
              </button>

              {idx < nodes.length - 1 && (
                <div
                  className={'agent-n8n-edge ' + (linkActive ? 'is-live' : 'is-standby') + (isLive ? ' is-red' : '')}
                  aria-hidden="true">
                  <svg
                    className="agent-edge-desktop"
                    width="34"
                    height="18"
                    viewBox="0 0 34 18"
                    fill="none">
                    <path d="M2 9 H27" className="agent-edge-track" />
                    <path d="M2 9 H27" className="agent-edge-flow" />
                    <circle cy="9" r="2.2" className="agent-edge-pulse" />
                    <path
                      d="M23.5 4.5 L29.5 9 L23.5 13.5"
                      className="agent-edge-head"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <svg
                    className="agent-edge-mobile"
                    width="18"
                    height="24"
                    viewBox="0 0 18 24"
                    fill="none">
                    <path d="M9 2 V19" className="agent-edge-track" />
                    <path d="M9 2 V19" className="agent-edge-flow" />
                    <circle cx="9" r="2.2" className="agent-edge-pulse-v" />
                    <path
                      d="M4.5 15.5 L9 21 L13.5 15.5"
                      className="agent-edge-head"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}

import { useEffect, useMemo, useState } from 'react'
import {
  fetchShipLayout,
  type ShipLayout,
} from '../api/cargoGrids'
import type { GameChannel } from '../api/uex'
import {
  cratesFromBoxLists,
  maxBoxSizeForLayout,
  packCratesIntoLayout,
  type PackResult,
} from '../lib/cargoPack'
import { loadNotePresets, rackDisplayName } from '../lib/holdRacks'
import { cratesInHoldThroughStep } from '../lib/routeGroups'
import type { Mission, OptimizedRoute } from '../types'
import { HoldViewer } from './HoldViewer'

export interface HoldPanelProps {
  shipName: string | null
  capacityScu: number
  channel: GameChannel
  missions: Mission[]
  route: OptimizedRoute | null
  /** Current route step — hold shows cargo through this stop. */
  step: number
  /** Only marked-done loads/unloads affect the hold. */
  doneActions: ReadonlySet<string>
  /** When false, panel stays mounted but collapsed content unloads the canvas. */
  enabled?: boolean
  /** Rack load-note presets for the route editor (Front of rack 1, …). */
  onLoadNotePresets?: (presets: string[]) => void
}

export function HoldPanel({
  shipName,
  capacityScu,
  channel,
  missions,
  route,
  step,
  doneActions,
  enabled = true,
  onLoadNotePresets,
}: HoldPanelProps) {
  const [collapsed, setCollapsed] = useState(true)
  const [layout, setLayout] = useState<ShipLayout | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const open = enabled && !collapsed

  useEffect(() => {
    if (!open || !shipName) {
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchShipLayout(shipName, channel)
      .then((l) => {
        if (cancelled) return
        setLayout(l)
        if (!l) {
          setError('No cargo grid layout for this ship yet.')
          onLoadNotePresets?.([])
        } else {
          onLoadNotePresets?.(loadNotePresets(l.racks.length))
        }
      })
      .catch((err) => {
        if (cancelled) return
        setLayout(null)
        onLoadNotePresets?.([])
        setError(err instanceof Error ? err.message : 'Failed to load layout')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, shipName, channel, onLoadNotePresets])

  // Prefetch layout for rack presets even while Hold is collapsed.
  useEffect(() => {
    if (!shipName || open) return
    let cancelled = false
    fetchShipLayout(shipName, channel)
      .then((l) => {
        if (cancelled || !l) return
        onLoadNotePresets?.(loadNotePresets(l.racks.length))
        setLayout(l)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [shipName, channel, open, onLoadNotePresets])

  const through = useMemo(() => {
    if (!route) return null
    return cratesInHoldThroughStep(route, missions, step, doneActions)
  }, [route, missions, step, doneActions])

  const crateInputs = useMemo(() => {
    if (!through?.crates.length) return []
    const byKey = new Map<
      string,
      { boxes: number[]; key: string; label: string; loadNote?: string }
    >()
    for (const c of through.crates) {
      const g = byKey.get(c.key)
      if (g) g.boxes.push(c.sizeScu)
      else {
        byKey.set(c.key, {
          boxes: [c.sizeScu],
          key: c.key,
          label: c.label,
          ...(c.loadNote ? { loadNote: c.loadNote } : {}),
        })
      }
    }
    return cratesFromBoxLists([...byKey.values()])
  }, [through])

  const pack: PackResult | null = useMemo(() => {
    if (!layout) return null
    return packCratesIntoLayout(layout, crateInputs)
  }, [layout, crateInputs])

  const holdMaxBoxScu = useMemo(
    () => (layout ? maxBoxSizeForLayout(layout) : 0),
    [layout],
  )

  const haulMaxBoxScu = through?.maxBoxScu ?? 0
  const titleShip = shipName || 'No ship selected'
  const stepLabel = through
    ? `through stop ${through.stepIndex + 1}${through.stopName ? ` · ${through.stopName}` : ''}`
    : null

  return (
    <section
      className={`panel collapsible hold-draft-panel${collapsed ? ' collapsed' : ''}`}
    >
      <button
        type="button"
        className="panel-head collapse-bar"
        onClick={() => setCollapsed((v) => !v)}
        aria-expanded={!collapsed}
      >
        <span className="collapse-title">
          Hold <span className="hold-draft-badge">draft</span>
          <span className="hold-draft-sub">
            {titleShip}
            {stepLabel ? ` · ${stepLabel}` : ''}
            {haulMaxBoxScu > 0 ? ` · max box ${haulMaxBoxScu} SCU` : ''}
          </span>
        </span>
        <span className="collapse-arrow" aria-hidden>
          {collapsed ? '▸' : '▾'}
        </span>
      </button>

      {!collapsed && (
        <div className="hold-draft-body">
          {!route && (
            <p className="hint">Calculate a route — hold follows route details up to the current stop.</p>
          )}
          {route && !shipName && (
            <p className="hint">Pick a ship in Plan to preview its cargo racks.</p>
          )}
          {route && shipName && loading && <p className="hint">Loading layout…</p>}
          {route && shipName && error && (
            <p className="hint hold-draft-error">{error}</p>
          )}
          {route && shipName && layout && pack && through && (
            <>
              <div className="hold-draft-meta">
                <span className="method-tag" title={layout.sourceLabel}>
                  {layout.sourceLabel}
                </span>
                <span
                  className="method-tag"
                  title={layout.racks
                    .map(
                      (r, i) =>
                        `${rackDisplayName(i)} · ${r.capacityScu} SCU · ${r.grid.length}×${r.grid.width}×${r.grid.stack}`,
                    )
                    .join('\n')}
                >
                  {layout.racks.length} rack{layout.racks.length === 1 ? '' : 's'}
                </span>
                <span
                  className="method-tag"
                  title="Only loads/unloads marked done on the route count"
                >
                  Stop {through.stepIndex + 1}
                  {through.stopName ? ` · ${through.stopName}` : ''}
                </span>
                {haulMaxBoxScu > 0 && (
                  <span
                    className="method-tag"
                    title="Largest crate still aboard (route box sizes)"
                  >
                    Max box {haulMaxBoxScu} SCU
                  </span>
                )}
                {holdMaxBoxScu > 0 && (
                  <span
                    className="method-tag"
                    title="Largest crate size that fits in these racks"
                  >
                    Hold max {holdMaxBoxScu} SCU
                  </span>
                )}
                <span className="method-tag">
                  {through.holdScu}
                  {capacityScu > 0 ? ` / ${capacityScu}` : ''} SCU in hold
                </span>
                {pack.leftoverScu > 0 && (
                  <span className="method-tag hold-draft-leftover">
                    {pack.leftoverScu} SCU won’t fit
                  </span>
                )}
                {!crateInputs.length && (
                  <span className="method-tag">Empty at this stop</span>
                )}
              </div>
              <p className="hint hold-draft-box-hint">
                {haulMaxBoxScu > 0 ? (
                  <>
                    Hint: only marked-done loads/unloads through{' '}
                    <strong>
                      stop {through.stepIndex + 1}
                      {through.stopName ? ` · ${through.stopName}` : ''}
                    </strong>
                    {' — '}
                    largest <strong>{haulMaxBoxScu} SCU</strong>
                    {holdMaxBoxScu > 0 && haulMaxBoxScu > holdMaxBoxScu
                      ? `. This hold only fits up to ${holdMaxBoxScu} SCU.`
                      : holdMaxBoxScu > 0
                        ? ` · hold fits up to ${holdMaxBoxScu} SCU.`
                        : '.'}
                  </>
                ) : (
                  <>
                    Hint: mark loads done on the route to place them here
                    {holdMaxBoxScu > 0
                      ? ` · hold fits crates up to ${holdMaxBoxScu} SCU.`
                      : '.'}
                  </>
                )}
              </p>
              <HoldViewer layout={layout} placed={pack.placed} />
              {pack.placed.length > 0 && (
                <ul className="hold-draft-legend">
                  {[
                    ...new Map(
                      pack.placed.map((c) => [c.key, c] as const),
                    ).values(),
                  ].map((c) => (
                    <li key={c.key}>
                      <span
                        className="hold-draft-swatch"
                        style={{ background: c.color }}
                      />
                      {c.label}
                      {c.suggestedNote ? (
                        <span className="hold-draft-legend-note">
                          {c.suggestedNote}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}

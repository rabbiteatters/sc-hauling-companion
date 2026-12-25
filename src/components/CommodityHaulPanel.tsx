import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  fetchCommodityPriceOffers,
  fetchTradeTerminals,
} from '../api/uexTrade'
import type {
  CommodityPriceOffer,
  TradeStopType,
  TradeTerminal,
} from '../api/uexTrade'
import { FieldClearButton } from './FieldClearButton'
import {
  CONTAINER_SIZE_OPTIONS,
  DEFAULT_COMMODITY_ROUTE_FILTERS,
  findCommodityTradeRoutes,
  formatAgeHours,
  formatAuec,
  formatRoi,
  uniqueCommodityNames,
  uniqueTradeOrbits,
  uniqueTradePlaces,
  uniqueTradeSystems,
  defaultSortDir,
} from '../lib/commodityRoutes'
import type {
  CommodityRouteFilters,
  CommodityRouteSort,
  CommodityRouteSortDir,
  CommodityTradeRoute,
} from '../lib/commodityRoutes'
import {
  DEFAULT_ROUND_TRIP_FILTERS,
  ROUND_TRIP_LEG_OPTIONS,
  findCommodityRoundTrips,
  formatRoundTripDistance,
  formatRoundTripProfitPerGm,
} from '../lib/commodityRoundTrip'
import type {
  RoundTripFilters,
  RoundTripRoute,
} from '../lib/commodityRoundTrip'

type HaulMode = 'oneway' | 'roundtrip'

const STOP_TYPES: { value: TradeStopType | ''; label: string }[] = [
  { value: '', label: 'Any' },
  { value: 'station', label: 'Station' },
  { value: 'outpost', label: 'Outpost' },
  { value: 'city', label: 'City' },
  { value: 'other', label: 'Other' },
]

const AGE_OPTIONS = [
  { value: 1, label: '1 hour' },
  { value: 3, label: '3 hours' },
  { value: 6, label: '6 hours' },
  { value: 12, label: '12 hours' },
  { value: 24, label: '24 hours' },
  { value: 48, label: '48 hours' },
  { value: 168, label: '7 days' },
  { value: 0, label: 'Any age' },
]

const SORT_OPTIONS: { value: CommodityRouteSort; label: string }[] = [
  { value: 'profitScu', label: 'Profit / SCU' },
  { value: 'profitTrip', label: 'Income' },
  { value: 'roi', label: 'ROI %' },
  { value: 'updated', label: 'Freshest prices' },
  { value: 'commodity', label: 'Commodity A–Z' },
]

type SortColumn = CommodityRouteSort

type Props = {
  capacityScu: number
  active: boolean
}

let tradeCache:
  | {
      at: number
      terminals: TradeTerminal[]
      offers: CommodityPriceOffer[]
    }
  | null = null

const CACHE_MS = 20 * 60 * 1000

async function loadTradeData(force = false): Promise<{
  terminals: TradeTerminal[]
  offers: CommodityPriceOffer[]
}> {
  if (!force && tradeCache && Date.now() - tradeCache.at < CACHE_MS) {
    return { terminals: tradeCache.terminals, offers: tradeCache.offers }
  }
  const [terminals, offers] = await Promise.all([
    fetchTradeTerminals(),
    fetchCommodityPriceOffers(),
  ])
  tradeCache = { at: Date.now(), terminals, offers }
  return { terminals, offers }
}

export function CommodityHaulPanel({ capacityScu, active }: Props) {
  const [mode, setMode] = useState<HaulMode>('oneway')
  const [filters, setFilters] = useState<CommodityRouteFilters>(() => ({
    ...DEFAULT_COMMODITY_ROUTE_FILTERS,
    capacityScu,
  }))
  const [rtFilters, setRtFilters] = useState<RoundTripFilters>(() => ({
    ...DEFAULT_ROUND_TRIP_FILTERS,
    capacityScu,
  }))
  const [terminals, setTerminals] = useState<TradeTerminal[]>([])
  const [offers, setOffers] = useState<CommodityPriceOffer[]>([])
  const [routes, setRoutes] = useState<CommodityTradeRoute[]>([])
  const [loops, setLoops] = useState<RoundTripRoute[]>([])
  const [expandedLoop, setExpandedLoop] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [loadedAt, setLoadedAt] = useState(0)

  useEffect(() => {
    setFilters((prev) =>
      prev.capacityScu === capacityScu ? prev : { ...prev, capacityScu },
    )
    setRtFilters((prev) =>
      prev.capacityScu === capacityScu ? prev : { ...prev, capacityScu },
    )
  }, [capacityScu])

  // Prefetch UEX terminals (and prices) when the tab opens so lists fill.
  useEffect(() => {
    if (!active || terminals.length) return
    let cancelled = false
    void (async () => {
      try {
        const data = await loadTradeData(false)
        if (cancelled) return
        setTerminals(data.terminals)
        setOffers(data.offers)
        setLoadedAt(tradeCache?.at ?? Date.now())
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Could not load UEX trade data.',
          )
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [active, terminals.length])

  const systems = useMemo(() => uniqueTradeSystems(terminals), [terminals])
  const startOrbits = useMemo(
    () => uniqueTradeOrbits(terminals, filters.startSystems),
    [terminals, filters.startSystems],
  )
  const endOrbits = useMemo(
    () => uniqueTradeOrbits(terminals, filters.endSystems),
    [terminals, filters.endSystems],
  )
  const startPlaces = useMemo(
    () =>
      uniqueTradePlaces(terminals, filters.startSystems, filters.startOrbit),
    [terminals, filters.startSystems, filters.startOrbit],
  )
  const endPlaces = useMemo(
    () => uniqueTradePlaces(terminals, filters.endSystems, filters.endOrbit),
    [terminals, filters.endSystems, filters.endOrbit],
  )
  const roundTripPlaces = useMemo(
    () =>
      rtFilters.system
        ? uniqueTradePlaces(terminals, [rtFilters.system])
        : [],
    [terminals, rtFilters.system],
  )
  const commodityNames = useMemo(
    () => uniqueCommodityNames(offers),
    [offers],
  )

  const patch = useCallback((partial: Partial<CommodityRouteFilters>) => {
    setFilters((prev) => {
      const next = { ...prev, ...partial }
      if (partial.startSystems !== undefined) {
        const same =
          partial.startSystems.length === prev.startSystems.length &&
          partial.startSystems.every((s, i) => s === prev.startSystems[i])
        if (!same) {
          next.startOrbit = ''
          next.startPlace = ''
        }
      }
      if (partial.endSystems !== undefined) {
        const same =
          partial.endSystems.length === prev.endSystems.length &&
          partial.endSystems.every((s, i) => s === prev.endSystems[i])
        if (!same) {
          next.endOrbit = ''
          next.endPlace = ''
        }
      }
      if (
        partial.startOrbit !== undefined &&
        partial.startOrbit !== prev.startOrbit
      ) {
        next.startPlace = ''
      }
      if (
        partial.endOrbit !== undefined &&
        partial.endOrbit !== prev.endOrbit
      ) {
        next.endPlace = ''
      }
      return next
    })
  }, [])

  const patchRt = useCallback((partial: Partial<RoundTripFilters>) => {
    setRtFilters((prev) => {
      const next = { ...prev, ...partial }
      if (
        partial.system !== undefined &&
        partial.system.trim().toLowerCase() !== prev.system.trim().toLowerCase()
      ) {
        next.startPlace = ''
      }
      return next
    })
  }, [])

  /** Shared toggles / age / investment / container apply to both modes. */
  const patchShared = useCallback(
    (
      partial: Partial<
        Pick<
          CommodityRouteFilters,
          | 'autoLoadOnly'
          | 'legalOnly'
          | 'monitoredOnly'
          | 'spaceOnly'
          | 'groundOnly'
          | 'loadDockOnly'
          | 'dockingPortOnly'
          | 'maxAgeHours'
          | 'investmentMax'
          | 'containerSize'
          | 'commodityQuery'
        >
      >,
    ) => {
      patch(partial)
      patchRt(partial)
    },
    [patch, patchRt],
  )

  const setSystems = useCallback(
    (side: 'start' | 'end', next: string[]) => {
      patch(side === 'start' ? { startSystems: next } : { endSystems: next })
    },
    [patch],
  )

  const toggleSystem = useCallback(
    (side: 'start' | 'end', system: string) => {
      const selected =
        side === 'start' ? filters.startSystems : filters.endSystems
      const activeAll =
        !selected.length ||
        (systems.length > 0 && selected.length >= systems.length)
      const current = activeAll ? [...systems] : [...selected]
      const has = current.some(
        (s) => s.toLowerCase() === system.toLowerCase(),
      )
      const next = has
        ? current.filter((s) => s.toLowerCase() !== system.toLowerCase())
        : [...current, system]
      // Empty or full set = any (matches UEX “All”).
      if (!next.length || next.length >= systems.length) {
        setSystems(side, [])
        return
      }
      setSystems(
        side,
        systems.filter((s) =>
          next.some((n) => n.toLowerCase() === s.toLowerCase()),
        ),
      )
    },
    [filters.endSystems, filters.startSystems, setSystems, systems],
  )

  const applyOneWay = useCallback(
    (
      nextOffers: CommodityPriceOffer[],
      nextTerminals: TradeTerminal[],
      nextFilters: CommodityRouteFilters,
    ) => {
      setRoutes(
        findCommodityTradeRoutes(nextOffers, nextTerminals, {
          ...nextFilters,
          capacityScu: nextFilters.capacityScu || capacityScu,
        }),
      )
    },
    [capacityScu],
  )

  const applyRoundTrip = useCallback(
    (
      nextOffers: CommodityPriceOffer[],
      nextTerminals: TradeTerminal[],
      nextFilters: RoundTripFilters,
    ) => {
      setLoops(
        findCommodityRoundTrips(nextOffers, nextTerminals, {
          ...nextFilters,
          capacityScu: nextFilters.capacityScu || capacityScu,
        }),
      )
    },
    [capacityScu],
  )

  const runSearch = useCallback(
    async (force = false) => {
      setLoading(true)
      setError('')
      try {
        const data = await loadTradeData(force)
        setTerminals(data.terminals)
        setOffers(data.offers)
        setLoadedAt(tradeCache?.at ?? Date.now())
        if (mode === 'roundtrip') {
          applyRoundTrip(data.offers, data.terminals, {
            ...rtFilters,
            capacityScu,
          })
        } else {
          applyOneWay(data.offers, data.terminals, {
            ...filters,
            capacityScu,
          })
        }
      } catch (err) {
        setRoutes([])
        setLoops([])
        setError(err instanceof Error ? err.message : 'Could not load UEX trade data.')
      } finally {
        setLoading(false)
      }
    },
    [applyOneWay, applyRoundTrip, capacityScu, filters, mode, rtFilters],
  )

  // Re-rank locally when filters change and UEX data is already loaded.
  useEffect(() => {
    if (!offers.length || !terminals.length) return
    if (mode === 'roundtrip') {
      applyRoundTrip(offers, terminals, { ...rtFilters, capacityScu })
    } else {
      applyOneWay(offers, terminals, { ...filters, capacityScu })
    }
  }, [
    applyOneWay,
    applyRoundTrip,
    capacityScu,
    filters,
    mode,
    offers,
    rtFilters,
    terminals,
  ])

  const onHeaderClick = useCallback(
    (column: SortColumn) => {
      if (column === filters.sort) {
        patch({
          sortDir: filters.sortDir === 'asc' ? 'desc' : 'asc',
        })
        return
      }
      if (column === filters.sortSecondary) {
        patch({
          sortSecondaryDir:
            filters.sortSecondaryDir === 'asc' ? 'desc' : 'asc',
        })
        return
      }
      // New column becomes secondary; primary stays put.
      patch({
        sortSecondary: column,
        sortSecondaryDir: defaultSortDir(column),
      })
    },
    [
      filters.sort,
      filters.sortDir,
      filters.sortSecondary,
      filters.sortSecondaryDir,
      patch,
    ],
  )

  const onRankClick = useCallback(
    (column: SortColumn) => {
      if (column === filters.sort) {
        if (!filters.sortSecondary) return
        patch({
          sort: filters.sortSecondary,
          sortDir: filters.sortSecondaryDir,
          sortSecondary: column,
          sortSecondaryDir: filters.sortDir,
        })
        return
      }
      if (column === filters.sortSecondary) {
        patch({
          sort: column,
          sortDir: filters.sortSecondaryDir,
          sortSecondary: filters.sort,
          sortSecondaryDir: filters.sortDir,
        })
      }
    },
    [
      filters.sort,
      filters.sortDir,
      filters.sortSecondary,
      filters.sortSecondaryDir,
      patch,
    ],
  )

  const onHeaderClear = useCallback(
    (column: SortColumn) => {
      if (column === filters.sort) {
        if (filters.sortSecondary) {
          patch({
            sort: filters.sortSecondary,
            sortDir: filters.sortSecondaryDir,
            sortSecondary: '',
            sortSecondaryDir: 'desc',
          })
          return
        }
        patch({
          sort: 'profitScu',
          sortDir: 'desc',
          sortSecondary: '',
          sortSecondaryDir: 'desc',
        })
        return
      }
      if (column === filters.sortSecondary) {
        patch({ sortSecondary: '', sortSecondaryDir: 'desc' })
      }
    },
    [
      filters.sort,
      filters.sortSecondary,
      filters.sortSecondaryDir,
      patch,
    ],
  )

  if (!active) return null

  const shared = mode === 'roundtrip' ? rtFilters : filters
  const resultCount = mode === 'roundtrip' ? loops.length : routes.length

  return (
    <div className="commodity-haul-body">
      <div className="commodity-haul-modes" role="tablist" aria-label="Haul mode">
        <button
          type="button"
          role="tab"
          className={mode === 'oneway' ? 'is-active' : undefined}
          aria-selected={mode === 'oneway'}
          onClick={() => setMode('oneway')}
        >
          One-way
        </button>
        <button
          type="button"
          role="tab"
          className={mode === 'roundtrip' ? 'is-active' : undefined}
          aria-selected={mode === 'roundtrip'}
          onClick={() => setMode('roundtrip')}
        >
          Round trip
        </button>
      </div>

      <p className="hint">
        {mode === 'roundtrip' ? (
          <>
            Pick a system and start location. Loops buy and sell around the
            system, then return to the same place — ranked by total loop
            profit.
          </>
        ) : (
          <>
            Filters mirror{' '}
            <a
              href="https://uexcorp.space/trade/routes/"
              target="_blank"
              rel="noreferrer"
            >
              UEX Trade Routes
            </a>
            : orbit/terminal, investment, container size, autoload, legal,
            monitored, space/ground.
          </>
        )}
      </p>

      <div className="commodity-haul-filters">
        <div className="commodity-haul-checks">
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.autoLoadOnly}
              onChange={(e) => patchShared({ autoLoadOnly: e.target.checked })}
            />
            Autoload
          </label>
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.legalOnly}
              onChange={(e) => patchShared({ legalOnly: e.target.checked })}
            />
            Legal
          </label>
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.monitoredOnly}
              onChange={(e) =>
                patchShared({ monitoredOnly: e.target.checked })
              }
            />
            Monitored
          </label>
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.spaceOnly}
              onChange={(e) =>
                patchShared({
                  spaceOnly: e.target.checked,
                  ...(e.target.checked ? { groundOnly: false } : {}),
                })
              }
            />
            Space
          </label>
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.groundOnly}
              onChange={(e) =>
                patchShared({
                  groundOnly: e.target.checked,
                  ...(e.target.checked ? { spaceOnly: false } : {}),
                })
              }
            />
            Ground
          </label>
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.loadDockOnly}
              onChange={(e) =>
                patchShared({ loadDockOnly: e.target.checked })
              }
            />
            Load dock
          </label>
          <label className="commodity-haul-check">
            <input
              type="checkbox"
              checked={shared.dockingPortOnly}
              onChange={(e) =>
                patchShared({ dockingPortOnly: e.target.checked })
              }
            />
            Docking port
          </label>
        </div>

        <div className="commodity-haul-grid">
          <label className="field">
            <span>Updated within</span>
            <select
              value={shared.maxAgeHours}
              onChange={(e) =>
                patchShared({ maxAgeHours: Number(e.target.value) || 0 })
              }
            >
              {AGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Investment (aUEC)</span>
            <input
              type="number"
              min={0}
              step={1000}
              value={shared.investmentMax || ''}
              placeholder="e.g. 20000"
              onChange={(e) =>
                patchShared({
                  investmentMax: Math.max(0, Number(e.target.value) || 0),
                })
              }
            />
          </label>
          {mode === 'oneway' ? (
            <>
              <label className="field">
                <span>Primary sort</span>
                <select
                  value={filters.sort}
                  onChange={(e) => {
                    const sort = e.target.value as CommodityRouteSort
                    patch({
                      sort,
                      sortDir: defaultSortDir(sort),
                      sortSecondary:
                        filters.sortSecondary === sort
                          ? ''
                          : filters.sortSecondary,
                    })
                  }}
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.value === 'profitTrip'
                        ? `Income (${capacityScu} SCU)`
                        : opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Secondary sort</span>
                <select
                  value={filters.sortSecondary}
                  onChange={(e) => {
                    const sortSecondary = e.target
                      .value as CommodityRouteSort | ''
                    patch({
                      sortSecondary,
                      sortSecondaryDir: sortSecondary
                        ? defaultSortDir(sortSecondary)
                        : 'desc',
                    })
                  }}
                >
                  <option value="">None</option>
                  {SORT_OPTIONS.filter((opt) => opt.value !== filters.sort).map(
                    (opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.value === 'profitTrip'
                          ? `Income (${capacityScu} SCU)`
                          : opt.label}
                      </option>
                    ),
                  )}
                </select>
              </label>
            </>
          ) : (
            <>
              <label className="field">
                <span>System</span>
                <select
                  value={rtFilters.system}
                  disabled={!systems.length}
                  onChange={(e) => patchRt({ system: e.target.value })}
                >
                  <option value="">Select system…</option>
                  {systems.map((system) => (
                    <option key={system} value={system}>
                      {system}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Max legs</span>
                <select
                  value={rtFilters.maxLegs}
                  onChange={(e) =>
                    patchRt({ maxLegs: Number(e.target.value) || 2 })
                  }
                >
                  {ROUND_TRIP_LEG_OPTIONS.map((n) => (
                    <option key={n} value={n}>
                      {n} legs ({n === 2 ? 'A→B→A' : `up to ${n} stops`})
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="field">
            <span>Container size</span>
            <select
              value={shared.containerSize}
              onChange={(e) =>
                patchShared({ containerSize: Number(e.target.value) || 0 })
              }
            >
              <option value={0}>Any</option>
              {CONTAINER_SIZE_OPTIONS.map((size) => (
                <option key={size} value={size}>
                  {size} SCU
                </option>
              ))}
            </select>
          </label>

          {mode === 'oneway' ? (
            <>
              <div className="field commodity-haul-span-2">
                <span>Star system: Start</span>
                <SystemMultiSelect
                  systems={systems}
                  selected={filters.startSystems}
                  disabled={!systems.length}
                  onToggle={(system) => toggleSystem('start', system)}
                  onAll={() => setSystems('start', [])}
                />
              </div>
              <div className="field commodity-haul-span-2">
                <span>Star system: End</span>
                <SystemMultiSelect
                  systems={systems}
                  selected={filters.endSystems}
                  disabled={!systems.length}
                  onToggle={(system) => toggleSystem('end', system)}
                  onAll={() => setSystems('end', [])}
                />
              </div>

              <SuggestField
                label="Orbit: Start"
                value={filters.startOrbit}
                options={startOrbits}
                placeholder={startOrbits.length ? 'e.g. Hurston' : 'Loading…'}
                disabled={!terminals.length}
                onChange={(v) => patch({ startOrbit: v })}
              />
              <SuggestField
                label="Orbit: End"
                value={filters.endOrbit}
                options={endOrbits}
                placeholder={endOrbits.length ? 'e.g. microTech' : 'Loading…'}
                disabled={!terminals.length}
                onChange={(v) => patch({ endOrbit: v })}
              />
              <SuggestField
                label="Terminal: Start"
                value={filters.startPlace}
                options={startPlaces}
                placeholder={
                  startPlaces.length ? 'e.g. Everus Harbor' : 'Loading…'
                }
                disabled={!terminals.length}
                onChange={(v) => patch({ startPlace: v })}
              />
              <SuggestField
                label="Terminal: End"
                value={filters.endPlace}
                options={endPlaces}
                placeholder={
                  endPlaces.length ? 'e.g. Port Tressler' : 'Loading…'
                }
                disabled={!terminals.length}
                onChange={(v) => patch({ endPlace: v })}
              />

              <label className="field">
                <span>Buy stop type</span>
                <select
                  value={filters.startStopType}
                  onChange={(e) =>
                    patch({
                      startStopType: e.target.value as TradeStopType | '',
                    })
                  }
                >
                  {STOP_TYPES.map((opt) => (
                    <option key={`buy-${opt.value || 'any'}`} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Sell stop type</span>
                <select
                  value={filters.endStopType}
                  onChange={(e) =>
                    patch({
                      endStopType: e.target.value as TradeStopType | '',
                    })
                  }
                >
                  {STOP_TYPES.map((opt) => (
                    <option
                      key={`sell-${opt.value || 'any'}`}
                      value={opt.value}
                    >
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <SuggestField
              className="commodity-haul-span-2"
              label="Start / end location"
              value={rtFilters.startPlace}
              options={roundTripPlaces}
              placeholder={
                !rtFilters.system
                  ? 'Select a system first…'
                  : roundTripPlaces.length
                    ? 'e.g. Port Tressler'
                    : 'Loading…'
              }
              disabled={!rtFilters.system || !roundTripPlaces.length}
              onChange={(v) => patchRt({ startPlace: v })}
            />
          )}

          <SuggestField
            className="commodity-haul-span-2"
            label="Commodity"
            value={shared.commodityQuery}
            options={commodityNames}
            placeholder={
              commodityNames.length ? 'e.g. Laranite' : 'Loading commodities…'
            }
            disabled={!commodityNames.length && !offers.length}
            onChange={(v) => patchShared({ commodityQuery: v })}
          />
        </div>
      </div>

      <div className="commodity-haul-actions">
        <button
          type="button"
          className="primary"
          disabled={
            loading ||
            (mode === 'roundtrip' &&
              (!rtFilters.system.trim() || !rtFilters.startPlace.trim()))
          }
          onClick={() => void runSearch(false)}
        >
          {loading
            ? 'Searching…'
            : resultCount
              ? mode === 'roundtrip'
                ? 'Refresh loops'
                : 'Refresh routes'
              : mode === 'roundtrip'
                ? 'Find loops'
                : 'Find routes'}
        </button>
        <button
          type="button"
          className="ghost"
          disabled={loading}
          onClick={() => void runSearch(true)}
        >
          Reload UEX
        </button>
        {loadedAt ? (
          <span className="hint commodity-haul-meta">
            Cached {formatAgeHours(Math.floor(loadedAt / 1000))} ago ·{' '}
            {offers.length.toLocaleString()} prices ·{' '}
            {terminals.length.toLocaleString()} terminals
          </span>
        ) : null}
      </div>

      {error ? <p className="field-error">{error}</p> : null}

      {!loading &&
      offers.length > 0 &&
      (mode === 'roundtrip'
        ? Boolean(rtFilters.system && rtFilters.startPlace) && loops.length === 0
        : routes.length === 0) ? (
        <p className="hint">
          {mode === 'roundtrip'
            ? 'No profitable loops from this start. Try more legs, widen “Updated within”, or loosen Autoload / Legal / Space / Ground.'
            : 'No profitable routes match these filters. Widen “Updated within”, clear orbit/terminal, or turn off Autoload / Legal / Space / Ground.'}
        </p>
      ) : null}

      {mode === 'roundtrip' && loops.length > 0 ? (
        <div className="commodity-haul-table-wrap">
          <table className="commodity-haul-table commodity-haul-loop-table">
            <thead>
              <tr>
                <th scope="col">Loop</th>
                <th scope="col" className="is-num">
                  Profit
                </th>
                <th scope="col" className="is-num">
                  Distance
                </th>
                <th scope="col" className="is-num">
                  aUEC/Gm
                </th>
                <th scope="col" className="is-num">
                  Peak invest
                </th>
                <th scope="col" className="is-num">
                  Updated
                </th>
              </tr>
            </thead>
            <tbody>
              {loops.map((loop) => {
                const open = expandedLoop === loop.key
                const path = [
                  loop.startPlace,
                  ...loop.legs.map((leg) => leg.sell.placeName),
                ].join(' → ')
                return (
                  <Fragment key={loop.key}>
                    <tr
                      className={open ? 'is-expanded' : undefined}
                      onClick={() =>
                        setExpandedLoop(open ? null : loop.key)
                      }
                    >
                      <td>
                        <div className="commodity-haul-cell-main">
                          {loop.legs.length} legs · {path}
                        </div>
                        <div className="commodity-haul-cell-sub">
                          {loop.legs.map((leg) => leg.commodityName).join(' · ')}
                        </div>
                      </td>
                      <td className="is-num commodity-haul-profit">
                        {formatAuec(loop.totalProfit)}
                      </td>
                      <td className="is-num">
                        {formatRoundTripDistance(loop.totalDistanceGm)}
                      </td>
                      <td className="is-num">
                        {formatRoundTripProfitPerGm(loop.profitPerGm)}
                      </td>
                      <td className="is-num">
                        {loop.peakInvestment > 0
                          ? formatAuec(loop.peakInvestment)
                          : '—'}
                      </td>
                      <td className="is-num">
                        {formatAgeHours(loop.updated)}
                      </td>
                    </tr>
                    {open
                      ? loop.legs.map((leg, i) => (
                          <tr key={`${loop.key}-leg-${i}`} className="is-leg">
                            <td colSpan={6}>
                              <div className="commodity-haul-leg">
                                <strong>
                                  {i + 1}. {leg.commodityName}
                                </strong>
                                <span>
                                  Buy {formatAuec(leg.buy.price)} @{' '}
                                  {leg.buy.placeName}
                                </span>
                                <span aria-hidden>→</span>
                                <span>
                                  Sell {formatAuec(leg.sell.price)} @{' '}
                                  {leg.sell.placeName}
                                </span>
                                <span className="commodity-haul-cell-sub">
                                  +{formatAuec(leg.profitPerScu)}/SCU ·{' '}
                                  {formatAuec(leg.profitTrip)} · ~
                                  {leg.tripScu} SCU ·{' '}
                                  {formatRoundTripDistance(leg.distanceGm)}
                                </span>
                              </div>
                            </td>
                          </tr>
                        ))
                      : null}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
          <p className="hint commodity-haul-sort-hint">
            Click a loop to expand legs. Ranked by total profit, then aUEC/Gm.
          </p>
        </div>
      ) : null}

      {mode === 'oneway' && routes.length > 0 ? (
        <div className="commodity-haul-table-wrap">
          <table className="commodity-haul-table">
            <thead>
              <tr>
                <SortTh
                  label="Commodity"
                  column="commodity"
                  primary={filters.sort}
                  primaryDir={filters.sortDir}
                  secondary={filters.sortSecondary}
                  secondaryDir={filters.sortSecondaryDir}
                  onHeaderClick={onHeaderClick}
                  onRankClick={onRankClick}
                  onClear={onHeaderClear}
                />
                <th scope="col">Buy</th>
                <th scope="col">Sell</th>
                <SortTh
                  label="aUEC/SCU"
                  column="profitScu"
                  primary={filters.sort}
                  primaryDir={filters.sortDir}
                  secondary={filters.sortSecondary}
                  secondaryDir={filters.sortSecondaryDir}
                  onHeaderClick={onHeaderClick}
                  onRankClick={onRankClick}
                  onClear={onHeaderClear}
                  align="end"
                />
                <SortTh
                  label="Income"
                  column="profitTrip"
                  primary={filters.sort}
                  primaryDir={filters.sortDir}
                  secondary={filters.sortSecondary}
                  secondaryDir={filters.sortSecondaryDir}
                  onHeaderClick={onHeaderClick}
                  onRankClick={onRankClick}
                  onClear={onHeaderClear}
                  align="end"
                />
                <SortTh
                  label="ROI"
                  column="roi"
                  primary={filters.sort}
                  primaryDir={filters.sortDir}
                  secondary={filters.sortSecondary}
                  secondaryDir={filters.sortSecondaryDir}
                  onHeaderClick={onHeaderClick}
                  onRankClick={onRankClick}
                  onClear={onHeaderClear}
                  align="end"
                />
                <th scope="col" className="is-num">
                  Invest
                </th>
                <SortTh
                  label="Updated"
                  column="updated"
                  primary={filters.sort}
                  primaryDir={filters.sortDir}
                  secondary={filters.sortSecondary}
                  secondaryDir={filters.sortSecondaryDir}
                  onHeaderClick={onHeaderClick}
                  onRankClick={onRankClick}
                  onClear={onHeaderClear}
                  align="end"
                />
              </tr>
            </thead>
            <tbody>
              {routes.map((route) => (
                <tr key={route.key}>
                  <td>
                    <div className="commodity-haul-cell-main">
                      {route.commodityName}
                    </div>
                    <div className="commodity-haul-cell-sub">
                      {route.tripScu > 0 ? `~${route.tripScu} SCU` : '—'}
                      {route.buy.autoLoad && route.sell.autoLoad
                        ? ' · Autoload'
                        : ''}
                      {route.buy.monitored && route.sell.monitored
                        ? ' · Monitored'
                        : ''}
                    </div>
                  </td>
                  <td title={route.buy.terminalName}>
                    <div className="commodity-haul-cell-main">
                      {route.buy.placeName}
                    </div>
                    <div className="commodity-haul-cell-sub">
                      {formatAuec(route.buy.price)} · {route.buy.system}
                      {route.buy.orbitName ? ` · ${route.buy.orbitName}` : ''}
                    </div>
                  </td>
                  <td title={route.sell.terminalName}>
                    <div className="commodity-haul-cell-main">
                      {route.sell.placeName}
                    </div>
                    <div className="commodity-haul-cell-sub">
                      {formatAuec(route.sell.price)} · {route.sell.system}
                      {route.sell.orbitName ? ` · ${route.sell.orbitName}` : ''}
                    </div>
                  </td>
                  <td className="is-num commodity-haul-profit">
                    +{formatAuec(route.profitPerScu)}
                  </td>
                  <td className="is-num">{formatAuec(route.profitTrip)}</td>
                  <td className="is-num">{formatRoi(route.roi)}</td>
                  <td className="is-num">
                    {route.investment > 0 ? formatAuec(route.investment) : '—'}
                  </td>
                  <td className="is-num">{formatAgeHours(route.updated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint commodity-haul-sort-hint">
            Click header: asc/desc (new column → 2nd) · click 1/2: swap ·
            right-click: clear
          </p>
        </div>
      ) : null}
    </div>
  )
}

function SortTh({
  label,
  column,
  primary,
  primaryDir,
  secondary,
  secondaryDir,
  onHeaderClick,
  onRankClick,
  onClear,
  align = 'start',
}: {
  label: string
  column: SortColumn
  primary: CommodityRouteSort
  primaryDir: CommodityRouteSortDir
  secondary: CommodityRouteSort | ''
  secondaryDir: CommodityRouteSortDir
  onHeaderClick: (column: SortColumn) => void
  onRankClick: (column: SortColumn) => void
  onClear: (column: SortColumn) => void
  align?: 'start' | 'end'
}) {
  const rank =
    primary === column ? 1 : secondary === column ? 2 : 0
  const dir =
    rank === 1 ? primaryDir : rank === 2 ? secondaryDir : null
  const ariaSort =
    rank === 1
      ? dir === 'asc'
        ? 'ascending'
        : 'descending'
      : undefined

  return (
    <th
      scope="col"
      className={`${align === 'end' ? 'is-num' : ''}${rank ? ' is-sorted' : ''}`}
      aria-sort={ariaSort}
      onContextMenu={(e) => {
        if (!rank) return
        e.preventDefault()
        onClear(column)
      }}
      title={
        rank
          ? 'Click: toggle asc/desc · Click number: swap 1/2 · Right-click: clear'
          : 'Click to set as secondary sort'
      }
    >
      <button
        type="button"
        className="commodity-haul-sort-btn"
        onClick={() => onHeaderClick(column)}
        onContextMenu={(e) => {
          if (!rank) return
          e.preventDefault()
          onClear(column)
        }}
      >
        <span>{label}</span>
        {dir ? (
          <span className="commodity-haul-sort-dir" aria-hidden>
            {dir === 'asc' ? '↑' : '↓'}
          </span>
        ) : null}
      </button>
      {rank ? (
        <button
          type="button"
          className="commodity-haul-sort-rank"
          aria-label={`Sort rank ${rank}, click to swap primary and secondary`}
          onClick={(e) => {
            e.stopPropagation()
            onRankClick(column)
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onClear(column)
          }}
        >
          {rank}
        </button>
      ) : null}
    </th>
  )
}

function matchSuggest(name: string, q: string): number {
  const n = name.toLowerCase()
  if (n === q) return 0
  if (n.startsWith(q)) return 1
  const idx = n.indexOf(q)
  if (idx >= 0) return 2 + idx
  if (n.split(/\s+/).some((t) => t.startsWith(q))) return 3
  return -1
}

function SuggestField({
  label,
  value,
  options,
  placeholder,
  disabled,
  onChange,
  className,
}: {
  label: string
  value: string
  options: string[]
  placeholder: string
  disabled?: boolean
  onChange: (value: string) => void
  className?: string
}) {
  const [focused, setFocused] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const q = value.trim().toLowerCase()
  const exact = options.some((o) => o.toLowerCase() === q)

  useEffect(() => {
    if (!focused) return
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setFocused(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFocused(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [focused])

  const closest = useMemo(() => {
    if (!focused || !q || exact) return []
    const scored: Array<{ name: string; score: number }> = []
    for (const name of options) {
      const score = matchSuggest(name, q)
      if (score < 0) continue
      scored.push({ name, score })
    }
    scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name))
    return scored.slice(0, 8).map((x) => x.name)
  }, [exact, focused, options, q])

  return (
    <div
      className={`commodity-picker field${className ? ` ${className}` : ''}`}
      ref={rootRef}
    >
      <span>{label}</span>
      <div className="commodity-picker-bar">
        <div className="field-input-wrap">
          <input
            type="text"
            className="commodity-picker-search"
            value={value}
            placeholder={placeholder}
            disabled={disabled}
            onChange={(e) => {
              onChange(e.target.value)
              setFocused(true)
            }}
            onFocus={() => setFocused(true)}
            autoComplete="off"
            spellCheck={false}
          />
          <FieldClearButton
            visible={Boolean(value.trim())}
            onClear={() => {
              onChange('')
              setFocused(true)
            }}
            label={`Clear ${label.toLowerCase()}`}
          />
        </div>
      </div>
      {focused && closest.length > 0 ? (
        <ul
          className="commodity-picker-closest"
          role="listbox"
          aria-label={`${label} matches`}
        >
          {closest.map((name) => (
            <li key={name}>
              <button
                type="button"
                role="option"
                aria-selected={value === name}
                className={value === name ? 'active' : undefined}
                onClick={() => {
                  onChange(name)
                  setFocused(false)
                }}
              >
                {name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function SystemMultiSelect({
  systems,
  selected,
  disabled,
  onToggle,
  onAll,
}: {
  systems: string[]
  selected: string[]
  disabled?: boolean
  onToggle: (system: string) => void
  onAll: () => void
}) {
  const allSelected =
    !selected.length ||
    (systems.length > 0 && selected.length >= systems.length)
  const summary = allSelected
    ? 'All systems'
    : selected.length
      ? selected.join(', ')
      : 'None selected'

  return (
    <div className={`haul-system-multi${disabled ? ' is-disabled' : ''}`}>
      <div className="haul-system-multi-head">
        <span className="haul-system-multi-summary">{summary}</span>
        <button
          type="button"
          className="ghost"
          disabled={disabled || allSelected}
          onClick={onAll}
        >
          Select all
        </button>
      </div>
      <div className="haul-system-multi-list" role="group" aria-label={summary}>
        {systems.length === 0 ? (
          <span className="hint">Loading…</span>
        ) : (
          systems.map((system) => {
            const on =
              allSelected ||
              selected.some((s) => s.toLowerCase() === system.toLowerCase())
            return (
              <div key={system} className="haul-system-multi-row">
                <button
                  type="button"
                  className={on ? 'loc-pm on' : 'loc-pm'}
                  disabled={disabled}
                  aria-pressed={on}
                  aria-label={on ? `Deselect ${system}` : `Select ${system}`}
                  onClick={() => onToggle(system)}
                >
                  <span className="loc-pm-idle" aria-hidden>
                    {on ? '✓' : ''}
                  </span>
                  <span className="loc-pm-hover" aria-hidden>
                    {on ? '−' : '+'}
                  </span>
                </button>
                <span className="haul-system-multi-name">{system}</span>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

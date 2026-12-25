import type {
  CommodityPriceOffer,
  TradeStopType,
  TradeTerminal,
} from '../api/uexTrade'

export type CommodityRouteSort =
  | 'profitScu'
  | 'profitTrip'
  | 'roi'
  | 'updated'
  | 'commodity'

export type CommodityRouteSortDir = 'asc' | 'desc'

export interface CommodityRouteFilters {
  /** Drop price rows older than this many hours (0 = any age). */
  maxAgeHours: number
  autoLoadOnly: boolean
  monitoredOnly: boolean
  legalOnly: boolean
  loadDockOnly: boolean
  dockingPortOnly: boolean
  /** Prefer space stations (UEX "Space"). */
  spaceOnly: boolean
  /** Prefer ground outposts/cities (UEX "Ground"). */
  groundOnly: boolean
  /**
   * Buy-side star systems (UEX multi-select).
   * Empty or all known systems = any.
   */
  startSystems: string[]
  /**
   * Sell-side star systems (UEX multi-select).
   * Empty or all known systems = any.
   */
  endSystems: string[]
  /** Buy orbit substring / exact (empty = any). */
  startOrbit: string
  /** Sell orbit substring / exact (empty = any). */
  endOrbit: string
  /** Buy place / terminal (empty = any). */
  startPlace: string
  /** Sell place / terminal (empty = any). */
  endPlace: string
  /** Buy stop type (empty = any). */
  startStopType: TradeStopType | ''
  /** Sell stop type (empty = any). */
  endStopType: TradeStopType | ''
  /** Commodity name substring (empty = any). */
  commodityQuery: string
  /** Max buy cost for the trip (0 = any). */
  investmentMax: number
  /** Required container size in SCU (0 = any). */
  containerSize: number
  /** Ship hold for trip profit estimate. */
  capacityScu: number
  /** Max routes to return. */
  limit: number
  /** Primary result ranking. */
  sort: CommodityRouteSort
  sortDir: CommodityRouteSortDir
  /** Tie-breaker; empty = none (falls back to profit/SCU then name). */
  sortSecondary: CommodityRouteSort | ''
  sortSecondaryDir: CommodityRouteSortDir
}

export interface CommodityTradeRoute {
  key: string
  commodityId: number
  commodityName: string
  buy: {
    terminalId: number
    terminalName: string
    placeName: string
    orbitName: string
    system: string
    stopType: TradeStopType
    price: number
    scu: number
    updated: number
    autoLoad: boolean
    monitored: boolean
  }
  sell: {
    terminalId: number
    terminalName: string
    placeName: string
    orbitName: string
    system: string
    stopType: TradeStopType
    price: number
    stock: number
    updated: number
    autoLoad: boolean
    monitored: boolean
  }
  profitPerScu: number
  tripScu: number
  profitTrip: number
  investment: number
  /** Profit / buy cost (e.g. 0.25 = 25% ROI). */
  roi: number
  /** Oldest of the two price updates (unix s). */
  updated: number
}

export const DEFAULT_COMMODITY_ROUTE_FILTERS: CommodityRouteFilters = {
  maxAgeHours: 24,
  autoLoadOnly: false,
  monitoredOnly: false,
  legalOnly: false,
  loadDockOnly: false,
  dockingPortOnly: false,
  spaceOnly: false,
  groundOnly: false,
  startSystems: [],
  endSystems: [],
  startOrbit: '',
  endOrbit: '',
  startPlace: '',
  endPlace: '',
  startStopType: '',
  endStopType: '',
  commodityQuery: '',
  investmentMax: 0,
  containerSize: 0,
  capacityScu: 100,
  limit: 40,
  sort: 'profitScu',
  sortDir: 'desc',
  sortSecondary: 'roi',
  sortSecondaryDir: 'desc',
}

/** Ascending compare for a sort key (caller applies asc/desc). */
export function compareCommodityRoutes(
  a: CommodityTradeRoute,
  b: CommodityTradeRoute,
  sort: CommodityRouteSort,
): number {
  switch (sort) {
    case 'profitTrip':
      return a.profitTrip - b.profitTrip
    case 'roi':
      return a.roi - b.roi
    case 'updated':
      return a.updated - b.updated
    case 'commodity':
      return a.commodityName.localeCompare(b.commodityName)
    case 'profitScu':
    default:
      return a.profitPerScu - b.profitPerScu
  }
}

export function defaultSortDir(sort: CommodityRouteSort): CommodityRouteSortDir {
  return sort === 'commodity' ? 'asc' : 'desc'
}

export const CONTAINER_SIZE_OPTIONS = [1, 2, 4, 8, 16, 24, 32] as const

function ageOk(updated: number, maxAgeHours: number, nowSec: number): boolean {
  if (maxAgeHours <= 0) return true
  if (!updated) return false
  return nowSec - updated <= maxAgeHours * 3600
}

function offerTerminal(
  offer: CommodityPriceOffer,
  byId: Map<number, TradeTerminal>,
): TradeTerminal | null {
  return byId.get(offer.terminalId) ?? null
}

function textMatch(haystack: string, needle: string): boolean {
  const q = needle.trim().toLowerCase()
  if (!q) return true
  return haystack.trim().toLowerCase().includes(q)
}

/** Empty selection = any; otherwise system must be in the picked set. */
export function systemAllowed(
  system: string,
  selected: string[],
  allSystems: string[] = [],
): boolean {
  if (!selected.length) return true
  if (allSystems.length && selected.length >= allSystems.length) {
    const all = new Set(allSystems.map((s) => s.toLowerCase()))
    if (selected.every((s) => all.has(s.toLowerCase()))) return true
  }
  const want = new Set(selected.map((s) => s.trim().toLowerCase()).filter(Boolean))
  if (!want.size) return true
  return want.has(system.trim().toLowerCase())
}

/** Primary system used to scope orbit/terminal lists (single pick or none). */
export function primarySystem(selected: string[], allSystems: string[]): string {
  if (!selected.length || selected.length >= allSystems.length) return ''
  return selected.length === 1 ? selected[0]! : ''
}

function containerOk(
  offer: CommodityPriceOffer,
  terminal: TradeTerminal,
  containerSize: number,
): boolean {
  if (containerSize <= 0) return true
  if (offer.containerSizes.includes(containerSize)) return true
  if (terminal.maxContainerSize > 0 && terminal.maxContainerSize >= containerSize) {
    return offer.containerSizes.length === 0
  }
  return false
}

function sideMatches(
  terminal: TradeTerminal,
  offer: CommodityPriceOffer,
  filters: CommodityRouteFilters,
  side: 'start' | 'end',
  nowSec: number,
): boolean {
  if (!ageOk(offer.dateModified, filters.maxAgeHours, nowSec)) return false
  if (filters.autoLoadOnly && !terminal.isAutoLoad) return false
  if (filters.monitoredOnly && !terminal.monitored) return false
  if (filters.loadDockOnly && !terminal.hasLoadingDock) return false
  if (filters.dockingPortOnly && !terminal.hasDockingPort) return false
  if (filters.spaceOnly && !terminal.isSpaceStation) return false
  if (filters.groundOnly && !terminal.isOnGround) return false
  if (!containerOk(offer, terminal, filters.containerSize)) return false

  const systems = side === 'start' ? filters.startSystems : filters.endSystems
  const orbit = side === 'start' ? filters.startOrbit : filters.endOrbit
  const place = side === 'start' ? filters.startPlace : filters.endPlace
  const stopType = side === 'start' ? filters.startStopType : filters.endStopType

  if (!systemAllowed(terminal.system, systems)) return false
  if (stopType && terminal.stopType !== stopType) return false
  if (orbit && !textMatch(terminal.orbitName || terminal.planetName, orbit)) {
    return false
  }
  if (place) {
    const hit =
      textMatch(terminal.placeName, place) || textMatch(terminal.name, place)
    if (!hit) return false
  }
  return true
}

/**
 * Find profitable buy→sell pairs from UEX price rows + terminal metadata.
 * One best sell is paired with each buy (and vice versa via sorting), capped by limit.
 */
export function findCommodityTradeRoutes(
  offers: CommodityPriceOffer[],
  terminals: TradeTerminal[],
  filters: CommodityRouteFilters,
  nowSec = Math.floor(Date.now() / 1000),
): CommodityTradeRoute[] {
  const byId = new Map(terminals.map((t) => [t.id, t]))
  const commodityQ = filters.commodityQuery.trim().toLowerCase()
  const capacity = Math.max(0, filters.capacityScu)
  const investmentMax = Math.max(0, filters.investmentMax)

  type BuySide = {
    offer: CommodityPriceOffer
    terminal: TradeTerminal
  }
  type SellSide = {
    offer: CommodityPriceOffer
    terminal: TradeTerminal
  }

  const buysByCommodity = new Map<number, BuySide[]>()
  const sellsByCommodity = new Map<number, SellSide[]>()

  for (const offer of offers) {
    if (filters.legalOnly && offer.illegal) continue
    if (commodityQ && !offer.commodityName.toLowerCase().includes(commodityQ)) {
      continue
    }
    const terminal = offerTerminal(offer, byId)
    if (!terminal) continue

    if (offer.priceBuy > 0 && offer.statusBuy > 0) {
      if (sideMatches(terminal, offer, filters, 'start', nowSec)) {
        const list = buysByCommodity.get(offer.commodityId) ?? []
        list.push({ offer, terminal })
        buysByCommodity.set(offer.commodityId, list)
      }
    }
    if (offer.priceSell > 0 && offer.statusSell > 0) {
      if (sideMatches(terminal, offer, filters, 'end', nowSec)) {
        const list = sellsByCommodity.get(offer.commodityId) ?? []
        list.push({ offer, terminal })
        sellsByCommodity.set(offer.commodityId, list)
      }
    }
  }

  const routes: CommodityTradeRoute[] = []

  for (const [commodityId, buys] of buysByCommodity) {
    const sells = sellsByCommodity.get(commodityId)
    if (!sells?.length) continue

    // Cap pair explosion: keep cheapest buys and highest sells.
    const topBuys = [...buys]
      .sort((a, b) => a.offer.priceBuy - b.offer.priceBuy)
      .slice(0, 12)
    const topSells = [...sells]
      .sort((a, b) => b.offer.priceSell - a.offer.priceSell)
      .slice(0, 12)

    for (const buy of topBuys) {
      for (const sell of topSells) {
        if (buy.terminal.id === sell.terminal.id) continue
        const profitPerScu = sell.offer.priceSell - buy.offer.priceBuy
        if (profitPerScu <= 0) continue

        const stockCap =
          sell.offer.scuSellStock > 0 ? sell.offer.scuSellStock : capacity || Infinity
        const buyCap = buy.offer.scuBuy > 0 ? buy.offer.scuBuy : capacity || Infinity
        let tripScu = Math.max(
          0,
          Math.min(
            capacity || Math.min(buyCap, stockCap),
            buyCap,
            stockCap,
          ),
        )
        if (investmentMax > 0 && buy.offer.priceBuy > 0) {
          const afford = Math.floor(investmentMax / buy.offer.priceBuy)
          tripScu = Math.min(tripScu, afford)
        }
        if (capacity > 0 && tripScu <= 0) continue
        if (investmentMax > 0 && tripScu <= 0) continue

        const investment =
          (Number.isFinite(tripScu) ? tripScu : 0) * buy.offer.priceBuy
        if (investmentMax > 0 && investment > investmentMax) continue

        const updated = Math.min(
          buy.offer.dateModified || nowSec,
          sell.offer.dateModified || nowSec,
        )

        routes.push({
          key: `${commodityId}:${buy.terminal.id}:${sell.terminal.id}`,
          commodityId,
          commodityName: buy.offer.commodityName,
          buy: {
            terminalId: buy.terminal.id,
            terminalName: buy.terminal.name,
            placeName: buy.terminal.placeName,
            orbitName: buy.terminal.orbitName || buy.terminal.planetName,
            system: buy.terminal.system,
            stopType: buy.terminal.stopType,
            price: buy.offer.priceBuy,
            scu: buy.offer.scuBuy,
            updated: buy.offer.dateModified,
            autoLoad: buy.terminal.isAutoLoad,
            monitored: buy.terminal.monitored,
          },
          sell: {
            terminalId: sell.terminal.id,
            terminalName: sell.terminal.name,
            placeName: sell.terminal.placeName,
            orbitName: sell.terminal.orbitName || sell.terminal.planetName,
            system: sell.terminal.system,
            stopType: sell.terminal.stopType,
            price: sell.offer.priceSell,
            stock: sell.offer.scuSellStock,
            updated: sell.offer.dateModified,
            autoLoad: sell.terminal.isAutoLoad,
            monitored: sell.terminal.monitored,
          },
          profitPerScu,
          tripScu: Number.isFinite(tripScu) ? tripScu : 0,
          profitTrip:
            (Number.isFinite(tripScu) ? tripScu : 0) * profitPerScu,
          investment,
          roi:
            buy.offer.priceBuy > 0
              ? profitPerScu / buy.offer.priceBuy
              : 0,
          updated,
        })
      }
    }
  }

  const primary = filters.sort
  const primaryDir = filters.sortDir === 'asc' ? 1 : -1
  const secondary =
    filters.sortSecondary && filters.sortSecondary !== primary
      ? filters.sortSecondary
      : ''
  const secondaryDir = filters.sortSecondaryDir === 'asc' ? 1 : -1

  const sorted = routes.sort((a, b) => {
    const first = compareCommodityRoutes(a, b, primary) * primaryDir
    if (first !== 0) return first
    if (secondary) {
      const second = compareCommodityRoutes(a, b, secondary) * secondaryDir
      if (second !== 0) return second
    }
    if (primary !== 'profitScu') {
      const byScu = b.profitPerScu - a.profitPerScu
      if (byScu !== 0) return byScu
    }
    if (primary !== 'commodity') {
      return a.commodityName.localeCompare(b.commodityName)
    }
    return 0
  })

  // Keep the best route per commodity to avoid flooding the list.
  const seenCommodity = new Set<number>()
  const unique: CommodityTradeRoute[] = []
  for (const route of sorted) {
    if (seenCommodity.has(route.commodityId)) continue
    seenCommodity.add(route.commodityId)
    unique.push(route)
    if (unique.length >= filters.limit) break
  }
  return unique
}

export function formatAuec(n: number): string {
  return `${Math.round(n).toLocaleString()} aUEC`
}

export function formatRoi(roi: number): string {
  if (!Number.isFinite(roi) || roi <= 0) return '—'
  return `${(roi * 100).toFixed(roi >= 0.1 ? 0 : 1)}%`
}

export function formatAgeHours(
  updated: number,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  if (!updated) return '—'
  const hours = Math.max(0, (nowSec - updated) / 3600)
  if (hours < 1) return `${Math.round(hours * 60)}m`
  if (hours < 48) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`
  return `${(hours / 24).toFixed(1)}d`
}

/** Distinct commodity names from UEX price offers. */
export function uniqueCommodityNames(offers: CommodityPriceOffer[]): string[] {
  const names = new Set<string>()
  for (const offer of offers) {
    const name = offer.commodityName.trim()
    if (name) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

export function uniqueTradeSystems(terminals: TradeTerminal[]): string[] {
  return [...new Set(terminals.map((t) => t.system).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b),
  )
}

/** Distinct place names from UEX terminals, optionally limited to systems/orbit. */
export function uniqueTradePlaces(
  terminals: TradeTerminal[],
  systems: string[] | string = [],
  orbit = '',
): string[] {
  const selected = Array.isArray(systems) ? systems : systems ? [systems] : []
  const wantOrbit = orbit.trim().toLowerCase()
  const names = new Set<string>()
  for (const t of terminals) {
    if (!systemAllowed(t.system, selected)) continue
    if (
      wantOrbit &&
      !(t.orbitName || t.planetName).toLowerCase().includes(wantOrbit)
    ) {
      continue
    }
    const place = t.placeName.trim()
    if (place) names.add(place)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

/** Distinct orbit / planet labels from UEX terminals. */
export function uniqueTradeOrbits(
  terminals: TradeTerminal[],
  systems: string[] | string = [],
): string[] {
  const selected = Array.isArray(systems) ? systems : systems ? [systems] : []
  const names = new Set<string>()
  for (const t of terminals) {
    if (!systemAllowed(t.system, selected)) continue
    const orbit = (t.orbitName || t.planetName).trim()
    if (orbit) names.add(orbit)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

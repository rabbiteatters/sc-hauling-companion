import type {
  CommodityPriceOffer,
  TradeStopType,
  TradeTerminal,
} from '../api/uexTrade'
import { distanceBetween, findLocationByName } from '../store/catalog'
import { formatDistance } from './optimizer'
import {
  formatAuec,
  formatAgeHours,
  formatRoi,
  systemAllowed,
} from './commodityRoutes'

export type RoundTripFilters = {
  system: string
  startPlace: string
  /** Number of trade legs in the loop (2 = A→B→A). */
  maxLegs: number
  capacityScu: number
  investmentMax: number
  maxAgeHours: number
  autoLoadOnly: boolean
  monitoredOnly: boolean
  legalOnly: boolean
  loadDockOnly: boolean
  dockingPortOnly: boolean
  spaceOnly: boolean
  groundOnly: boolean
  containerSize: number
  commodityQuery: string
  /** Max loops to return. */
  limit: number
}

export type RoundTripStop = {
  placeName: string
  terminalName: string
  orbitName: string
  system: string
  stopType: TradeStopType
  price: number
  autoLoad: boolean
  monitored: boolean
}

export type RoundTripLeg = {
  commodityId: number
  commodityName: string
  buy: RoundTripStop
  sell: RoundTripStop
  profitPerScu: number
  tripScu: number
  profitTrip: number
  investment: number
  roi: number
  updated: number
  distanceGm: number | null
}

export type RoundTripRoute = {
  key: string
  system: string
  startPlace: string
  legs: RoundTripLeg[]
  totalProfit: number
  peakInvestment: number
  totalDistanceGm: number | null
  profitPerGm: number | null
  /** Oldest price update across legs (unix s). */
  updated: number
}

export const DEFAULT_ROUND_TRIP_FILTERS: RoundTripFilters = {
  system: '',
  startPlace: '',
  maxLegs: 3,
  capacityScu: 100,
  investmentMax: 0,
  maxAgeHours: 24,
  autoLoadOnly: false,
  monitoredOnly: false,
  legalOnly: false,
  loadDockOnly: false,
  dockingPortOnly: false,
  spaceOnly: false,
  groundOnly: false,
  containerSize: 0,
  commodityQuery: '',
  limit: 24,
}

export const ROUND_TRIP_LEG_OPTIONS = [2, 3, 4] as const

function ageOk(updated: number, maxAgeHours: number, nowSec: number): boolean {
  if (maxAgeHours <= 0) return true
  if (!updated) return false
  return nowSec - updated <= maxAgeHours * 3600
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

function terminalOk(
  terminal: TradeTerminal,
  offer: CommodityPriceOffer,
  filters: RoundTripFilters,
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
  if (!systemAllowed(terminal.system, [filters.system])) return false
  return true
}

function placeKey(placeName: string): string {
  return placeName.trim().toLowerCase()
}

function stopFrom(
  terminal: TradeTerminal,
  price: number,
): RoundTripStop {
  return {
    placeName: terminal.placeName || terminal.name,
    terminalName: terminal.name,
    orbitName: terminal.orbitName || terminal.planetName,
    system: terminal.system,
    stopType: terminal.stopType,
    price,
    autoLoad: terminal.isAutoLoad,
    monitored: terminal.monitored,
  }
}

type PlaceOffer = {
  offer: CommodityPriceOffer
  terminal: TradeTerminal
}

type GraphEdge = RoundTripLeg

function resolveDistanceGm(fromPlace: string, toPlace: string): number | null {
  if (placeKey(fromPlace) === placeKey(toPlace)) return 0
  const a = findLocationByName(fromPlace)
  const b = findLocationByName(toPlace)
  if (!a || !b) return null
  return distanceBetween(a, b)
}

function buildLeg(
  buy: PlaceOffer,
  sell: PlaceOffer,
  capacity: number,
  investmentMax: number,
): RoundTripLeg | null {
  if (buy.terminal.id === sell.terminal.id) return null
  if (placeKey(buy.terminal.placeName) === placeKey(sell.terminal.placeName)) {
    return null
  }
  const profitPerScu = sell.offer.priceSell - buy.offer.priceBuy
  if (profitPerScu <= 0) return null

  const stockCap =
    sell.offer.scuSellStock > 0 ? sell.offer.scuSellStock : capacity || Infinity
  const buyCap = buy.offer.scuBuy > 0 ? buy.offer.scuBuy : capacity || Infinity
  let tripScu = Math.max(
    0,
    Math.min(capacity || Math.min(buyCap, stockCap), buyCap, stockCap),
  )
  if (investmentMax > 0 && buy.offer.priceBuy > 0) {
    tripScu = Math.min(tripScu, Math.floor(investmentMax / buy.offer.priceBuy))
  }
  if ((capacity > 0 || investmentMax > 0) && tripScu <= 0) return null

  const investment =
    (Number.isFinite(tripScu) ? tripScu : 0) * buy.offer.priceBuy
  if (investmentMax > 0 && investment > investmentMax) return null

  const buyPlace = buy.terminal.placeName || buy.terminal.name
  const sellPlace = sell.terminal.placeName || sell.terminal.name

  return {
    commodityId: buy.offer.commodityId,
    commodityName: buy.offer.commodityName,
    buy: stopFrom(buy.terminal, buy.offer.priceBuy),
    sell: stopFrom(sell.terminal, sell.offer.priceSell),
    profitPerScu,
    tripScu: Number.isFinite(tripScu) ? tripScu : 0,
    profitTrip: (Number.isFinite(tripScu) ? tripScu : 0) * profitPerScu,
    investment,
    roi: buy.offer.priceBuy > 0 ? profitPerScu / buy.offer.priceBuy : 0,
    updated: Math.min(
      buy.offer.dateModified || 0,
      sell.offer.dateModified || 0,
    ),
    distanceGm: resolveDistanceGm(buyPlace, sellPlace),
  }
}

/**
 * Best commodity haul loops in one system that start and end at `startPlace`.
 * Legs are sequential buy→sell hops; each stop sells then buys the next load.
 */
export function findCommodityRoundTrips(
  offers: CommodityPriceOffer[],
  terminals: TradeTerminal[],
  filters: RoundTripFilters,
  nowSec = Math.floor(Date.now() / 1000),
): RoundTripRoute[] {
  const system = filters.system.trim()
  const startPlace = filters.startPlace.trim()
  if (!system || !startPlace) return []

  const maxLegs = Math.min(4, Math.max(2, Math.floor(filters.maxLegs) || 2))
  const capacity = Math.max(0, filters.capacityScu)
  const investmentMax = Math.max(0, filters.investmentMax)
  const commodityQ = filters.commodityQuery.trim().toLowerCase()
  const startKey = placeKey(startPlace)

  const byId = new Map(terminals.map((t) => [t.id, t]))

  // Best buy / sell offer per (commodity, place).
  const buys = new Map<string, PlaceOffer>()
  const sells = new Map<string, PlaceOffer>()

  for (const offer of offers) {
    if (filters.legalOnly && offer.illegal) continue
    if (commodityQ && !offer.commodityName.toLowerCase().includes(commodityQ)) {
      continue
    }
    const terminal = byId.get(offer.terminalId)
    if (!terminal) continue
    if (!terminalOk(terminal, offer, filters, nowSec)) continue
    const place = (terminal.placeName || terminal.name).trim()
    if (!place) continue
    const key = `${offer.commodityId}::${placeKey(place)}`

    if (offer.priceBuy > 0 && offer.statusBuy > 0) {
      const prev = buys.get(key)
      if (!prev || offer.priceBuy < prev.offer.priceBuy) {
        buys.set(key, { offer, terminal })
      }
    }
    if (offer.priceSell > 0 && offer.statusSell > 0) {
      const prev = sells.get(key)
      if (!prev || offer.priceSell > prev.offer.priceSell) {
        sells.set(key, { offer, terminal })
      }
    }
  }

  const placeNames = new Map<string, string>()
  for (const { terminal } of [...buys.values(), ...sells.values()]) {
    const place = (terminal.placeName || terminal.name).trim()
    const key = placeKey(place)
    if (!placeNames.has(key)) placeNames.set(key, place)
  }
  if (!placeNames.has(startKey)) return []

  // Outbound edges: fromPlace → toPlace (best profitTrip).
  const outEdges = new Map<string, GraphEdge[]>()
  const buyEntries = [...buys.entries()]
  const sellByCommodityPlace = sells

  for (const [buyKey, buy] of buyEntries) {
    const [commodityIdStr, fromKey] = buyKey.split('::')
    if (!fromKey) continue
    const commodityId = Number(commodityIdStr)
    for (const [toKey, toPlace] of placeNames) {
      if (toKey === fromKey) continue
      const sell = sellByCommodityPlace.get(`${commodityId}::${toKey}`)
      if (!sell) continue
      const leg = buildLeg(buy, sell, capacity, investmentMax)
      if (!leg) continue
      // Prefer display names from the place map (stable casing).
      leg.buy.placeName = placeNames.get(fromKey) ?? leg.buy.placeName
      leg.sell.placeName = placeNames.get(toKey) ?? toPlace
      const list = outEdges.get(fromKey) ?? []
      list.push(leg)
      outEdges.set(fromKey, list)
    }
  }

  // Keep strongest edges per origin to bound search.
  const EDGE_CAP = 10
  for (const [fromKey, list] of outEdges) {
    list.sort((a, b) => b.profitTrip - a.profitTrip || b.profitPerScu - a.profitPerScu)
    // Dedupe by destination place (best only).
    const bestTo = new Map<string, GraphEdge>()
    for (const leg of list) {
      const to = placeKey(leg.sell.placeName)
      const prev = bestTo.get(to)
      if (!prev || leg.profitTrip > prev.profitTrip) bestTo.set(to, leg)
    }
    outEdges.set(
      fromKey,
      [...bestTo.values()]
        .sort((a, b) => b.profitTrip - a.profitTrip)
        .slice(0, EDGE_CAP),
    )
  }

  type PartialPath = {
    places: string[]
    legs: GraphEdge[]
  }

  const found: RoundTripRoute[] = []
  const stack: PartialPath[] = [{ places: [startKey], legs: [] }]

  while (stack.length) {
    const cur = stack.pop()!
    const depth = cur.legs.length
    const here = cur.places[cur.places.length - 1]!
    const edges = outEdges.get(here) ?? []

    for (const edge of edges) {
      const nextKey = placeKey(edge.sell.placeName)

      if (nextKey === startKey) {
        if (depth + 1 < 2 || depth + 1 > maxLegs) continue
        const legs = [...cur.legs, edge]
        const totalProfit = legs.reduce((s, l) => s + l.profitTrip, 0)
        if (totalProfit <= 0) continue
        const peakInvestment = legs.reduce(
          (m, l) => Math.max(m, l.investment),
          0,
        )
        let totalDistanceGm: number | null = 0
        for (const leg of legs) {
          if (leg.distanceGm == null) {
            totalDistanceGm = null
            break
          }
          totalDistanceGm += leg.distanceGm
        }
        const profitPerGm =
          totalDistanceGm != null && totalDistanceGm > 0
            ? totalProfit / totalDistanceGm
            : null
        const updated = Math.min(...legs.map((l) => l.updated || nowSec))
        const pathPlaces = [
          ...cur.places.map((k) => placeNames.get(k) ?? k),
          placeNames.get(startKey) ?? startPlace,
        ]
        found.push({
          key: `${legs.map((l) => l.commodityId).join('-')}:${pathPlaces.join('>')}`,
          system,
          startPlace: placeNames.get(startKey) ?? startPlace,
          legs,
          totalProfit,
          peakInvestment,
          totalDistanceGm,
          profitPerGm,
          updated,
        })
        continue
      }

      if (depth + 1 >= maxLegs) continue
      if (cur.places.includes(nextKey)) continue
      stack.push({
        places: [...cur.places, nextKey],
        legs: [...cur.legs, edge],
      })
    }
  }

  // Unique by place sequence + commodities; keep richest.
  found.sort((a, b) => {
    if (b.totalProfit !== a.totalProfit) return b.totalProfit - a.totalProfit
    if ((b.profitPerGm ?? 0) !== (a.profitPerGm ?? 0)) {
      return (b.profitPerGm ?? 0) - (a.profitPerGm ?? 0)
    }
    const da = a.totalDistanceGm ?? Number.POSITIVE_INFINITY
    const db = b.totalDistanceGm ?? Number.POSITIVE_INFINITY
    return da - db
  })

  const seen = new Set<string>()
  const unique: RoundTripRoute[] = []
  for (const route of found) {
    const sig = route.legs
      .map(
        (l) =>
          `${placeKey(l.buy.placeName)}>${placeKey(l.sell.placeName)}:${l.commodityId}`,
      )
      .join('|')
    if (seen.has(sig)) continue
    seen.add(sig)
    unique.push(route)
    if (unique.length >= filters.limit) break
  }
  return unique
}

export function formatRoundTripDistance(gm: number | null): string {
  if (gm == null) return '—'
  return formatDistance(gm)
}

export function formatRoundTripProfitPerGm(n: number | null): string {
  if (n == null || !Number.isFinite(n) || n <= 0) return '—'
  return `${formatAuec(n)}/Gm`
}

export { formatAuec, formatAgeHours, formatRoi }

/** UEX commodity trade terminals + crowd-sourced prices (no auth). */

const UEX_BASE = 'https://api.uexcorp.uk/2.0'

export type TradeStopType = 'station' | 'outpost' | 'city' | 'other'

export interface TradeTerminal {
  id: number
  name: string
  code: string
  system: string
  /** Planet / body name when present. */
  planetName: string
  /** Orbit / Lagrange label when present (UEX "Orbit"). */
  orbitName: string
  /** Station / outpost / city display name when present. */
  placeName: string
  stopType: TradeStopType
  isAutoLoad: boolean
  hasLoadingDock: boolean
  hasDockingPort: boolean
  hasFreightElevator: boolean
  isSpaceStation: boolean
  isOnGround: boolean
  isNqa: boolean
  isPlayerOwned: boolean
  isRefuel: boolean
  maxContainerSize: number
  /** UEE Stanton is treated as monitored space. */
  monitored: boolean
}

export interface CommodityPriceOffer {
  id: number
  commodityId: number
  commodityName: string
  terminalId: number
  terminalName: string
  priceBuy: number
  priceSell: number
  scuBuy: number
  scuSellStock: number
  statusBuy: number
  statusSell: number
  containerSizes: number[]
  /** Restricted in some jurisdictions (from /commodities). */
  illegal: boolean
  /** Unix seconds — last crowd report. */
  dateModified: number
}

export interface UexCommodityInfo {
  id: number
  name: string
  code: string
  illegal: boolean
}

interface UexTerminalRow {
  id: number
  name: string
  code?: string | null
  type?: string | null
  is_available?: number
  is_available_live?: number
  is_visible?: number
  is_auto_load?: number
  has_loading_dock?: number
  has_docking_port?: number
  has_freight_elevator?: number
  is_nqa?: number
  is_player_owned?: number
  is_refuel?: number
  max_container_size?: number
  star_system_name?: string | null
  planet_name?: string | null
  orbit_name?: string | null
  space_station_name?: string | null
  outpost_name?: string | null
  city_name?: string | null
}

interface UexPriceRow {
  id: number
  id_commodity: number
  id_terminal: number
  price_buy?: number
  price_sell?: number
  scu_buy?: number
  scu_sell_stock?: number
  status_buy?: number
  status_sell?: number
  container_sizes?: string | null
  date_modified?: number
  commodity_name?: string | null
  terminal_name?: string | null
}

interface UexCommodityRow {
  id: number
  name?: string | null
  code?: string | null
  is_illegal?: number
  is_available?: number
  is_visible?: number
}

async function uexGet<T>(path: string): Promise<T[]> {
  const res = await fetch(`${UEX_BASE}${path}`, {
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`UEX ${path} failed (${res.status})`)
  const json = (await res.json()) as { status: string; data?: T[]; message?: string }
  if (json.status !== 'ok' || !Array.isArray(json.data)) {
    throw new Error(json.message || `UEX ${path} returned ${json.status}`)
  }
  return json.data
}

function parseContainerSizes(raw: string | null | undefined): number[] {
  return (raw || '')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
}

function stopTypeOf(t: UexTerminalRow): TradeStopType {
  if (t.space_station_name?.trim()) return 'station'
  if (t.outpost_name?.trim()) return 'outpost'
  if (t.city_name?.trim()) return 'city'
  return 'other'
}

function placeNameOf(t: UexTerminalRow): string {
  return (
    t.space_station_name?.trim() ||
    t.outpost_name?.trim() ||
    t.city_name?.trim() ||
    t.name
  )
}

/** Stanton is UEE-monitored; Pyro / Nyx are not. */
export function isMonitoredSystem(system: string): boolean {
  return system.trim().toLowerCase() === 'stanton'
}

export async function fetchTradeTerminals(): Promise<TradeTerminal[]> {
  const rows = await uexGet<UexTerminalRow>('/terminals')
  return rows
    .filter(
      (t) =>
        t.type === 'commodity' &&
        t.is_available !== 0 &&
        t.is_visible !== 0 &&
        Number.isFinite(t.id),
    )
    .map((t) => {
      const system = (t.star_system_name || '').trim() || 'Unknown'
      const stopType = stopTypeOf(t)
      return {
        id: t.id,
        name: t.name,
        code: (t.code || '').trim(),
        system,
        planetName: (t.planet_name || '').trim(),
        orbitName: (t.orbit_name || '').trim(),
        placeName: placeNameOf(t),
        stopType,
        isAutoLoad: t.is_auto_load === 1,
        hasLoadingDock: t.has_loading_dock === 1,
        hasDockingPort: t.has_docking_port === 1,
        hasFreightElevator: t.has_freight_elevator === 1,
        isSpaceStation: Boolean(t.space_station_name?.trim()) || stopType === 'station',
        isOnGround: stopType === 'outpost' || stopType === 'city',
        isNqa: t.is_nqa === 1,
        isPlayerOwned: t.is_player_owned === 1,
        isRefuel: t.is_refuel === 1,
        maxContainerSize: Number(t.max_container_size) || 0,
        monitored: isMonitoredSystem(system),
      } satisfies TradeTerminal
    })
    .sort((a, b) => a.placeName.localeCompare(b.placeName))
}

export async function fetchUexCommodities(): Promise<UexCommodityInfo[]> {
  const rows = await uexGet<UexCommodityRow>('/commodities')
  return rows
    .filter((c) => Number.isFinite(c.id) && c.is_available !== 0 && c.is_visible !== 0)
    .map((c) => ({
      id: c.id,
      name: (c.name || `Commodity ${c.id}`).trim(),
      code: (c.code || '').trim(),
      illegal: c.is_illegal === 1,
    }))
}

export async function fetchCommodityPriceOffers(
  illegalById?: Map<number, boolean>,
): Promise<CommodityPriceOffer[]> {
  const [rows, commodities] = await Promise.all([
    uexGet<UexPriceRow>('/commodities_prices_all'),
    illegalById ? Promise.resolve(null) : fetchUexCommodities(),
  ])
  const illegal =
    illegalById ??
    new Map((commodities ?? []).map((c) => [c.id, c.illegal] as const))

  return rows
    .filter((r) => Number.isFinite(r.id_terminal) && Number.isFinite(r.id_commodity))
    .map((r) => ({
      id: r.id,
      commodityId: r.id_commodity,
      commodityName: (r.commodity_name || `Commodity ${r.id_commodity}`).trim(),
      terminalId: r.id_terminal,
      terminalName: (r.terminal_name || `Terminal ${r.id_terminal}`).trim(),
      priceBuy: Number(r.price_buy) || 0,
      priceSell: Number(r.price_sell) || 0,
      scuBuy: Number(r.scu_buy) || 0,
      scuSellStock: Number(r.scu_sell_stock) || 0,
      statusBuy: Number(r.status_buy) || 0,
      statusSell: Number(r.status_sell) || 0,
      containerSizes: parseContainerSizes(r.container_sizes),
      illegal: illegal.get(r.id_commodity) === true,
      dateModified: Number(r.date_modified) || 0,
    }))
}

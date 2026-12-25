import { surfaceBody } from '../lib/bodies'
import { HAUL_RANKS, HAUL_TYPES } from '../lib/haulTypes'
import type { Location, Ship } from '../types'
import {
  fetchErkulModularFits,
  findErkulFit,
  type ErkulModularFit,
} from './erkul'
import {
  fetchModularCargoFits,
  findModularFit,
  resolveScWikiVersion,
  type ModularCargoFit,
} from './scWiki'

export { HAUL_RANKS, HAUL_TYPES } from '../lib/haulTypes'

/** Known stations missing coords in the SuperCargo snapshot (Gm). */
export const LOCATION_COORD_OVERRIDES: Record<
  string,
  { x: number; y: number; z: number; system: string; body: string }
> = {
  // Pyro II (Monox) L4 — approximate so Checkmate isn't dropped from the catalog
  'Checkmate Station': {
    x: 14.5,
    y: 18.2,
    z: 0.003,
    system: 'pyro',
    body: 'Pyro II',
  },
}

const UEX_BASE = 'https://api.uexcorp.uk/2.0'
/** Curated UEX terminals + scunpacked coords (same source SuperCargo syncs). */
const LOCATIONS_URL =
  'https://cdn.jsdelivr.net/gh/AquatikJustice/SuperCargo@main/data/uex/locations.json'

export type GameChannel = 'live' | 'ptu'

export interface GameVersions {
  live: string | null
  ptu: string | null
}

interface UexVehicle {
  id: number
  name: string
  name_full: string
  company_name: string | null
  scu: number
  id_parent?: number
  is_addon?: number
  is_cargo?: number
  is_spaceship?: number
  is_ground_vehicle?: number
  container_sizes?: string
}

/**
 * Last-resort modular SCU when Erkul + Star Citizen Wiki lack data.
 * Prefer Erkul LIVE/PTU dumps, then wiki cargo grids.
 */
const MODULAR_SHIP_FALLBACKS: Record<
  number,
  { baseScu: number; cargoModuleScu: number; cargoName: string }
> = {
  // RSI Galaxy — hangar 64 + cargo module 656
  90: {
    baseScu: 64,
    cargoModuleScu: 656,
    cargoName: 'RSI Galaxy + Cargo Module',
  },
  // RSI Aurora Mk II — hull 2 + TS module 6
  278: {
    baseScu: 2,
    cargoModuleScu: 6,
    cargoName: 'RSI Aurora Mk II + Cargo Module',
  },
}

export interface FetchShipsOptions {
  channel?: GameChannel
  /** UEX patch string for the channel, e.g. "4.10.3" / "5.0.0" */
  gameVersion?: string | null
}

function parseContainerSizes(raw: string | null | undefined): number[] {
  return (raw || '')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
}

function toShip(
  id: string,
  name: string,
  manufacturer: string,
  cargoScu: number,
  containerSizes: number[],
): Ship {
  return {
    id,
    name,
    manufacturer,
    cargoScu,
    ...(containerSizes.length ? { containerSizes } : {}),
  }
}

interface UexCommodity {
  id: number
  name: string
  code: string
  kind: string
  is_available?: number
  is_visible?: number
}

export interface CommodityInfo {
  name: string
  /** Normalized category / kind from UEX */
  kind: string
}

function normalizeCommodityKind(kind: string | null | undefined): string {
  const raw = (kind || 'Other').trim() || 'Other'
  const key = raw.toLowerCase()
  const aliases: Record<string, string> = {
    'man-made': 'Man-Made',
    minteral: 'Mineral',
    mineral: 'Mineral',
    organics: 'Organics',
    organic: 'Organics',
    medicine: 'Medical',
    medical: 'Medical',
  }
  return aliases[key] ?? raw
}

interface UexApiLocation {
  name: string
  code: string
  maxContainerSize?: number
  uexId?: number
  hasElevator?: boolean
  x?: number
  y?: number
  z?: number
  system?: string
  operator?: string
  body?: string
}

interface UexTerminal {
  name: string
  space_station_name?: string | null
  outpost_name?: string | null
  city_name?: string | null
  has_loading_dock?: number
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

/** LIVE / PTU patch strings UEX currently operates. */
export async function fetchGameVersions(): Promise<GameVersions> {
  const res = await fetch(`${UEX_BASE}/game_versions`, {
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`UEX /game_versions failed (${res.status})`)
  const json = (await res.json()) as {
    status: string
    data?: { live?: string | null; ptu?: string | null }
    message?: string
  }
  if (json.status !== 'ok' || !json.data || typeof json.data !== 'object') {
    throw new Error(json.message || `UEX /game_versions returned ${json.status}`)
  }
  const live = String(json.data.live || '').trim() || null
  const ptu = String(json.data.ptu || '').trim() || null
  return { live, ptu }
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

type ModularFit = {
  baseScu: number
  moduleScu: number
  fittedScu: number
  maxContainer?: number
}

function asFit(
  src: ErkulModularFit | ModularCargoFit | undefined,
): ModularFit | undefined {
  if (!src || src.moduleScu <= 0) return undefined
  return {
    baseScu: src.baseScu,
    moduleScu: src.moduleScu,
    fittedScu: src.fittedScu,
    ...('maxContainer' in src && src.maxContainer
      ? { maxContainer: src.maxContainer }
      : {}),
  }
}

/**
 * Cargo-capable ships from UEX /vehicles, with modular cargo from
 * Erkul LIVE/PTU dumps (primary), then Star Citizen Wiki, then fallbacks.
 */
export async function fetchShips(opts: FetchShipsOptions = {}): Promise<Ship[]> {
  const channel = opts.channel ?? 'live'
  const vehicles = await uexGet<UexVehicle>('/vehicles')
  const byId = new Map(vehicles.map((v) => [v.id, v]))

  let erkulFits: ErkulModularFit[] = []
  try {
    erkulFits = (await fetchErkulModularFits(channel)).fits
  } catch {
    erkulFits = []
  }

  let wikiFits: ModularCargoFit[] = []
  if (!erkulFits.length) {
    try {
      const wikiVersion = await resolveScWikiVersion(channel, opts.gameVersion)
      wikiFits = await fetchModularCargoFits(wikiVersion)
    } catch {
      wikiFits = []
    }
  }

  const findFit = (shortName: string, fullName: string): ModularFit | undefined =>
    asFit(findErkulFit(erkulFits, shortName)) ||
    asFit(findErkulFit(erkulFits, fullName)) ||
    asFit(findModularFit(wikiFits, shortName)) ||
    asFit(findModularFit(wikiFits, fullName))

  const ships: Ship[] = []
  const handledParents = new Set<number>()

  for (const v of vehicles) {
    if (v.is_addon || v.is_ground_vehicle) continue

    const shortName = (v.name || '').trim()
    const fullName = (v.name_full || v.name || '').trim()
    const mod = findFit(shortName, fullName)
    const fallback = MODULAR_SHIP_FALLBACKS[v.id]

    const uexScu = Math.round(Number(v.scu) || 0)
    // Prefer Erkul/wiki base when UEX is missing/wrong (e.g. Galaxy 468).
    const baseScu = mod
      ? mod.baseScu > 0
        ? mod.baseScu
        : uexScu > 0
          ? uexScu
          : fallback?.baseScu ?? 0
      : fallback
        ? fallback.baseScu
        : uexScu

    const hasModular = (mod && mod.moduleScu > 0) || Boolean(fallback)
    if (baseScu <= 0 && !hasModular) continue

    const name = fullName || shortName
    const manufacturer = v.company_name || 'Unknown'
    let sizes = parseContainerSizes(v.container_sizes)
    if (mod?.maxContainer && !sizes.includes(mod.maxContainer)) {
      sizes = [...sizes, mod.maxContainer].sort((a, b) => a - b)
    }

    if (baseScu > 0) {
      ships.push(toShip(String(v.id), name, manufacturer, baseScu, sizes))
    }

    if (mod && mod.moduleScu > 0) {
      handledParents.add(v.id)
      // TEMP_* / Erkul fitted vs UEX base + module (Retaliator wiki/erkul base 0).
      const fitted = Math.max(mod.fittedScu, baseScu + mod.moduleScu)
      if (fitted > 0) {
        ships.push(
          toShip(
            `${v.id}-cargo`,
            `${name} + Cargo Module`,
            manufacturer,
            fitted,
            sizes,
          ),
        )
      }
      continue
    }

    if (fallback) {
      handledParents.add(v.id)
      const fitted = fallback.baseScu + fallback.cargoModuleScu
      if (fitted > 0) {
        ships.push(
          toShip(
            `${v.id}-cargo`,
            fallback.cargoName,
            manufacturer,
            fitted,
            sizes,
          ),
        )
      }
    }
  }

  // UEX cargo addons with real SCU when Erkul/wiki missed the hull
  const addonScuByParent = new Map<number, number>()
  for (const v of vehicles) {
    if (!v.is_addon || !v.is_cargo) continue
    const parentId = Number(v.id_parent) || 0
    if (!parentId || handledParents.has(parentId)) continue
    const scu = Math.round(Number(v.scu) || 0)
    if (scu <= 0) continue
    addonScuByParent.set(parentId, (addonScuByParent.get(parentId) ?? 0) + scu)
  }

  for (const [parentId, moduleScu] of addonScuByParent) {
    const parent = byId.get(parentId)
    if (!parent || parent.is_ground_vehicle) continue
    const mod = findFit(parent.name, parent.name_full || '')
    const baseScu = mod?.baseScu
      ? mod.baseScu
      : Math.round(Number(parent.scu) || 0)
    const fitted =
      mod?.moduleScu && mod.fittedScu > 0
        ? Math.max(mod.fittedScu, baseScu + moduleScu)
        : baseScu + moduleScu
    if (fitted <= 0) continue
    const manufacturer = parent.company_name || 'Unknown'
    const parentName = parent.name_full || parent.name
    ships.push(
      toShip(
        `${parentId}-cargo`,
        mod?.moduleScu
          ? `${parentName} + Cargo Module`
          : `${parentName} + Cargo`,
        manufacturer,
        fitted,
        parseContainerSizes(parent.container_sizes),
      ),
    )
  }

  // Deduplicate by name keeping highest SCU
  const byName = new Map<string, Ship>()
  for (const s of ships) {
    if (s.cargoScu <= 0) continue
    const prev = byName.get(s.name)
    if (!prev || s.cargoScu > prev.cargoScu) byName.set(s.name, s)
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Commodities with category for the split picker */
export async function fetchCommodities(): Promise<CommodityInfo[]> {
  const rows = await uexGet<UexCommodity>('/commodities')
  return rows
    .filter((c) => c.is_visible !== 0 && c.name)
    .map((c) => ({
      name: c.name.trim(),
      kind: normalizeCommodityKind(c.kind),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Normalize place names for matching UEX terminals ↔ catalog locations. */
function placeMatchKey(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/^admin\s*-\s*/i, '')
    .replace(/^cargo\s+services\s*-\s*/i, '')
    .replace(/^landing\s+services\s*-\s*/i, '')
    .replace(/\s+station$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Places UEX marks with an exterior loading dock (`has_loading_dock`).
 * Soft-fails to empty set so catalog coords still load if UEX is down.
 */
async function fetchUexLoadingDockKeys(): Promise<Set<string>> {
  try {
    const terminals = await uexGet<UexTerminal>('/terminals')
    const keys = new Set<string>()
    for (const t of terminals) {
      if (!t.has_loading_dock) continue
      for (const raw of [t.space_station_name, t.outpost_name, t.city_name, t.name]) {
        if (!raw?.trim()) continue
        const k = placeMatchKey(raw)
        if (k.length >= 3) keys.add(k)
      }
    }
    return keys
  } catch {
    return new Set()
  }
}

function hasUexLoadingDock(locationName: string, dockKeys: Set<string>): boolean {
  // UEX marks Nyx Gateway (Stanton) but leaves (Pyro) all zeros — same station type
  if (/nyx\s*gateway/i.test(locationName)) return true
  const k = placeMatchKey(locationName)
  if (!k) return false
  if (dockKeys.has(k)) return true
  for (const d of dockKeys) {
    if (d.length < 4 || k.length < 4) continue
    if (k === d || k.startsWith(`${d} `) || d.startsWith(`${k} `)) return true
  }
  return false
}

/**
 * Hauling locations with starmap coords (Gm = meters / 1e9).
 * Coords from SuperCargo snapshot; exterior dock flag from live UEX terminals.
 */
export async function fetchLocations(): Promise<Location[]> {
  const [res, dockKeys] = await Promise.all([
    fetch(LOCATIONS_URL, { headers: { Accept: 'application/json' } }),
    fetchUexLoadingDockKeys(),
  ])
  if (!res.ok) throw new Error(`Locations fetch failed (${res.status})`)
  const json = (await res.json()) as { locations?: UexApiLocation[] }
  const rows = json.locations ?? []

  const mapped: Location[] = []
  for (const l of rows) {
    if (!l.name) continue
    const override = LOCATION_COORD_OVERRIDES[l.name]
    const hasCoords = l.x != null && l.y != null
    if (!hasCoords && !override) continue

    const system =
      (override?.system || l.system || '').toLowerCase() || 'unknown'
    const id = slug(l.code || l.name)
    const rawBody =
      override?.body ||
      l.body ||
      (system === 'pyro'
        ? 'Pyro'
        : system === 'stanton'
          ? 'Stanton'
          : system === 'nyx'
            ? 'Nyx'
            : system)
    const body = surfaceBody({
      id,
      name: l.name,
      shortName: shortName(l),
      body: rawBody,
      system,
    })

    mapped.push({
      id,
      name: l.name,
      shortName: shortName(l),
      body,
      type: inferType(l.name),
      system,
      x: override ? override.x : Number(l.x) / 1e9,
      y: override ? override.y : Number(l.y) / 1e9,
      z: override ? override.z : Number(l.z ?? 0) / 1e9,
      aliases: [l.code, l.name, l.operator].filter(Boolean) as string[],
      hasExteriorElevator: hasUexLoadingDock(l.name, dockKeys),
    })
  }

  return mapped.sort((a, b) => a.name.localeCompare(b.name))
}

function shortName(l: UexApiLocation): string {
  if (l.code && l.code !== l.name && l.code.length <= 24) return l.code
  const trimmed = l.name
    .replace(/\s+Station$/i, '')
    .replace(/^Admin\s*-\s*/i, '')
  return trimmed.length > 28 ? trimmed.slice(0, 26) + '…' : trimmed
}

function inferType(name: string): Location['type'] {
  if (/L[1-5]\b/i.test(name)) return 'rest'
  if (/outpost|hdms|mining|research/i.test(name)) return 'outpost'
  if (/station|harbor|point|hex|olisar|tressler|seraphim|baijini|everus|ruin/i.test(name)) {
    return 'station'
  }
  if (/lorville|area\s*18|orison|new babbage/i.test(name)) return 'city'
  return 'landing'
}

export function buildMissionNameOptions(destinations: string[]): string[] {
  const dests = destinations.length ? destinations : ['Ruin Station']
  const out: string[] = []
  for (const rank of HAUL_RANKS) {
    for (const haul of HAUL_TYPES) {
      // Sample a few dests so the list stays usable
      for (const dest of dests.slice(0, 12)) {
        out.push(`${rank} | ${haul} | to ${dest}`)
      }
    }
  }
  return out
}

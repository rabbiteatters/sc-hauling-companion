/**
 * Channel-aware cargo rack layouts for the Hold (draft) viewer.
 * LIVE → sc-cargoplan-shipdata (Motherlode). PTU → sc-cargo.space grids.
 */

import { sortRacksForDisplay } from '../lib/holdRacks'
import type { GameChannel } from './uex'

const SC_CARGO_JSDELIVR =
  'https://cdn.jsdelivr.net/gh/sccargospace/sc-cargo.space@main/src/grids'
/** Draft mirror of Motherlode/cargoplan ships (GitHub release zip is CORS-blocked). */
const CARGOPLAN_LOCAL = `${import.meta.env.BASE_URL}hold-draft/cargoplan-ships.json`

export type StackAxis = '+x' | '-x' | '+y' | '-y' | '+z' | '-z'

export interface CargoRack {
  id: string
  capacityScu: number
  /** Cell counts along length / width / stack height. */
  grid: { length: number; width: number; stack: number }
  origin: [number, number, number]
  stackAxis: StackAxis
  maxCrateSize?: number
}

export interface ShipLayout {
  id: string
  name: string
  totalScu: number
  racks: CargoRack[]
  source: 'cargoplan' | 'sc-cargo'
  channel: GameChannel
  sourceLabel: string
}

interface CargoplanShip {
  id: string
  name: string
  totalScu: number
  racks?: Array<{
    id: string
    capacityScu: number
    grid: { length: number; width: number; stack: number }
    origin: [number, number, number]
    stackAxis?: string
    maxCrateSize?: number
  }>
}

interface ScCargoGridFile {
  manufacturer?: string
  name: string
  alternativeNames?: string[]
  official?: {
    capacity: number
    groups: Array<{
      x: number
      z: number
      grids: Array<{
        x: number
        y: number
        z: number
        width: number
        height: number
        length: number
      }>
    }>
  }
}

let cargoplanCache: Map<string, CargoplanShip> | null = null
let cargoplanPromise: Promise<Map<string, CargoplanShip>> | null = null

function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/^(rsi|aegis|aegs|drake|drak|crusader|crus|origin|orig|anvil|anvl|misc|argo|banu|esperia|kruger|mirai|gatac|cnoi|consolidated outland)\s+/i, '')
    .replace(/\s*\+\s*cargo(?:\s*module)?$/i, '')
    .replace(/\[.*?\]/g, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim()
}

function isCargoFitName(name: string): boolean {
  return /\+\s*cargo|cargo\s*module|\[cargo\]/i.test(name)
}

async function loadCargoplanShips(): Promise<Map<string, CargoplanShip>> {
  if (cargoplanCache) return cargoplanCache
  if (cargoplanPromise) return cargoplanPromise
  cargoplanPromise = (async () => {
    const res = await fetch(CARGOPLAN_LOCAL)
    if (!res.ok) throw new Error(`hold-draft cargoplan mirror failed (${res.status})`)
    const json = (await res.json()) as Record<string, CargoplanShip>
    const map = new Map<string, CargoplanShip>()
    for (const [id, ship] of Object.entries(json)) {
      if (ship?.id || id) map.set(ship.id || id, ship)
    }
    cargoplanCache = map
    return map
  })()
  try {
    return await cargoplanPromise
  } catch (err) {
    cargoplanPromise = null
    throw err
  }
}

function cargoplanToLayout(
  ship: CargoplanShip,
  channel: GameChannel,
): ShipLayout {
  const racks: CargoRack[] = sortRacksForDisplay(
    (ship.racks || []).map((r) => ({
      id: r.id,
      capacityScu: r.capacityScu,
      grid: {
        length: Math.max(1, Math.round(r.grid.length)),
        width: Math.max(1, Math.round(r.grid.width)),
        stack: Math.max(1, Math.round(r.grid.stack)),
      },
      origin: r.origin,
      stackAxis: (r.stackAxis as StackAxis) || '+z',
      ...(r.maxCrateSize ? { maxCrateSize: r.maxCrateSize } : {}),
    })),
  )
  return {
    id: ship.id,
    name: ship.name,
    totalScu: ship.totalScu,
    racks,
    source: 'cargoplan',
    channel,
    sourceLabel: 'LIVE · Motherlode (cargoplan)',
  }
}

function scCargoToLayout(
  file: ScCargoGridFile,
  slug: string,
  channel: GameChannel,
): ShipLayout {
  const racks: CargoRack[] = []
  let i = 0
  for (const group of file.official?.groups || []) {
    for (const g of group.grids || []) {
      const length = Math.max(1, Math.round(g.length))
      const width = Math.max(1, Math.round(g.width))
      const stack = Math.max(1, Math.round(g.height))
      const capacityScu = length * width * stack
      racks.push({
        id: `rack-${i++}`,
        capacityScu,
        grid: { length, width, stack },
        origin: [group.z + g.z, group.x + g.x, g.y],
        stackAxis: '+z',
      })
    }
  }
  const totalScu =
    file.official?.capacity ||
    racks.reduce((s, r) => s + r.capacityScu, 0)
  return {
    id: slug,
    name: file.name,
    totalScu,
    racks: sortRacksForDisplay(racks),
    source: 'sc-cargo',
    channel,
    sourceLabel:
      channel === 'ptu' ? 'PTU · sc-cargo.space' : 'sc-cargo.space (fallback)',
  }
}

/** Known sc-cargo slugs for common hulls / modular fits. */
const SC_CARGO_SLUGS: Record<string, string[]> = {
  galaxy: ['galaxy_base', 'galaxy_cargo', 'galaxy_medical'],
  auroramkii: ['aurora_2', 'aurora_2_cargo'],
  auroramk2: ['aurora_2', 'aurora_2_cargo'],
  retaliator: ['retaliator'],
  c2hercules: ['c2_herc'],
  m2hercules: ['m2_herc'],
  a2hercules: ['a2_herc'],
  cutlassblack: ['cutlass_black'],
  caterpillar: ['caterpillar'],
  corsair: ['corsair'],
  freelancermx: ['freelancer_max'],
  freelancermax: ['freelancer_max'],
  starlancermx: ['starlancer_max'],
  starlancermax: ['starlancer_max'],
  raft: ['raft'],
  hullc: ['hull_c'],
  hulla: ['hull_a'],
  zeusmkiicl: ['zeus_cl'],
  c1spirit: ['c1_spirit'],
}

async function fetchScCargoFile(slug: string): Promise<ScCargoGridFile | null> {
  try {
    const res = await fetch(`${SC_CARGO_JSDELIVR}/${slug}.json`)
    if (!res.ok) return null
    return (await res.json()) as ScCargoGridFile
  } catch {
    return null
  }
}

function pickScCargoSlug(
  key: string,
  wantCargo: boolean,
  candidates: string[],
): string | null {
  if (!candidates.length) return null
  if (wantCargo) {
    const cargo = candidates.find((s) => /cargo/i.test(s))
    if (cargo) return cargo
  }
  const base = candidates.find((s) => !/cargo|medical/i.test(s))
  return base || candidates[0]
}

async function layoutFromScCargo(
  shipName: string,
  channel: GameChannel,
): Promise<ShipLayout | null> {
  const wantCargo = isCargoFitName(shipName)
  const key = normalizeName(shipName)
  const candidates = SC_CARGO_SLUGS[key]
  let slug = candidates
    ? pickScCargoSlug(key, wantCargo, candidates)
    : null

  // Heuristic slug from name
  if (!slug) {
    const base = key
      .replace(/mkii/g, '2')
      .replace(/mki/g, '1')
    slug = wantCargo ? `${base}_cargo` : base
  }

  let file = slug ? await fetchScCargoFile(slug) : null
  if (!file && wantCargo && slug && !slug.includes('cargo')) {
    file = await fetchScCargoFile(`${slug}_cargo`)
    if (file) slug = `${slug}_cargo`
  }
  if (!file || !slug) return null
  return scCargoToLayout(file, slug, channel)
}

function findCargoplanShip(
  map: Map<string, CargoplanShip>,
  shipName: string,
): CargoplanShip | null {
  const key = normalizeName(shipName)
  const wantCargo = isCargoFitName(shipName)

  // Direct id match
  for (const ship of map.values()) {
    const idKey = normalizeName(ship.id.replace(/_/g, ' '))
    const nameKey = normalizeName(ship.name)
    if (idKey === key || nameKey === key) {
      // cargoplan Galaxy file is already the 720 fitted LIVE layout
      if (wantCargo && ship.totalScu < 8 && key.includes('aurora')) {
        continue
      }
      return ship
    }
  }

  // Fuzzy contains
  let best: CargoplanShip | null = null
  for (const ship of map.values()) {
    const nameKey = normalizeName(ship.name)
    const idKey = normalizeName(ship.id.replace(/_/g, ' '))
    if (nameKey.includes(key) || key.includes(nameKey) || idKey === key) {
      if (!best || ship.totalScu > best.totalScu) best = ship
    }
  }
  return best
}

/**
 * Resolve a ship layout for the Hold viewer.
 * LIVE prefers Motherlode/cargoplan; PTU prefers sc-cargo.
 */
export async function fetchShipLayout(
  shipName: string,
  channel: GameChannel,
): Promise<ShipLayout | null> {
  const name = (shipName || '').trim()
  if (!name) return null

  if (channel === 'ptu') {
    const sc = await layoutFromScCargo(name, 'ptu')
    if (sc && sc.racks.length) return sc
    try {
      const map = await loadCargoplanShips()
      const hit = findCargoplanShip(map, name)
      if (hit) {
        const layout = cargoplanToLayout(hit, 'ptu')
        layout.sourceLabel = 'LIVE layout fallback · Motherlode'
        return layout
      }
    } catch {
      /* ignore */
    }
    return null
  }

  // LIVE
  try {
    const map = await loadCargoplanShips()
    const hit = findCargoplanShip(map, name)
    if (hit && hit.racks?.length) {
      // Aurora + cargo: cargoplan only has base 2 — use sc-cargo modular
      if (isCargoFitName(name) && normalizeName(name).includes('aurora')) {
        const sc = await layoutFromScCargo(name, 'live')
        if (sc) return sc
      }
      // Base Galaxy (64) — cargoplan only ships the 720 fit; use sc-cargo hangar.
      if (
        !isCargoFitName(name) &&
        normalizeName(name) === 'galaxy' &&
        hit.totalScu > 100
      ) {
        const sc = await layoutFromScCargo(name, 'live')
        if (sc) return sc
      }
      return cargoplanToLayout(hit, 'live')
    }
  } catch {
    /* fall through */
  }
  return layoutFromScCargo(name, 'live')
}

/** Prefetch cargoplan zip so the first Hold open is faster. */
export function prefetchCargoplanLayouts(): void {
  void loadCargoplanShips().catch(() => {})
}

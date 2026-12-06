/**
 * Greedy voxel packer for Hold (draft) — place crates into CargoRack cells.
 */

import type { CargoRack, ShipLayout } from '../api/cargoGrids'
import {
  lengthScanOrder,
  loadNoteFromPlacement,
  parseLoadNote,
  type LoadAlong,
} from './holdRacks'
import { CRATE_SIZES, type CrateSize } from './spread'

/** Footprint in cells for each legal crate size (length × width × height). */
const CRATE_FOOTPRINT: Record<CrateSize, [number, number, number]> = {
  1: [1, 1, 1],
  2: [2, 1, 1],
  4: [2, 2, 1],
  8: [2, 2, 2],
  16: [4, 2, 2],
  24: [4, 3, 2],
  32: [4, 4, 2],
  64: [8, 4, 2],
}

export interface PackCrateInput {
  sizeScu: number
  /** Stable id for coloring / legend */
  key?: string
  label?: string
  color?: string
  /** User load-position note (e.g. "Front of rack 1"). */
  loadNote?: string
}

export interface PackedCrate {
  sizeScu: number
  key: string
  label: string
  color: string
  rackId: string
  /** 0-based index in layout.racks (display order). */
  rackIndex: number
  /** Cell position inside the rack (local). */
  cell: [number, number, number]
  /** Footprint after chosen rotation (dx, dy, dz) in rack local axes. */
  size: [number, number, number]
  /** World-ish position for rendering (origin + cell). */
  position: [number, number, number]
  /** Suggested load note from this placement. */
  suggestedNote?: string
}

export interface PackResult {
  placed: PackedCrate[]
  leftover: PackCrateInput[]
  packedScu: number
  leftoverScu: number
}

const DEFAULT_COLORS = [
  '#3d8bfd',
  '#3ecf8e',
  '#f0b429',
  '#e85d4c',
  '#a78bfa',
  '#22d3ee',
  '#fb7185',
  '#84cc16',
]

function rotations(foot: [number, number, number]): [number, number, number][] {
  const [a, b, c] = foot
  const out: [number, number, number][] = []
  const seen = new Set<string>()
  for (const dims of [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ] as [number, number, number][]) {
    const k = dims.join('x')
    if (!seen.has(k)) {
      seen.add(k)
      out.push(dims)
    }
  }
  return out
}

function rackExtents(rack: CargoRack): [number, number, number] {
  // Local axes: X=length, Y=width, Z=stack (height)
  return [rack.grid.length, rack.grid.width, rack.grid.stack]
}

function canPlace(
  occ: Uint8Array,
  ex: [number, number, number],
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
): boolean {
  const [EX, EY, EZ] = ex
  if (x + dx > EX || y + dy > EY || z + dz > EZ) return false
  for (let iz = 0; iz < dz; iz++) {
    for (let iy = 0; iy < dy; iy++) {
      for (let ix = 0; ix < dx; ix++) {
        const i = (z + iz) * EX * EY + (y + iy) * EX + (x + ix)
        if (occ[i]) return false
      }
    }
  }
  return true
}

function mark(
  occ: Uint8Array,
  ex: [number, number, number],
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
): void {
  const [EX, EY] = ex
  for (let iz = 0; iz < dz; iz++) {
    for (let iy = 0; iy < dy; iy++) {
      for (let ix = 0; ix < dx; ix++) {
        occ[(z + iz) * EX * EY + (y + iy) * EX + (x + ix)] = 1
      }
    }
  }
}

function tryPlaceInRack(
  state: { rack: CargoRack; ex: [number, number, number]; occ: Uint8Array },
  rackIndex: number,
  crate: PackCrateInput,
  foot: [number, number, number],
  along: LoadAlong,
  colorByKey: Map<string, string>,
  colorIdx: { n: number },
): PackedCrate | null {
  const maxBox = state.rack.maxCrateSize
  if (maxBox && crate.sizeScu > maxBox) return null
  const [EX, EY, EZ] = state.ex
  const rots = rotations(foot)

  for (const [dx, dy, dz] of rots) {
    if (dx > EX || dy > EY || dz > EZ) continue
    const xOrder = lengthScanOrder(EX, dx, along)
    for (let z = 0; z <= EZ - dz; z++) {
      for (let y = 0; y <= EY - dy; y++) {
        for (const x of xOrder) {
          if (!canPlace(state.occ, state.ex, x, y, z, dx, dy, dz)) continue
          mark(state.occ, state.ex, x, y, z, dx, dy, dz)
          const key = crate.key || `s${crate.sizeScu}`
          let color = crate.color || colorByKey.get(key)
          if (!color) {
            color = DEFAULT_COLORS[colorIdx.n % DEFAULT_COLORS.length]
            colorIdx.n += 1
            colorByKey.set(key, color)
          }
          const [ox, oy, oz] = state.rack.origin
          return {
            sizeScu: crate.sizeScu,
            key,
            label: crate.label || `${crate.sizeScu} SCU`,
            color,
            rackId: state.rack.id,
            rackIndex,
            cell: [x, y, z],
            size: [dx, dy, dz],
            position: [ox + x + dx / 2, oy + y + dy / 2, oz + z + dz / 2],
            suggestedNote: loadNoteFromPlacement(rackIndex, x, EX),
          }
        }
      }
    }
  }
  return null
}

/**
 * Pack crates into layout racks (largest size first).
 * Honors load-position notes like "Front of rack 1" when set.
 */
export function packCratesIntoLayout(
  layout: ShipLayout,
  crates: PackCrateInput[],
): PackResult {
  const expanded: PackCrateInput[] = []
  for (const c of crates) {
    const size = Math.round(c.sizeScu)
    if (size <= 0) continue
    expanded.push({
      sizeScu: size,
      key: c.key || `s${size}`,
      label: c.label || `${size} SCU`,
      color: c.color,
      ...(c.loadNote ? { loadNote: c.loadNote } : {}),
    })
  }
  expanded.sort((a, b) => b.sizeScu - a.sizeScu)

  const rackState = layout.racks.map((rack) => {
    const ex = rackExtents(rack)
    const occ = new Uint8Array(ex[0] * ex[1] * ex[2])
    return { rack, ex, occ }
  })
  const rackCount = rackState.length

  const placed: PackedCrate[] = []
  const leftover: PackCrateInput[] = []
  const colorIdx = { n: 0 }
  const colorByKey = new Map<string, string>()

  for (const crate of expanded) {
    const size = crate.sizeScu as CrateSize
    const foot = CRATE_FOOTPRINT[size] || CRATE_FOOTPRINT[1]
    const parsed = parseLoadNote(crate.loadNote, rackCount)
    const along = parsed?.along ?? 'any'

    const order: number[] = []
    if (parsed) order.push(parsed.rackIndex)
    for (let i = 0; i < rackCount; i++) {
      if (!order.includes(i)) order.push(i)
    }

    let placedCrate: PackedCrate | null = null
    for (const ri of order) {
      placedCrate = tryPlaceInRack(
        rackState[ri],
        ri,
        crate,
        foot,
        along,
        colorByKey,
        colorIdx,
      )
      if (placedCrate) break
    }

    if (placedCrate) placed.push(placedCrate)
    else leftover.push(crate)
  }

  void CRATE_SIZES

  return {
    placed,
    leftover,
    packedScu: placed.reduce((s, c) => s + c.sizeScu, 0),
    leftoverScu: leftover.reduce((s, c) => s + c.sizeScu, 0),
  }
}

/** Expand mission box lists into packer inputs, colored by commodity/dropoff. */
export function cratesFromBoxLists(
  groups: Array<{
    boxes: number[]
    key: string
    label: string
    loadNote?: string
  }>,
): PackCrateInput[] {
  const out: PackCrateInput[] = []
  groups.forEach((g, gi) => {
    const color = DEFAULT_COLORS[gi % DEFAULT_COLORS.length]
    for (const size of g.boxes) {
      if (size > 0) {
        out.push({
          sizeScu: size,
          key: g.key,
          label: g.label,
          color,
          ...(g.loadNote ? { loadNote: g.loadNote } : {}),
        })
      }
    }
  })
  return out
}

function footprintFits(
  foot: [number, number, number],
  ex: [number, number, number],
): boolean {
  return rotations(foot).some(
    ([dx, dy, dz]) => dx <= ex[0] && dy <= ex[1] && dz <= ex[2],
  )
}

/**
 * Largest legal crate (SCU) that fits in any rack of this layout.
 * Honors per-rack maxCrateSize when set.
 */
export function maxBoxSizeForLayout(layout: ShipLayout): number {
  let max = 0
  for (const rack of layout.racks) {
    const ex: [number, number, number] = [
      rack.grid.length,
      rack.grid.width,
      rack.grid.stack,
    ]
    const cap = rack.maxCrateSize ?? Infinity
    for (let i = CRATE_SIZES.length - 1; i >= 0; i--) {
      const size = CRATE_SIZES[i]
      if (size > cap || size <= max) continue
      const foot = CRATE_FOOTPRINT[size]
      if (footprintFits(foot, ex)) {
        max = size
        break
      }
    }
  }
  return max
}

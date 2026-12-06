import type { CargoRack } from '../api/cargoGrids'

export type RackSide = 'left' | 'center' | 'right'
export type RackDepth = 'fore' | 'mid' | 'aft'

export interface OrderedRack {
  rack: CargoRack
  /** 0-based index after spatial sort (Rack 1 = 0). */
  index: number
  side: RackSide
  depth: RackDepth
  label: string
  sideLabel: string
  depthLabel: string
}

function midX(r: CargoRack): number {
  return r.origin[0] + r.grid.length / 2
}

function midY(r: CargoRack): number {
  return r.origin[1] + r.grid.width / 2
}

/**
 * Cargoplan axes: +X toward bow (fore).
 * Lateral: lower Y = left (port on screen when bow is up), higher Y = right.
 * Order: front → back rows; within each row Left → Right → Center (if any).
 */
export function sortRacksForDisplay(racks: readonly CargoRack[]): CargoRack[] {
  return orderRacks(racks).map((o) => o.rack)
}

export function orderRacks(racks: readonly CargoRack[]): OrderedRack[] {
  if (!racks.length) return []

  const withMid = racks.map((rack) => ({
    rack,
    mx: midX(rack),
    my: midY(rack),
  }))

  const ys = withMid.map((r) => r.my).sort((a, b) => a - b)
  const yMin = ys[0]
  const yMax = ys[ys.length - 1]
  const ySpan = Math.max(1e-6, yMax - yMin)
  // Bow-up screen: lower packer Y → left, higher Y → right.
  const leftCut = yMin + ySpan / 3
  const rightCut = yMax - ySpan / 3

  function sideOf(my: number): RackSide {
    if (withMid.length === 1) return 'center'
    if (ySpan < 1.5) return 'center'
    if (my <= leftCut) return 'left'
    if (my >= rightCut) return 'right'
    return 'center'
  }

  const xs = withMid.map((r) => r.mx)
  const xMin = Math.min(...xs)
  const xMax = Math.max(...xs)
  const xSpan = Math.max(1e-6, xMax - xMin)

  function depthOf(mx: number): RackDepth {
    if (withMid.length <= 1 || xSpan < 2) return 'mid'
    const foreCut = xMax - xSpan / 3
    const aftCut = xMin + xSpan / 3
    if (mx >= foreCut) return 'fore'
    if (mx <= aftCut) return 'aft'
    return 'mid'
  }

  const sideRank: Record<RackSide, number> = {
    left: 0,
    right: 1,
    center: 2,
  }
  const depthRank: Record<RackDepth, number> = {
    fore: 0,
    mid: 1,
    aft: 2,
  }

  const tagged = withMid.map((item) => ({
    ...item,
    side: sideOf(item.my),
    depth: depthOf(item.mx),
  }))

  // Front → back, then Left → Right → Center within the row.
  tagged.sort((a, b) => {
    const d = depthRank[a.depth] - depthRank[b.depth]
    if (d !== 0) return d
    // Same depth band: still prefer slightly more forward first.
    if (Math.abs(a.mx - b.mx) > 0.5) return b.mx - a.mx
    return sideRank[a.side] - sideRank[b.side]
  })

  const sideWord: Record<RackSide, string> = {
    left: 'Left',
    center: 'Center',
    right: 'Right',
  }
  const depthWord: Record<RackDepth, string> = {
    fore: 'Fore',
    mid: '',
    aft: 'Aft',
  }

  return tagged.map((item, index) => ({
    rack: item.rack,
    index,
    side: item.side,
    depth: item.depth,
    label: `Rack ${index + 1}`,
    sideLabel: sideWord[item.side],
    depthLabel: depthWord[item.depth],
  }))
}

export function rackDisplayName(index: number): string {
  return `Rack ${index + 1}`
}

export function rackFullLabel(ordered: OrderedRack): string {
  const parts = [ordered.label, ordered.sideLabel]
  if (ordered.depthLabel) parts.push(ordered.depthLabel)
  return parts.join(' · ')
}

/** Quick-pick load position notes for the current hold. */
export function loadNotePresets(rackCount: number): string[] {
  const out: string[] = []
  for (let i = 0; i < rackCount; i++) {
    const n = i + 1
    out.push(`Front of rack ${n}`)
    out.push(`Back of rack ${n}`)
    out.push(`Rack ${n}`)
  }
  return out
}

export type LoadAlong = 'front' | 'back' | 'any'

export interface ParsedLoadNote {
  /** 0-based index in display-sorted racks */
  rackIndex: number
  along: LoadAlong
}

/** Parse notes like "front of rack 1", "Rack 2 back", "R3". */
export function parseLoadNote(
  note: string | undefined,
  rackCount: number,
): ParsedLoadNote | null {
  if (!note || rackCount <= 0) return null
  const text = note.trim().toLowerCase()
  if (!text) return null

  let along: LoadAlong = 'any'
  if (/\bfront\b|\bbow\b|\bnose\b|\bfore\b/.test(text)) along = 'front'
  else if (/\bback\b|\baft\b|\brear\b/.test(text)) along = 'back'

  const match =
    text.match(/rack\s*#?\s*(\d+)/i) ||
    text.match(/\br\s*(\d+)\b/i) ||
    text.match(/^(\d+)\s*$/)
  if (!match) return null
  const n = Number(match[1])
  if (!Number.isFinite(n) || n < 1 || n > rackCount) return null
  return { rackIndex: n - 1, along }
}

/** Build a load note from where the packer put the first crate of a group. */
export function loadNoteFromPlacement(
  rackIndex: number,
  cellX: number,
  rackLength: number,
): string {
  const name = rackDisplayName(rackIndex)
  if (rackLength <= 1) return name
  const third = rackLength / 3
  if (cellX + 0.5 >= rackLength - third) return `Front of ${name.toLowerCase()}`
  if (cellX + 0.5 <= third) return `Back of ${name.toLowerCase()}`
  return name
}

/**
 * Preferred scan order along rack length for front/back bias.
 * Local X grows toward ship forward in cargoplan data.
 */
export function lengthScanOrder(
  length: number,
  footprint: number,
  along: LoadAlong,
): number[] {
  const max = Math.max(0, length - footprint)
  const idxs = Array.from({ length: max + 1 }, (_, i) => i)
  if (along === 'front') return idxs.reverse()
  if (along === 'back') return idxs
  return idxs
}

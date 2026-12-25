/**
 * Plain scene description for the 3D map. Game positions are Gm with z up;
 * the scene is y up, so (x, y, z) maps to (x, z, -y).
 */
import { getAllLocations, getLocation, isCustomLocationId } from '../store/catalog'
import { missionCustomStopIds, missionPlaceFix } from './missionPlaces'
import { formatApproxDistance } from './optimizer'
import { customStopLabel, missionCustomStopLabel } from './routeGroups'
import {
  READING_TOLERANCE_KM,
  bodySphere,
  pointsOnRing,
  readingRing,
  readingSphere,
  ringHitsSphere,
  spheresCross,
  surfaceZoneArcs,
  type GmPoint,
} from './placeSolver'
import type { Location, Mission, RouteLocationGroup } from '../types'

export type V3 = [number, number, number]

const KM_PER_GM = 1e6

export type StopState = 'start' | 'done' | 'current' | 'next' | 'todo'

export type PathRole = 'done' | 'current' | 'next' | 'ahead'

export interface MapStop {
  pos: V3
  label: string
  name: string
  state: StopState
  unplaced: boolean
  /** Route group index, or -1 for the start. */
  routeIndex: number
  /** Last route group drawn on this marker. Same as routeIndex unless a system marker covers several stops. */
  routeEnd: number
}

export interface MapRing {
  center: V3
  axis: V3
  radius: number
  /** Distance value drawn on the ring. */
  label?: string
  tip?: string
  role?: 'reading' | 'zone'
  /** Half-width of the possible band, in scene units. */
  band?: number
}

/** Open-space sphere of places one distance reading allows. */
export interface MapShell {
  center: V3
  radius: number
  label: string
  tip: string
  role: 'reading' | 'zone'
}

/** Stretch of surface that still fits every reading. */
export interface MapZoneArc {
  points: V3[]
  label?: string
  tip?: string
}

export interface MapPath {
  points: V3[]
  done: boolean
  role: PathRole
  fromIndex: number
  toIndex: number
  /** Leg distance, shown at the middle of the path. */
  label?: string
  approx?: boolean
}

export interface MapSceneData {
  key: string
  kind: 'body' | 'system'
  /** km per scene unit */
  unitKm: number
  /** Body surface radius in scene units, centred on the origin. */
  sphereRadius: number | null
  points: { pos: V3; name: string }[]
  stops: MapStop[]
  paths: MapPath[]
  rings: MapRing[]
  shells: MapShell[]
  zones: MapZoneArc[]
  /** Other spots that fit an unknown stop's readings. */
  alternatives: { pos: V3; name: string }[]
  /** Box around the route stops shown here. */
  routeFocus: { center: V3; extent: number } | null
  /** Current stop, and how far the camera should pull back to keep the active legs in view. */
  currentFocus: { center: V3; extent: number } | null
  /** Radius of everything shown, for the whole view. */
  extent: number
}

export interface MapBodyOption {
  key: string
  system?: string
  body: string
  stops: number
}

export const SYSTEM_VIEW = 'system'

const bodyKey = (l: Pick<Location, 'system' | 'body'>) => `${l.system ?? ''}|${l.body}`

/** Bodies the route visits, in visiting order, then the start's body. */
export function mapBodies(groups: RouteLocationGroup[], startId: string): MapBodyOption[] {
  const out = new Map<string, MapBodyOption>()
  const start = getLocation(startId)
  for (const g of groups) {
    const loc = getLocation(g.locationId)
    if (!loc) continue
    const key = bodyKey(loc)
    const entry = out.get(key) ?? { key, system: loc.system, body: loc.body, stops: 0 }
    entry.stops += 1
    out.set(key, entry)
  }
  if (start && !out.has(bodyKey(start))) {
    out.set(bodyKey(start), { key: bodyKey(start), system: start.system, body: start.body, stops: 0 })
  }
  return [...out.values()]
}

export function bodyKeyOf(locationId: string): string | null {
  const loc = getLocation(locationId)
  return loc ? bodyKey(loc) : null
}

function stateFor(index: number, step: number, done: ReadonlySet<number>): StopState {
  if (index === step) return 'current'
  if (done.has(index)) return 'done'
  return index === step + 1 ? 'next' : 'todo'
}

function legRole(from: StopState, to: StopState): PathRole {
  if (to === 'current') return 'current'
  if (from === 'current') return 'next'
  if (to === 'done') return 'done'
  return 'ahead'
}

function currentFocusOf(
  stops: readonly { pos: V3; state: StopState }[],
  local: number,
): MapSceneData['currentFocus'] {
  const index = stops.findIndex((stop) => stop.state === 'current')
  if (index < 0) return null
  const current = stops[index]
  let span = 0
  for (const other of [stops[index - 1], stops[index + 1]]) {
    if (!other) continue
    span = Math.max(
      span,
      Math.hypot(other.pos[0] - current.pos[0], other.pos[1] - current.pos[1], other.pos[2] - current.pos[2]),
    )
  }
  return { center: current.pos, extent: Math.max(span, local) }
}

/** Route stops in order with the start first; skips stops without a position. */
function routePoints(groups: RouteLocationGroup[], startId: string, step: number, done: ReadonlySet<number>) {
  const list: { loc: Location; label: string; name: string; state: StopState; index: number }[] = []
  const start = getLocation(startId)
  if (start) list.push({ loc: start, label: 'S', name: start.name, state: 'start', index: -1 })
  groups.forEach((g, i) => {
    const loc = getLocation(g.locationId)
    if (loc) list.push({ loc, label: String(i + 1), name: g.locationName || loc.name, state: stateFor(i, step, done), index: i })
  })
  return list
}

function missionCodeForStop(missions: Mission[], stopId: string): string | undefined {
  return missions.find((m) => missionCustomStopIds(m).includes(stopId))?.code
}

function focusOf(pts: V3[]): MapSceneData['routeFocus'] {
  if (!pts.length) return null
  const min: V3 = [Infinity, Infinity, Infinity]
  const max: V3 = [-Infinity, -Infinity, -Infinity]
  for (const p of pts) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], p[a])
      max[a] = Math.max(max[a], p[a])
    }
  }
  const center: V3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
  const extent = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2
  return { center, extent }
}

/** Surface arc between two points on a sphere at the origin, lifted by `lift`. */
function arc(a: V3, b: V3, radius: number, lift: number): V3[] {
  const la = Math.hypot(...a) || 1
  const lb = Math.hypot(...b) || 1
  const ua: V3 = [a[0] / la, a[1] / la, a[2] / la]
  const ub: V3 = [b[0] / lb, b[1] / lb, b[2] / lb]
  const angle = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2])))
  const steps = Math.max(2, Math.min(96, Math.ceil(angle / 0.01)))
  const out: V3[] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const s = Math.sin(angle)
    const wa = s < 1e-9 ? 1 - t : Math.sin((1 - t) * angle) / s
    const wb = s < 1e-9 ? t : Math.sin(t * angle) / s
    const d: V3 = [ua[0] * wa + ub[0] * wb, ua[1] * wa + ub[1] * wb, ua[2] * wa + ub[2] * wb]
    const l = Math.hypot(...d) || 1
    const r = radius + lift
    out.push([(d[0] / l) * r, (d[1] / l) * r, (d[2] / l) * r])
  }
  return out
}

interface BuildArgs {
  view: string
  groups: RouteLocationGroup[]
  missions: Mission[]
  startId: string
  step: number
  done: ReadonlySet<number>
}

export function buildMapScene({ view, groups, missions, startId, step, done }: BuildArgs): MapSceneData | null {
  return view === SYSTEM_VIEW
    ? systemScene(groups, startId, step, done)
    : bodyScene(view, groups, missions, startId, step, done)
}

function bodyScene(
  key: string,
  groups: RouteLocationGroup[],
  missions: Mission[],
  startId: string,
  step: number,
  done: ReadonlySet<number>,
): MapSceneData | null {
  const [system, body] = splitKey(key)
  const all = getAllLocations().filter((l) => bodyKey(l) === key)
  const sphere = bodySphere(system || undefined, body)
  const known = all.filter((l) => !isCustomLocationId(l.id))
  const origin: GmPoint | null = sphere?.center ?? meanOf(known.length ? known : all)
  if (!origin) return null
  const at = (p: GmPoint): V3 => {
    const x = (p.x - origin.x) * KM_PER_GM
    const y = (p.y - origin.y) * KM_PER_GM
    const z = (p.z - origin.z) * KM_PER_GM
    return [x, z, -y]
  }
  const radius = sphere?.radiusKm ?? null
  const lift = radius ? Math.max(0.15, radius * 0.0003) : 0

  const route = routePoints(groups, startId, step, done)
  const onBody = route.filter((r) => bodyKey(r.loc) === key)
  const stops: MapStop[] = onBody.map((r) => ({
    pos: at(r.loc),
    label: r.label,
    name: r.name,
    state: r.state,
    unplaced: Boolean(r.loc.unplaced),
    routeIndex: r.index,
    routeEnd: r.index,
  }))

  const paths: MapPath[] = []
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]
    const b = route[i]
    if (bodyKey(a.loc) !== key || bodyKey(b.loc) !== key || a.loc.id === b.loc.id) continue
    const pa = at(a.loc)
    const pb = at(b.loc)
    const role = legRole(a.state, b.state)
    paths.push({
      points: radius ? arc(pa, pb, radius, lift) : [pa, pb],
      done: role === 'done',
      role,
      fromIndex: a.index,
      toIndex: b.index,
      ...legLabel(groups[b.index]),
    })
  }

  const rings: MapRing[] = []
  const shells: MapShell[] = []
  const zones: MapZoneArc[] = []
  const alternatives: MapSceneData['alternatives'] = []
  const zonePts: V3[] = []
  const routeIds = new Set(groups.map((g) => g.locationId))
  const toRing = (ring: { center: GmPoint; axis: [number, number, number]; radiusKm: number }): Pick<MapRing, 'center' | 'axis' | 'radius'> => ({
    center: at(ring.center),
    axis: [ring.axis[0], ring.axis[2], -ring.axis[1]],
    radius: ring.radiusKm,
  })
  for (const m of missions) {
    for (const id of missionCustomStopIds(m)) {
      if (!routeIds.has(id)) continue
      const fix = missionPlaceFix(m, id)
      const fixKey = fix.body ? `${fix.system ?? ''}|${fix.body}` : bodyKeyOf(id)
      if (fixKey !== key) continue
      const readings = m.places?.[id]?.readings ?? []
      const owner = missions.find((m) => missionCustomStopIds(m).includes(id))
      const name = owner
        ? missionCustomStopLabel(owner, id)
        : customStopLabel(id, getLocation(id)?.name ?? 'Unknown stop', missionCodeForStop(missions, id))
      if (fix.sphere) {
        for (const r of readings) {
          const ring = readingRing(r, fix.sphere)
          if (!ring) continue
          const from = getLocation(r.fromId)?.name ?? r.fromId
          const label = formatReadingKm(r.km)
          rings.push({
            ...toRing(ring),
            label,
            tip: `${name} · ${label} from ${from}`,
            role: 'reading',
            band: READING_TOLERANCE_KM,
          })
          for (const p of pointsOnRing(ring, 24)) zonePts.push(at(p))
        }
        if (readings.length > 1) {
          for (const arc of surfaceZoneArcs(readings, fix.sphere)) {
            const points = arc.map(at)
            zones.push({ points, label: 'Possible zone', tip: `${name} · possible zone` })
            zonePts.push(...points)
          }
        }
      } else {
        const spheres = readings
          .map((r) => {
            const ball = readingSphere(r)
            return ball ? { r, ball, from: getLocation(r.fromId)?.name ?? r.fromId } : null
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
        for (const { r, ball, from } of spheres) {
          const label = formatReadingKm(r.km)
          const center = at(ball.center)
          shells.push({
            center,
            radius: ball.radiusKm,
            label,
            tip: `${name} · ${label} from ${from}`,
            role: spheres.length > 1 ? 'reading' : 'zone',
          })
          zonePts.push(center, [center[0] + ball.radiusKm, center[1], center[2]], [center[0], center[1] + ball.radiusKm, center[2]])
        }
        if (spheres.length === 2) {
          const cross = spheresCross(spheres[0].ball, spheres[1].ball)
          if (cross && cross.radiusKm > 0.05) {
            rings.push({
              ...toRing(cross),
              label: 'Possible zone',
              tip: `${name} · possible zone`,
              role: 'zone',
            })
            for (const p of pointsOnRing(cross, 24)) zonePts.push(at(p))
          }
        } else if (spheres.length >= 3) {
          const cross = spheresCross(spheres[0].ball, spheres[1].ball)
          if (cross) {
            for (const hit of ringHitsSphere(cross, spheres[2].ball.center, spheres[2].ball.radiusKm)) {
              const fits = spheres.every(({ ball }) => Math.abs(distKm(hit, ball.center) - ball.radiusKm) <= READING_TOLERANCE_KM * 2)
              if (!fits) continue
              alternatives.push({ pos: at(hit), name: `${name} (possible)` })
              zonePts.push(at(hit))
            }
          }
        }
      }
      for (const alt of fix.alternatives) alternatives.push({ pos: at(alt), name: `${name} (other fit)` })
    }
  }

  const points = known.map((l) => ({ pos: at(l), name: l.name }))
  const focus = focusOf([...stops.map((s) => s.pos), ...alternatives.map((a) => a.pos), ...zonePts])
  const extent = radius ?? Math.max(1, ...points.map((p) => Math.hypot(...p.pos)))
  return {
    key,
    kind: 'body',
    unitKm: 1,
    sphereRadius: radius,
    points,
    stops,
    paths,
    rings,
    shells,
    zones,
    alternatives,
    routeFocus: focus,
    currentFocus: focusCampsiteZone(stops, zonePts),
    extent,
  }
}

function systemScene(
  groups: RouteLocationGroup[],
  startId: string,
  step: number,
  done: ReadonlySet<number>,
): MapSceneData | null {
  // Positions in different star systems do not share a frame; show the busiest one.
  const visits = new Map<string, number>()
  for (const g of groups) {
    const sys = getLocation(g.locationId)?.system ?? ''
    visits.set(sys, (visits.get(sys) ?? 0) + 1)
  }
  const system = [...visits].sort((a, b) => b[1] - a[1])[0]?.[0] ?? getLocation(startId)?.system ?? ''
  const route = routePoints(groups, startId, step, done).filter((r) => (r.loc.system ?? '') === system)
  const all = getAllLocations().filter((l) => (l.system ?? '') === system && !isCustomLocationId(l.id))
  if (!all.length && !route.length) return null
  const MM_PER_GM = 1000
  const at = (p: GmPoint): V3 => [p.x * MM_PER_GM, p.z * MM_PER_GM, -p.y * MM_PER_GM]

  const byBody = new Map<string, Location[]>()
  for (const l of all) {
    const list = byBody.get(l.body) ?? []
    list.push(l)
    byBody.set(l.body, list)
  }
  const points = [...byBody.entries()].map(([body, locs]) => ({
    pos: at(meanOf(locs)!),
    name: body,
  }))

  // One marker per visit to a body; consecutive stops there share it.
  const stops: MapStop[] = []
  const paths: MapPath[] = []
  let prev: { body: string; pos: V3; index: number } | null = null
  for (const r of route) {
    const pos = at(r.loc)
    const last = stops[stops.length - 1]
    if (prev && prev.body === r.loc.body && last) {
      if (r.state !== 'start') last.label = last.label.replace(/[–-].*$/, '') + `–${r.label}`
      if (r.state === 'current') last.state = 'current'
      else if (r.state === 'next' && last.state !== 'current') last.state = 'next'
      last.routeEnd = r.index
      continue
    }
    if (prev) {
      const from = stops[stops.length - 1]?.state ?? 'todo'
      const role = legRole(from, r.state)
      paths.push({
        points: [prev.pos, pos],
        done: role === 'done',
        role,
        fromIndex: prev.index,
        toIndex: r.index,
        ...legLabel(groups[r.index]),
      })
    }
    stops.push({
      pos,
      label: r.label,
      name: `${r.loc.body}: ${r.name}`,
      state: r.state,
      unplaced: false,
      routeIndex: r.index,
      routeEnd: r.index,
    })
    prev = { body: r.loc.body, pos, index: r.index }
  }

  const focus = focusOf(stops.map((s) => s.pos))
  const extent = Math.max(1, ...points.map((p) => Math.hypot(...p.pos)), ...stops.map((s) => Math.hypot(...s.pos)))
  return {
    key: SYSTEM_VIEW,
    kind: 'system',
    unitKm: 1000,
    sphereRadius: null,
    points,
    stops,
    paths,
    rings: [],
    shells: [],
    zones: [],
    alternatives: [],
    routeFocus: focus,
    currentFocus: currentFocusOf(stops, Math.max(extent * 0.03, 1)),
    extent,
  }
}

function formatReadingKm(km: number): string {
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`
}

function distKm(a: GmPoint, b: GmPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * KM_PER_GM
}

/**
 * Frame the current stop on its campsite zone. An unlocated guess can sit far
 * from the readings, so it does not decide the zoom.
 */
function focusCampsiteZone(
  stops: MapStop[],
  zonePts: V3[],
): MapSceneData['currentFocus'] {
  const current = stops.find((stop) => stop.state === 'current')
  if (zonePts.length && (!current || current.unplaced)) {
    const box = focusOf(zonePts)
    if (box) return { center: box.center, extent: Math.max(box.extent, 2) }
  }
  const placed = stops.filter((stop) => !stop.unplaced)
  const focus = currentFocusOf(placed.length ? placed : stops, 1.5)
  if (!focus || !zonePts.length) return focus ?? currentFocusOf(stops, 1.5)
  let extent = focus.extent
  for (const p of zonePts) {
    const d = Math.hypot(p[0] - focus.center[0], p[1] - focus.center[1], p[2] - focus.center[2])
    if (d <= Math.max(focus.extent * 4, 250)) extent = Math.max(extent, d)
  }
  return { center: focus.center, extent }
}

function legLabel(g: RouteLocationGroup | undefined): Pick<MapPath, 'label' | 'approx'> {
  if (!g || g.legDistance <= 0) return {}
  return { label: formatApproxDistance(g.legDistance, g.approx), approx: Boolean(g.approx) }
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf('|')
  return i < 0 ? ['', key] : [key.slice(0, i), key.slice(i + 1)]
}

function meanOf(locs: GmPoint[]): GmPoint | null {
  if (!locs.length) return null
  const n = locs.length
  return locs.reduce((a, l) => ({ x: a.x + l.x / n, y: a.y + l.y / n, z: a.z + l.z / n }), { x: 0, y: 0, z: 0 })
}

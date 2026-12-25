/**
 * Locate an unknown stop from marker distances read at known stops.
 *
 * Positions are Gm (catalog units); the maths runs in km around the body centre.
 * Surface stops are constrained to the body sphere, so each reading is a circle
 * on the surface and the stop sits where the circles cross.
 */
import { getCatalog, getLocation, isCustomLocationId } from '../store/catalog'
import type { Location, PlaceReading } from '../types'

type Vec3 = [number, number, number]

const KM_PER_GM = 1e6

export interface BodySphere {
  system?: string
  body: string
  /** Centre in Gm */
  center: { x: number; y: number; z: number }
  radiusKm: number
}

export interface GmPoint {
  x: number
  y: number
  z: number
}

export interface PlaceFix {
  status: 'need-more' | 'ambiguous' | 'located'
  /** Best fit, or null when the readings leave a whole ring of options. */
  at: GmPoint | null
  /** Other spots that fit the readings about as well as `at`. */
  alternatives: GmPoint[]
  /** Root-mean-square mismatch between readings and `at`. */
  rmsKm: number | null
  /** How far `at` may be off, from the reading geometry; null when unknown. */
  spreadKm: number | null
  /** Readings taken at stops with a known position. */
  usable: number
  sphere: BodySphere | null
}

/** Ring of surface points a reading allows: centre (Gm), axis, radius. */
export interface ReadingRing {
  center: GmPoint
  axis: Vec3
  radiusKm: number
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const len = (a: Vec3) => Math.sqrt(dot(a, a))
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const unit = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1))

/** Sphere through the most points; drops orbital stations and bad coordinates. */
function fitSphere(points: Vec3[]): { center: Vec3; radius: number; inliers: number } | null {
  const solve = (pts: Vec3[]) => {
    const A = Array.from({ length: 4 }, () => [0, 0, 0, 0, 0])
    for (const p of pts) {
      const row = [2 * p[0], 2 * p[1], 2 * p[2], 1]
      const rhs = dot(p, p)
      for (let i = 0; i < 4; i++) {
        A[i][4] += row[i] * rhs
        for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]
      }
    }
    for (let i = 0; i < 4; i++) {
      let pivot = i
      for (let k = i + 1; k < 4; k++) if (Math.abs(A[k][i]) > Math.abs(A[pivot][i])) pivot = k
      ;[A[i], A[pivot]] = [A[pivot], A[i]]
      if (Math.abs(A[i][i]) < 1e-12) return null
      for (let k = 0; k < 4; k++) {
        if (k === i) continue
        const f = A[k][i] / A[i][i]
        for (let j = i; j < 5; j++) A[k][j] -= f * A[i][j]
      }
    }
    const s = A.map((r, i) => r[4] / r[i])
    const center: Vec3 = [s[0], s[1], s[2]]
    const r2 = s[3] + dot(center, center)
    return r2 > 0 ? { center, radius: Math.sqrt(r2) } : null
  }

  const mean = scale(points.reduce(add, [0, 0, 0] as Vec3), 1 / points.length)
  const spread = points.map((p) => len(sub(p, mean))).sort((a, b) => a - b)
  const cut = spread[Math.floor(spread.length / 2)] * 3
  let use = points.filter((p) => len(sub(p, mean)) <= cut)
  let fit = use.length >= MIN_SURFACE_POINTS ? solve(use) : null
  for (let i = 0; fit && i < 4; i++) {
    const tol = Math.max(15, fit.radius * 0.02)
    const { center, radius } = fit
    use = points.filter((p) => Math.abs(len(sub(p, center)) - radius) < tol)
    if (use.length < MIN_SURFACE_POINTS) return null
    fit = solve(use)
  }
  if (!fit || fit.radius < 50 || fit.radius > 50_000) return null
  if (use.length < points.length * 0.5) return null
  return { ...fit, inliers: use.length }
}

const MIN_SURFACE_POINTS = 8

const sphereCache = new Map<string, BodySphere | null>()
let sphereCacheFor: unknown = null

/** Lagrange points and orbital stations are tagged with the planet but are not on its surface. */
function isOrbitalStop(loc: { name: string; shortName?: string }): boolean {
  const text = `${loc.name} ${loc.shortName ?? ''}`
  return (
    /\b(?:ARC|CRU|HUR|MIC)-L[1-5]\b/i.test(text) ||
    /\b(?:everus harbor|baijini point|port olisar|seraphim station|port tressler|grim\s*hex)\b/i.test(text)
  )
}

/** Planet or moon surface fitted from its catalog locations, or null for stations-only bodies. */
export function bodySphere(system: string | undefined, body: string): BodySphere | null {
  const { locations } = getCatalog()
  if (sphereCacheFor !== locations) {
    sphereCache.clear()
    sphereCacheFor = locations
  }
  const key = `${system ?? ''}|${body}`
  if (sphereCache.has(key)) return sphereCache.get(key) ?? null
  const onBody = locations.filter(
    (l) =>
      l.body === body &&
      (l.system ?? '') === (system ?? '') &&
      !isCustomLocationId(l.id) &&
      !isOrbitalStop(l),
  )
  let result: BodySphere | null = null
  if (onBody.length >= MIN_SURFACE_POINTS) {
    const origin = onBody[0]
    const pts = onBody.map((l): Vec3 => [
      (l.x - origin.x) * KM_PER_GM,
      (l.y - origin.y) * KM_PER_GM,
      (l.z - origin.z) * KM_PER_GM,
    ])
    const fit = fitSphere(pts)
    if (fit) {
      result = {
        system,
        body,
        center: {
          x: origin.x + fit.center[0] / KM_PER_GM,
          y: origin.y + fit.center[1] / KM_PER_GM,
          z: origin.z + fit.center[2] / KM_PER_GM,
        },
        radiusKm: fit.radius,
      }
    }
  }
  sphereCache.set(key, result)
  return result
}

/** km vector from the sphere centre (or any origin) to a catalog position. */
function toKm(p: GmPoint, origin: GmPoint): Vec3 {
  return [(p.x - origin.x) * KM_PER_GM, (p.y - origin.y) * KM_PER_GM, (p.z - origin.z) * KM_PER_GM]
}

function toGm(v: Vec3, origin: GmPoint): GmPoint {
  return {
    x: origin.x + v[0] / KM_PER_GM,
    y: origin.y + v[1] / KM_PER_GM,
    z: origin.z + v[2] / KM_PER_GM,
  }
}

function surfaceRing(from: Vec3, km: number, radius: number) {
  const rp = len(from) || 1
  const axis = unit(from)
  const cos = Math.max(-1, Math.min(1, (radius * radius + rp * rp - km * km) / (2 * radius * rp)))
  return { center: scale(axis, radius * cos), axis, radius: radius * Math.sqrt(1 - cos * cos) }
}

function basis(axis: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const e1 = unit(cross(axis, helper))
  return [e1, cross(axis, e1)]
}

/** Where a reading allows the stop to be on the body surface. */
export function readingRing(reading: PlaceReading, sphere: BodySphere): ReadingRing | null {
  const from = getLocation(reading.fromId)
  if (!from || from.unplaced) return null
  const ring = surfaceRing(toKm(from, sphere.center), reading.km, sphere.radiusKm)
  return { center: toGm(ring.center, sphere.center), axis: ring.axis, radiusKm: ring.radius }
}

type Known = { at: Vec3; km: number }

const cost = (p: Vec3, known: Known[]) =>
  known.reduce((s, k) => {
    const r = len(sub(p, k.at)) - k.km
    return s + r * r
  }, 0)

/** Soft pull toward the surface radius; terrain puts outposts off the fitted sphere. */
type Prior = { radius: number; weight: number }

const priorCost = (p: Vec3, prior?: Prior) =>
  prior ? (prior.weight * (len(p) - prior.radius)) ** 2 : 0

/** Gauss-Newton on the residuals, either kept on the sphere or softly pulled to it. */
function refine(start: Vec3, known: Known[], radius: number | null, prior?: Prior): Vec3 {
  let p = start
  let lambda = 1e-3
  const total = (q: Vec3) => cost(q, known) + priorCost(q, prior)
  let current = total(p)
  for (let iter = 0; iter < 40; iter++) {
    const JtJ = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]
    const Jtr: Vec3 = [0, 0, 0]
    const addRow = (j: Vec3, r: number) => {
      for (let a = 0; a < 3; a++) {
        Jtr[a] += j[a] * r
        for (let b = 0; b < 3; b++) JtJ[a][b] += j[a] * j[b]
      }
    }
    for (const k of known) {
      const d = sub(p, k.at)
      const dist = len(d) || 1e-9
      addRow(scale(d, 1 / dist), dist - k.km)
    }
    if (prior) addRow(scale(unit(p), prior.weight), prior.weight * (len(p) - prior.radius))
    for (let a = 0; a < 3; a++) JtJ[a][a] += lambda * (1 + JtJ[a][a])
    const step = solve3(JtJ, scale(Jtr, -1))
    if (!step) break
    let next = add(p, step)
    if (radius != null) next = scale(unit(next), radius)
    const nextCost = total(next)
    if (nextCost < current) {
      const done = len(step) < 1e-4
      p = next
      current = nextCost
      lambda = Math.max(1e-7, lambda / 3)
      if (done) break
    } else {
      lambda *= 4
      if (lambda > 1e6) break
    }
  }
  return p
}

function solve3(m: number[][], b: Vec3): Vec3 | null {
  const det = (a: number[][]) =>
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
    a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
    a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
  const d = det(m)
  if (Math.abs(d) < 1e-14) return null
  const col = (i: number) => m.map((row, r) => row.map((v, c) => (c === i ? b[r] : v)))
  return [det(col(0)) / d, det(col(1)) / d, det(col(2)) / d]
}

/** Readings are rounded and taken somewhere around the reference outpost. */
export const READING_TOLERANCE_KM = 0.6
/** Typical error of one reading: HUD rounding plus where you stand at the outpost. */
const READING_SIGMA_KM = 0.15
/** 1 km of height off the fitted sphere weighs like a 0.1 km reading error. */
const SURFACE_PRIOR_WEIGHT = 0.1

/** Position error on the surface: one-sigma reading error scaled by the geometry. */
function surfaceSpread(p: Vec3, known: Known[], sigma: number): number {
  const [e1, e2] = basis(unit(p))
  let a = 0
  let b = 0
  let c = 0
  for (const k of known) {
    const j = unit(sub(p, k.at))
    const u = dot(j, e1)
    const v = dot(j, e2)
    a += u * u
    b += u * v
    c += v * v
  }
  const det = a * c - b * b
  return det > 1e-9 ? sigma * Math.sqrt((a + c) / det) : Infinity
}

/**
 * Best position for an unknown stop. `body` picks the surface it sits on; with
 * no surface fit it needs four readings and solves in open space.
 */
export function solvePlace(
  readings: PlaceReading[],
  system: string | undefined,
  body: string | undefined,
): PlaceFix {
  const refs = readings
    .map((r) => ({ r, loc: getLocation(r.fromId) }))
    .filter((x): x is { r: PlaceReading; loc: Location } =>
      Boolean(x.loc && !x.loc.unplaced && x.r.km >= 0),
    )
  const sphere = body ? bodySphere(system, body) : null
  const empty: PlaceFix = {
    status: 'need-more',
    at: null,
    alternatives: [],
    rmsKm: null,
    spreadKm: null,
    usable: refs.length,
    sphere,
  }
  if (!refs.length) return empty

  const origin: GmPoint = sphere?.center ?? refs[0].loc
  const known: Known[] = refs.map(({ r, loc }) => ({ at: toKm(loc, origin), km: r.km }))
  const radius = sphere?.radiusKm ?? null

  const starts: Vec3[] = []
  if (radius != null) {
    if (known.length === 1) return empty
    // The stop lies on the closest reading's ring; walk it for starting points.
    const nearest = known.reduce((a, b) => (b.km < a.km ? b : a))
    const ring = surfaceRing(nearest.at, nearest.km, radius)
    const [e1, e2] = basis(ring.axis)
    const steps = 360
    const samples = Array.from({ length: steps }, (_, i) => {
      const t = (i / steps) * Math.PI * 2
      const p = add(ring.center, add(scale(e1, ring.radius * Math.cos(t)), scale(e2, ring.radius * Math.sin(t))))
      return { p, c: cost(p, known) }
    })
    samples.forEach((s, i) => {
      const prev = samples[(i + steps - 1) % steps].c
      const next = samples[(i + 1) % steps].c
      if (s.c <= prev && s.c <= next) starts.push(s.p)
    })
  } else {
    if (known.length < 4) return empty
    for (const k of known) {
      for (const dir of [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
      ] as Vec3[]) {
        starts.push(add(k.at, scale(dir, k.km)))
      }
    }
  }

  const fits: { p: Vec3; rms: number }[] = []
  // Three or more readings fix the height too, so the sphere only nudges it.
  const soften = radius != null && known.length >= 3
  for (const s of starts) {
    let p = refine(s, known, radius)
    if (soften) p = refine(p, known, null, { radius, weight: SURFACE_PRIOR_WEIGHT })
    const rms = Math.sqrt(cost(p, known) / known.length)
    if (fits.some((f) => len(sub(f.p, p)) < 1)) continue
    fits.push({ p, rms })
  }
  if (!fits.length) return empty
  fits.sort((a, b) => a.rms - b.rms)
  const best = fits[0]
  const plausible = Math.max(READING_TOLERANCE_KM, best.rms * 2)
  const alternatives = fits.slice(1).filter((f) => f.rms <= plausible)
  return {
    status: alternatives.length ? 'ambiguous' : 'located',
    at: toGm(best.p, origin),
    alternatives: alternatives.map((f) => toGm(f.p, origin)),
    rmsKm: best.rms,
    spreadKm: radius != null ? surfaceSpread(best.p, known, Math.max(best.rms, READING_SIGMA_KM)) : null,
    usable: refs.length,
    sphere,
  }
}

/** Nearest point on the body surface (or the point itself without a fit). */
export function onSurface(p: GmPoint, sphere: BodySphere | null): GmPoint {
  if (!sphere) return p
  const v = toKm(p, sphere.center)
  return toGm(scale(unit(v), sphere.radiusKm), sphere.center)
}

/** Point `km` along the surface from `p`, heading set by `turn` (0–1). */
export function nudgeOnSurface(p: GmPoint, sphere: BodySphere, km: number, turn: number): GmPoint {
  const v = toKm(p, sphere.center)
  const [e1, e2] = basis(unit(v))
  const t = turn * Math.PI * 2
  const moved = add(v, add(scale(e1, km * Math.cos(t)), scale(e2, km * Math.sin(t))))
  return toGm(scale(unit(moved), sphere.radiusKm), sphere.center)
}

/** Sphere of places a distance reading allows when the body has no surface. */
export function readingSphere(reading: PlaceReading): { center: GmPoint; radiusKm: number } | null {
  const from = getLocation(reading.fromId)
  if (!from || from.unplaced || !(reading.km >= 0)) return null
  return { center: { x: from.x, y: from.y, z: from.z }, radiusKm: reading.km }
}

/** Circle where two reading spheres meet, or null when they miss. */
export function spheresCross(
  a: { center: GmPoint; radiusKm: number },
  b: { center: GmPoint; radiusKm: number },
): ReadingRing | null {
  const delta: Vec3 = [
    (b.center.x - a.center.x) * KM_PER_GM,
    (b.center.y - a.center.y) * KM_PER_GM,
    (b.center.z - a.center.z) * KM_PER_GM,
  ]
  const d = len(delta)
  if (d < 1e-6) return null
  if (d > a.radiusKm + b.radiusKm || d < Math.abs(a.radiusKm - b.radiusKm)) return null
  const along = (a.radiusKm * a.radiusKm - b.radiusKm * b.radiusKm + d * d) / (2 * d)
  const h2 = a.radiusKm * a.radiusKm - along * along
  if (h2 < 0) return null
  const axis = unit(delta)
  return {
    center: toGm(scale(axis, along), a.center),
    axis,
    radiusKm: Math.sqrt(h2),
  }
}

/** Points where a ring meets a sphere. */
export function ringHitsSphere(
  ring: ReadingRing,
  center: GmPoint,
  radiusKm: number,
): GmPoint[] {
  const samples = pointsOnRing(ring, 180)
  const hits: GmPoint[] = []
  for (let i = 0; i < samples.length; i++) {
    const prev = samples[(i + samples.length - 1) % samples.length]
    const next = samples[(i + 1) % samples.length]
    const err = (p: GmPoint) => Math.abs(distKm(p, center) - radiusKm)
    if (err(samples[i]) <= err(prev) && err(samples[i]) <= err(next) && err(samples[i]) < 1.5) {
      if (hits.some((h) => distKm(h, samples[i]) < 1)) continue
      hits.push(samples[i])
    }
  }
  return hits
}

/** Points spaced around a reading ring. */
export function pointsOnRing(ring: ReadingRing, steps: number): GmPoint[] {
  const [e1, e2] = basis(ring.axis)
  const out: GmPoint[] = []
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * Math.PI * 2
    const c = Math.cos(t)
    const s = Math.sin(t)
    out.push({
      x: ring.center.x + ((e1[0] * c + e2[0] * s) * ring.radiusKm) / KM_PER_GM,
      y: ring.center.y + ((e1[1] * c + e2[1] * s) * ring.radiusKm) / KM_PER_GM,
      z: ring.center.z + ((e1[2] * c + e2[2] * s) * ring.radiusKm) / KM_PER_GM,
    })
  }
  return out
}

function distKm(a: GmPoint, b: GmPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * KM_PER_GM
}

/**
 * Arcs on the surface that still fit every reading, within the reading tolerance.
 * One reading returns the whole ring; more readings keep only the overlap.
 */
export function surfaceZoneArcs(
  readings: PlaceReading[],
  sphere: BodySphere,
  toleranceKm = READING_TOLERANCE_KM,
): GmPoint[][] {
  const refs = readings
    .map((r) => ({ r, loc: getLocation(r.fromId) }))
    .filter((x): x is { r: PlaceReading; loc: Location } => Boolean(x.loc && !x.loc.unplaced && x.r.km >= 0))
  if (!refs.length) return []
  const rings = refs
    .map(({ r }) => readingRing(r, sphere))
    .filter((ring): ring is ReadingRing => Boolean(ring && ring.radiusKm > 0))
  if (!rings.length) return []
  const guide = rings.reduce((a, b) => (b.radiusKm < a.radiusKm ? b : a))
  const steps = 360
  const samples = pointsOnRing(guide, steps)
  const fits = samples.map((p) =>
    refs.every(({ r, loc }) => Math.abs(distKm(p, loc) - r.km) <= toleranceKm),
  )
  if (fits.every(Boolean)) return [samples]
  const arcs: GmPoint[][] = []
  let current: GmPoint[] = []
  const flush = () => {
    if (current.length >= 2) arcs.push(current)
    current = []
  }
  // Start after a gap so an arc that crosses the sample seam stays one piece.
  let start = fits.findIndex((ok) => !ok)
  if (start < 0) return [samples]
  for (let n = 1; n <= steps; n++) {
    const i = (start + n) % steps
    if (fits[i]) current.push(samples[i])
    else flush()
  }
  flush()
  return arcs
}

/** Point on a ring closest to `near`, for a one-reading estimate. */
export function nearestOnRing(ring: ReadingRing, near: GmPoint): GmPoint {
  const c = ring.center
  const v = toKm(near, c)
  const inPlane = sub(v, scale(ring.axis, dot(v, ring.axis)))
  const dir = len(inPlane) > 1e-9 ? unit(inPlane) : basis(ring.axis)[0]
  return toGm(scale(dir, ring.radiusKm), c)
}

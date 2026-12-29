import {
  buildMissionNameOptions,
  fetchCommodities,
  fetchGameVersions,
  fetchLocations,
  fetchShips,
  type CommodityInfo,
  type GameChannel,
  type GameVersions,
} from '../api/uex'
import {
  locationsShareScope,
  type HaulScope,
} from '../lib/haulScope'
import { loadGameChannel, saveGameChannel } from '../lib/gameChannel'
import { listScmdbGivers } from '../lib/scmdbDemo'
import type { Location, Ship } from '../types'

/** Already-accepted stops a new match must stay compatible with. */
export interface HaulMatchContext {
  scope: HaulScope
  anchors: Location[]
}

export interface CatalogState {
  ships: Ship[]
  locations: Location[]
  commodities: CommodityInfo[]
  givers: string[]
  missionNames: string[]
  /** LIVE or PTU channel for UEX game data. */
  gameChannel: GameChannel
  /** Patch string for the active channel, e.g. 4.10.3. */
  gameVersion: string | null
  gameVersions: GameVersions | null
  loading: boolean
  /** 0–1 while loading; null when idle. */
  loadProgress: number | null
  loadStatus: string | null
  error: string | null
  loadedAt: number | null
}

type Listener = () => void

let state: CatalogState = {
  ships: [],
  locations: [],
  commodities: [],
  givers: [],
  missionNames: [],
  gameChannel: loadGameChannel(),
  gameVersion: null,
  gameVersions: null,
  loading: false,
  loadProgress: null,
  loadStatus: null,
  error: null,
  loadedAt: null,
}

const listeners = new Set<Listener>()
const customLocations = new Map<string, Location>()

function emit() {
  for (const l of listeners) l()
}

export function getCatalog(): CatalogState {
  return state
}

export function subscribeCatalog(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getAllLocations(): Location[] {
  const byId = new Map(state.locations.map((l) => [l.id, l]))
  for (const c of customLocations.values()) byId.set(c.id, c)
  return [...byId.values()]
}

export function getLocation(id: string): Location | undefined {
  return customLocations.get(id) ?? state.locations.find((l) => l.id === id)
}

/**
 * Turn a saved stop id back into a catalog location.
 * Custom ids from a bad scan ("Dudiey Daughters at the") prefer the real station.
 */
export function resolveStoredLocation(id: string): Location | undefined {
  const known = getLocation(id)
  if (known && !known.id.startsWith('custom-')) return known
  const parsed = parseCustomLocationId(id)
  const words = parsed.base
    .replace(/^custom-/, '')
    .replace(/-/g, ' ')
    .replace(/\bat the$/, '')
    .trim()
  const hit = words
    ? (findLocationByName(words) ?? matchOcrLocationName(words))
    : undefined
  if (hit && !hit.id.startsWith('custom-')) return hit
  if (known) return known
  if (!words) return undefined
  if (!parsed.scope && parsed.instance <= 1) return ensureLocation(words)
  const guess = ensureLocation(words)
  const shortName = parsed.instance > 1 ? `${guess.name} ${parsed.instance}` : guess.shortName
  const scoped: Location = { ...guess, id, shortName, aliases: [words], unplaced: true }
  customLocations.set(id, scoped)
  return scoped
}

/** Joins a custom stop id to the mission that owns it: custom-campsite~1a2b3c. */
export const CUSTOM_SCOPE_SEP = '~'

/** Second and later same-named stops on one contract: custom-campsite~n2. */
const CUSTOM_INSTANCE_RE = /^n(\d+)$/

export function isCustomLocationId(id: string): boolean {
  return id.startsWith('custom-')
}

export function parseCustomLocationId(id: string): { base: string; instance: number; scope: string } {
  const [base = id, ...parts] = id.split(CUSTOM_SCOPE_SEP)
  let instance = 1
  let scope = ''
  for (const part of parts) {
    const match = CUSTOM_INSTANCE_RE.exec(part)
    if (match) instance = Math.max(1, Number(match[1]) || 1)
    else if (part) scope = part
  }
  return { base, instance, scope }
}

function formatCustomLocationId(base: string, instance: number, scope?: string): string {
  const inst = instance > 1 ? `${CUSTOM_SCOPE_SEP}n${instance}` : ''
  const own = scope ? `${CUSTOM_SCOPE_SEP}${scope}` : ''
  return `${base}${inst}${own}`
}

function customScopeTag(missionId: string): string {
  return missionId.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase() || 'm'
}

/** Custom stop id unique to one mission, e.g. two contracts' different campsites. */
export function scopedCustomId(id: string, missionId: string): string {
  if (!isCustomLocationId(id)) return id
  const parsed = parseCustomLocationId(id)
  if (parsed.scope) return id
  return formatCustomLocationId(parsed.base, parsed.instance, customScopeTag(missionId))
}

/** Give this mission its own custom stop id when another mission already owns `id`. */
export function rescopeCustomId(id: string, missionId: string, taken: ReadonlySet<string>): string {
  const parsed = parseCustomLocationId(id)
  const tag = customScopeTag(missionId)
  let next = formatCustomLocationId(parsed.base, parsed.instance, tag)
  if (!taken.has(next)) return next
  const full = missionId.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'm'
  next = formatCustomLocationId(parsed.base, parsed.instance, full)
  let n = 2
  while (taken.has(next)) next = formatCustomLocationId(parsed.base, parsed.instance, `${full}${n++}`)
  return next
}

/**
 * Move a custom stop. Routing reads positions synchronously, so this does not
 * notify subscribers; callers re-render from their own state change.
 */
export function placeCustomLocation(
  id: string,
  at: Pick<Location, 'x' | 'y' | 'z' | 'system' | 'body'>,
  unplaced: boolean,
): Location | undefined {
  const known = customLocations.get(id) ?? resolveStoredLocation(id)
  if (!known || known.id !== id || !isCustomLocationId(id)) return undefined
  const next: Location = { ...known, ...at, unplaced }
  customLocations.set(id, next)
  return next
}

/** Picker label for a custom stop, including the contract that owns it. */
export function nameCustomLocation(id: string, shortName: string): void {
  const known = customLocations.get(id) ?? resolveStoredLocation(id)
  if (!known || known.id !== id || !isCustomLocationId(id) || known.shortName === shortName) return
  customLocations.set(id, { ...known, shortName })
}

export function locationLabel(id: string): string {
  return getLocation(id)?.shortName ?? id
}

/** Short note for route stops — UEX exterior loading dock availability. */
export function exteriorElevatorNote(locationId: string): string | null {
  const loc = getLocation(locationId)
  if (!loc || loc.hasExteriorElevator == null) return null
  return loc.hasExteriorElevator
    ? 'UEX: exterior loading dock — load/unload in zero-G'
    : 'UEX: no exterior loading dock — hangar or pad freight elevator only'
}

export function distanceBetween(a: Location, b: Location): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  const dz = a.z - b.z
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function isGateway(loc: Location): boolean {
  return /gateway|jump\s*point/i.test(`${loc.name} ${loc.shortName} ${loc.id}`)
}

const NYX_GATEWAY_PYRO_ID = 'nyx-gateway-pyro'

/**
 * Nyx Gateway (Pyro). Used when objectives list the same collect place twice
 * (in-game hauling quirk: 2nd copy is the jump gate).
 */
export function getNyxGatewayPyro(): Location {
  const found =
    getLocation(NYX_GATEWAY_PYRO_ID) ??
    getAllLocations().find(
      (l) =>
        /nyx/i.test(l.name) &&
        /gateway|jump/i.test(`${l.name} ${l.shortName}`) &&
        (l.system === 'pyro' || /pyro/i.test(l.body)),
    ) ??
    getAllLocations().find(
      (l) => /nyx/i.test(l.name) && /gateway|jump/i.test(`${l.name} ${l.shortName}`),
    )
  if (found) {
    // UEX omits loading_dock on Pyro side; gateways have exterior elevators
    if (found.hasExteriorElevator) return found
    const withDock = { ...found, hasExteriorElevator: true }
    if (found.id === NYX_GATEWAY_PYRO_ID) customLocations.set(found.id, withDock)
    return withDock
  }

  const pyro = state.locations.filter((l) => l.system === 'pyro' && !isGateway(l))
  const pool = pyro.length ? pyro : state.locations
  const avg = pool.reduce(
    (a, l) => ({ x: a.x + l.x, y: a.y + l.y, z: a.z + l.z }),
    { x: 0, y: 0, z: 0 },
  )
  const n = Math.max(pool.length, 1)
  const loc: Location = {
    id: NYX_GATEWAY_PYRO_ID,
    name: 'Nyx Gateway',
    shortName: 'Nyx Gateway',
    body: 'Pyro',
    type: 'landing',
    system: 'pyro',
    x: avg.x / n,
    y: avg.y / n,
    z: avg.z / n,
    aliases: ['Nyx Gateway', 'Nyx Gate', 'Nyx Jump Point'],
    hasExteriorElevator: true,
  }
  customLocations.set(loc.id, loc)
  return loc
}

/**
 * All catalog hits for a raw contract name.
 * Gateways are excluded unless the query mentions gateway/jump.
 */
function locationFitsHaul(loc: Location, match?: HaulMatchContext): boolean {
  if (!match || match.scope === 'interstellar' || match.anchors.length === 0) return true
  return match.anchors.every((anchor) => locationsShareScope(anchor, loc, match.scope))
}

function siteCodeIn(raw: string): string | undefined {
  const upper = raw.toUpperCase()
  const dashed = upper.match(/\b([A-Z]{2,5}-\d{1,4})\b/)
  if (dashed) return dashed[1].toLowerCase().replace(/-/g, '')
  // Outpost codes mix letters and digits: W9IG05, R1YW67, J6IT41.
  for (const m of upper.matchAll(/\b([A-Z0-9]{5,8})\b/g)) {
    const token = m[1]
    if (/[A-Z]/.test(token) && /\d/.test(token)) return token.toLowerCase()
  }
  return undefined
}

function locationSiteCode(loc: Location): string | undefined {
  for (const name of [loc.shortName, loc.name, ...(loc.aliases ?? [])]) {
    const code = siteCodeIn(name)
    if (code) return code
  }
  return undefined
}

function sameLengthDistance(a: string, b: string): number {
  if (a.length !== b.length) return 99
  let dist = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) dist += 1
  return dist
}

/** Catalog codes present on loaded locations, for scoring OCR passes. */
export function catalogSiteCodeSet(): Set<string> {
  const codes = new Set<string>()
  for (const loc of getAllLocations()) {
    if (loc.id.startsWith('custom-')) continue
    const code = locationSiteCode(loc)
    if (code) codes.add(code)
  }
  return codes
}

function codePattern(code: string): RegExp {
  return new RegExp(code.split('').join('\\s*'), 'ig')
}

function nameStem(raw: string, code: string): string {
  return normalize(raw.replace(codePattern(code), ''))
}

function nearCodedLocations(
  raw: string,
  code: string,
  allowGateways: boolean,
): Location[] {
  const stem = nameStem(raw, code)
  const near: Location[] = []
  for (const loc of getAllLocations()) {
    if (loc.id.startsWith('custom-')) continue
    if (!allowGateways && isGateway(loc)) continue
    const locCode = locationSiteCode(loc)
    if (!locCode || sameLengthDistance(code, locCode) !== 1) continue
    if (stem) {
      const names = [loc.name, loc.shortName, ...(loc.aliases ?? [])]
      const stemHit = names.some((name) => {
        const n = nameStem(name, locCode)
        return n && (n.includes(stem) || stem.includes(n))
      })
      if (!stemHit) continue
    }
    near.push(loc)
  }
  return near
}

export function findAllLocationsByName(
  raw: string,
  match?: HaulMatchContext,
): Location[] {
  const q = normalize(raw)
  if (!q) return []
  const allowGateways = /gateway|jump|nyx\s+gate/i.test(raw)
  const code = siteCodeIn(raw)

  const exact: Location[] = []
  const coded: Location[] = []
  const fuzzy: { loc: Location; score: number }[] = []

  for (const loc of getAllLocations()) {
    if (loc.id.startsWith('custom-')) continue
    if (!allowGateways && isGateway(loc)) continue
    const names = [loc.name, loc.shortName, loc.id.replace(/-/g, ' '), ...(loc.aliases ?? [])]
    if (code) {
      const hay = names.map((n) => n.toLowerCase().replace(/[^a-z0-9]+/g, '')).join(' ')
      if (hay.includes(code)) coded.push(loc)
    }
    let locExact = false
    let bestFuzzy = 0
    for (const name of names) {
      const n = normalize(name)
      if (!n) continue
      // Ignore very short catalog tokens — they false-match too easily
      if (n.length < 3) continue
      if (q === n) {
        locExact = true
        break
      }
      // Require the query to be at least as specific as a short name fragment
      if (n.length < 5 && q !== n) continue
      const queryHasName = q.includes(n)
      // “Hub” must not swallow every Nyx I site whose name ends in Hub.
      const nameHasQuery = n.includes(q) && (q.length >= 8 || q.length / n.length >= 0.75)
      if (queryHasName || nameHasQuery) {
        const score =
          Math.min(q.length, n.length) / Math.max(q.length, n.length) + n.length / 1000
        if (score > bestFuzzy) bestFuzzy = score
      }
    }
    if (locExact) exact.push(loc)
    else if (bestFuzzy >= 0.55) fuzzy.push({ loc, score: bestFuzzy })
  }

  let ranked: Location[]
  if (exact.length) ranked = exact
  else if (coded.length === 1) ranked = coded
  else if (code && !coded.length) {
    const near = nearCodedLocations(raw, code, allowGateways)
    if (near.length === 1) ranked = near
    else {
      fuzzy.sort((a, b) => b.score - a.score)
      if (fuzzy.length >= 2 && fuzzy[0].score - fuzzy[1].score < 0.04) ranked = []
      else ranked = fuzzy.map((f) => f.loc)
    }
  } else {
    fuzzy.sort((a, b) => b.score - a.score)
    // Two Nyx I sites with nearly the same OCR score should not silently pick the first.
    if (fuzzy.length >= 2 && fuzzy[0].score - fuzzy[1].score < 0.04) ranked = []
    else ranked = fuzzy.map((f) => f.loc)
  }
  if (!match) return ranked
  return ranked.filter((loc) => locationFitsHaul(loc, match))
}

export function findLocationByName(raw: string): Location | undefined {
  return findAllLocationsByName(raw)[0]
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  const rows = b.length + 1
  let prev = Array.from({ length: rows }, (_, i) => i)
  let curr = new Array<number>(rows)
  for (let i = 0; i < a.length; i++) {
    curr[0] = i + 1
    for (let j = 0; j < b.length; j++) {
      const cost = a[i] === b[j] ? 0 : 1
      curr[j + 1] = Math.min(prev[j + 1] + 1, curr[j] + 1, prev[j] + cost)
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[b.length]
}

/**
 * Match OCR / contract place text to a catalog location.
 * Uses exact/includes first, then edit-distance for common OCR typos.
 */
export function matchOcrLocationName(
  raw: string,
  match?: HaulMatchContext,
): Location | undefined {
  const trimmed = raw
    .replace(/\s+at\s+the(?:\s+.*)?$/i, '')
    .replace(/\s+above\s+.*/i, '')
    .replace(/^to\s+/i, '')
    .trim()
  if (!trimmed) return undefined

  const unscoped = findAllLocationsByName(trimmed)
  const scoped = match
    ? unscoped.filter((loc) => locationFitsHaul(loc, match))
    : unscoped
  if (scoped[0]) return scoped[0]
  // A catalog name in the wrong system is not a typo for somewhere else.
  if (match && unscoped.length) return undefined

  const q = normalize(trimmed)
  if (q.length < 3) return undefined
  const allowGateways = /gateway|jump|nyx\s+gate/i.test(trimmed)
  const qCompact = q.replace(/\s+/g, '')

  let best: { loc: Location; score: number } | null = null
  for (const loc of getAllLocations()) {
    if (loc.id.startsWith('custom-')) continue
    if (!allowGateways && isGateway(loc)) continue
    if (!locationFitsHaul(loc, match)) continue
    const names = [loc.name, loc.shortName, loc.id.replace(/-/g, ' '), ...(loc.aliases ?? [])]
    for (const name of names) {
      const n = normalize(name)
      if (!n || n.length < 3) continue
      const nCompact = n.replace(/\s+/g, '')
      const dist = Math.min(editDistance(q, n), editDistance(qCompact, nCompact))
      const maxLen = Math.max(qCompact.length, nCompact.length, q.length, n.length)
      const similarity = 1 - dist / maxLen
      // Prefer similar length; reject wild mismatches
      if (similarity < 0.72) continue
      if (Math.abs(q.length - n.length) > Math.max(4, Math.floor(n.length * 0.4))) continue
      if (!best || similarity > best.score) best = { loc, score: similarity }
    }
  }
  return best && best.score >= 0.72 ? best.loc : undefined
}

/** Closest catalog spelling for an OCR'd name, or the raw text. */
function canonicalFrom(raw: string, known: string[]): string {
  const trimmed = raw.trim()
  const q = normalize(trimmed)
  if (q.length < 3) return trimmed
  let best: string | undefined
  let bestDist = Infinity
  let tie = false
  for (const name of known) {
    const n = normalize(name)
    if (n === q) return name
    if (Math.abs(n.length - q.length) > 2) continue
    const dist = editDistance(q, n)
    if (dist < bestDist) {
      best = name
      bestDist = dist
      tie = false
    } else if (dist === bestDist) tie = true
  }
  const allowed = q.length >= 10 ? 2 : q.length >= 5 ? 1 : 0
  return best && !tie && bestDist <= allowed ? best : trimmed
}

export function canonicalCommodity(raw: string): string {
  return canonicalFrom(raw, state.commodities.map((c) => c.name))
}

export function canonicalGiver(raw: string): string {
  return canonicalFrom(raw, state.givers.filter((g) => !g.startsWith('~')))
}

/**
 * A place only one catalog location can be, used to learn which system a
 * contract is in before resolving gateways that share a name.
 */
export function unambiguousLocation(raw: string): Location | undefined {
  if (/gateway|jump/i.test(raw)) return undefined
  const hits = findAllLocationsByName(raw)
  if (hits.length) return hits.length === 1 ? hits[0] : undefined
  return matchOcrLocationName(raw)
}

/** Canonical short name for titles / labels, or the raw text if unknown. */
export function canonicalLocationLabel(raw: string): string {
  return matchOcrLocationName(raw)?.shortName ?? raw.trim()
}

/** Tracks stops already taken while parsing one contract. */
export interface LocationResolveCtx {
  usedIds: Set<string>
  /** Normalized OCR place-name strings already seen (for true duplicates). */
  usedRaws: Set<string>
  /**
   * When true, 2nd exact place-name → Nyx Gateway (Pyro).
   * Prefer handling collect-line duplicates in OCR; kept for resolve helpers.
   */
  nyxOnDuplicate: boolean
}

export function createLocationResolveCtx(
  opts: { nyxOnDuplicate?: boolean } = {},
): LocationResolveCtx {
  return {
    usedIds: new Set(),
    usedRaws: new Set(),
    nyxOnDuplicate: Boolean(opts.nyxOnDuplicate),
  }
}

function isExactNameMatch(raw: string, loc: Location): boolean {
  const q = normalize(raw)
  if (!q) return false
  const names = [loc.name, loc.shortName, loc.id.replace(/-/g, ' '), ...(loc.aliases ?? [])]
  return names.some((name) => normalize(name) === q)
}

/**
 * Resolve a location from a hauling contract.
 * Game quirk: the same place *name text* listed twice means the 2nd stop is
 * Nyx Gateway (Pyro). Fuzzy rematches to an already-used catalog ID do NOT count.
 */
export function resolveContractLocation(
  rawName: string,
  ctx: LocationResolveCtx = createLocationResolveCtx(),
  match?: HaulMatchContext,
): Location | undefined {
  const trimmed = rawName
    .replace(/\s+at\s+the(?:\s+.*)?$/i, '')
    .replace(/\s+above\s+.*/i, '')
    .trim()
  const rawKey = normalize(trimmed)

  const nyx = getNyxGatewayPyro()
  const anchorSystem = match?.anchors[0]?.system
  const otherSide =
    anchorSystem && anchorSystem !== nyx.system && findAllLocationsByName(trimmed, match).length > 0
  if (/nyx\s+gateway/i.test(trimmed) && !otherSide) {
    ctx.usedIds.add(nyx.id)
    if (rawKey) ctx.usedRaws.add(rawKey)
    return nyx
  }

  const unscoped = findAllLocationsByName(trimmed)
  const scoped = match
    ? unscoped.filter((loc) => locationFitsHaul(loc, match))
    : unscoped
  const primary = scoped[0] ?? matchOcrLocationName(trimmed, match)

  if (primary) {
    const exact = isExactNameMatch(trimmed, primary)
    const duplicateName = Boolean(rawKey && ctx.usedRaws.has(rawKey))
    // Only the in-game duplicate-name quirk — not “fuzzy hit same ID as dropoff”.
    // The quirk still points at Nyx even when that crosses the haul's system.
    const duplicateExactStop = exact && ctx.usedIds.has(primary.id)
    if (
      ctx.nyxOnDuplicate &&
      (duplicateName || duplicateExactStop) &&
      primary.id !== nyx.id &&
      !ctx.usedIds.has(nyx.id)
    ) {
      ctx.usedIds.add(nyx.id)
      if (rawKey) ctx.usedRaws.add(rawKey)
      return nyx
    }
    ctx.usedIds.add(primary.id)
    if (rawKey) ctx.usedRaws.add(rawKey)
    return primary
  }

  if (match && (unscoped.length > 0 || matchOcrLocationName(trimmed))) return undefined
  return ensureLocation(trimmed, ctx, scopeHint(match))
}

function scopeHint(
  match?: HaulMatchContext,
): { system?: string; body?: string } | undefined {
  const anchor = match?.anchors[0]
  if (!match || !anchor || match.scope === 'interstellar') return undefined
  if (match.scope === 'stellar') return { system: anchor.system }
  return { system: anchor.system, body: anchor.body }
}

/** Never drop an unknown stop — register a custom location near system average. */
export function ensureLocation(
  rawName: string,
  ctx?: LocationResolveCtx | Set<string>,
  hint?: { system?: string; body?: string },
): Location {
  const resolveCtx: LocationResolveCtx =
    ctx instanceof Set
      ? { usedIds: ctx, usedRaws: new Set(), nyxOnDuplicate: false }
      : (ctx ?? createLocationResolveCtx())
  const trimmed = rawName.replace(/\s+at\s+the(?:\s+.*)?$/i, '').replace(/\s+above\s+.*/i, '').trim()
  const rawKey = normalize(trimmed)
  const nyx = getNyxGatewayPyro()
  const existing = findLocationByName(trimmed)
  if (existing) {
    const exact = isExactNameMatch(trimmed, existing)
    const duplicateName = Boolean(rawKey && resolveCtx.usedRaws.has(rawKey))
    const duplicateExactStop = exact && resolveCtx.usedIds.has(existing.id)
    if (
      resolveCtx.nyxOnDuplicate &&
      (duplicateName || duplicateExactStop) &&
      existing.id !== nyx.id &&
      !resolveCtx.usedIds.has(nyx.id)
    ) {
      resolveCtx.usedIds.add(nyx.id)
      if (rawKey) resolveCtx.usedRaws.add(rawKey)
      return nyx
    }
    resolveCtx.usedIds.add(existing.id)
    if (rawKey) resolveCtx.usedRaws.add(rawKey)
    return existing
  }

  const id =
    'custom-' +
    trimmed
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48)

  if (
    resolveCtx.nyxOnDuplicate &&
    rawKey &&
    resolveCtx.usedRaws.has(rawKey) &&
    !resolveCtx.usedIds.has(nyx.id)
  ) {
    resolveCtx.usedIds.add(nyx.id)
    return nyx
  }

  const known = customLocations.get(id)
  if (known) {
    if (hint?.system && (known.system !== hint.system || (hint.body && known.body !== hint.body))) {
      const placed: Location = {
        ...known,
        system: hint.system,
        body: hint.body ?? known.body,
      }
      customLocations.set(id, placed)
      resolveCtx.usedIds.add(placed.id)
      if (rawKey) resolveCtx.usedRaws.add(rawKey)
      return placed
    }
    if (
      resolveCtx.nyxOnDuplicate &&
      resolveCtx.usedIds.has(known.id) &&
      resolveCtx.usedRaws.has(rawKey) &&
      !resolveCtx.usedIds.has(nyx.id)
    ) {
      resolveCtx.usedIds.add(nyx.id)
      return nyx
    }
    resolveCtx.usedIds.add(known.id)
    if (rawKey) resolveCtx.usedRaws.add(rawKey)
    return known
  }

  const hinted = hint?.system
    ? state.locations.filter((l) => l.system === hint.system && !isGateway(l))
    : []
  const pyroStations = state.locations.filter(
    (l) => l.system === 'pyro' && !isGateway(l) && /station|service|nest|fuel|depot/i.test(l.name),
  )
  const pyroPool = pyroStations.length
    ? pyroStations
    : state.locations.filter((l) => l.system === 'pyro' && !isGateway(l))
  const pool = hinted.length ? hinted : pyroPool
  const usePool = pool.length ? pool : state.locations
  const avg = usePool.reduce(
    (a, l) => ({ x: a.x + l.x, y: a.y + l.y, z: a.z + l.z }),
    { x: 0, y: 0, z: 0 },
  )
  const n = Math.max(usePool.length, 1)
  const loc: Location = {
    id,
    name: trimmed || 'Unknown location',
    shortName: (trimmed || 'Unknown').slice(0, 28),
    body: hint?.body ?? 'Unknown',
    type: 'landing',
    system: hint?.system ?? (pool.length ? 'pyro' : 'unknown'),
    x: avg.x / n,
    y: avg.y / n,
    z: avg.z / n,
    aliases: [trimmed],
  }
  customLocations.set(id, loc)
  resolveCtx.usedIds.add(loc.id)
  if (rawKey) resolveCtx.usedRaws.add(rawKey)
  emit()
  return loc
}

export function locationsByBody(): Record<string, Location[]> {
  const map: Record<string, Location[]> = {}
  for (const loc of getAllLocations()) {
    const key =
      loc.system === 'pyro'
        ? `Pyro · ${loc.body}`
        : loc.system === 'nyx'
          ? `Nyx · ${loc.body}`
          : loc.system === 'stanton'
            ? loc.body
            : `${loc.system} · ${loc.body}`
    ;(map[key] ??= []).push(loc)
  }
  return map
}

export async function loadCatalog(
  opts: { refreshScmdb?: boolean; channel?: GameChannel } = {},
): Promise<void> {
  if (state.loading) return
  const withScmdb = Boolean(opts.refreshScmdb)
  const total = withScmdb ? 5 : 4
  let done = 0
  const setProgress = (status: string, force?: number) => {
    const progress =
      force ?? Math.min(0.95, Math.max(0.06, done / total))
    state = {
      ...state,
      loading: true,
      error: null,
      loadProgress: progress,
      loadStatus: status,
    }
    emit()
  }

  setProgress(
    withScmdb ? 'Refreshing ships, locations & hauls…' : 'Loading ships & locations…',
    0.03,
  )
  try {
    const tick = (label: string) => {
      done += 1
      setProgress(label)
    }

    let channel = opts.channel ?? state.gameChannel ?? loadGameChannel()
    let gameVersions: GameVersions = state.gameVersions ?? { live: null, ptu: null }
    try {
      gameVersions = await fetchGameVersions()
      tick('Game version loaded')
    } catch {
      tick('Game version unavailable')
    }
    if (channel === 'ptu' && !gameVersions.ptu) channel = 'live'
    saveGameChannel(channel)
    const gameVersion =
      channel === 'ptu' ? gameVersions.ptu : gameVersions.live
    state = { ...state, gameChannel: channel, gameVersion, gameVersions }
    emit()

    const [ships, locations, commodities] = await Promise.all([
      fetchShips({ channel, gameVersion }).then((value) => {
        tick('Ships loaded')
        return value
      }),
      fetchLocations().then((value) => {
        tick('Locations loaded')
        return value
      }),
      fetchCommodities().then((value) => {
        tick('Commodities loaded')
        return value
      }),
    ])
    // SCMDB demos + active givers: only when Refresh data is pressed (schedule is separate)
    if (withScmdb) {
      setProgress('Refreshing haul demos…')
      const { refreshScmdbHaulCatalog } = await import('../lib/scmdbDemo')
      await refreshScmdbHaulCatalog().catch(() => {
        /* soft-fail — Demo keeps cache/bundle */
      })
      tick('Haul demos updated')
    }
    const destNames = locations
      .filter((l) => /station|harbor|point|hex/i.test(l.name))
      .map((l) => l.shortName)
    state = {
      ships,
      locations,
      commodities,
      givers: listScmdbGivers(),
      missionNames: buildMissionNameOptions(destNames),
      gameChannel: channel,
      gameVersion,
      gameVersions,
      loading: false,
      loadProgress: null,
      loadStatus: null,
      error: null,
      loadedAt: Date.now(),
    }
    emit()
  } catch (err) {
    state = {
      ...state,
      loading: false,
      loadProgress: null,
      loadStatus: null,
      error: err instanceof Error ? err.message : 'Failed to load catalog',
    }
    emit()
    throw err
  }
}

/** Switch LIVE / PTU and reload UEX catalog data for that channel. */
export async function setGameChannel(channel: GameChannel): Promise<void> {
  if (state.gameChannel === channel && state.loadedAt) return
  saveGameChannel(channel)
  state = { ...state, gameChannel: channel }
  emit()
  await loadCatalog({ channel, refreshScmdb: false })
}

/** Re-read active hauling givers from the SCMDB catalog (after scheduled refresh). */
export function syncGiversFromScmdb(): void {
  state = { ...state, givers: listScmdbGivers() }
  emit()
}

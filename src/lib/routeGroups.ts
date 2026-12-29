import { stopIsAutoBalance } from './objectives'
import { distanceBetween, getLocation, isCustomLocationId, parseCustomLocationId } from '../store/catalog'
import type {
  Mission,
  MissionObjective,
  OptimizedRoute,
  RouteLocationGroup,
  RouteStop,
  StopKind,
} from '../types'
import { boxesForPickup, isMissionEnabled, scuToBoxes } from './spread'

const isUnplaced = (id: string) => getLocation(id)?.unplaced === true

/** Collapse consecutive actions at the same location into one visit card. */
export function groupRouteByLocation(stops: RouteStop[]): RouteLocationGroup[] {
  const groups: RouteLocationGroup[] = []

  for (const stop of stops) {
    const last = groups[groups.length - 1]
    if (last && last.locationId === stop.locationId && last.trip === stop.trip) {
      last.actions.push(stop)
      if (stop.kind === 'pickup') last.totalLoad += Math.abs(stop.cargoDelta)
      else last.totalDrop += Math.abs(stop.cargoDelta)
    } else {
      const approx = isUnplaced(stop.locationId) || (last ? isUnplaced(last.locationId) : false)
      groups.push({
        locationId: stop.locationId,
        locationName: stop.locationName,
        trip: stop.trip,
        legDistance: stop.legDistance,
        ...(approx ? { approx } : {}),
        actions: [stop],
        totalLoad: stop.kind === 'pickup' ? Math.abs(stop.cargoDelta) : 0,
        totalDrop: stop.kind === 'dropoff' ? Math.abs(stop.cargoDelta) : 0,
      })
    }
  }

  return groups
}

/** Mission-list order of enabled stops, used to draw the plan map before a route exists. */
export function missionPreviewGroups(missions: Mission[], startId: string): RouteLocationGroup[] {
  const groups: RouteLocationGroup[] = []
  let prevId = startId

  const push = (mission: Mission, locationId: string, kind: 'pickup' | 'dropoff', scu: number) => {
    const loc = getLocation(locationId)
    const name = loc?.shortName ?? locationId
    const last = groups[groups.length - 1]
    const action: RouteStop = {
      missionId: mission.id,
      missionName: mission.name,
      kind,
      locationId,
      locationName: name,
      cargoDelta: kind === 'pickup' ? scu : -scu,
      cargoAfter: 0,
      legDistance: 0,
      trip: 1,
      commodity: mission.commodity,
    }
    if (last && last.locationId === locationId) {
      last.actions.push(action)
      if (kind === 'pickup') last.totalLoad += scu
      else last.totalDrop += scu
      return
    }
    const prev = getLocation(prevId)
    const approx = Boolean(loc?.unplaced || prev?.unplaced)
    const legDistance =
      prev && loc && !prev.unplaced && !loc.unplaced ? distanceBetween(prev, loc) : 0
    groups.push({
      locationId,
      locationName: name,
      trip: 1,
      legDistance,
      ...(approx ? { approx } : {}),
      actions: [action],
      totalLoad: kind === 'pickup' ? scu : 0,
      totalDrop: kind === 'dropoff' ? scu : 0,
    })
    prevId = locationId
  }

  for (const mission of missions) {
    if (!isMissionEnabled(mission)) continue
    for (const stop of mission.pickups) push(mission, stop.locationId, 'pickup', stop.scu)
    for (const stop of mission.dropoffs) push(mission, stop.locationId, 'dropoff', stop.scu)
  }
  return groups
}

/** Campsites and other unlisted stops share a name, so show which contract owns each one. */
export function customStopLabel(
  locationId: string,
  name: string,
  missionCode?: string,
  ordinal?: number,
): string {
  if (!isCustomLocationId(locationId)) return name
  const numbered =
    ordinal && ordinal > 0 && !/\s\d+$/.test(name.trim()) ? `${name} ${ordinal}` : name
  if (!missionCode) return numbered
  const suffix = ` · ${missionCode}`
  return numbered.endsWith(suffix) ? numbered : `${numbered}${suffix}`
}

function missionCustomIds(mission: {
  pickups?: readonly { locationId: string }[]
  dropoffs?: readonly { locationId: string }[]
  objectives?: readonly {
    pickups: readonly { locationId: string }[]
    dropoffs: readonly { locationId: string }[]
  }[]
}): string[] {
  const ids = [
    ...(mission.pickups ?? []),
    ...(mission.dropoffs ?? []),
    ...(mission.objectives ?? []).flatMap((o) => [...o.pickups, ...o.dropoffs]),
  ]
    .map((s) => s.locationId)
    .filter(isCustomLocationId)
  return [...new Set(ids)]
}

/** 1-based index when this contract has more than one unlisted stop with the same name. */
export function customStopOrdinal(
  mission: Parameters<typeof missionCustomIds>[0],
  locationId: string,
): number | undefined {
  if (!isCustomLocationId(locationId)) return undefined
  const name = getLocation(locationId)?.name
  if (!name) return undefined
  const same = missionCustomIds(mission).filter((id) => getLocation(id)?.name === name)
  if (same.length < 2) return undefined
  const instances = same.map((id) => parseCustomLocationId(id).instance)
  if (new Set(instances).size === instances.length) {
    return parseCustomLocationId(locationId).instance
  }
  const index = same.indexOf(locationId)
  return index >= 0 ? index + 1 : undefined
}

export function missionCustomStopLabel(
  mission: Parameters<typeof missionCustomIds>[0] & { code: string },
  locationId: string,
): string {
  const loc = getLocation(locationId)
  const name = loc?.name ?? locationId
  if (!isCustomLocationId(locationId)) return loc?.shortName ?? name
  return customStopLabel(locationId, name, mission.code, customStopOrdinal(mission, locationId))
}

export function labelCustomGroupNames(
  groups: RouteLocationGroup[],
  missions: readonly ({ id: string; code: string } & Parameters<typeof missionCustomIds>[0])[],
): RouteLocationGroup[] {
  const byId = new Map(missions.map((m) => [m.id, m]))
  return groups.map((group) => {
    if (!isCustomLocationId(group.locationId)) return group
    const mission = byId.get(group.actions[0]?.missionId ?? '')
    const base = getLocation(group.locationId)?.name ?? group.locationName
    const locationName = customStopLabel(
      group.locationId,
      base,
      mission?.code,
      mission ? customStopOrdinal(mission, group.locationId) : undefined,
    )
    return locationName === group.locationName ? group : { ...group, locationName }
  })
}

export function leadingDoneCount(done: ReadonlySet<number>): number {
  let n = 0
  while (done.has(n)) n++
  return n
}

const MARK_SEP = '\u001f'

/** One load or unload inside a location visit. Index-based so labels can change. */
export function actionMarkKey(groupIndex: number, actionIndex: number): string {
  return `${groupIndex}${MARK_SEP}${actionIndex}`
}

export function actionKeysForGroups(
  groups: readonly { actions: readonly unknown[] }[],
  indexes: Iterable<number>,
): Set<string> {
  const keys = new Set<string>()
  for (const index of indexes) {
    const group = groups[index]
    if (!group) continue
    group.actions.forEach((_, actionIndex) => keys.add(actionMarkKey(index, actionIndex)))
  }
  return keys
}

/** Visits where every load and unload has been marked. */
export function fullyDoneGroupIndexes(
  groups: readonly { actions: readonly unknown[] }[],
  marks: ReadonlySet<string>,
): Set<number> {
  const done = new Set<number>()
  groups.forEach((group, index) => {
    if (
      group.actions.length > 0 &&
      group.actions.every((_, actionIndex) => marks.has(actionMarkKey(index, actionIndex)))
    ) {
      done.add(index)
    }
  })
  return done
}

export function remapActionMarks(
  marks: ReadonlySet<string>,
  mapIndex: (index: number) => number | null,
): Set<string> {
  const next = new Set<string>()
  for (const key of marks) {
    const sep = key.indexOf(MARK_SEP)
    const index = Number(key.slice(0, sep))
    if (!Number.isInteger(index)) continue
    const mapped = mapIndex(index)
    if (mapped == null) continue
    next.add(`${mapped}${key.slice(sep)}`)
  }
  return next
}

/** Missions whose every load and unload on this route is marked. */
export function completedMissionIds(
  groups: readonly { actions: readonly { missionId: string }[] }[],
  marks: ReadonlySet<string>,
): Set<string> {
  const seen = new Set<string>()
  const open = new Set<string>()
  groups.forEach((group, index) => {
    group.actions.forEach((action, actionIndex) => {
      if (!action.missionId) return
      seen.add(action.missionId)
      if (!marks.has(actionMarkKey(index, actionIndex))) open.add(action.missionId)
    })
  })
  const completed = new Set<string>()
  for (const id of seen) {
    if (!open.has(id)) completed.add(id)
  }
  return completed
}

/**
 * Stops that Calculate rest keeps: the leading done run, plus any done stop
 * after the current step.
 */
export function followingDoneIndices(
  done: ReadonlySet<number>,
  groupCount: number,
  currentStep: number,
): number[] {
  const chosen = new Set<number>()
  const lead = leadingDoneCount(done)
  for (let i = 0; i < lead && i < groupCount; i++) chosen.add(i)
  for (const i of done) {
    if (i > currentStep && i >= 0 && i < groupCount) chosen.add(i)
  }
  return [...chosen].sort((a, b) => a - b)
}

export interface MissionTagState {
  id: string
  done: boolean
  /** Has cargo at the stop the route is on. */
  here: boolean
  /** Mission to track at the stop the route is on. */
  current: boolean
  /** Mission to track at the following stop. */
  next: boolean
}

/** A contract whose marker can point at a stop right now. */
export interface TrackChoice {
  missionId: string
  kind: 'pickup' | 'dropoff' | 'both'
  /** This stop is the mission's next open action on the route. */
  nextForMission: boolean
}

export interface TrackSuggestion {
  /** Best contract to track, or null when nothing here can be tracked yet. */
  primary: TrackChoice | null
  /** Other contracts that also have an active marker at this stop. */
  also: TrackChoice[]
  /** Contracts with work here whose marker still points at an earlier pickup. */
  waiting: TrackChoice[]
}

/**
 * Which contract to track so the HUD shows this stop.
 * A delivery marker only appears after that contract's pickups are marked done.
 */
export function suggestTrackForStop(
  groups: readonly { actions: readonly { missionId: string; kind: StopKind }[] }[],
  marks: ReadonlySet<string>,
  groupIndex: number,
): TrackSuggestion {
  const group = groups[groupIndex]
  if (!group) return { primary: null, also: [], waiting: [] }

  const pickupOpen = new Set<string>()
  const nextOpenGroup = new Map<string, number>()
  groups.forEach((visit, index) => {
    visit.actions.forEach((action, actionIndex) => {
      if (!action.missionId || marks.has(actionMarkKey(index, actionIndex))) return
      if (action.kind === 'pickup') pickupOpen.add(action.missionId)
      if (!nextOpenGroup.has(action.missionId)) nextOpenGroup.set(action.missionId, index)
    })
  })

  const openKinds = new Map<string, Set<StopKind>>()
  group.actions.forEach((action, actionIndex) => {
    if (!action.missionId || marks.has(actionMarkKey(groupIndex, actionIndex))) return
    const kinds = openKinds.get(action.missionId) ?? new Set<StopKind>()
    openKinds.set(action.missionId, kinds.add(action.kind))
  })

  const ready: TrackChoice[] = []
  const waiting: TrackChoice[] = []
  for (const [missionId, kinds] of openKinds) {
    const pickupHere = kinds.has('pickup')
    const dropoffReady = kinds.has('dropoff') && !pickupOpen.has(missionId)
    const choice: TrackChoice = {
      missionId,
      kind: pickupHere && dropoffReady ? 'both' : pickupHere ? 'pickup' : 'dropoff',
      nextForMission: nextOpenGroup.get(missionId) === groupIndex,
    }
    if (pickupHere || dropoffReady) ready.push(choice)
    else waiting.push(choice)
  }

  ready.sort((a, b) => Number(b.nextForMission) - Number(a.nextForMission))

  return { primary: ready[0] ?? null, also: ready.slice(1), waiting }
}

/** Mission tags in code order, flagged for the current and next stops. */
export function missionTagStates(
  groups: readonly { actions: readonly { missionId: string; kind: StopKind }[] }[],
  marks: ReadonlySet<string>,
  missions: readonly { id: string; code: string }[],
  step: number,
): MissionTagState[] {
  const done = completedMissionIds(groups, marks)
  const safeStep = Math.min(Math.max(0, step), Math.max(0, groups.length - 1))
  const hereIds = new Set((groups[safeStep]?.actions ?? []).map((action) => action.missionId))
  const trackAt = (index: number) => {
    const suggestion = suggestTrackForStop(groups, marks, index)
    return suggestion.primary?.missionId ?? suggestion.waiting[0]?.missionId
  }
  const currentId = trackAt(safeStep)
  const nextId = trackAt(safeStep + 1)

  return [...missions]
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
    .map(({ id }) => {
      const finished = done.has(id)
      const current = !finished && id === currentId
      return {
        id,
        done: finished,
        here: hereIds.has(id),
        current,
        next: !finished && !current && id === nextId,
      }
    })
}

/**
 * How to find this contract in the game's list, which shows size and reward
 * rather than our C01 codes. The pickup tells identical contracts apart.
 */
export function contractSummary(mission: Mission): string {
  const size = /Small|Medium|Large/.exec(mission.haulType)?.[0]
  const reward = mission.rewardAuec
    ? mission.rewardAuec >= 1000
      ? `${Math.round(mission.rewardAuec / 1000)}k`
      : `${mission.rewardAuec} aUEC`
    : ''
  const pickups = [
    ...new Set(mission.pickups.map((p) => missionCustomStopLabel(mission, p.locationId))),
  ]
  return [size && `${size} haul`, reward, pickups.length && `pickup ${pickups.join(', ')}`]
    .filter(Boolean)
    .join(' · ')
}

function loadNoteFor(mission: Mission | undefined, commodity?: string): string {
  if (!mission?.objectives?.length) return ''
  const wanted = commodity?.trim()
  const match = wanted
    ? mission.objectives.find((o) => o.commodity.trim() === wanted)
    : mission.objectives[0]
  return match?.loadNote?.trim() ?? ''
}

function objectivesForStop(mission: Mission | undefined, commodity?: string): MissionObjective[] {
  const objectives = mission?.objectives ?? []
  const wanted = commodity?.trim()
  if (!wanted) return objectives
  const matched = objectives.filter((o) => o.commodity.trim() === wanted)
  return matched.length ? matched : objectives
}

/** User-set crates when they still add up to this action; otherwise the largest legal packing. */
function boxesForStop(mission: Mission | undefined, stop: RouteStop): number[] {
  const maxUnit = mission?.maxUnitScu ?? 8
  const scu = Math.abs(stop.cargoDelta)
  const objectives = objectivesForStop(mission, stop.commodity)
  if (stop.kind === 'pickup') {
    for (const objective of objectives) {
      const pickup = objective.pickups.find((p) => p.locationId === stop.locationId)
      if (pickup) {
        // Prefer stop SCU from the route action when it differs slightly.
        return boxesForPickup({ ...pickup, scu }, maxUnit)
      }
    }
    return scuToBoxes(scu, maxUnit)
  }

  const stored: number[] = []
  let covered = 0
  for (const objective of objectives) {
    for (const pickup of objective.pickups) {
      const boxes = boxesForPickup(pickup, maxUnit)
      stored.push(...boxes)
      covered += pickup.scu
    }
  }
  if (covered === scu && stored.length) return stored
  return scuToBoxes(scu, maxUnit)
}

/** True when this action's SCU is an unconfirmed split across more than one stop. */
function balancedAmount(mission: Mission | undefined, stop: RouteStop): boolean {
  const objectives = objectivesForStop(mission, stop.commodity)
  const side = stop.kind === 'pickup' ? 'pickup' : 'dropoff'
  for (const objective of objectives) {
    const stops = side === 'pickup' ? objective.pickups : objective.dropoffs
    if (!stops.some((s) => s.locationId === stop.locationId)) continue
    return stopIsAutoBalance(objective, side, stop.locationId)
  }
  return false
}

/** Attach box breakdowns + clearer mission labels from catalog. */
export function enrichStopsWithBoxes(
  route: OptimizedRoute,
  missions: Mission[],
): OptimizedRoute {
  const byId = new Map(missions.map((m) => [m.id, m]))
  const stops = route.stops.map((s) => {
    const m = byId.get(s.missionId)
    const objectives = objectivesForStop(m, s.commodity)
    const pickup = objectives
      .flatMap((o) => o.pickups)
      .find((p) => p.locationId === s.locationId)
    const labelParts = [
      m?.code,
      m?.commodity,
      m ? `${m.totalScu} SCU` : null,
      s.missionName,
    ].filter(Boolean)
    const loadNote = loadNoteFor(m, s.commodity)
    return {
      ...s,
      missionName: labelParts.join(' · ') || s.missionName,
      boxes: boxesForStop(m, s),
      commodity: s.commodity || m?.commodity,
      confirmed: s.kind === 'pickup' ? Boolean(pickup?.confirmed) : undefined,
      balanced: balancedAmount(m, s),
      ...(loadNote ? { loadNote } : {}),
    }
  })
  return { ...route, stops }
}

export interface HoldCrate {
  sizeScu: number
  key: string
  label: string
  loadNote?: string
}

export interface HoldThroughStep {
  crates: HoldCrate[]
  /** 0-based step index used */
  stepIndex: number
  stopName: string
  holdScu: number
  /** Largest crate still aboard after this stop */
  maxBoxScu: number
}

function cargoKey(action: RouteStop): string {
  return `${action.missionId}:${(action.commodity ?? '').trim()}`
}

function removeUnload(
  held: HoldCrate[],
  key: string,
  boxes: number[],
  unloadScu: number,
) {
  let need = Math.max(0, Math.round(unloadScu))
  for (const size of boxes) {
    if (need <= 0) break
    const i = held.findIndex((h) => h.key === key && h.sizeScu === size)
    if (i < 0) continue
    need -= held[i].sizeScu
    held.splice(i, 1)
  }
  while (need > 0) {
    const i = held.findIndex((h) => h.key === key)
    if (i < 0) break
    need -= held[i].sizeScu
    held.splice(i, 1)
  }
}

/**
 * Crates aboard from route details through `step`, but only actions the user
 * marked done (loads enter the hold when checked; unloads leave when checked).
 */
export function cratesInHoldThroughStep(
  route: OptimizedRoute,
  missions: Mission[],
  step: number,
  doneActions: ReadonlySet<string> = new Set(),
): HoldThroughStep {
  const enriched = enrichStopsWithBoxes(route, missions)
  const groups = groupRouteByLocation(enriched.stops)
  if (!groups.length) {
    return { crates: [], stepIndex: 0, stopName: '', holdScu: 0, maxBoxScu: 0 }
  }
  const stepIndex = Math.max(0, Math.min(Math.round(step) || 0, groups.length - 1))
  const byId = new Map(missions.map((m) => [m.id, m]))
  const held: HoldCrate[] = []

  for (let gi = 0; gi <= stepIndex; gi++) {
    groups[gi].actions.forEach((action, actionIndex) => {
      if (!doneActions.has(actionMarkKey(gi, actionIndex))) return
      const key = cargoKey(action)
      const code = byId.get(action.missionId)?.code
      const label =
        [code, action.commodity || action.missionName].filter(Boolean).join(' · ') ||
        'Cargo'
      const boxes = action.boxes?.length
        ? action.boxes
        : scuToBoxes(Math.abs(action.cargoDelta), byId.get(action.missionId)?.maxUnitScu ?? 8)
      if (action.kind === 'pickup') {
        const note = action.loadNote?.trim()
        for (const size of boxes) {
          if (size > 0) {
            held.push({
              sizeScu: size,
              key,
              label,
              ...(note ? { loadNote: note } : {}),
            })
          }
        }
      } else {
        removeUnload(held, key, boxes, Math.abs(action.cargoDelta))
      }
    })
  }

  const holdScu = held.reduce((s, c) => s + c.sizeScu, 0)
  let maxBoxScu = 0
  for (const c of held) {
    if (c.sizeScu > maxBoxScu) maxBoxScu = c.sizeScu
  }

  return {
    crates: held,
    stepIndex,
    stopName: groups[stepIndex].locationName,
    holdScu,
    maxBoxScu,
  }
}

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getAllLocations, getLocation, isCustomLocationId } from '../store/catalog'
import {
  bodyKeyOf,
  buildMapScene,
  mapBodies,
  SYSTEM_VIEW,
} from '../lib/mapData'
import { missionCustomStopIds, missionPlaceFix, type MissionPlaceFix } from '../lib/missionPlaces'
import { missionCustomStopLabel } from '../lib/routeGroups'
import { isMissionEnabled } from '../lib/spread'
import type { MapFocus, MapFocusMode, MapTravel } from './MapScene'
import type { Location, Mission, PlaceReading, RouteLocationGroup } from '../types'

const MapScene = lazy(() => import('./MapScene'))

const MAX_READINGS = 12
/** Beyond this the fix is shown as rough and another reading is suggested. */
const ROUGH_KM = 2

const formatKm = (km: number) => `${km < 10 ? km.toFixed(1) : Math.round(km)} km`
const PREFS_KEY = 'sc-hauling-map-ui-v2'

interface MapPrefs {
  open: boolean
  names: boolean
  legs: boolean
}

function loadPrefs(prefsKey: string, defaultOpen: boolean): MapPrefs {
  const fallback = { open: defaultOpen, names: true, legs: true }
  try {
    const raw = JSON.parse(localStorage.getItem(prefsKey) ?? '{}') as Partial<MapPrefs>
    return {
      open: typeof raw.open === 'boolean' ? raw.open : fallback.open,
      names: typeof raw.names === 'boolean' ? raw.names : fallback.names,
      legs: typeof raw.legs === 'boolean' ? raw.legs : fallback.legs,
    }
  } catch {
    return fallback
  }
}

interface Props {
  missions: Mission[]
  routeGroups: RouteLocationGroup[]
  startId: string
  step: number
  doneGroups: ReadonlySet<number>
  /** Changes whenever an unknown stop moves. */
  placeKey: string
  readOnly: boolean
  onReadings: (missionId: string, stopId: string, readings: PlaceReading[]) => void
}

/** Collapsible 3D map of the route. Missing positions sit in their own section. */
export function RouteMap({
  missions,
  routeGroups,
  startId,
  step,
  doneGroups,
  placeKey,
  prefsKey = PREFS_KEY,
  defaultOpen = true,
  title = 'Map',
  className = '',
}: Omit<Props, 'readOnly' | 'onReadings'> & {
  prefsKey?: string
  defaultOpen?: boolean
  title?: string
  className?: string
}) {
  const [prefs, setPrefs] = useState(() => loadPrefs(prefsKey, defaultOpen))
  const [picked, setPicked] = useState<string | null>(null)
  const [focus, setFocus] = useState<MapFocus>({ mode: 'stop', nonce: 0 })
  const [travel, setTravel] = useState<MapTravel | null>(null)
  const stepRef = useRef(step)
  const travelHome = useRef(false)

  useEffect(() => {
    try {
      localStorage.setItem(prefsKey, JSON.stringify(prefs))
    } catch {
      // Private mode: keep the choice for this visit only.
    }
  }, [prefs, prefsKey])

  const bodies = useMemo(
    () => mapBodies(routeGroups, startId),
    // placeKey: unknown stops can land on another body once located.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routeGroups, startId, placeKey],
  )
  const here = routeGroups[Math.min(step, routeGroups.length - 1)]
  const hereKey = here ? bodyKeyOf(here.locationId) : null
  const fallback =
    hereKey || bodies.find((b) => b.stops > 0)?.key || bodies[0]?.key || SYSTEM_VIEW
  const view = picked && (picked === SYSTEM_VIEW || bodies.some((b) => b.key === picked)) ? picked : fallback

  useEffect(() => {
    const from = stepRef.current
    stepRef.current = step
    if (from === step) return
    const hop = prefs.open && Math.abs(step - from) === 1
    const fromKey = routeGroups[from] ? bodyKeyOf(routeGroups[from].locationId) : null
    if (hop && picked !== SYSTEM_VIEW && fromKey && hereKey && fromKey !== hereKey) {
      travelHome.current = true
      setPicked(SYSTEM_VIEW)
    } else if (picked !== SYSTEM_VIEW) {
      travelHome.current = false
      setPicked(null)
    } else {
      travelHome.current = false
    }
    if (hop) setTravel((prev) => ({ from, to: step, nonce: (prev?.nonce ?? 0) + 1 }))
    else {
      setTravel(null)
      setFocus((prev) => ({ mode: 'stop', nonce: prev.nonce + 1 }))
    }
  }, [step, here?.locationId, hereKey, prefs.open, picked, routeGroups])

  const finishTravel = useCallback(() => {
    setTravel(null)
    if (!travelHome.current) return
    travelHome.current = false
    setPicked(null)
  }, [])
  const viewName = view === SYSTEM_VIEW ? 'Whole system' : (bodies.find((b) => b.key === view)?.body ?? '')

  const data = useMemo(
    () =>
      prefs.open ? buildMapScene({ view, groups: routeGroups, missions, startId, step, done: doneGroups }) : null,
    // placeKey: positions of unknown stops live in the catalog, not in these props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prefs.open, view, routeGroups, missions, startId, step, doneGroups, placeKey],
  )

  const unknown = useMemo(
    () =>
      missions.filter(isMissionEnabled).flatMap((m) =>
        missionCustomStopIds(m).map((id) => ({
          mission: m,
          id,
          name: missionCustomStopLabel(m, id),
          stopNumber: routeGroups.findIndex((g) => g.locationId === id) + 1,
          fix: missionPlaceFix(m, id),
        })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [missions, routeGroups, placeKey],
  )
  const unlocated = unknown.filter((u) => u.fix.status !== 'located').length

  const setMode = (mode: MapFocusMode) => setFocus((f) => ({ mode, nonce: f.nonce + 1 }))
  const toggle = (key: keyof MapPrefs) => setPrefs((p) => ({ ...p, [key]: !p[key] }))

  return (
    <div className={`route-details route-map${className ? ` ${className}` : ''}${prefs.open ? '' : ' collapsed'}`}>
      <div
        className="route-details-bar collapse-bar"
        role="button"
        tabIndex={0}
        aria-expanded={prefs.open}
        aria-label={prefs.open ? 'Hide map' : 'Show map'}
        onClick={() => toggle('open')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            toggle('open')
          }
        }}
      >
        <span className="collapse-title">
          {prefs.open ? title : `${title} · ${viewName}`}
          {unlocated > 0 && (
            <span className="map-unlocated" title="Stops not located yet">
              {' · '}
              {unlocated} not located
            </span>
          )}
        </span>
        <span className="collapse-arrow" aria-hidden>
          {prefs.open ? '▴' : '▾'}
        </span>
      </div>

      {prefs.open && (
        <div className="map-stage">
          {data ? (
            <Suspense fallback={<p className="hint map-fallback">Loading 3D map…</p>}>
              <MapScene
                data={data}
                focus={focus}
                travel={travel}
                onTravelEnd={finishTravel}
                showNames={prefs.names}
                showLegs={prefs.legs}
              />
            </Suspense>
          ) : (
            <p className="hint map-fallback">No positions for this view.</p>
          )}
          <div className="map-chrome">
            <div className="map-toolbar">
              <select
                className="map-view-select"
                aria-label="Map view"
                value={view}
                onChange={(e) => setPicked(e.target.value)}
              >
                {bodies.map((b) => (
                  <option key={b.key} value={b.key}>
                    {b.body}
                    {b.stops ? ` · ${b.stops} stop${b.stops === 1 ? '' : 's'}` : ''}
                  </option>
                ))}
                <option value={SYSTEM_VIEW}>Whole system</option>
              </select>
              <button
                type="button"
                className={`ghost map-toggle${prefs.names ? ' on' : ''}`}
                aria-pressed={prefs.names}
                onClick={() => toggle('names')}
              >
                Names
              </button>
              <button
                type="button"
                className={`ghost map-toggle${prefs.legs ? ' on' : ''}`}
                aria-pressed={prefs.legs}
                onClick={() => toggle('legs')}
              >
                Distances
              </button>
            </div>
            <div className="map-tools">
              <button
                type="button"
                className="ghost"
                onClick={() => setMode('stop')}
                disabled={!data?.currentFocus}
              >
                This stop
              </button>
              <button type="button" className="ghost" onClick={() => setMode('whole')}>
                {view === SYSTEM_VIEW ? 'Whole system' : 'Whole body'}
              </button>
              <button
                type="button"
                className="ghost"
                onClick={() => setMode('route')}
                disabled={!data?.routeFocus}
              >
                Route area
              </button>
            </div>
          </div>
          <p className="map-legend">
            Drag to turn · scroll or pinch to zoom · tap a marker for its name
            {data && (data.shells.length > 0 || data.rings.length > 0 || data.zones.length > 0)
              ? ' · amber marks where a campsite can be from the distances entered'
              : ''}
          </p>
        </div>
      )}
    </div>
  )
}

interface MissingProps {
  missions: Mission[]
  routeGroups: RouteLocationGroup[]
  startId: string
  step: number
  /** Changes whenever an unknown stop moves. */
  placeKey: string
  readOnly: boolean
  onReadings: (missionId: string, stopId: string, readings: PlaceReading[]) => void
  /** A reading changed and the remaining route has not been recalculated yet. */
  showCalculateRest?: boolean
  onCalculateRest?: () => void
}

/** Distance readings for campsites and other stops the catalog does not place. */
export function MissingPositions({
  missions,
  routeGroups,
  startId,
  step,
  placeKey,
  readOnly,
  onReadings,
  showCalculateRest = false,
  onCalculateRest,
}: MissingProps) {
  const unknown = useMemo(
    () =>
      missions.filter(isMissionEnabled).flatMap((m) =>
        missionCustomStopIds(m).map((id) => ({
          mission: m,
          id,
          name: missionCustomStopLabel(m, id),
          stopNumber: routeGroups.findIndex((g) => g.locationId === id) + 1,
          fix: missionPlaceFix(m, id),
        })),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [missions, routeGroups, placeKey],
  )

  const routeKnown = useMemo(() => {
    const ids = [startId, ...routeGroups.map((g) => g.locationId)]
    const out: Location[] = []
    for (const id of ids) {
      const loc = getLocation(id)
      if (loc && !loc.unplaced && !isCustomLocationId(loc.id) && !out.some((l) => l.id === loc.id)) out.push(loc)
    }
    return out
  }, [routeGroups, startId])

  const here = routeGroups[Math.min(step, routeGroups.length - 1)]
  const hereId = here && !isCustomLocationId(here.locationId) ? here.locationId : routeKnown[0]?.id ?? ''

  if (unknown.length === 0) return null

  return (
    <div className="locate-list">
      <h3>Missing positions</h3>
      <p className="hint">
        Campsites and other unlisted stops start as a guess near the contract&rsquo;s other
        stops, so legs to them are marked ≈. Each campsite is its own place, including several on one contract.
        Track that contract, then at a known place read the distance to the stop&rsquo;s
        marker in your HUD and add it here. Two readings from different places usually pin
        it down; a third settles a tie.
      </p>
      {unknown.map((u) => (
        <LocateCard
          key={`${u.mission.id}:${u.id}`}
          mission={u.mission}
          stopId={u.id}
          name={u.name}
          stopNumber={u.stopNumber}
          fix={u.fix}
          routeKnown={routeKnown}
          defaultFromId={hereId}
          readOnly={readOnly}
          onReadings={onReadings}
        />
      ))}
      {!readOnly && onCalculateRest && (
        <div className="locate-recalc">
          <p className="hint">
            {showCalculateRest
              ? 'Distance updated. Recalculate rest to replan the remaining stops.'
              : 'Recalculate rest to replan the remaining stops from these campsite distances.'}
          </p>
          <button type="button" className="primary" onClick={onCalculateRest}>
            Recalculate rest
          </button>
        </div>
      )}
    </div>
  )
}

function statusText(fix: MissionPlaceFix): { tone: 'ok' | 'warn' | 'idle'; text: string } {
  if (fix.status === 'located') {
    const spread = fix.spreadKm ?? fix.rmsKm ?? 0
    if (spread > ROUGH_KM) {
      return {
        tone: 'warn',
        text: `Roughly located, within about ${formatKm(spread)}. A reading from a place in another direction narrows it.`,
      }
    }
    return { tone: 'ok', text: `Located, within about ${formatKm(Math.max(0.1, spread))}` }
  }
  if (fix.status === 'ambiguous') {
    return {
      tone: 'warn',
      text: `${fix.alternatives.length + 1} spots fit. Add a reading from a place in another direction.`,
    }
  }
  if (!fix.sphere && fix.body) {
    return { tone: 'idle', text: `No surface data for ${fix.body}; needs 4 readings (${fix.usable} so far).` }
  }
  if (fix.usable === 1) return { tone: 'idle', text: 'One reading. Add one more from another place.' }
  return { tone: 'idle', text: 'Not located. Using a guess near the other stops.' }
}

/** "12.4", "12.4 km" or "850 m" → km */
function parseKm(raw: string): number | null {
  const m = raw.trim().replace(',', '.').match(/^(\d+(?:\.\d+)?)\s*(km|m)?$/i)
  if (!m) return null
  const n = Number(m[1])
  if (!Number.isFinite(n)) return null
  return m[2]?.toLowerCase() === 'm' ? n / 1000 : n
}

function LocateCard({
  mission,
  stopId,
  name,
  stopNumber,
  fix,
  routeKnown,
  defaultFromId,
  readOnly,
  onReadings,
}: {
  mission: Mission
  stopId: string
  name: string
  /** Position in the route, or 0 when the route does not visit it. */
  stopNumber: number
  fix: MissionPlaceFix
  routeKnown: Location[]
  defaultFromId: string
  readOnly: boolean
  onReadings: Props['onReadings']
}) {
  const readings = mission.places?.[stopId]?.readings ?? []
  const [fromId, setFromId] = useState('')
  const [km, setKm] = useState('')
  const from = fromId || defaultFromId
  const parsed = parseKm(km)
  const status = statusText(fix)

  const nearby = useMemo(() => {
    if (!fix.body) return []
    const inRoute = new Set(routeKnown.map((l) => l.id))
    return getAllLocations()
      .filter(
        (l) =>
          l.body === fix.body &&
          (l.system ?? '') === (fix.system ?? '') &&
          !isCustomLocationId(l.id) &&
          !inRoute.has(l.id),
      )
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [fix.body, fix.system, routeKnown])

  const add = () => {
    if (!from || parsed == null) return
    const next = [...readings.filter((r) => r.fromId !== from), { fromId: from, km: parsed }]
    onReadings(mission.id, stopId, next.slice(-MAX_READINGS))
    setKm('')
  }

  return (
    <div className={`locate-card tone-${status.tone}`}>
      <div className="locate-head">
        <strong>{name}</strong>
        <span className="locate-mission">
          {stopNumber > 0 ? `Stop ${stopNumber} · ` : ''}
          {mission.code}
        </span>
      </div>
      <p className="locate-status">{status.text}</p>
      <p className="locate-track">Track {mission.code} to see this marker</p>
      {readings.length > 0 && (
        <ul className="locate-readings">
          {readings.map((r) => (
            <li key={r.fromId}>
              <span>{getLocation(r.fromId)?.name ?? r.fromId}</span>
              <span className="locate-km">{r.km.toFixed(r.km < 10 ? 2 : 1)} km</span>
              {!readOnly && (
                <button
                  type="button"
                  className="ghost locate-remove"
                  aria-label={`Remove reading from ${getLocation(r.fromId)?.name ?? r.fromId}`}
                  onClick={() =>
                    onReadings(
                      mission.id,
                      stopId,
                      readings.filter((x) => x.fromId !== r.fromId),
                    )
                  }
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <form
          className="locate-add"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <select aria-label="Reading taken at" value={from} onChange={(e) => setFromId(e.target.value)}>
            {!from && <option value="">Taken at…</option>}
            {routeKnown.length > 0 && (
              <optgroup label="Route">
                {routeKnown.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </optgroup>
            )}
            {nearby.length > 0 && (
              <optgroup label={`Other places on ${fix.body}`}>
                {nearby.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <input
            type="text"
            inputMode="decimal"
            aria-label={`Distance to ${name}`}
            placeholder="km, e.g. 12.4"
            value={km}
            onChange={(e) => setKm(e.target.value)}
          />
          <button type="submit" className="primary" disabled={!from || parsed == null}>
            Add
          </button>
        </form>
      )}
    </div>
  )
}

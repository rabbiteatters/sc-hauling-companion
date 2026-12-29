import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import {
  MissionModal,
  type MissionModalStep,
  type OcrBatchItem,
} from './components/MissionModal'
import { RouteSummary } from './components/RouteSummary'
import { MissionPopup } from './components/MissionPopup'
import { MissingPositions, RouteMap } from './components/RouteMap'
import { PanelErrorBoundary } from './components/PanelErrorBoundary'
import { FieldClearButton } from './components/FieldClearButton'
import { ShipPicker } from './components/ShipPicker'
import { StartLocationPicker } from './components/StartLocationPicker'
import { DEMO_MISSION_COUNT, createDemoMissions } from './data/demoMissions'
import {
  createScmdbDemoMission,
  loadScmdbHaulCatalog,
  startScmdbRefreshSchedule,
} from './lib/scmdbDemo'
import { syncGiversFromScmdb } from './store/catalog'
import { useCatalog } from './hooks/useCatalog'
import {
  APP_BUILD_TIME,
  APP_VERSION,
  dismissUpdate,
  fetchRemoteVersion,
  isNewerBuild,
  isUpdateDismissed,
  type RemoteVersion,
} from './lib/appVersion'
import {
  loadAppCache,
  saveAppCache,
  syncDraftFromObjectives,
  type CapacityMode,
} from './lib/appCache'
import {
  hashHasShare,
  loadRouteSession,
  readShareHash,
  saveRouteSession,
  withAutoMissionNames,
  type ShareSnapshot,
} from './lib/share'
import {
  claimLiveRoom,
  clearLiveOrigin,
  editShareUrl,
  getMemberAccessMap,
  isLiveOrigin,
  isValidViewCode,
  liveAccessFromHash,
  isValidPlayerCode,
  isPlayerLinked,
  liveClientId,
  livePlayerId,
  liveSnapKey,
  loadDeviceLabel,
  loadDisplayName,
  loadJoinViewCode,
  loadLiveRoom,
  loadPreferredViewCode,
  markLiveOrigin,
  normalizeDeviceLabel,
  normalizePlayerCode,
  normalizeViewCode,
  partyIdentityKey,
  probePlayerProfile,
  probeViewHost,
  publishPlayerProfile,
  resetLiveClientId,
  resetPlayerId,
  runShareUrl,
  saveDeviceLabel,
  saveDisplayName,
  saveJoinViewCode,
  savePlayerId,
  savePreferredViewCode,
  setLiveViewCode,
  setMemberAccess,
  shortClientLabel,
  startLiveLink,
  startPlayerDevices,
  viewShareUrl,
  type LiveConnection,
  type LiveMember,
  type LiveRole,
  type MemberAccess,
  type PlayerDevice,
} from './lib/liveShare'
import {
  ensureRsiVerifyCode,
  isHandleRsiVerified,
  loadRsiVerifyState,
  rsiAccountProfileUrl,
  rsiCitizenUrl,
  verifyRsiHandle,
  type RsiVerifyState,
} from './lib/rsiVerify'
import { buildAutoMissionName } from './lib/haulTypes'
import {
  createEmptyObjective,
  legacyMissionToObjectives,
  missionCommodityLabel,
  missionTotalScu,
  withObjectiveAggregates,
  objectiveRouteParts,
  objectivesHaveErrors,
} from './lib/objectives'
import { parseMissionText, readMissionImage } from './lib/ocr'
import { formatHoldCapacity, moveRouteGroup, optimizeRoute, optimizeRouteFollowing, refreshCustomLegs, repairMissionLocations, resequenceRouteStops } from './lib/optimizer'
import { placeMissionStops } from './lib/missionPlaces'
import {
  TEXT_ZOOM_MAX,
  TEXT_ZOOM_MIN,
  TEXT_ZOOM_STEP,
  applyTextZoom,
  clampTextZoom,
  loadTextZoom,
  saveTextZoom,
} from './lib/textZoom'
import {
  actionKeysForGroups,
  actionMarkKey,
  completedMissionIds,
  contractSummary,
  missionTagStates,
  fullyDoneGroupIndexes,
  followingDoneIndices,
  groupRouteByLocation,
  labelCustomGroupNames,
  missionPreviewGroups,
  leadingDoneCount,
  remapActionMarks,
} from './lib/routeGroups'
import {
  DEFAULT_MAX_UNIT_SCU,
  amendPickupActual,
  clampMissionCode,
  createMission,
  isMissionEnabled,
  nextDemoMissionCode,
  nextMissionCode,
  normalizeCrateSize,
  sortMissionsByCode,
} from './lib/spread'
import { surfaceBody } from './lib/bodies'
import {
  getAllLocations,
  getCatalog,
  getLocation,
} from './store/catalog'
import type { HaulType, Mission, OptimizedRoute, PlaceReading, RouteStop } from './types'
import './App.css'

const CommodityHaulPanel = lazy(() =>
  import('./components/CommodityHaulPanel').then((m) => ({
    default: m.CommodityHaulPanel,
  })),
)

function LockIcon() {
  return (
    <svg className="lock-icon" viewBox="0 0 24 24" width="12" height="12" aria-hidden>
      <path
        fill="currentColor"
        d="M7 10V7a5 5 0 0 1 10 0v3h1a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h1zm2 0h6V7a3 3 0 0 0-6 0v3z"
      />
    </svg>
  )
}

type PartyMember = {
  key: string
  playerId: string
  name: string
  ids: string[]
  nameIsUid: boolean
  nameVerified: boolean
  isHost: boolean
  isYou: boolean
  access: MemberAccess
}

const cached = loadAppCache()
const openingShare = hashHasShare()
const storedRoute = openingShare ? null : loadRouteSession()
const PRE_JOIN_KEY = 'sc-hauling-pre-join'

type PreJoinSnapshot = {
  capacityMode: CapacityMode
  shipId: string
  customScu: number
  startId: string
  missions: Mission[]
  missionsInitialized: boolean
  route: OptimizedRoute | null
  doneActions: string[]
  routeStep: number
  draftHaul: HaulType
  draft: ReturnType<typeof loadAppCache>['draft']
}

function readPreJoinSnapshot(): PreJoinSnapshot | null {
  try {
    const raw = sessionStorage.getItem(PRE_JOIN_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PreJoinSnapshot
    if (!parsed || !Array.isArray(parsed.missions)) return null
    return parsed
  } catch {
    return null
  }
}

function writePreJoinSnapshot(snap: PreJoinSnapshot) {
  try {
    sessionStorage.setItem(PRE_JOIN_KEY, JSON.stringify(snap))
  } catch {
    // Private mode can block storage.
  }
}

function clearPreJoinSnapshotStorage() {
  try {
    sessionStorage.removeItem(PRE_JOIN_KEY)
  } catch {
    // ignore
  }
}

function initialDoneActions(): Set<string> {
  if (!storedRoute?.route) return new Set()
  const groups = groupRouteByLocation(storedRoute.route.stops)
  if (storedRoute.actions) {
    const live = actionKeysForGroups(
      groups,
      groups.map((_, index) => index),
    )
    return new Set(storedRoute.actions.filter((key) => live.has(key)))
  }
  return actionKeysForGroups(groups, storedRoute.done)
}

function haulTypeLabel(t: HaulType): string {
  return t
}

/** Horizontal marquee when the mission name overflows its row. */
function AutoScrollName({ text }: { text: string }) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const [overflow, setOverflow] = useState(false)

  useEffect(() => {
    const wrap = wrapRef.current
    const el = textRef.current
    if (!wrap || !el) return
    const check = () => {
      const dist = Math.max(0, el.scrollWidth - wrap.clientWidth)
      setOverflow(dist > 1)
      wrap.style.setProperty('--scroll-dist', `${dist}px`)
    }
    check()
    const ro = new ResizeObserver(check)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [text])

  return (
    <div
      ref={wrapRef}
      className={`mission-name-scroll${overflow ? ' is-overflow' : ''}`}
      title={text}
    >
      <span ref={textRef} className="mission-name">
        {text}
      </span>
    </div>
  )
}

function outerWidth(el: HTMLElement): number {
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  return (
    r.width +
    (parseFloat(cs.marginLeft) || 0) +
    (parseFloat(cs.marginRight) || 0)
  )
}

function stopPlanLabel(id: string): string {
  const loc = getLocation(id)
  if (!loc) return id
  if (loc.unplaced || id.startsWith('custom-')) return `${loc.shortName} · unlisted`
  const body = surfaceBody(loc)
  return body ? `${loc.shortName} · ${body}` : loc.shortName
}

type StopPack = { sepBefore: boolean[]; breakBefore: boolean[] }

function sameStopPack(a: StopPack, b: StopPack): boolean {
  return (
    a.sepBefore.length === b.sepBefore.length &&
    a.sepBefore.every((v, i) => v === b.sepBefore[i]) &&
    a.breakBefore.every((v, i) => v === b.breakBefore[i])
  )
}

/**
 * In/Out locations: pack names + ·. New lines use a 100% flex spacer (not on
 * the name itself) so later names can still share that line with a ·.
 */
function StopLocationList({
  stops,
  getName,
}: {
  stops: { locationId: string; confirmed?: boolean }[]
  getName: (id: string) => string
}) {
  const wrapRef = useRef<HTMLSpanElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const [packState, setPackState] = useState<StopPack>(() => ({
    sepBefore: stops.map((_, i) => i > 0),
    breakBefore: stops.map(() => false),
  }))

  const labels = useMemo(
    () =>
      stops.map(
        (s) => `${getName(s.locationId)}${s.confirmed ? '✓' : ''}`,
      ),
    [stops, getName],
  )

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const measure = measureRef.current
    if (!wrap || !measure) return

    const packFromMeasure = (): StopPack => {
      const avail = wrap.clientWidth
      const nameEls = [
        ...measure.querySelectorAll<HTMLElement>(':scope > .stop-loc-measure'),
      ]
      const sepEl = measure.querySelector<HTMLElement>(
        ':scope > .stops-sep-measure',
      )
      const sepW = sepEl ? outerWidth(sepEl) : 12
      const sepBefore = labels.map((_, i) => i > 0)
      const breakBefore = labels.map(() => false)
      let used = 0
      for (let i = 0; i < nameEls.length; i++) {
        const el = nameEls[i]
        if (!el) continue
        const w = Math.min(outerWidth(el), avail)
        if (i === 0) {
          used = w
          sepBefore[0] = false
          breakBefore[0] = false
          continue
        }
        if (used + sepW + w <= avail + 0.5) {
          sepBefore[i] = true
          breakBefore[i] = false
          used += sepW + w
        } else {
          // New line, no leading ·. Spacer keeps it from jumping back up.
          sepBefore[i] = false
          breakBefore[i] = true
          used = w
        }
      }
      return { sepBefore, breakBefore }
    }

    const run = () => {
      if (wrap.clientWidth <= 0) return
      const next = packFromMeasure()
      setPackState((prev) => (sameStopPack(prev, next) ? prev : next))
    }

    run()
    const ro = new ResizeObserver(run)
    ro.observe(wrap)
    return () => ro.disconnect()
  }, [labels])

  // Strip any · that still landed at the start of a wrapped line (once per pack).
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const chunks = [
      ...wrap.querySelectorAll<HTMLElement>(':scope > .stop-chunk'),
    ]
    if (chunks.length < 2) return

    setPackState((prev) => {
      const sepBefore = [...prev.sepBefore]
      const breakBefore = [...prev.breakBefore]
      let changed = false
      for (let i = 1; i < chunks.length; i++) {
        const el = chunks[i]
        const prevChunk = chunks[i - 1]
        if (!el || !prevChunk) continue
        if (el.offsetTop > prevChunk.offsetTop + 1 && sepBefore[i]) {
          sepBefore[i] = false
          breakBefore[i] = true
          changed = true
        }
      }
      if (!changed) return prev
      const next = { sepBefore, breakBefore }
      return sameStopPack(prev, next) ? prev : next
    })
  }, [labels, packState.sepBefore, packState.breakBefore])

  return (
    <span ref={wrapRef} className="stops-text">
      <span ref={measureRef} className="stops-text-measure" aria-hidden>
        <span className="stops-sep stops-sep-measure">·</span>
        {labels.map((label, i) => (
          <span key={`m-${i}`} className="stop-loc stop-loc-measure">
            {label}
          </span>
        ))}
      </span>
      {stops.map((s, i) => (
        <span key={`${s.locationId}-${i}`} className="stop-unit">
          {packState.breakBefore[i] ? (
            <span className="stop-line-break" aria-hidden />
          ) : null}
          <span className="stop-chunk">
            {packState.sepBefore[i] ? (
              <span className="stops-sep" aria-hidden>
                ·
              </span>
            ) : null}
            <span className="stop-loc">{labels[i]}</span>
          </span>
        </span>
      ))}
    </span>
  )
}

type MissionTagKey = 'scu' | 'commodity' | 'giver' | 'rank' | 'type'

const TAG_FIT_PRIORITY: MissionTagKey[] = [
  'scu',
  'commodity',
  'giver',
  'rank',
  'type',
]
const TAG_DISPLAY_ORDER: MissionTagKey[] = [
  'giver',
  'rank',
  'type',
  'commodity',
  'scu',
]

type MissionTagCandidate = { key: MissionTagKey; label: string }

type MissionTagLayout = {
  avail: number
  widths: Partial<Record<MissionTagKey, number>>
}

function buildMissionTagCandidates(
  mission: Mission,
  typeLabel: (t: HaulType) => string,
): MissionTagCandidate[] {
  const commodity =
    missionCommodityLabel(legacyMissionToObjectives(mission)) ||
    mission.commodity?.trim() ||
    ''
  const list: MissionTagCandidate[] = [
    { key: 'scu', label: `${mission.totalScu} SCU` },
  ]
  if (commodity) list.push({ key: 'commodity', label: commodity })
  if (mission.giver?.trim()) {
    list.push({ key: 'giver', label: mission.giver.trim() })
  }
  if (mission.rank && String(mission.rank).trim()) {
    list.push({ key: 'rank', label: String(mission.rank).trim() })
  }
  if (mission.haulType) {
    list.push({ key: 'type', label: typeLabel(mission.haulType) })
  }
  return list
}

/** Shared tag set: tags that fit in every row (narrowest width, widest labels). */
function computeSharedMissionTagKeys(
  layouts: MissionTagLayout[],
): MissionTagKey[] {
  if (!layouts.length) return ['scu']
  const minAvail = Math.min(...layouts.map((l) => l.avail))
  const gap = 4
  const shown: MissionTagKey[] = []
  let used = 0
  for (const key of TAG_FIT_PRIORITY) {
    const widths = layouts
      .map((l) => l.widths[key])
      .filter((w): w is number => typeof w === 'number' && w > 0)
    if (!widths.length) continue
    const w = Math.max(...widths)
    const next = shown.length === 0 ? w : used + gap + w
    if (next <= minAvail + 0.5 || shown.length === 0) {
      shown.push(key)
      used = next
    } else {
      break
    }
  }
  return shown
}

/** True when any mission has a tag that shared fit dropped. */
function missionTagsAreHiding(
  layouts: MissionTagLayout[],
  sharedKeys: MissionTagKey[],
): boolean {
  const shared = new Set(sharedKeys)
  for (const layout of layouts) {
    for (const key of TAG_FIT_PRIORITY) {
      const w = layout.widths[key]
      if (typeof w === 'number' && w > 0 && !shared.has(key)) return true
    }
  }
  return false
}

function sameTagKeys(a: MissionTagKey[], b: MissionTagKey[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i])
}

/** Fit priority: SCU → commodity → giver → rank → type (shared across list). */
function MissionPriorityTags({
  mission,
  typeLabel,
  sharedKeys,
  onLayout,
  onOpen,
}: {
  mission: Mission
  typeLabel: (t: HaulType) => string
  sharedKeys: MissionTagKey[]
  onLayout: (missionId: string, layout: MissionTagLayout | null) => void
  onOpen: (missionId: string) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const candidates = useMemo(
    () => buildMissionTagCandidates(mission, typeLabel),
    [mission, typeLabel],
  )

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const measure = measureRef.current
    if (!wrap || !measure) return

    const report = () => {
      const widths: Partial<Record<MissionTagKey, number>> = {}
      for (const c of candidates) {
        const el = measure.querySelector<HTMLElement>(`[data-tag="${c.key}"]`)
        if (el) widths[c.key] = el.offsetWidth
      }
      onLayout(mission.id, { avail: wrap.clientWidth, widths })
    }

    report()
    const ro = new ResizeObserver(report)
    ro.observe(wrap)
    return () => {
      ro.disconnect()
      onLayout(mission.id, null)
    }
  }, [candidates, mission.id, onLayout])

  const byKey = new Map(candidates.map((c) => [c.key, c]))
  const visible = TAG_DISPLAY_ORDER
    .filter((k) => sharedKeys.includes(k))
    .map((k) => byKey.get(k))
    .filter((c): c is MissionTagCandidate => c != null)

  return (
    <div ref={wrapRef} className="mission-tags">
      <div ref={measureRef} className="mission-tags-measure" aria-hidden>
        {candidates.map((c) => (
          <span key={c.key} className="tag" data-tag={c.key}>
            {c.label}
          </span>
        ))}
      </div>
      <div className="mission-meta-track">
        {visible.map((c) => (
          <button
            key={c.key}
            type="button"
            className={`tag${c.key === 'scu' ? ' mission-scu-tag' : ''}`}
            onClick={() => onOpen(mission.id)}
            aria-label={`Open mission ${mission.code}: ${c.label}`}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export default function App() {
  const catalog = useCatalog()
  const [capacityMode, setCapacityMode] = useState<CapacityMode>(cached.capacityMode)
  const [shipId, setShipId] = useState(cached.shipId)
  const [customScu, setCustomScu] = useState(cached.customScu)
  const [startId, setStartId] = useState(cached.startId)
  const [missions, setMissions] = useState<Mission[]>(cached.missions)
  const [missionsInitialized, setMissionsInitialized] = useState(
    cached.missionsInitialized,
  )
  const [undoStack, setUndoStack] = useState<Mission[][]>([])
  const [redoStack, setRedoStack] = useState<Mission[][]>([])
  const [modalStep, setModalStep] = useState<MissionModalStep | null>(null)
  const [editingMissionId, setEditingMissionId] = useState<string | null>(null)
  const [route, setRoute] = useState<OptimizedRoute | null>(storedRoute?.route ?? null)
  /** A campsite reading changed since the remaining route was last planned. */
  const [placeRestDirty, setPlaceRestDirty] = useState(false)
  const [doneActions, setDoneActions] = useState<Set<string>>(initialDoneActions)
  /** Custom stops must be positioned before anything below measures them. */
  const placeKey = useMemo(
    () => (catalog.locations.length ? placeMissionStops(missions) : ''),
    [missions, catalog.locations],
  )
  const routeGroups = useMemo(
    () => (route ? labelCustomGroupNames(groupRouteByLocation(route.stops), missions) : []),
    // placeKey: groups flag legs to stops that are not located yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [route, missions, placeKey],
  )
  const planGroups = useMemo(
    () => labelCustomGroupNames(missionPreviewGroups(missions, startId), missions),
    // placeKey: unknown stops can land on another body once located.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [missions, startId, placeKey],
  )
  const planDone = useMemo(() => new Set<number>(), [])
  const viewOnlyRef = useRef(false)
  const setPlaceReadings = useCallback(
    (missionId: string, stopId: string, readings: PlaceReading[]) => {
      if (viewOnlyRef.current) return
      setPlaceRestDirty(true)
      setMissions((prev) =>
        prev.map((m) => {
          if (m.id !== missionId) return m
          const { places: _old, ...rest } = m
          const places = { ...m.places }
          if (readings.length) places[stopId] = { readings }
          else delete places[stopId]
          return Object.keys(places).length ? { ...rest, places } : rest
        }),
      )
    },
    [],
  )
  const [textZoom, setTextZoom] = useState(loadTextZoom)
  const doneGroups = useMemo(
    () => fullyDoneGroupIndexes(routeGroups, doneActions),
    [routeGroups, doneActions],
  )
  const finishedMissionIds = useMemo(
    () => completedMissionIds(routeGroups, doneActions),
    [routeGroups, doneActions],
  )
  const [routeRearrange, setRouteRearrange] = useState(false)
  const [routeStep, setRouteStep] = useState(storedRoute?.step ?? 0)
  const [missionPopupId, setMissionPopupId] = useState<string | null>(null)
  const closeMissionPopup = useCallback(() => setMissionPopupId(null), [])
  const routeMissionTags = useMemo(() => {
    if (!route) return []
    const listed = route.selectedMissionIds.flatMap((id) => {
      const mission = missions.find((item) => item.id === id)
      return mission ? [{ id, code: mission.code }] : []
    })
    return missionTagStates(routeGroups, doneActions, listed, routeStep)
  }, [route, routeGroups, doneActions, routeStep, missions])
  const [shareGate, setShareGate] = useState<'wait' | 'done'>(
    openingShare ? 'wait' : 'done',
  )
  const [shareLinks, setShareLinks] = useState<{ edit: string; run: string; view: string } | null>(
    null,
  )
  /** Haul SC command name to join (someone else). Separate from your host name. */
  const [shareJoinCode, setShareJoinCode] = useState(() => loadJoinViewCode())
  const [shareViewCodeError, setShareViewCodeError] = useState('')
  /** Your name = host SC command name. */
  const [shareDisplayName, setShareDisplayName] = useState(() => loadDisplayName())
  const [liveMembers, setLiveMembers] = useState<LiveMember[]>([])
  const [publicEditGranted, setPublicEditGranted] = useState(false)
  const [copiedLink, setCopiedLink] = useState<
    'edit' | 'run' | 'view' | 'code' | 'join' | 'name' | 'player' | 'rsi' | ''
  >('')
  const [hostViewEpoch, setHostViewEpoch] = useState(0)
  const [hostBusy, setHostBusy] = useState(false)
  const guestEditRoomIdRef = useRef<string | null>(null)
  const preJoinSnapshotRef = useRef<PreJoinSnapshot | null>(readPreJoinSnapshot())
  /** Per-device MQTT connection id. */
  const [pageUid, setPageUid] = useState(() => liveClientId())
  /** Shared connection code — link devices to count as one player. */
  const [playerUid, setPlayerUid] = useState(() => livePlayerId())
  const [playerLinked, setPlayerLinked] = useState(() => isPlayerLinked())
  const [linkPlayerCode, setLinkPlayerCode] = useState('')
  const [linkPlayerError, setLinkPlayerError] = useState('')
  const [linkPlayerBusy, setLinkPlayerBusy] = useState(false)
  /** Devices sharing the current connection code. */
  const [playerDevices, setPlayerDevices] = useState<PlayerDevice[]>(() => [
    { id: liveClientId(), updated: Date.now() },
  ])
  /** Share my code vs enter a code / devices — never both. Devices when already linked. */
  const [deviceLinkMode, setDeviceLinkMode] = useState<'share' | 'link'>(() =>
    isPlayerLinked() ? 'link' : 'share',
  )
  const playerDevicesHandle = useRef<{ close: () => void; refresh: () => void } | null>(
    null,
  )
  const shareDisplayNameRef = useRef(shareDisplayName)
  shareDisplayNameRef.current = shareDisplayName
  const [deviceLabel, setDeviceLabel] = useState(() => loadDeviceLabel())
  const deviceLabelRef = useRef(deviceLabel)
  deviceLabelRef.current = deviceLabel
  const [rsiVerify, setRsiVerify] = useState<RsiVerifyState | null>(() =>
    loadRsiVerifyState(),
  )
  const [rsiVerifyOpen, setRsiVerifyOpen] = useState(false)
  const [rsiVerifyBusy, setRsiVerifyBusy] = useState(false)
  const [rsiVerifyMessage, setRsiVerifyMessage] = useState('')
  /** Share cards — Name starts collapsed once a handle is already set. */
  const [shareNameCollapsed, setShareNameCollapsed] = useState(
    () => isValidViewCode(normalizeViewCode(loadDisplayName())),
  )
  const [shareDevicesCollapsed, setShareDevicesCollapsed] = useState(false)
  const [shareHostingCollapsed, setShareHostingCollapsed] = useState(false)
  const [shareJoinCollapsed, setShareJoinCollapsed] = useState(false)
  const hasPeerDevices = playerDevices.some((d) => d.id !== pageUid)
  /** Either side: linked code or a live peer on this connection code. */
  const devicesConnected = playerLinked || hasPeerDevices
  const rsiNameVerified = isHandleRsiVerified(
    normalizeViewCode(shareDisplayName),
  )
  const [pageHash, setPageHash] = useState(() =>
    typeof location === 'undefined' ? '' : location.hash,
  )
  const [liveConn, setLiveConn] = useState<LiveConnection>('offline')
  const liveHandle = useRef<{ publish: () => void; close: () => void } | null>(null)
  const liveStatusRef = useRef<ShareSnapshot | null>(null)
  const applyLiveRef = useRef<(snap: ShareSnapshot) => void>(() => {})
  const viewIdRef = useRef<string | null>(null)
  const runKeyRef = useRef<string | null>(null)
  const lastRemoteKey = useRef('')
  const liveSeenRemote = useRef(false)
  const lockPlanRef = useRef(false)
  const [configCollapsed, setConfigCollapsed] = useState(false)
  const [haulSourceTab, setHaulSourceTab] = useState<'missions' | 'commodity'>(
    'missions',
  )
  const [haulPanelCollapsed, setHaulPanelCollapsed] = useState(false)
  const [workspace, setWorkspace] = useState<'plan' | 'route'>('plan')
  const hadRouteRef = useRef(false)
  const [missionsRearrangeMode, setMissionsRearrangeMode] = useState(false)
  const [sharedMissionTagKeys, setSharedMissionTagKeys] = useState<
    MissionTagKey[]
  >(['scu'])
  const missionTagLayoutsRef = useRef(new Map<string, MissionTagLayout>())
  /** Edit/Remove icon+label when wide enough and no tags are being dropped. */
  const [missionActionText, setMissionActionText] = useState(false)
  const missionTagsHidingRef = useRef(false)
  const missionListRef = useRef<HTMLUListElement>(null)
  const missionActionProbeRef = useRef<HTMLDivElement>(null)
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState(false)
  const [restHere, setRestHere] = useState<{
    currentStep: number
    options: { locationId: string; name: string }[]
    selectedId: string
  } | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrProgress, setOcrProgress] = useState(0)
  const [ocrStatus, setOcrStatus] = useState('')
  const [ocrPending, setOcrPending] = useState<{
    items: OcrBatchItem[]
    index: number
    applyToMissionId?: string | null
    batchTotal: number
    batchDone: number
  } | null>(null)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [draftHaul, setDraftHaul] = useState<HaulType>(cached.draftHaul)
  const [draft, setDraft] = useState(cached.draft)
  /** Bumps when OCR fills the form so pickers remount with fresh selection */
  const [ocrFormKey, setOcrFormKey] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const cacheReady = useRef(false)
  const shipInitDone = useRef(false)
  const shareShipFallback = useRef<{ name: string; capacityScu: number } | null>(null)
  const shareNeedsRoute = useRef(false)
  const ocrCancelRef = useRef(false)
  const lastOcrFillSig = useRef('')
  /** First fill of a batch can keep a code typed before import. Later images use their own. */
  const ocrFilledOnce = useRef(false)
  const demoIndexRef = useRef(
    cached.missions.filter((m) => m.source === 'demo').length,
  )

  function clearPlannedRoute() {
    setRoute(null)
    setDoneActions(new Set())
    setRouteRearrange(false)
    setRouteStep(0)
    setRestHere(null)
  }

  function openShare() {
    const access = liveAccessFromHash(location.hash)
    const hostName = loadDisplayName() || loadPreferredViewCode()
    const joinCode = loadJoinViewCode()
    const stored = access && access.role !== 'view' ? loadLiveRoom() : null
    const sameRoom = stored && access && access.role !== 'view' && stored.roomId === access.roomId
    setCopiedLink('')
    setShareViewCodeError('')
    setShareDisplayName(hostName)
    setShareJoinCode(joinCode)
    if (access?.role === 'view') {
      setShareJoinCode(access.viewId || joinCode)
      setShareLinks({ edit: '', run: '', view: viewShareUrl(access.viewId) })
      return
    }
    if (access?.role === 'run') {
      setShareLinks({
        edit: '',
        run: runShareUrl(access),
        view: hostName ? viewShareUrl(hostName) : '',
      })
      return
    }
    if (access?.role === 'edit') {
      const runKey = sameRoom ? stored.runKey : runKeyRef.current
      const code = (sameRoom ? stored.viewId : null) || hostName
      setShareDisplayName(code)
      if (isValidViewCode(code)) {
        saveDisplayName(code)
        savePreferredViewCode(code)
      }
      setShareLinks({
        edit: editShareUrl(access),
        run: runKey ? runShareUrl({ roomId: access.roomId, runKey }) : '',
        view: code ? viewShareUrl(code) : '',
      })
      return
    }
    const existing = loadLiveRoom()
    if (existing && isLiveOrigin(existing.roomId)) {
      void startHostingShare()
      return
    }
    setLiveMembers([])
    setShareLinks({ edit: '', run: '', view: '' })
  }

  async function startHostingShare() {
    const hostName = saveDisplayName(shareDisplayName)
    const normalized = normalizeViewCode(hostName)
    if (!isValidViewCode(normalized)) {
      setShareViewCodeError(
        'Set Your name first — it is your host SC command name (letter first, then letters, numbers, _ or -).',
      )
      return
    }
    setShareDisplayName(normalized)
    setHostBusy(true)
    setShareViewCodeError('')
    try {
      savePreferredViewCode(normalized)
      shareDisplayNameRef.current = normalized
      void publishPlayerProfile(normalized)
      playerDevicesHandle.current?.refresh()
      const room = claimLiveRoom()
      const taken = await probeViewHost(room.viewId, { ignoreRoomId: room.roomId })
      if (taken) {
        setShareViewCodeError(
          'Your name is already hosted by someone else. Change Your name to host.',
        )
        return
      }
      markLiveOrigin(room.roomId)
      viewIdRef.current = room.viewId
      setShareDisplayName(room.viewId)
      const edit = editShareUrl(room)
      setShareLinks({
        edit,
        run: runShareUrl(room),
        view: viewShareUrl(room.viewId),
      })
      setHostViewEpoch((n) => n + 1)
      const editHash = new URL(edit).hash
      if (location.hash !== editHash) {
        history.replaceState(null, '', edit)
      }
      setPageHash(editHash)
      window.dispatchEvent(new HashChangeEvent('hashchange'))
      liveHandle.current?.publish()
    } finally {
      setHostBusy(false)
    }
  }

  async function applyPublicShareCode() {
    const access = liveAccessFromHash(location.hash)
    if (access && access.role !== 'edit') {
      setShareViewCodeError('Only the all-edit host can set the public code.')
      return
    }
    const normalized = normalizeViewCode(shareDisplayName)
    if (!isValidViewCode(normalized)) {
      setShareViewCodeError(
        'Your name must be SC command-style: start with a letter, then letters, numbers, _ or - (3–48).',
      )
      return
    }
    setHostBusy(true)
    setShareViewCodeError('')
    try {
      const room = claimLiveRoom()
      const taken = await probeViewHost(normalized, { ignoreRoomId: room.roomId })
      if (taken) {
        setShareViewCodeError(
          'That name is already hosted by someone else. Pick another.',
        )
        return
      }
      const next = setLiveViewCode(normalized)
      if (!next) {
        setShareViewCodeError('Could not save that name.')
        return
      }
      saveDisplayName(next.viewId)
      shareDisplayNameRef.current = next.viewId
      void publishPlayerProfile(next.viewId)
      playerDevicesHandle.current?.refresh()
      viewIdRef.current = next.viewId
      setShareDisplayName(next.viewId)
      setShareLinks((current) =>
        current
          ? { ...current, view: viewShareUrl(next.viewId) }
          : { edit: '', run: '', view: viewShareUrl(next.viewId) },
      )
      setHostViewEpoch((n) => n + 1)
      liveHandle.current?.publish()
    } finally {
      setHostBusy(false)
    }
  }

  /** Grant view/edit to every device under this connection code / party chip. */
  function applyMemberPermission(
    clientIds: string[],
    access: MemberAccess,
    playerId?: string,
  ) {
    const live = liveAccessFromHash(location.hash)
    if (live && live.role !== 'edit') return
    if (!clientIds.length && !playerId) return
    claimLiveRoom()
    const idSet = new Set(clientIds)
    for (const clientId of clientIds) setMemberAccess(clientId, access)
    if (playerId && isValidPlayerCode(playerId)) setMemberAccess(playerId, access)
    setLiveMembers((prev) =>
      prev.map((m) =>
        idSet.has(m.id) || (playerId && m.playerId === playerId)
          ? { ...m, access }
          : m,
      ),
    )
    liveHandle.current?.publish()
  }

  function applyLinkedDisplayName(raw: string) {
    const next = normalizeViewCode(raw)
    if (!isValidViewCode(next)) return false
    if (normalizeViewCode(shareDisplayNameRef.current) === next) return true
    const saved = saveDisplayName(next)
    shareDisplayNameRef.current = saved
    setShareDisplayName(saved)
    void publishPlayerProfile(saved)
    playerDevicesHandle.current?.refresh()
    return true
  }

  function openRsiVerifyPopup() {
    const handle = normalizeViewCode(shareDisplayName)
    if (!isValidViewCode(handle)) {
      setShareViewCodeError(
        'Set Your name to your RSI handle first (letter first, 3–48 chars).',
      )
      return
    }
    const saved = saveDisplayName(handle)
    shareDisplayNameRef.current = saved
    setShareDisplayName(saved)
    const existing = loadRsiVerifyState()
    const state =
      existing &&
      existing.handle.toLowerCase() === saved.toLowerCase() &&
      existing.code &&
      !existing.verified
        ? existing
        : ensureRsiVerifyCode(saved, { fresh: true })
    setRsiVerify(state)
    setRsiVerifyMessage(
      `Add ${state.code} to your RSI short bio, save on RSI, then Check bio.`,
    )
    setRsiVerifyOpen(true)
  }

  function refreshRsiVerifyCode() {
    const handle = normalizeViewCode(shareDisplayName)
    if (!isValidViewCode(handle)) return
    const state = ensureRsiVerifyCode(handle, { fresh: true })
    setRsiVerify(state)
    setRsiVerifyMessage(
      `Add ${state.code} to your RSI short bio, save on RSI, then Check bio.`,
    )
  }

  async function checkRsiVerification() {
    const handle = normalizeViewCode(shareDisplayName)
    if (!isValidViewCode(handle)) {
      setRsiVerifyMessage(
        'Set Your name to your RSI handle first (letter first, 3–48 chars).',
      )
      return
    }
    setRsiVerifyBusy(true)
    setRsiVerifyMessage('Checking RSI short bio…')
    try {
      const result = await verifyRsiHandle(handle, rsiVerify?.code)
      if (result.ok) {
        setRsiVerify(result.state)
        setRsiVerifyMessage(`Verified ${result.state.handle} via RSI short bio.`)
        setRsiVerifyOpen(false)
        liveHandle.current?.publish()
      } else {
        setRsiVerify(loadRsiVerifyState())
        setRsiVerifyMessage(result.error)
      }
    } finally {
      setRsiVerifyBusy(false)
    }
  }

  function closeRsiVerifyPopup() {
    setRsiVerifyOpen(false)
    setRsiVerifyBusy(false)
  }

  async function linkPlayerConnection() {
    const normalized = normalizePlayerCode(linkPlayerCode)
    if (!isValidPlayerCode(normalized)) {
      setLinkPlayerError(
        'Enter a connection code from another device (letters, numbers, _ or -).',
      )
      return
    }
    if (normalized === playerUid) {
      setLinkPlayerError('That is already this device’s connection code.')
      return
    }
    const saved = savePlayerId(normalized)
    if (!saved) {
      setLinkPlayerError('Could not save that connection code.')
      return
    }
    setPlayerUid(saved)
    setPlayerLinked(isPlayerLinked())
    setLinkPlayerCode('')
    setLinkPlayerError('')
    // Same connection code on both devices; Devices tab lists their ids.
    setDeviceLinkMode('link')
    setLinkPlayerBusy(true)
    try {
      let remoteName = await probePlayerProfile(saved, { timeoutMs: 4500 })
      if (!remoteName) {
        remoteName = await probePlayerProfile(saved, { timeoutMs: 3500 })
      }
      if (remoteName) applyLinkedDisplayName(remoteName)
    } finally {
      setLinkPlayerBusy(false)
    }
    liveHandle.current?.publish()
  }

  /** Leave a linked connection code; restore this device’s own code. */
  function disconnectPlayerLink() {
    if (!(playerLinked || isPlayerLinked())) return
    playerDevicesHandle.current?.close()
    playerDevicesHandle.current = null
    const restored = resetPlayerId()
    setPlayerUid(restored)
    setPlayerLinked(false)
    setLinkPlayerCode('')
    setLinkPlayerError('')
    setDeviceLinkMode('share')
    liveHandle.current?.publish()
  }

  /** New device id. If linked, also restore this device’s own connection code. */
  function resetDeviceIdentity() {
    playerDevicesHandle.current?.close()
    playerDevicesHandle.current = null
    if (playerLinked || isPlayerLinked()) {
      setPlayerUid(resetPlayerId())
      setPlayerLinked(false)
    }
    const nextClient = resetLiveClientId()
    setPageUid(nextClient)
    setPlayerDevices([{ id: nextClient, updated: Date.now() }])
    setLinkPlayerCode('')
    setLinkPlayerError('')
    setDeviceLinkMode('share')
    liveHandle.current?.publish()
  }

  /** True when this tab is the live host for its room. */
  function isHostingNow() {
    const access = liveAccessFromHash(location.hash || pageHash)
    if (access?.role === 'edit' && isLiveOrigin(access.roomId)) return true
    const room = loadLiveRoom()
    return !!room && isLiveOrigin(room.roomId) && access?.role === 'edit'
  }

  /**
   * Stop hosting: release the SC name lock, drop the edit link, open join form.
   * Close the socket while still marked origin so the host claim clears.
   */
  function stopHostingShare() {
    if (!isHostingNow()) return
    liveHandle.current?.close()
    liveHandle.current = null
    clearLiveOrigin()
    setLiveMembers([])
    setPublicEditGranted(false)
    guestEditRoomIdRef.current = null
    setLiveConn('offline')
    setShareDisplayName(loadDisplayName() || loadPreferredViewCode())
    setShareJoinCode(loadJoinViewCode())
    setShareViewCodeError('')
    setShareLinks({ edit: '', run: '', view: '' })
    if (location.hash) {
      history.replaceState(null, '', `${location.pathname}${location.search}`)
    }
    setPageHash('')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }

  /** Remember local haul/config before host data overwrites it. */
  function capturePreJoinSnapshot() {
    if (preJoinSnapshotRef.current) return
    const existing = readPreJoinSnapshot()
    if (existing) {
      preJoinSnapshotRef.current = existing
      return
    }
    const snap: PreJoinSnapshot = {
      capacityMode,
      shipId,
      customScu,
      startId,
      missions: JSON.parse(JSON.stringify(missions)) as Mission[],
      missionsInitialized,
      route: route
        ? (JSON.parse(JSON.stringify(route)) as OptimizedRoute)
        : null,
      doneActions: [...doneActions],
      routeStep,
      draftHaul,
      draft: JSON.parse(JSON.stringify(draft)) as PreJoinSnapshot['draft'],
    }
    preJoinSnapshotRef.current = snap
    writePreJoinSnapshot(snap)
  }

  /** Put back the haul/config from before this join. */
  function restorePreJoinSnapshot() {
    const snap = preJoinSnapshotRef.current ?? readPreJoinSnapshot()
    preJoinSnapshotRef.current = null
    clearPreJoinSnapshotStorage()
    shareNeedsRoute.current = false
    shareShipFallback.current = null
    setUndoStack([])
    setRedoStack([])
    setRestHere(null)
    if (!snap) {
      setMissions([])
      setMissionsInitialized(false)
      demoIndexRef.current = 0
      clearPlannedRoute()
      saveAppCache({
        capacityMode,
        shipId,
        customScu,
        startId,
        draftHaul,
        draft,
        missions: [],
        missionsInitialized: false,
      })
      saveRouteSession({ route: null, done: [], actions: [], step: 0 })
      return
    }
    setCapacityMode(snap.capacityMode)
    setShipId(snap.shipId)
    setCustomScu(snap.customScu)
    setStartId(snap.startId)
    setMissions(snap.missions)
    setMissionsInitialized(snap.missionsInitialized)
    demoIndexRef.current = snap.missions.filter((m) => m.source === 'demo').length
    setDraftHaul(snap.draftHaul)
    setDraft(snap.draft)
    setRoute(snap.route)
    setDoneActions(new Set(snap.doneActions))
    setRouteRearrange(false)
    setRouteStep(snap.routeStep)
    saveAppCache({
      capacityMode: snap.capacityMode,
      shipId: snap.shipId,
      customScu: snap.customScu,
      startId: snap.startId,
      draftHaul: snap.draftHaul,
      draft: snap.draft,
      missions: snap.missions,
      missionsInitialized: snap.missionsInitialized,
    })
    const groups = snap.route ? groupRouteByLocation(snap.route.stops) : []
    saveRouteSession({
      route: snap.route,
      done: [...fullyDoneGroupIndexes(
        groups,
        new Set(snap.doneActions),
      )],
      actions: snap.doneActions,
      step: snap.routeStep,
    })
  }

  /** Join someone else’s haul by their SC command name. Your name stays separate. */
  function joinWithPublicCode() {
    const normalized = normalizeViewCode(shareJoinCode)
    if (!isValidViewCode(normalized)) {
      setShareViewCodeError(
        'Enter their SC command name to join: letter first, then letters, numbers, _ or - (3–48).',
      )
      return
    }
    if (isHostingNow()) {
      liveHandle.current?.close()
      liveHandle.current = null
      clearLiveOrigin()
      setLiveMembers([])
      setPublicEditGranted(false)
      guestEditRoomIdRef.current = null
    }
    capturePreJoinSnapshot()
    saveJoinViewCode(normalized)
    setShareDisplayName(saveDisplayName(shareDisplayName))
    setShareViewCodeError('')
    setShareJoinCode(normalized)
    guestEditRoomIdRef.current = null
    setPublicEditGranted(false)
    const next = viewShareUrl(normalized)
    const hash = new URL(next).hash
    // Keep modal open on the joined state; set pageHash so live connect is reliable.
    setShareLinks({ edit: '', run: '', view: next })
    if (location.hash !== hash) {
      history.replaceState(null, '', next)
    }
    setPageHash(hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }

  /** Drop the live join (or run) link — clear presence and return to local editing. */
  function leaveLiveShare() {
    if (isHostingNow()) {
      stopHostingShare()
      return
    }
    const access = liveAccessFromHash(location.hash || pageHash)
    const wasViewer = access?.role === 'view' || access?.role === 'run'
    guestEditRoomIdRef.current = null
    setPublicEditGranted(false)
    setLiveMembers([])
    liveHandle.current?.close()
    liveHandle.current = null
    setLiveConn('offline')
    setShareDisplayName(loadDisplayName() || loadPreferredViewCode())
    setShareJoinCode(loadJoinViewCode())
    setShareViewCodeError('')
    setShareLinks({ edit: '', run: '', view: '' })
    if (wasViewer) restorePreJoinSnapshot()
    if (location.hash) {
      history.replaceState(null, '', `${location.pathname}${location.search}`)
    }
    setPageHash('')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  }

  async function copyShareField(
    kind: 'edit' | 'run' | 'view' | 'code' | 'join' | 'name' | 'player',
  ) {
    const text =
      kind === 'player'
        ? playerUid
        : kind === 'code' || kind === 'name'
          ? normalizeViewCode(shareDisplayName) || shareDisplayName.trim()
          : kind === 'join'
            ? normalizeViewCode(shareJoinCode) || shareJoinCode.trim()
            : shareLinks?.[kind]
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedLink(kind)
    } catch {
      setCopiedLink('')
    }
  }

  const selectedShip = useMemo(
    () => catalog.ships.find((s) => s.id === shipId) ?? null,
    [catalog.ships, shipId],
  )
  const capacityScu = useMemo(() => {
    if (capacityMode === 'custom') return Math.max(0, customScu)
    return selectedShip?.cargoScu ?? 0
  }, [capacityMode, customScu, selectedShip])

  const activeMissions = useMemo(
    () => missions.filter(isMissionEnabled),
    [missions],
  )
  const activeScu = useMemo(
    () => activeMissions.reduce((s, m) => s + m.totalScu, 0),
    [activeMissions],
  )
  useEffect(() => {
    if (missions.length < 2 && missionsRearrangeMode) {
      setMissionsRearrangeMode(false)
    }
  }, [missions.length, missionsRearrangeMode])

  const labeledActionsWidth = useCallback(() => {
    const probe = missionActionProbeRef.current
    if (!probe) return 72
    const w = Math.ceil(probe.getBoundingClientRect().width)
    return w > 0 ? w : 72
  }, [])

  /**
   * Space priority when narrowing:
   * 1) Keep all tags + icon+text actions if they fit
   * 2) Else drop action text (icons only), keep all tags if they fit
   * 3) Else icons only + hide tags by priority
   */
  const recomputeMissionListChrome = useCallback(() => {
    const ids = new Set(missions.map((m) => m.id))
    for (const id of [...missionTagLayoutsRef.current.keys()]) {
      if (!ids.has(id)) missionTagLayoutsRef.current.delete(id)
    }
    const raw = missions
      .map((m) => missionTagLayoutsRef.current.get(m.id))
      .filter((l): l is MissionTagLayout => l != null)
    if (raw.length < missions.length) return

    const list = missionListRef.current
    const listW = list?.clientWidth ?? 0
    if (listW <= 0) return

    const chrome = 48
    const labeledW = labeledActionsWidth()
    const iconActionsW = 32

    const layoutsFor = (actionsW: number): MissionTagLayout[] => {
      const avail = Math.max(0, listW - chrome - actionsW - 8)
      return raw.map((l) => ({ ...l, avail }))
    }

    const withLabels = layoutsFor(labeledW)
    const keysWithLabels = computeSharedMissionTagKeys(withLabels)
    if (!missionTagsAreHiding(withLabels, keysWithLabels)) {
      missionTagsHidingRef.current = false
      setSharedMissionTagKeys((prev) =>
        sameTagKeys(prev, keysWithLabels) ? prev : keysWithLabels,
      )
      setMissionActionText((prev) => (prev ? prev : true))
      return
    }

    // Not enough for labels — icons only, then hide tags only if still needed
    const withIcons = layoutsFor(iconActionsW)
    const keysWithIcons = computeSharedMissionTagKeys(withIcons)
    const hiding = missionTagsAreHiding(withIcons, keysWithIcons)
    missionTagsHidingRef.current = hiding
    setSharedMissionTagKeys((prev) =>
      sameTagKeys(prev, keysWithIcons) ? prev : keysWithIcons,
    )
    setMissionActionText((prev) => (prev ? false : prev))
  }, [missions, labeledActionsWidth])

  const onMissionTagLayout = useCallback(
    (missionId: string, layout: MissionTagLayout | null) => {
      if (layout) {
        const prev = missionTagLayoutsRef.current.get(missionId)
        // Ignore ephemeral avail from the row; chrome recompute supplies stable avail.
        if (
          prev &&
          TAG_FIT_PRIORITY.every((k) => prev.widths[k] === layout.widths[k])
        ) {
          return
        }
        missionTagLayoutsRef.current.set(missionId, layout)
      } else {
        missionTagLayoutsRef.current.delete(missionId)
      }
      recomputeMissionListChrome()
    },
    [recomputeMissionListChrome],
  )

  useLayoutEffect(() => {
    if (haulPanelCollapsed || haulSourceTab !== 'missions') {
      setMissionActionText(false)
      return
    }
    const list = missionListRef.current
    const probe = missionActionProbeRef.current
    if (!list || !probe) return

    const ro = new ResizeObserver(() => {
      recomputeMissionListChrome()
    })
    ro.observe(list)
    ro.observe(probe)
    recomputeMissionListChrome()
    return () => ro.disconnect()
  }, [
    missions.length,
    haulPanelCollapsed,
    haulSourceTab,
    recomputeMissionListChrome,
  ])

  // Persist all selectable choices, plus the planned route so a shared link
  // still matches after the hash is cleared.
  useEffect(() => {
    if (shareGate === 'wait' || viewOnlyRef.current) return
    saveRouteSession({
      route,
      done: [...doneGroups],
      actions: [...doneActions],
      step: routeStep,
    })
    if (!cacheReady.current) {
      // Skip the first paint so we don't overwrite cache before hydration finishes
      cacheReady.current = true
      return
    }
    saveAppCache({
      capacityMode,
      shipId,
      customScu,
      startId,
      draftHaul,
      draft,
      missions,
      missionsInitialized,
    })
  }, [
    capacityMode,
    shipId,
    customScu,
    startId,
    draftHaul,
    draft,
    missions,
    missionsInitialized,
    route,
    doneGroups,
    doneActions,
    routeStep,
    shareGate,
  ])

  function applyShareSnapshot(snap: ShareSnapshot) {
    let capacityMode = snap.capacityMode
    let shipId = snap.shipId
    let customScu = snap.customScu
    const ships = getCatalog().ships
    if (capacityMode === 'ship' && ships.length && !ships.some((s) => s.id === shipId)) {
      const named = snap.shipName
        ? ships.find((s) => s.name === snap.shipName)
        : undefined
      if (named) shipId = named.id
      else if (snap.capacityScu > 0) {
        capacityMode = 'custom'
        customScu = snap.capacityScu
      }
    }
    shareShipFallback.current =
      capacityMode === 'ship' && !ships.length
        ? { name: snap.shipName, capacityScu: snap.capacityScu }
        : null
    setCapacityMode(capacityMode)
    setShipId(shipId)
    setCustomScu(customScu)
    setStartId(snap.startId)
    setMissions(snap.missions)
    setMissionsInitialized(true)
    demoIndexRef.current = snap.missions.filter((m) => m.source === 'demo').length
    setUndoStack([])
    setRedoStack([])
    setRoute(snap.route)
    shareNeedsRoute.current = !snap.route
    const groups = snap.route ? groupRouteByLocation(snap.route.stops) : []
    const known = actionKeysForGroups(
      groups,
      groups.map((_, index) => index),
    )
    const sharedMarks =
      Array.isArray(snap.actions) && snap.route
        ? new Set(snap.actions.filter((key) => known.has(key)))
        : snap.route
          ? actionKeysForGroups(groups, snap.done)
          : new Set<string>()
    setDoneActions(sharedMarks)
    setRouteRearrange(false)
    setRouteStep(snap.step)
    setRestHere(null)
    // Don't overwrite local cache while following a host — pre-join snapshot owns it.
    const live = liveAccessFromHash(
      typeof location !== 'undefined' ? location.hash : pageHash,
    )
    if (live?.role === 'edit') {
      saveAppCache({
        capacityMode,
        shipId,
        customScu,
        startId: snap.startId,
        draftHaul: cached.draftHaul,
        draft: cached.draft,
        missions: snap.missions,
        missionsInitialized: true,
      })
      saveRouteSession({
        route: snap.route,
        done: snap.done,
        actions: [...sharedMarks],
        step: snap.step,
      })
    }
  }

  applyLiveRef.current = applyShareSnapshot
  const shipForLive = catalog.ships.find((s) => s.id === shipId)
  liveStatusRef.current = {
    capacityMode,
    shipId,
    shipName: shipForLive?.name ?? '',
    customScu,
    capacityScu,
    startId,
    missions,
    route,
    done: [...doneGroups],
    actions: [...doneActions],
    step: routeStep,
  }
  const liveAccess = liveAccessFromHash(pageHash)
  const liveRole: LiveRole | null = liveAccess?.role ?? null
  /** Public join stays on #v… — edit is an in-memory grant, never a bookmarkable URL. */
  const viewOnly = liveRole === 'view' && !publicEditGranted
  const lockPlan =
    liveRole === 'run' || (liveRole === 'view' && !publicEditGranted)
  viewOnlyRef.current = viewOnly
  lockPlanRef.current = lockPlan
  if (liveAccess?.role === 'edit' && isLiveOrigin(liveAccess.roomId)) {
    liveSeenRemote.current = true
  }
  const selfIsLiveHost =
    liveRole === 'edit' &&
    liveAccess?.role === 'edit' &&
    isLiveOrigin(liveAccess.roomId)
  /**
   * Party = unique connection codes (linked devices = one user).
   * Falls back to SC name when a peer has no playerId yet.
   */
  const partyMembers = useMemo(() => {
    if (!liveRole) return [] as PartyMember[]
    const haulViewId =
      liveAccess?.role === 'view'
        ? liveAccess.viewId
        : liveAccess?.role === 'edit'
          ? loadLiveRoom()?.viewId ||
            viewIdRef.current ||
            normalizeViewCode(shareDisplayName) ||
            ''
          : ''
    const rawName = (shareDisplayName || loadDisplayName()).trim()
    const code = normalizeViewCode(rawName)
    const selfName = isValidViewCode(code) ? code : shortClientLabel(pageUid)
    const selfVerified =
      isValidViewCode(code) && isHandleRsiVerified(code)
    const rows: LiveMember[] = [
      {
        id: pageUid,
        playerId: playerUid,
        name: selfName,
        nameIsUid: !isValidViewCode(code),
        nameVerified: selfVerified,
        isHost: selfIsLiveHost,
        access: (selfIsLiveHost || publicEditGranted ? 'edit' : 'view') as MemberAccess,
        updated: Date.now(),
      },
      ...liveMembers.filter((m) => m.id !== pageUid),
    ].map((m) => ({
      ...m,
      playerId: m.playerId || m.id,
      nameVerified: !!m.nameVerified && !m.nameIsUid,
      isHost:
        m.isHost ||
        (selfIsLiveHost && m.id === pageUid) ||
        (!!haulViewId && normalizeViewCode(m.name) === haulViewId),
    }))

    const byKey = new Map<string, PartyMember>()
    for (const m of rows) {
      const key = m.playerId || partyIdentityKey(m.name) || m.id
      const existing = byKey.get(key)
      if (existing) {
        if (!existing.ids.includes(m.id)) existing.ids.push(m.id)
        existing.isHost = existing.isHost || m.isHost
        existing.isYou = existing.isYou || m.id === pageUid || m.playerId === playerUid
        existing.nameVerified = existing.nameVerified || !!m.nameVerified
        if (m.access === 'edit') existing.access = 'edit'
        if (!m.nameIsUid) {
          existing.name = m.name
          existing.nameIsUid = false
        }
      } else {
        byKey.set(key, {
          key,
          playerId: m.playerId || m.id,
          name: m.name,
          ids: [m.id],
          nameIsUid: m.nameIsUid,
          nameVerified: !!m.nameVerified,
          isHost: m.isHost,
          isYou: m.id === pageUid || m.playerId === playerUid,
          access: m.access,
        })
      }
    }
    return [...byKey.values()].sort((a, b) => {
      if (a.isHost !== b.isHost) return a.isHost ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    })
  }, [
    liveRole,
    liveAccess,
    liveMembers,
    pageUid,
    playerUid,
    shareDisplayName,
    publicEditGranted,
    selfIsLiveHost,
    rsiVerify,
  ])
  const partyCount = partyMembers.length

  useEffect(() => {
    let generation = 0
    async function loadShareFromHash() {
      const token = ++generation
      const hash = location.hash
      setPageHash(hash)
      if (!hashHasShare(hash)) {
        if (token === generation) setShareGate('done')
        return
      }
      const snap = await readShareHash(hash)
      if (token !== generation) return
      if (snap) applyShareSnapshot(snap)
      if (location.hash === hash) {
        history.replaceState(null, '', `${location.pathname}${location.search}`)
      }
      setShareGate('done')
    }
    void loadShareFromHash()
    window.addEventListener('hashchange', loadShareFromHash)
    return () => {
      generation += 1
      window.removeEventListener('hashchange', loadShareFromHash)
    }
    // Apply whenever a share hash arrives, including a link opened in this tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Publish Your name under this connection code so a linking device can adopt it.
  useEffect(() => {
    const name = normalizeViewCode(loadDisplayName())
    if (isValidViewCode(name)) void publishPlayerProfile(name)
  }, [])

  // Announce this device under the active connection code; list siblings.
  useEffect(() => {
    playerDevicesHandle.current?.close()
    playerDevicesHandle.current = startPlayerDevices({
      playerId: playerUid,
      clientId: pageUid,
      getDisplayName: () => {
        const n = normalizeViewCode(
          shareDisplayNameRef.current || loadDisplayName(),
        )
        return isValidViewCode(n) ? n : ''
      },
      getDeviceLabel: () => normalizeDeviceLabel(deviceLabelRef.current),
      onDevices: (devices) => {
        setPlayerDevices(devices)
        const peers = devices.filter((d) => d.id !== pageUid)
        // Both sides flip Enter a code → Devices once another device is on this code.
        if (peers.length > 0 || isPlayerLinked()) {
          setDeviceLinkMode('link')
        }
        if (!isPlayerLinked()) return
        const peer = peers.find((d) => {
          const n = normalizeViewCode(d.name || '')
          return isValidViewCode(n)
        })
        if (!peer?.name) return
        applyLinkedDisplayName(peer.name)
      },
    })
    return () => {
      playerDevicesHandle.current?.close()
      playerDevicesHandle.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerUid, pageUid])

  useEffect(() => {
    if (!catalog.loadedAt) return
    setMissions((prev) => repairMissionLocations(withAutoMissionNames(prev)))
  }, [catalog.loadedAt, catalog.locations])

  useEffect(() => {
    if (!placeKey) return
    setRoute((r) => (r ? refreshCustomLegs(r, startId) : r))
  }, [placeKey, startId])

  useEffect(() => {
    applyTextZoom(textZoom)
    saveTextZoom(textZoom)
  }, [textZoom])

  useEffect(() => {
    if (!shareNeedsRoute.current) return
    if (shareGate !== 'done' || !catalog.loadedAt || !startId) return
    if (!getLocation(startId)) return
    const titled = withAutoMissionNames(missions)
    if (titled !== missions) {
      setMissions(titled)
      return
    }
    shareNeedsRoute.current = false
    const ready = repairMissionLocations(titled)
    if (ready !== titled) setMissions(ready)
    setRoute(optimizeRoute(ready.filter(isMissionEnabled), startId, capacityScu))
    setRouteRearrange(false)
  }, [shareGate, catalog.loadedAt, startId, missions, capacityScu])

  useEffect(() => {
    const access = liveAccessFromHash(pageHash)
    if (!access) {
      liveHandle.current?.close()
      liveHandle.current = null
      setLiveMembers([])
      setPublicEditGranted(false)
      guestEditRoomIdRef.current = null
      return
    }
    if (access.role === 'view' || access.role === 'run') {
      capturePreJoinSnapshot()
    }
    if (access.role !== 'view') {
      setPublicEditGranted(false)
      guestEditRoomIdRef.current = null
    }
    const eager = access.role === 'edit' && isLiveOrigin(access.roomId)
    if (!eager) {
      liveSeenRemote.current = false
      lastRemoteKey.current = ''
    }
    const handle = startLiveLink({
      role: access.role,
      topicId: access.role === 'view' ? access.viewId : access.roomId,
      clientId: pageUid,
      eager,
      getViewId: () => {
        if (access.role === 'view') return null
        const stored = loadLiveRoom()
        if (stored?.roomId === access.roomId) return stored.viewId
        return viewIdRef.current
      },
      getRunKey: () => {
        if (access.role === 'run') return access.runKey
        if (access.role !== 'edit') return null
        const stored = loadLiveRoom()
        if (stored?.roomId === access.roomId) return stored.runKey
        return runKeyRef.current
      },
      getDisplayName: () => loadDisplayName() || shareDisplayName,
      getNameVerified: () => {
        const name = normalizeViewCode(loadDisplayName() || shareDisplayName)
        return isValidViewCode(name) && isHandleRsiVerified(name)
      },
      getPlayerId: () => livePlayerId() || playerUid,
      getMemberAccess: () =>
        access.role === 'edit' && isLiveOrigin(access.roomId)
          ? getMemberAccessMap()
          : {},
      getPublicGrantKeys: () => {
        if (access.role !== 'edit' || !isLiveOrigin(access.roomId)) return null
        const stored = loadLiveRoom()
        if (stored?.roomId === access.roomId) {
          return { roomId: stored.roomId, writeKey: stored.writeKey }
        }
        return { roomId: access.roomId, writeKey: access.writeKey }
      },
      getGuestEditRoomId: () =>
        access.role === 'view' ? guestEditRoomIdRef.current : null,
      getStatus: () =>
        liveStatusRef.current ?? {
          capacityMode,
          shipId,
          shipName: '',
          customScu,
          capacityScu,
          startId,
          missions,
          route,
          done: [],
          actions: [],
          step: 0,
        },
      onPresence: (members) => {
        // Linked devices (same connection code) inherit the party's view/edit grant.
        if (access.role === 'edit' && isLiveOrigin(access.roomId)) {
          const accessMap = getMemberAccessMap()
          const byKey = new Map<string, MemberAccess>()
          for (const m of members) {
            const key = m.playerId || partyIdentityKey(m.name) || m.id
            const granted =
              accessMap[m.id] ?? accessMap[m.playerId] ?? m.access
            const prev = byKey.get(key)
            if (!prev || granted === 'edit') byKey.set(key, granted)
          }
          let changed = false
          for (const m of members) {
            const key = m.playerId || partyIdentityKey(m.name) || m.id
            const want = byKey.get(key) ?? 'view'
            if ((accessMap[m.id] ?? 'view') !== want) {
              setMemberAccess(m.id, want)
              changed = true
            }
            if (m.playerId && (accessMap[m.playerId] ?? 'view') !== want) {
              setMemberAccess(m.playerId, want)
              changed = true
            }
          }
          if (changed) {
            setLiveMembers(
              members.map((m) => ({
                ...m,
                access:
                  byKey.get(m.playerId || partyIdentityKey(m.name) || m.id) ??
                  m.access,
              })),
            )
            window.setTimeout(() => liveHandle.current?.publish(), 0)
            return
          }
        }
        setLiveMembers(members)
      },
      onStatus: (snap, meta) => {
        const viewId = meta?.viewId
        const runKey = meta?.runKey
        const grant = meta?.grant
        if (viewId) {
          viewIdRef.current = viewId
          if (access.role === 'edit' && isLiveOrigin(access.roomId)) {
            setShareDisplayName((prev) => prev || viewId)
          } else if (access.role === 'view') {
            setShareJoinCode((prev) => prev || viewId)
          }
          setShareLinks((current) =>
            current && (current.edit || current.run) && !current.view
              ? { ...current, view: viewShareUrl(viewId) }
              : current,
          )
        }
        if (runKey && access.role === 'edit') {
          runKeyRef.current = runKey
          setShareLinks((current) =>
            current && current.edit && !current.run
              ? { ...current, run: runShareUrl({ roomId: access.roomId, runKey }) }
              : current,
          )
        }
        // Stay on #v… — grant edit in memory only so the URL never carries perm.
        if (access.role === 'view' && meta?.hasGrants) {
          if (grant?.access === 'edit' && grant.roomId) {
            guestEditRoomIdRef.current = grant.roomId
            setPublicEditGranted(true)
          } else {
            guestEditRoomIdRef.current = null
            setPublicEditGranted(false)
          }
        }
        lastRemoteKey.current = liveSnapKey(snap)
        liveSeenRemote.current = true
        applyLiveRef.current(snap)
      },
      onConnection: setLiveConn,
    })
    liveHandle.current = handle
    return () => {
      handle.close()
      if (liveHandle.current === handle) liveHandle.current = null
    }
    // Restart when the link changes, host renames the public SC code, or device id resets.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageHash, hostViewEpoch, pageUid])

  useEffect(() => {
    const canPublish =
      liveRole === 'edit' ||
      liveRole === 'run' ||
      (liveRole === 'view' && publicEditGranted)
    if (!canPublish) return
    if (!liveSeenRemote.current) return
    const timer = window.setTimeout(() => {
      const current = liveStatusRef.current
      if (!current) return
      const key = liveSnapKey(current)
      if (key === lastRemoteKey.current) return
      lastRemoteKey.current = key
      liveHandle.current?.publish()
    }, 400)
    return () => window.clearTimeout(timer)
  }, [
    liveRole,
    publicEditGranted,
    missions,
    route,
    doneActions,
    doneGroups,
    routeStep,
    shipId,
    startId,
    capacityMode,
    customScu,
    capacityScu,
  ])

  // Name / grant changes: refresh presence (and room publish if edit-granted).
  useEffect(() => {
    if (liveRole !== 'view') return
    liveHandle.current?.publish()
  }, [liveRole, shareDisplayName, publicEditGranted])

  useEffect(() => {
    if (!copiedLink) return
    const timer = window.setTimeout(() => setCopiedLink(''), 2000)
    return () => window.clearTimeout(timer)
  }, [copiedLink])

  // Fill missing selects once catalog arrives (keep cached values when still valid)
  useEffect(() => {
    if (shareGate !== 'done' || !catalog.loadedAt) return

    const shipOk = Boolean(shipId && catalog.ships.some((s) => s.id === shipId))
    if (shipOk) {
      shipInitDone.current = true
      shareShipFallback.current = null
    } else if (shareShipFallback.current) {
      const fallback = shareShipFallback.current
      shareShipFallback.current = null
      const named = fallback.name
        ? catalog.ships.find((s) => s.name === fallback.name)
        : undefined
      if (named) {
        setShipId(named.id)
        shipInitDone.current = true
      } else if (fallback.capacityScu > 0) {
        setCapacityMode('custom')
        setCustomScu(fallback.capacityScu)
        shipInitDone.current = true
      } else if (shipId || !shipInitDone.current) {
        const c2 = catalog.ships.find((s) => /C2 Hercules/i.test(s.name))
        const max = catalog.ships.find((s) => /Freelancer MAX/i.test(s.name))
        setShipId(c2?.id ?? max?.id ?? catalog.ships[0]?.id ?? '')
        shipInitDone.current = true
      }
    } else if (shipId || !shipInitDone.current) {
      // Stale id, or first catalog load with empty selection — pick a default.
      // After init, an empty shipId means the user cleared it (0 SCU hold).
      const c2 = catalog.ships.find((s) => /C2 Hercules/i.test(s.name))
      const max = catalog.ships.find((s) => /Freelancer MAX/i.test(s.name))
      setShipId(c2?.id ?? max?.id ?? catalog.ships[0]?.id ?? '')
      shipInitDone.current = true
    }

    if (!startId || !getLocation(startId)) {
      const ruin = catalog.locations.find((l) => /Ruin Station/i.test(l.name))
      setStartId(ruin?.id ?? catalog.locations[0]?.id ?? '')
    }

    // Don't clobber an in-progress OCR/manual draft when the catalog refreshes
    if (modalStep) return

    const validPickups = draft.pickupIds.filter((id) => getLocation(id))
    const validDropoffs = draft.dropoffIds.filter((id) => getLocation(id))
    if (!validDropoffs.length || validPickups.length !== draft.pickupIds.length) {
      const ruin = catalog.locations.find((l) => /Ruin Station/i.test(l.name))
      const star = catalog.locations.find((l) => /Starlight/i.test(l.name))
      setDraft((d) => {
        const pickupIds = validPickups.length
          ? validPickups
          : star
            ? [star.id]
            : d.pickupIds
        const dropoffIds = validDropoffs.length
          ? validDropoffs
          : ruin
            ? [ruin.id]
            : catalog.locations[0]
              ? [catalog.locations[0].id]
              : []
        const objectives = (d.objectives?.length
          ? d.objectives
          : [createEmptyObjective({ commodity: d.commodity, totalScu: d.totalScu })]
        ).map((o, i) => {
          if (i > 0) {
            return {
              ...o,
              pickups: o.pickups.filter((p) => getLocation(p.locationId)),
              dropoffs: o.dropoffs.filter((x) => getLocation(x.locationId)),
            }
          }
          return {
            ...o,
            pickups: pickupIds.map((locationId) => {
              const prev = o.pickups.find((p) => p.locationId === locationId)
              return prev ?? { locationId, scu: 0 }
            }),
            dropoffs: dropoffIds.map((locationId) => {
              const prev = o.dropoffs.find((x) => x.locationId === locationId)
              return prev ?? { locationId, scu: 0 }
            }),
          }
        })
        return syncDraftFromObjectives({ ...d, pickupIds, dropoffIds, objectives })
      })
    }

    // Only auto-seed demos on first visit — never after purge/remove
    if (!missionsInitialized) {
      setMissions(createDemoMissions())
      demoIndexRef.current = DEMO_MISSION_COUNT
      setMissionsInitialized(true)
    }
  }, [catalog.loadedAt, catalog.ships, catalog.locations, shareGate])

  const runOcrFilesRef = useRef<
    (files: Array<File | Blob>, opts?: { applyToMissionId?: string | null }) => Promise<void>
  >(async () => {})
  const ocrBusyRef = useRef(ocrBusy)
  ocrBusyRef.current = ocrBusy

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (lockPlanRef.current || ocrBusyRef.current) return
      const files = [...(e.clipboardData?.items ?? [])]
        .filter((i) => i.type.startsWith('image/'))
        .map((i) => i.getAsFile())
        .filter((f): f is File => Boolean(f))
      if (!files.length) return
      e.preventDefault()
      void runOcrFilesRef.current(files)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  const UNDO_LIMIT = 10

  function cloneMissions(list: Mission[]): Mission[] {
    return list.map((m) => ({ ...m }))
  }

  function pushMissionUndo(snapshot: Mission[]) {
    setUndoStack((stack) => [...stack, cloneMissions(snapshot)].slice(-UNDO_LIMIT))
    setRedoStack([])
  }

  function undoMissionChange() {
    if (!undoStack.length) return
    const restore = undoStack[undoStack.length - 1]
    setRedoStack((stack) => [...stack, cloneMissions(missions)].slice(-UNDO_LIMIT))
    setUndoStack((stack) => stack.slice(0, -1))
    setMissions(restore)
    setMissionsInitialized(true)
    clearPlannedRoute()
  }

  function redoMissionChange() {
    if (!redoStack.length) return
    const restore = redoStack[redoStack.length - 1]
    setUndoStack((stack) => [...stack, cloneMissions(missions)].slice(-UNDO_LIMIT))
    setRedoStack((stack) => stack.slice(0, -1))
    setMissions(restore)
    setMissionsInitialized(true)
    clearPlannedRoute()
  }

  function fillDraftFromMission(m: Mission | null | undefined, keepCode = false) {
    if (!m) {
      setDraftHaul(cached.draftHaul)
      setDraft(
        syncDraftFromObjectives({
          code: nextMissionCode(missions),
          name: '',
          giver: '',
          rank: '',
          pickupIds: [],
          dropoffIds: [],
          totalScu: 1,
          maxUnitScu: DEFAULT_MAX_UNIT_SCU,
          rewardAuec: 0,
          commodity: '',
          objectives: [createEmptyObjective({ commodity: '', totalScu: 0 })],
          demo: false,
        }),
      )
    } else {
      const isDemo = m.source === 'demo'
      const objectives = legacyMissionToObjectives(m).map((o) =>
        createEmptyObjective(o),
      )
      const route = objectiveRouteParts(objectives)
      setDraftHaul(m.haulType)
      setDraft(
        syncDraftFromObjectives({
          code: isDemo
            ? nextDemoMissionCode(missions)
            : keepCode
              ? draft.code || m.code || nextMissionCode(missions)
              : m.code || draft.code || nextMissionCode(missions),
          // Demo uses auto title with (DEMO) prefix; OCR/manual keep parsed name
          name: isDemo
            ? buildAutoMissionName({
                giver: m.giver,
                rank: m.rank,
                haulType: m.haulType,
                from: route.from,
                to: route.to,
                pickupCount: route.pickupCount,
                dropoffCount: route.dropoffCount,
                demo: true,
              })
            : m.name,
          giver: m.giver ?? '',
          rank: m.rank ?? '',
          pickupIds: [],
          dropoffIds: [],
          totalScu: missionTotalScu(objectives) || m.totalScu,
          maxUnitScu: normalizeCrateSize(m.maxUnitScu),
          rewardAuec: m.rewardAuec ?? 0,
          commodity: missionCommodityLabel(objectives) || m.commodity || '',
          objectives,
          demo: isDemo,
        }),
      )
    }
    setOcrFormKey((k) => k + 1)
  }

  /** Form values for the image currently on screen. Edits win over the scan. */
  function missionFromDraft(scanned?: Mission): Mission {
    const objectives = (draft.objectives ?? []).map((o) => createEmptyObjective(o))
    const route = objectiveRouteParts(objectives)
    const total = Math.max(
      1,
      missionTotalScu(objectives) || Number(draft.totalScu) || scanned?.totalScu || 1,
    )
    const isDemo = Boolean(draft.demo) || draft.name.trim().startsWith('(DEMO)')
    const autoName = buildAutoMissionName({
      giver: draft.giver.trim(),
      rank: draft.rank.trim(),
      haulType: draftHaul,
      from: route.from,
      to: route.to,
      pickupCount: route.pickupCount,
      dropoffCount: route.dropoffCount,
      demo: isDemo,
    })
    return createMission({
      id: scanned?.id,
      code:
        clampMissionCode(draft.code) ||
        scanned?.code ||
        (isDemo ? nextDemoMissionCode(missions) : nextMissionCode(missions)),
      name:
        draft.name.trim() ||
        autoName ||
        `Haul ${total} SCU → ${route.to}`,
      haulType: draftHaul,
      rank: draft.rank.trim() || undefined,
      giver: draft.giver.trim() || undefined,
      pickupIds: objectives.flatMap((o) => o.pickups.map((p) => p.locationId)),
      dropoffIds: objectives.flatMap((o) => o.dropoffs.map((d) => d.locationId)),
      totalScu: total,
      maxUnitScu: normalizeCrateSize(draft.maxUnitScu || DEFAULT_MAX_UNIT_SCU),
      rewardAuec: draft.rewardAuec > 0 ? draft.rewardAuec : undefined,
      commodity: missionCommodityLabel(objectives) || draft.commodity.trim() || undefined,
      objectives,
      source: scanned?.source ?? (isDemo ? 'demo' : 'manual'),
    })
  }

  function draftHasCargo(): boolean {
    return (draft.objectives ?? []).some(
      (o) => o.pickups.length > 0 || o.dropoffs.length > 0,
    )
  }

  /** Store the open form onto the image it belongs to. */
  function pendingWithCurrentDraft<T extends { items: OcrBatchItem[]; index: number }>(
    pending: T,
  ): T {
    if (!draftHasCargo()) return pending
    const item = pending.items[pending.index]
    if (!item) return pending
    const mission = missionFromDraft(item.missions[0])
    return {
      ...pending,
      items: pending.items.map((it, i) =>
        i === pending.index
          ? { ...it, missions: [mission, ...it.missions.slice(1)] }
          : it,
      ),
    }
  }

  // SCMDB demos + givers: refresh at 00:00 / 06:00 / 12:00 / 18:00 (and via Refresh data)
  useEffect(() => startScmdbRefreshSchedule(() => syncGiversFromScmdb()), [])

  useEffect(() => {
    if (route && !hadRouteRef.current) setWorkspace('route')
    hadRouteRef.current = Boolean(route)
  }, [route])

  const [updateDrop, setUpdateDrop] = useState<RemoteVersion | null>(null)

  useEffect(() => {
    let cancelled = false
    const check = async () => {
      const remote = await fetchRemoteVersion()
      if (cancelled || !remote || !isNewerBuild(remote)) {
        if (!cancelled && remote && !isNewerBuild(remote)) setUpdateDrop(null)
        return
      }
      if (isUpdateDismissed(remote)) return
      setUpdateDrop(remote)
    }
    void check()
    const id = window.setInterval(() => void check(), 5 * 60 * 1000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(id)
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // Keep editable fields in sync with the OCR image currently being previewed
  useEffect(() => {
    if (modalStep !== 'add' || !ocrPending || ocrPending.applyToMissionId) return
    const item = ocrPending.items[ocrPending.index]
    const m = item?.missions[0]
    const objs = m ? legacyMissionToObjectives(m) : []
    const sig = m
      ? [
          ocrPending.index,
          m.id,
          m.name,
          m.totalScu,
          m.commodity ?? '',
          m.maxUnitScu,
          m.rewardAuec ?? 0,
          objs
            .map(
              (o) =>
                `${o.commodity}:${o.totalScu}:${o.pickups.map((p) => `${p.locationId}=${p.scu}`).join('+')}:${o.dropoffs.map((d) => `${d.locationId}=${d.scu}`).join('+')}`,
            )
            .join(';'),
        ].join('|')
      : `${ocrPending.index}|empty|${item?.imageUrl ?? ''}`
    if (sig === lastOcrFillSig.current) return
    const keepCode = !ocrFilledOnce.current
    ocrFilledOnce.current = true
    lastOcrFillSig.current = sig
    fillDraftFromMission(m, keepCode)
  }, [modalStep, ocrPending])

  function addMission() {
    const scanned =
      ocrPending && !ocrPending.applyToMissionId
        ? ocrPending.items[ocrPending.index]?.missions[0]
        : undefined

    const objectives = (draft.objectives ?? []).map((o) => createEmptyObjective(o))
    if (objectivesHaveErrors(objectives)) return

    const mission = missionFromDraft(scanned)
    const code = mission.code
    setMissions((prev) => [...prev, mission])
    setMissionsInitialized(true)
    clearPlannedRoute()
    setDraft((d) => {
      const cursor = [...missions, { code } as Mission]
      return {
        ...d,
        code: d.demo ? nextDemoMissionCode(cursor) : nextMissionCode(cursor),
      }
    })

    // Multi OCR: keep window open and load the next scan into the form
    if (ocrPending && !ocrPending.applyToMissionId && ocrPending.items.length > 1) {
      const { items, index } = ocrPending
      const item = items[index]
      if (item?.imageUrl) URL.revokeObjectURL(item.imageUrl)
      const rest = items.filter((_, i) => i !== index)
      if (rest.length) {
        const nextIndex = Math.min(index, rest.length - 1)
        setOcrPending({ ...ocrPending, items: rest, index: nextIndex })
        lastOcrFillSig.current = ''
        setOcrStatus(`Added · ${rest.length} left`)
        return
      }
    }
    clearOcrPending()
    setModalStep(null)
  }

  function setCargoLoadNote(
    missionId: string,
    commodity: string | undefined,
    note: string,
  ) {
    const trimmed = note.trim().slice(0, 80)
    setMissions((list) =>
      list.map((m) => {
        if (m.id !== missionId) return m
        const wanted = commodity?.trim()
        let matched = false
        const objectives = m.objectives.map((o) => {
          if (wanted && o.commodity.trim() !== wanted) return o
          matched = true
          return { ...o, ...(trimmed ? { loadNote: trimmed } : { loadNote: undefined }) }
        })
        if (!matched && objectives[0]) {
          objectives[0] = {
            ...objectives[0],
            ...(trimmed ? { loadNote: trimmed } : { loadNote: undefined }),
          }
        }
        return withObjectiveAggregates({ ...m, objectives })
      }),
    )
    setMissionsInitialized(true)
  }

  /** Copy the mission's current pickup and drop amounts onto stops we are keeping. */
  function syncKeptCargo(stops: RouteStop[], list: Mission[]): RouteStop[] {
    return stops.map((stop) => {
      const mission = list.find((m) => m.id === stop.missionId)
      if (!mission) return stop
      const wanted = stop.commodity?.trim()
      const objectives = (mission.objectives ?? []).filter(
        (o) => !wanted || o.commodity.trim() === wanted,
      )
      const places = objectives.flatMap((o) =>
        stop.kind === 'pickup' ? o.pickups : o.dropoffs,
      )
      const match = places.find((place) => place.locationId === stop.locationId)
      if (!match) return stop
      const scu = Math.max(0, Math.round(match.scu))
      const cargoDelta = stop.kind === 'pickup' ? scu : -scu
      if (cargoDelta === stop.cargoDelta) return stop
      return { ...stop, cargoDelta }
    })
  }

  /**
   * Keep the run through the current stop and plan only what is still ahead.
   * Falls back to a full route only when there is nothing in progress to keep.
   */
  function replanRestAfterAmend(ready: Mission[]) {
    if (!startId) return
    const enabled = ready.filter(isMissionEnabled)
    const groups = route ? groupRouteByLocation(route.stops) : []
    if (!route || groups.length === 0) {
      setRoute(optimizeRoute(enabled, startId, capacityScu))
      setDoneActions(new Set())
      setRouteRearrange(false)
      setRouteStep(0)
      return
    }
    const safeStep = Math.max(0, Math.min(routeStep, groups.length - 1))
    const kept = syncKeptCargo(
      groups.slice(0, safeStep + 1).flatMap((group) => group.actions),
      ready,
    )
    const resequenced = resequenceRouteStops(kept, startId, capacityScu, {
      ignoreCapacity: true,
    })
    const prefix = resequenced ?? kept
    const fromId = prefix[prefix.length - 1]?.locationId
    const next = fromId
      ? optimizeRouteFollowing(enabled, capacityScu, prefix, fromId, {
          trustCargoAfter: resequenced != null,
        })
      : null
    const stops = next?.stops ?? prefix
    setRoute(
      next ?? {
        ...route,
        stops: prefix,
        method: 'following',
        totalDistance: prefix.reduce((sum, stop) => sum + stop.legDistance, 0),
        peakLoad: prefix.reduce((peak, stop) => Math.max(peak, stop.cargoAfter), 0),
      },
    )
    const restGroups = groupRouteByLocation(stops)
    setRouteStep(Math.max(0, Math.min(safeStep, restGroups.length - 1)))
    setDoneActions((prev) =>
      remapActionMarks(prev, (index) => (index <= safeStep ? index : null)),
    )
    setRouteRearrange(false)
  }

  function amendPickup(
    missionId: string,
    locationId: string,
    actualScu: number,
    boxes: number[] = [],
    commodity?: string,
  ) {
    const wanted = commodity?.trim()
    const previous = missions.find((m) => m.id === missionId)
    const previousStop = previous?.objectives
      .filter((o) => !wanted || o.commodity.trim() === wanted)
      .flatMap((o) => o.pickups)
      .find((p) => p.locationId === locationId)
    const scuChanged = (previousStop?.scu ?? -1) !== Math.max(0, Math.round(actualScu))
    const groups = route ? groupRouteByLocation(route.stops) : []
    const safeStep = groups.length
      ? Math.max(0, Math.min(routeStep, groups.length - 1))
      : -1
    const locked = new Set<string>()
    if (safeStep >= 0) {
      for (const action of groups
        .slice(0, safeStep + 1)
        .flatMap((group) => group.actions)) {
        if (action.kind !== 'pickup' || action.missionId !== missionId) continue
        if (action.locationId === locationId) continue
        if (wanted && action.commodity && action.commodity.trim() !== wanted) continue
        locked.add(action.locationId)
      }
    }
    const next = missions.map((m) =>
      m.id === missionId
        ? amendPickupActual(m, locationId, actualScu, boxes, commodity, locked)
        : m,
    )
    const ready = repairMissionLocations(next)
    setMissions(ready)
    if (startId && scuChanged) replanRestAfterAmend(ready)
  }

  function toggleMissionEnabled(id: string) {
    pushMissionUndo(missions)
    setMissions((list) =>
      list.map((m) =>
        m.id === id ? { ...m, enabled: !isMissionEnabled(m) } : m,
      ),
    )
    setMissionsInitialized(true)
    clearPlannedRoute()
  }

  function moveMission(id: string, delta: -1 | 1) {
    const index = missions.findIndex((m) => m.id === id)
    if (index < 0) return
    const nextIndex = index + delta
    if (nextIndex < 0 || nextIndex >= missions.length) return
    pushMissionUndo(missions)
    const next = [...missions]
    const [item] = next.splice(index, 1)
    next.splice(nextIndex, 0, item)
    setMissions(next)
    setMissionsInitialized(true)
  }

  function sortMissionsByCodeAction() {
    if (missions.length < 2) return
    const sorted = sortMissionsByCode(missions)
    if (sorted.every((m, i) => m.id === missions[i]?.id)) return
    pushMissionUndo(missions)
    setMissions(sorted)
    setMissionsInitialized(true)
  }

  function removeMission(id: string) {
    pushMissionUndo(missions)
    setMissions((m) => m.filter((x) => x.id !== id))
    setMissionsInitialized(true)
    clearPlannedRoute()
  }

  function requestPurgeMissions() {
    if (!missions.length) return
    setPurgeConfirmOpen(true)
  }

  function confirmPurgeMissions() {
    if (!missions.length) {
      setPurgeConfirmOpen(false)
      return
    }
    pushMissionUndo(missions)
    setMissions([])
    setMissionsInitialized(true)
    clearPlannedRoute()
    setPurgeConfirmOpen(false)
  }

  function fillDraftFromDemo() {
    const index = demoIndexRef.current
    demoIndexRef.current = index + 1
    const { hauls } = loadScmdbHaulCatalog()
    fillDraftFromMission(createScmdbDemoMission(hauls, index))
    // Drop any OCR batch so Save uses the filled draft, not a prior scan
    if (ocrPending && !ocrPending.applyToMissionId) {
      for (const item of ocrPending.items) {
        if (item.imageUrl) URL.revokeObjectURL(item.imageUrl)
      }
      setOcrPending(null)
      setOcrStatus('')
      lastOcrFillSig.current = ''
      ocrFilledOnce.current = false
    }
  }

  function saveMission(updated: Mission) {
    setMissions((list) =>
      list.map((m) =>
        m.id === updated.id
          ? {
              ...updated,
              ...(m.enabled === false ? { enabled: false as const } : {}),
            }
          : m,
      ),
    )
    setMissionsInitialized(true)
    setEditingMissionId(null)
    setModalStep(null)
    clearPlannedRoute()
  }

  const editingMission = editingMissionId
    ? missions.find((m) => m.id === editingMissionId) ?? null
    : null

  function runOptimize() {
    if (!startId) return
    const ready = repairMissionLocations(missions)
    if (ready !== missions) setMissions(ready)
    setRoute(optimizeRoute(ready.filter(isMissionEnabled), startId, capacityScu))
    setDoneActions(new Set())
    setRouteRearrange(false)
    setRouteStep(0)
    setConfigCollapsed(true)
    setHaulPanelCollapsed(true)
    setWorkspace('route')
  }

  function toggleRouteDone(index: number) {
    const group = routeGroups[index]
    if (!group) return
    const keys = group.actions.map((_, actionIndex) => actionMarkKey(index, actionIndex))
    setDoneActions((prev) => {
      const all = keys.length > 0 && keys.every((key) => prev.has(key))
      const next = new Set(prev)
      for (const key of keys) {
        if (all) next.delete(key)
        else next.add(key)
      }
      return next
    })
  }

  function toggleRouteKind(index: number, kind: 'pickup' | 'dropoff') {
    const group = routeGroups[index]
    if (!group) return
    const keys = group.actions
      .map((action, actionIndex) => ({ action, actionIndex }))
      .filter(({ action }) => action.kind === kind)
      .map(({ actionIndex }) => actionMarkKey(index, actionIndex))
    setDoneActions((prev) => {
      const all = keys.length > 0 && keys.every((key) => prev.has(key))
      const next = new Set(prev)
      for (const key of keys) {
        if (all) next.delete(key)
        else next.add(key)
      }
      return next
    })
  }

  function toggleRouteAction(groupIndex: number, actionIndex: number) {
    if (!routeGroups[groupIndex]?.actions[actionIndex]) return
    const key = actionMarkKey(groupIndex, actionIndex)
    setDoneActions((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function finishCalculateRest(currentStep: number, fromLocationId?: string) {
    if (!route || !startId) return
    const groups = groupRouteByLocation(route.stops)
    const doneIdx = followingDoneIndices(doneGroups, groups.length, currentStep)
    if (doneIdx.length <= 0 || doneIdx.length >= groups.length) return
    const orderedIdx = fromLocationId
      ? [
          ...doneIdx.filter((i) => groups[i]?.locationId !== fromLocationId),
          ...doneIdx.filter((i) => groups[i]?.locationId === fromLocationId),
        ]
      : doneIdx
    const movedHere = orderedIdx.some((idx, i) => idx !== doneIdx[i])
    const contiguous = !movedHere && doneIdx.every((n, i) => n === i)
    let prefix = orderedIdx.flatMap((i) => groups[i].actions)
    if (movedHere) prefix = prefix.map((stop) => ({ ...stop, trip: 0 }))
    const resequenced = contiguous
      ? null
      : resequenceRouteStops(prefix, startId, capacityScu)
    if (resequenced) prefix = resequenced
    const fromId = fromLocationId ?? prefix[prefix.length - 1]?.locationId
    if (!fromId) return
    const ready = repairMissionLocations(missions)
    if (ready !== missions) setMissions(ready)
    const next = optimizeRouteFollowing(
      ready.filter(isMissionEnabled),
      capacityScu,
      prefix,
      fromId,
      { trustCargoAfter: contiguous || resequenced != null },
    )
    setPlaceRestDirty(false)
    if (!next) return
    setRoute(next)
    const doneCount = groupRouteByLocation(prefix).length
    const marks = new Set<number>()
    for (let i = 0; i < doneCount; i++) marks.add(i)
    setDoneActions(actionKeysForGroups(groupRouteByLocation(next.stops), marks))
    const restGroups = groupRouteByLocation(next.stops)
    setRouteStep(Math.max(0, Math.min(doneCount - 1, restGroups.length - 1)))
    setRestHere(null)
  }

  /** After a campsite distance change, replan the stops still ahead. */
  function calculateRestAfterPlace() {
    if (viewOnly || !route || !startId) return
    const groups = labelCustomGroupNames(groupRouteByLocation(route.stops), missions)
    const safeStep = Math.max(0, Math.min(routeStep, Math.max(0, groups.length - 1)))
    const doneIdx = followingDoneIndices(doneGroups, groups.length, safeStep)
    if (doneIdx.length > 0 && doneIdx.length < groups.length) {
      calculateRest(safeStep)
      setPlaceRestDirty(false)
      return
    }
    replanRestAfterAmend(repairMissionLocations(missions))
    setPlaceRestDirty(false)
  }

  function calculateRest(currentStep: number) {
    if (!route || !startId) return
    const groups = groupRouteByLocation(route.stops)
    const doneIdx = followingDoneIndices(doneGroups, groups.length, currentStep)
    if (doneIdx.length <= 0 || doneIdx.length >= groups.length) return
    const doneNotBefore = doneIdx.filter((i) => i > currentStep)
    if (doneNotBefore.length) {
      const options: { locationId: string; name: string }[] = []
      const seen = new Set<string>()
      for (const i of doneIdx) {
        const group = groups[i]
        if (!group || seen.has(group.locationId)) continue
        seen.add(group.locationId)
        options.push({ locationId: group.locationId, name: group.locationName })
      }
      if (!options.length) return
      setRestHere({
        currentStep,
        options,
        selectedId: options[options.length - 1].locationId,
      })
      return
    }
    finishCalculateRest(currentStep)
  }

  function moveRemainingGroup(index: number, delta: -1 | 1) {
    if (!route || !startId) return
    const doneCount = leadingDoneCount(doneGroups)
    const next = moveRouteGroup(route, startId, doneCount, index, delta)
    if (!next) return
    setRoute(next)
    setDoneActions((prev) =>
      remapActionMarks(prev, (i) => {
        if (i < doneCount) return i
        if (i === index) return index + delta
        if (i === index + delta) return index
        return i
      }),
    )
  }

  function resetOcrFileInput() {
    if (fileRef.current) fileRef.current.value = ''
  }

  function revokePendingItems(
    pending: typeof ocrPending,
    keepUrl?: string | null,
  ) {
    if (!pending) return
    for (const item of pending.items) {
      if (item.imageUrl && item.imageUrl !== keepUrl) {
        URL.revokeObjectURL(item.imageUrl)
      }
    }
  }

  function clearOcrPending() {
    lastOcrFillSig.current = ''
    ocrFilledOnce.current = false
    revokePendingItems(ocrPending)
    setOcrPending(null)
    resetOcrFileInput()
  }

  function dismissModal() {
    ocrCancelRef.current = true
    clearOcrPending()
    setPasteOpen(false)
    setOcrStatus('')
    setModalStep(null)
    setEditingMissionId(null)
  }

  function codeMissions(
    found: Mission[],
    opts?: { applyToMissionId?: string | null; cursor?: Mission[] },
  ): Mission[] {
    const applyToMissionId = opts?.applyToMissionId ?? null
    const existing = applyToMissionId
      ? missions.find((m) => m.id === applyToMissionId)
      : undefined
    let cursor = [...(opts?.cursor ?? missions)]
    return found.map((m) => {
      if (existing) {
        return { ...m, id: existing.id, code: existing.code }
      }
      const code = nextMissionCode(cursor)
      const next = { ...m, code }
      cursor = [...cursor, next]
      return next
    })
  }

  function openOcrBatch(
    items: OcrBatchItem[],
    opts?: {
      applyToMissionId?: string | null
      keepUrls?: boolean
      batchTotal?: number
      batchDone?: number
    },
  ) {
    if (!opts?.keepUrls) revokePendingItems(ocrPending)
    const applyToMissionId = opts?.applyToMissionId ?? null
    const batchTotal = opts?.batchTotal ?? items.length
    const batchDone = opts?.batchDone ?? items.length
    lastOcrFillSig.current = ''
    ocrFilledOnce.current = false
    setOcrPending({ items, index: 0, applyToMissionId, batchTotal, batchDone })
    if (applyToMissionId) {
      setEditingMissionId(applyToMissionId)
      setModalStep('edit')
    } else {
      setModalStep('add')
    }
    const n = items.reduce((s, it) => s + it.missions.length, 0)
    setOcrStatus(
      n
        ? applyToMissionId
          ? 'Scan filled into form — save when ready'
          : items.length > 1
            ? `Filled from image 1 · ${items.length} ready`
            : 'Scan filled into form'
        : 'No missions parsed',
    )
  }

  async function runOcr(
    file: File | Blob,
    opts?: {
      reuseImageUrl?: string | null
      applyToMissionId?: string | null
      /** Drop onto existing preview — swap current batch item’s image. */
      replaceCurrent?: boolean
    },
  ) {
    if (lockPlanRef.current) return
    ocrCancelRef.current = false
    setOcrBusy(true)
    setOcrProgress(0)
    setOcrStatus('Starting OCR…')
    const replaceCurrent = Boolean(opts?.replaceCurrent && ocrPending?.items.length)
    const reuse = replaceCurrent ? null : opts?.reuseImageUrl
    const prevUrl = replaceCurrent
      ? (ocrPending!.items[ocrPending!.index]?.imageUrl ?? null)
      : null
    const imageUrl = reuse ?? URL.createObjectURL(file)
    const updateInPlace = Boolean(reuse || replaceCurrent)
    const applyToMissionId =
      opts?.applyToMissionId !== undefined
        ? opts.applyToMissionId
        : (ocrPending?.applyToMissionId ?? null)
    if (applyToMissionId) {
      setEditingMissionId(applyToMissionId)
      setModalStep('edit')
    } else {
      setModalStep('add')
    }

    if (!updateInPlace) {
      setOcrPending({
        items: [],
        index: 0,
        applyToMissionId,
        batchTotal: 1,
        batchDone: 0,
      })
    } else if (replaceCurrent) {
      setOcrPending((prev) => {
        if (!prev?.items.length) return prev
        const idx = prev.index
        return {
          ...prev,
          items: prev.items.map((it, i) =>
            i === idx ? { ...it, imageUrl, source: file } : it,
          ),
        }
      })
      if (prevUrl) URL.revokeObjectURL(prevUrl)
    }

    try {
      const { text, missions: found, regions, crops } = await readMissionImage(file, (p) => {
        if (ocrCancelRef.current) return
        setOcrStatus(p.status)
        setOcrProgress(p.progress)
      })
      if (ocrCancelRef.current) {
        if (!updateInPlace) URL.revokeObjectURL(imageUrl)
        return
      }
      // Rescan / replace current batch item in place
      if (updateInPlace) {
        const coded = codeMissions(found, { applyToMissionId })
        lastOcrFillSig.current = ''
        setOcrPending((prev) => {
          if (!prev?.items.length) return prev
          const idx = prev.index
          return {
            ...prev,
            items: prev.items.map((it, i) =>
              i === idx
                ? {
                    missions: coded,
                    regions,
                    crops,
                    text,
                    imageUrl,
                    source: file,
                  }
                : it,
            ),
          }
        })
        setOcrStatus(found.length ? 'Scan filled into form' : 'No missions parsed')
        return
      }

      openOcrBatch(
        [
          {
            missions: codeMissions(found, { applyToMissionId }),
            regions,
            crops,
            text,
            imageUrl,
            source: file,
          },
        ],
        { applyToMissionId, batchTotal: 1, batchDone: 1 },
      )
    } catch (err) {
      if (!updateInPlace) URL.revokeObjectURL(imageUrl)
      setOcrStatus(err instanceof Error ? err.message : 'OCR failed')
    } finally {
      setOcrBusy(false)
    }
  }

  /** Drop onto the current screenshot — update that slot only. */
  function replaceOcrCurrentImage(files: File[]) {
    const images = files.filter(
      (f) =>
        f.type.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name),
    )
    if (!images.length || ocrBusy) return
    if (ocrPending?.items.length) {
      void runOcr(images[0], {
        replaceCurrent: true,
        applyToMissionId: ocrPending.applyToMissionId,
      })
      return
    }
    void runOcrFiles(images, {
      applyToMissionId:
        modalStep === 'edit' && editingMissionId ? editingMissionId : null,
    })
  }

  /** Browse / drop — fill the form as each image finishes (streamed). */
  async function runOcrFiles(
    files: Array<File | Blob>,
    opts?: { applyToMissionId?: string | null },
  ) {
    if (lockPlanRef.current) return
    const images = files.filter((f) => {
      if (f instanceof File) {
        return f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)
      }
      return true
    })
    if (!images.length) return

    if (opts?.applyToMissionId) {
      setEditingMissionId(opts.applyToMissionId)
      await runOcr(images[0], { applyToMissionId: opts.applyToMissionId })
      return
    }
    if (images.length === 1) {
      await runOcr(images[0])
      return
    }

    ocrCancelRef.current = false
    setOcrBusy(true)
    setOcrProgress(0)
    setModalStep('add')
    lastOcrFillSig.current = ''
    ocrFilledOnce.current = false
    setOcrPending({
      items: [],
      index: 0,
      applyToMissionId: null,
      batchTotal: images.length,
      batchDone: 0,
    })

    let cursor = [...missions]
    let parsedAny = false

    try {
      for (let i = 0; i < images.length; i++) {
        if (ocrCancelRef.current) break
        const file = images[i]
        const url = URL.createObjectURL(file)
        setOcrStatus(`Scanning ${i + 1} of ${images.length}…`)
        setOcrProgress(i / images.length)
        const { text, missions: found, regions, crops } = await readMissionImage(file, (p) => {
          if (ocrCancelRef.current) return
          setOcrStatus(`Scanning ${i + 1} of ${images.length}… ${p.status}`)
          setOcrProgress((i + p.progress) / images.length)
        })
        if (ocrCancelRef.current) {
          URL.revokeObjectURL(url)
          break
        }
        const coded = codeMissions(found, { cursor })
        cursor = [...cursor, ...coded]
        if (coded[0]) parsedAny = true
        setOcrPending((prev) => {
          if (!prev || ocrCancelRef.current) {
            URL.revokeObjectURL(url)
            return prev
          }
          const items = [
            ...prev.items,
            { missions: coded, regions, crops, text, imageUrl: url, source: file },
          ]
          return {
            ...prev,
            items,
            batchDone: i + 1,
            index: prev.items.length === 0 ? 0 : Math.min(prev.index, items.length - 1),
          }
        })
        setOcrProgress((i + 1) / images.length)
      }
      if (!ocrCancelRef.current) {
        setOcrStatus(
          parsedAny
            ? `Form filled · ${images.length} image${images.length === 1 ? '' : 's'} ready`
            : 'No missions parsed',
        )
      }
    } catch (err) {
      setOcrStatus(err instanceof Error ? err.message : 'OCR failed')
    } finally {
      setOcrBusy(false)
    }
  }

  runOcrFilesRef.current = runOcrFiles

  function rescanOcrPending() {
    if (!ocrPending || ocrBusy) return
    const item = ocrPending.items[ocrPending.index]
    if (!item?.source) return
    void runOcr(item.source, {
      reuseImageUrl: item.imageUrl,
      applyToMissionId: ocrPending.applyToMissionId,
    })
  }

  function importPastedText() {
    const found = parseMissionText(pasteText)
    const coded = codeMissions(found)
    openOcrBatch([
      {
        missions: coded,
        regions: {
          title: pasteText,
          reward: '',
          giver: '',
          info: '',
          objectives: pasteText,
          full: pasteText,
        },
        text: pasteText,
        imageUrl: null,
        source: null,
      },
    ])
    setPasteOpen(false)
    setPasteText('')
  }

  function addOcrMissions(list: Mission[]) {
    if (!list.length) return
    setMissions((prev) => [...prev, ...list])
    setMissionsInitialized(true)
    clearPlannedRoute()
  }

  function addOcrAll() {
    if (!ocrPending) return
    const objectives = (draft.objectives ?? []).map((o) => createEmptyObjective(o))
    if (draftHasCargo() && objectivesHaveErrors(objectives)) return
    ocrCancelRef.current = true
    const pending = pendingWithCurrentDraft(ocrPending)
    const all = pending.items.flatMap((it) => it.missions)
    addOcrMissions(all)
    clearOcrPending()
    setOcrStatus(all.length ? `Added ${all.length} mission${all.length === 1 ? '' : 's'}` : '')
    setModalStep(null)
  }

  function selectOcrIndex(index: number) {
    if (!ocrPending || index < 0 || index >= ocrPending.items.length) return
    if (index === ocrPending.index) return
    const pending = pendingWithCurrentDraft(ocrPending)
    // Index change triggers the fill effect; flush so the form key/draft update together
    flushSync(() => {
      setOcrPending({ ...pending, index })
    })
  }

  const ocrFillMission =
    ocrPending?.applyToMissionId && ocrPending.items[ocrPending.index]
      ? (ocrPending.items[ocrPending.index].missions[0] ?? null)
      : null

  const typeLabel = haulTypeLabel

  if (shareGate === 'wait') {
    return (
      <div className="app boot">
        <div className="atmosphere" aria-hidden />
        <p className="brand">SC Hauling Companion</p>
        <p className="hint">Opening shared run…</p>
      </div>
    )
  }

  if (catalog.loading && !catalog.loadedAt) {
    const pct = Math.round(Math.min(1, Math.max(0, catalog.loadProgress ?? 0.05)) * 100)
    return (
      <div className="app boot">
        <div className="atmosphere" aria-hidden />
        <p className="brand">SC Hauling Companion</p>
        <p className="hint">
          {catalog.loadStatus ?? 'Loading ships, locations & mission names from UEX…'}
        </p>
        <div
          className="catalog-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-label="Loading catalog"
        >
          <i style={{ width: `${Math.max(pct, 6)}%` }} />
        </div>
        <p className="catalog-progress-pct">{pct}%</p>
      </div>
    )
  }

  if (catalog.error && !catalog.loadedAt) {
    return (
      <div className="app boot">
        <div className="atmosphere" aria-hidden />
        <p className="brand">SC Hauling Companion</p>
        <p className="hint">Failed to load catalog: {catalog.error}</p>
        <button type="button" className="primary" onClick={() => void catalog.reload()}>
          Retry
        </button>
      </div>
    )
  }

  const refreshPct = catalog.loading
    ? Math.round(Math.min(1, Math.max(0, catalog.loadProgress ?? 0.05)) * 100)
    : 0

  return (
    <div className="app">
      <div className="atmosphere" aria-hidden />
      {catalog.loading && (
        <div
          className="catalog-refresh-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={refreshPct}
          aria-label={catalog.loadStatus ?? 'Refreshing data'}
        >
          <i style={{ width: `${Math.max(refreshPct, 6)}%` }} />
        </div>
      )}
      {updateDrop && (
        <div className="update-hint" role="status">
          <span>
            Update <strong>v{updateDrop.version}</strong> is ready
          </span>
          <button
            type="button"
            className="ghost"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              dismissUpdate(updateDrop)
              setUpdateDrop(null)
            }}
          >
            Later
          </button>
        </div>
      )}

      <header className="topbar">
        <div className="brand-block">
          <p className="brand">SC Hauling Companion</p>
          <p className="tagline">
            {catalog.loading
              ? catalog.loadStatus ?? 'Refreshing ships, locations & haul info…'
              : 'Live UEX ships & locations · every stop routed · crate size per mission'}
          </p>
        </div>
        <div className="topbar-right">
          <div className="topbar-meta">
            <span className="app-version" title={`App build ${APP_BUILD_TIME}`}>
              v{APP_VERSION}
            </span>
            <span
              className="game-version"
              title={
                catalog.gameVersions
                  ? `UEX LIVE ${catalog.gameVersions.live || '—'} · PTU ${catalog.gameVersions.ptu || '—'}`
                  : 'Star Citizen game data version from UEX'
              }
            >
              {catalog.gameVersion ? `SC ${catalog.gameVersion}` : 'SC —'}
            </span>
            <div className="channel-toggle" role="group" aria-label="Game data channel">
              <button
                type="button"
                className={catalog.gameChannel === 'live' ? 'active' : ''}
                disabled={catalog.loading}
                onClick={() => void catalog.setChannel('live')}
              >
                LIVE
              </button>
              <button
                type="button"
                className={catalog.gameChannel === 'ptu' ? 'active' : ''}
                disabled={catalog.loading || !catalog.gameVersions?.ptu}
                title={
                  catalog.gameVersions?.ptu
                    ? `Use PTU data (${catalog.gameVersions.ptu})`
                    : 'No PTU version from UEX right now'
                }
                onClick={() => void catalog.setChannel('ptu')}
              >
                PTU
              </button>
            </div>
          </div>
          <div className="topbar-actions">
            <div className="text-zoom" role="group" aria-label="Text size">
              <button
                type="button"
                disabled={textZoom <= TEXT_ZOOM_MIN}
                aria-label="Smaller text"
                onClick={() => setTextZoom((z) => clampTextZoom(z - TEXT_ZOOM_STEP))}
              >
                A−
              </button>
              <button
                type="button"
                className="text-zoom-value"
                title="Reset text size"
                aria-label={`Text size ${textZoom}%. Reset to 100%`}
                onClick={() => setTextZoom(TEXT_ZOOM_MIN)}
              >
                {textZoom}%
              </button>
              <button
                type="button"
                disabled={textZoom >= TEXT_ZOOM_MAX}
                aria-label="Larger text"
                onClick={() => setTextZoom((z) => clampTextZoom(z + TEXT_ZOOM_STEP))}
              >
                A+
              </button>
            </div>
            <button
              type="button"
              className="ghost"
              disabled={catalog.loading}
              onClick={() => void catalog.reload()}
            >
              {catalog.loading ? `Refreshing ${refreshPct}%` : 'Refresh data'}
            </button>
            <button
              type="button"
              className="ghost"
              title="Host under Your name, or join someone else’s name"
              onClick={openShare}
            >
              Share
            </button>
            <button
              type="button"
              className="primary calc-btn"
              onClick={runOptimize}
              disabled={lockPlan || !activeMissions.length || !startId}
            >
              Calculate optimal route
            </button>
          </div>
        </div>
      </header>

      <main className={`shell workspace-${workspace}`}>
        <div className="workspace-switch" role="tablist" aria-label="Workspace">
          <button
            type="button"
            role="tab"
            aria-selected={workspace === 'plan'}
            className={workspace === 'plan' ? 'active' : ''}
            onClick={() => setWorkspace('plan')}
          >
            Plan
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspace === 'route'}
            className={workspace === 'route' ? 'active' : ''}
            onClick={() => setWorkspace('route')}
          >
            Route
            {route ? (
              <span className="workspace-switch-count">
                {routeGroups.length}
              </span>
            ) : null}
          </button>
        </div>

        <aside className="sidebar plan-column">
          <p className="column-kicker">Plan</p>
          <section className={`panel collapsible${configCollapsed ? ' collapsed' : ''}`}>
            <div
              className="panel-head collapse-bar"
              role="button"
              tabIndex={0}
              aria-expanded={!configCollapsed}
              aria-label={configCollapsed ? 'Expand configuration' : 'Minimize configuration'}
              onClick={() => setConfigCollapsed((v) => !v)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setConfigCollapsed((v) => !v)
                }
              }}
            >
              <h2 className="collapse-title">
                {configCollapsed
                  ? (() => {
                      const start = getLocation(startId)?.shortName ?? '—'
                      if (capacityMode === 'ship') {
                        const ship = catalog.ships.find((s) => s.id === shipId)
                        const shipPart = ship
                          ? `${ship.name} · ${ship.cargoScu} SCU`
                          : formatHoldCapacity(capacityScu)
                        return `Config · ${shipPart} · ${start}`
                      }
                      return `Config · ${formatHoldCapacity(capacityScu)} · ${start}`
                    })()
                  : 'Run configuration'}
              </h2>
              <span className="collapse-arrow" aria-hidden>
                {configCollapsed ? '▾' : '▴'}
              </span>
            </div>

            {!configCollapsed && (
              <fieldset className={`bare-fieldset${lockPlan ? ' plan-locked' : ''}`} disabled={lockPlan}>
                <div className="mode-toggle" role="group" aria-label="Capacity source">
                  <button
                    type="button"
                    className={capacityMode === 'ship' ? 'active' : ''}
                    onClick={() => setCapacityMode('ship')}
                  >
                    Ship
                  </button>
                  <button
                    type="button"
                    className={capacityMode === 'custom' ? 'active' : ''}
                    onClick={() => setCapacityMode('custom')}
                  >
                    Max SCU
                  </button>
                </div>

                {capacityMode === 'ship' ? (
                  <ShipPicker
                    ships={catalog.ships}
                    value={shipId}
                    onChange={setShipId}
                  />
                ) : (
                  <label className="field">
                    <span>Max cargo capacity (SCU)</span>
                    <div className="commodity-picker-bar">
                      <div className="field-input-wrap">
                        <input
                          type="number"
                          min={0}
                          className="commodity-picker-search"
                          value={customScu}
                          onChange={(e) => setCustomScu(Number(e.target.value))}
                        />
                        <FieldClearButton
                          visible={customScu !== 0}
                          label="Clear capacity"
                          onClear={() => setCustomScu(0)}
                        />
                      </div>
                    </div>
                  </label>
                )}

                <StartLocationPicker
                  locations={catalog.locations}
                  value={startId}
                  onChange={setStartId}
                />

                <div className="capacity-chip">
                  Hold <strong>{formatHoldCapacity(capacityScu)}</strong>
                  <span className="dot" />
                  {getLocation(startId)?.shortName ?? '—'}
                </div>
              </fieldset>
            )}
          </section>

          <section
            className={`panel collapsible haul-source-panel${haulPanelCollapsed ? ' collapsed' : ''}${lockPlan ? ' plan-locked' : ''}`}
          >
            <div className="panel-head haul-source-head">
              <div
                className="haul-source-tabs"
                role="tablist"
                aria-label="Haul source"
              >
                <button
                  type="button"
                  role="tab"
                  id="haul-tab-missions"
                  aria-selected={haulSourceTab === 'missions'}
                  aria-controls="haul-panel-missions"
                  className={`haul-source-tab${haulSourceTab === 'missions' ? ' is-active' : ''}`}
                  onClick={() => {
                    setHaulSourceTab('missions')
                    setHaulPanelCollapsed(false)
                  }}
                >
                  {haulPanelCollapsed && haulSourceTab === 'missions'
                    ? `Missions · ${activeMissions.length}/${missions.length} · ${activeScu} SCU`
                    : 'Missions'}
                </button>
                <button
                  type="button"
                  role="tab"
                  id="haul-tab-commodity"
                  aria-selected={haulSourceTab === 'commodity'}
                  aria-controls="haul-panel-commodity"
                  className={`haul-source-tab${haulSourceTab === 'commodity' ? ' is-active' : ''}`}
                  onClick={() => {
                    setHaulSourceTab('commodity')
                    setHaulPanelCollapsed(false)
                  }}
                >
                  Commodity Hauling (data: UEX)
                </button>
              </div>
              <button
                type="button"
                className="collapse-toggle"
                aria-expanded={!haulPanelCollapsed}
                aria-label={
                  haulPanelCollapsed
                    ? 'Expand haul source'
                    : 'Minimize haul source'
                }
                onClick={() => setHaulPanelCollapsed((v) => !v)}
              >
                <span className="collapse-arrow" aria-hidden>
                  {haulPanelCollapsed ? '▾' : '▴'}
                </span>
              </button>
            </div>

            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              disabled={lockPlan}
              onChange={(e) => {
                const files = [...(e.target.files ?? [])]
                e.target.value = ''
                if (files.length) void runOcrFiles(files)
              }}
            />

            {!haulPanelCollapsed && haulSourceTab === 'missions' ? (
              <div
                className="mission-list-wrap"
                role="tabpanel"
                id="haul-panel-missions"
                aria-labelledby="haul-tab-missions"
              >
                <div className="mission-toolbar">
                  <p className="mission-toolbar-meta">
                    {activeMissions.length}/{missions.length} · {activeScu} SCU
                  </p>
                  <div className="panel-actions icon-actions mission-toolbar-actions">
                    <button
                      type="button"
                      className="primary icon-btn add-btn"
                      disabled={lockPlan}
                      onClick={() => {
                        setEditingMissionId(null)
                        setDraft((d) => ({
                          ...d,
                          code: nextMissionCode(missions),
                        }))
                        setModalStep('add')
                      }}
                      title="Add mission"
                      aria-label="Add mission"
                    >
                      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={`ghost icon-btn${missionsRearrangeMode ? ' active' : ''}`}
                      disabled={lockPlan || missions.length < 2}
                      onClick={() => setMissionsRearrangeMode((v) => !v)}
                      title={
                        missionsRearrangeMode
                          ? 'Done rearranging'
                          : 'Rearrange missions'
                      }
                      aria-label={
                        missionsRearrangeMode
                          ? 'Done rearranging'
                          : 'Rearrange missions'
                      }
                      aria-pressed={missionsRearrangeMode}
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M4 7h16v2H4V7zm0 4h16v2H4v-2zm0 4h10v2H4v-2z"
                        />
                      </svg>
                    </button>
                    {missionsRearrangeMode ? (
                      <button
                        type="button"
                        className="ghost icon-btn"
                        disabled={lockPlan || missions.length < 2}
                        onClick={sortMissionsByCodeAction}
                        title="Sort by code"
                        aria-label="Sort by code"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          width="15"
                          height="15"
                          aria-hidden
                        >
                          <path
                            fill="currentColor"
                            d="M7 4h2v12h3l-4 5-4-5h3V4zm8 15h2V7h3l-4-5-4 5h3v12z"
                          />
                        </svg>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ghost icon-btn"
                      disabled={lockPlan || !undoStack.length}
                      onClick={undoMissionChange}
                      title={
                        undoStack.length
                          ? `Undo (${undoStack.length}/${UNDO_LIMIT})`
                          : 'Nothing to undo'
                      }
                      aria-label="Undo"
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M12.5 8c-2.65 0-5.05 1-6.9 2.6L3 8v6h6l-2.25-2.25A7.96 7.96 0 0 1 12.5 10c3.04 0 5.64 1.7 6.94 4.2l1.8-.9C19.6 10.2 16.3 8 12.5 8z"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="ghost icon-btn"
                      disabled={lockPlan || !redoStack.length}
                      onClick={redoMissionChange}
                      title={
                        redoStack.length
                          ? `Redo (${redoStack.length}/${UNDO_LIMIT})`
                          : 'Nothing to redo'
                      }
                      aria-label="Redo"
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M11.5 8c2.65 0 5.05 1 6.9 2.6L21 8v6h-6l2.25-2.25A7.96 7.96 0 0 0 11.5 10c-3.04 0-5.64 1.7-6.94 4.2l-1.8-.9C4.4 10.2 7.7 8 11.5 8z"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="ghost icon-btn danger"
                      onClick={requestPurgeMissions}
                      disabled={lockPlan || !missions.length}
                      title="Purge all missions"
                      aria-label="Purge all missions"
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
                        <path
                          fill="currentColor"
                          d="M6 7h12v2H6V7zm2 3h2v8H8v-8zm3 0h2v8h-2v-8zm3 0h2v8h-2v-8zM9 4h6l1 1h4v2H4V5h4l1-1z"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
                <div
                  ref={missionActionProbeRef}
                  className="mission-action-fit-probe"
                  aria-hidden
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    className="ghost mission-action-probe-btn"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                      <path
                        fill="currentColor"
                        d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z"
                      />
                    </svg>
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="ghost danger mission-action-probe-btn"
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                      <path
                        fill="currentColor"
                        d="M6 7h12v2H6V7zm2 3h2v8H8v-8zm3 0h2v8h-2v-8zm3 0h2v8h-2v-8zM9 4h6l1 1h4v2H4V5h4l1-1z"
                      />
                    </svg>
                    <span>Remove</span>
                  </button>
                </div>
              <ul
                ref={missionListRef}
                className={`mission-list${missionActionText ? ' mission-actions-use-text' : ''}`}
              >
                {missions.length === 0 && (
                  <li className="empty">No missions yet. Click Add to create one.</li>
                )}
                {missions.map((m, index) => {
                  const on = isMissionEnabled(m)
                  const finished = finishedMissionIds.has(m.id)
                  return (
                  <li
                    key={m.id}
                    className={`mission-row selected mission-row-compact${on ? '' : ' mission-row-off'}${finished ? ' mission-row-done' : ''}`}
                  >
                    <label className="mission-enable" title={on ? 'On for routing' : 'Off for routing'}>
                      <input
                        type="checkbox"
                        checked={on}
                        disabled={lockPlan}
                        onChange={() => toggleMissionEnabled(m.id)}
                        aria-label={`${on ? 'Disable' : 'Enable'} mission ${m.code}`}
                      />
                    </label>
                    <div className="mission-main">
                      <div className="mission-title-row">
                        <button
                          type="button"
                          className="mission-code"
                          onClick={() => setMissionPopupId(m.id)}
                          aria-label={`Open mission ${m.code}`}
                        >
                          {m.code}
                        </button>
                        {finished && (
                          <span className="tag mission-done-tag">Completed</span>
                        )}
                        <AutoScrollName text={m.name} />
                      </div>
                      <MissionPriorityTags
                        mission={m}
                        typeLabel={typeLabel}
                        sharedKeys={sharedMissionTagKeys}
                        onLayout={onMissionTagLayout}
                        onOpen={setMissionPopupId}
                      />
                      <p className="stops-line stops-compact">
                        <span className="lbl">In</span>
                        <StopLocationList stops={m.pickups} getName={stopPlanLabel} />
                      </p>
                      <p className="stops-line stops-compact">
                        <span className="lbl">Out</span>
                        <StopLocationList
                          stops={m.dropoffs}
                          getName={stopPlanLabel}
                        />
                      </p>
                      {[...m.pickups, ...m.dropoffs].some(
                        (s) =>
                          s.locationId.startsWith('custom-') ||
                          getLocation(s.locationId)?.unplaced,
                      ) && (
                        <p className="mission-stop-warn">
                          Unlisted stop — locate it on the map after routing
                        </p>
                      )}
                      {m.objectives.some((o) => o.loadNote?.trim()) && (
                        <p className="mission-load-note">
                          Load:{' '}
                          {m.objectives
                            .map((o) => o.loadNote?.trim())
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                    <div
                      className={`mission-actions${missionsRearrangeMode ? ' rearranging' : ''}`}
                    >
                      {missionsRearrangeMode ? (
                        <>
                          <button
                            type="button"
                            className="ghost icon-btn"
                            disabled={lockPlan || index === 0}
                            onClick={() => moveMission(m.id, -1)}
                            title="Move up"
                            aria-label={`Move ${m.code} up`}
                          >
                            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                              <path fill="currentColor" d="M7 14l5-5 5 5H7z" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className="ghost icon-btn"
                            disabled={lockPlan || index >= missions.length - 1}
                            onClick={() => moveMission(m.id, 1)}
                            title="Move down"
                            aria-label={`Move ${m.code} down`}
                          >
                            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                              <path fill="currentColor" d="M7 10l5 5 5-5H7z" />
                            </svg>
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={`ghost mission-action-btn${lockPlan ? ' is-locked' : ''}`}
                            disabled={lockPlan}
                            onClick={() => {
                              setEditingMissionId(m.id)
                              setModalStep('edit')
                            }}
                            title={lockPlan ? 'Locked' : 'Edit'}
                            aria-label={lockPlan ? `Edit ${m.code} is locked` : `Edit ${m.code}`}
                          >
                            <span className="mission-action-glyph">
                              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                                <path
                                  fill="currentColor"
                                  d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1.003 1.003 0 0 0 0-1.42l-2.34-2.34a1.003 1.003 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.84-1.82z"
                                />
                              </svg>
                              {lockPlan && <LockIcon />}
                            </span>
                            <span className="mission-action-label">Edit</span>
                          </button>
                          <button
                            type="button"
                            className={`ghost danger mission-action-btn${lockPlan ? ' is-locked' : ''}`}
                            disabled={lockPlan}
                            onClick={() => removeMission(m.id)}
                            title={lockPlan ? 'Locked' : 'Remove'}
                            aria-label={lockPlan ? `Remove ${m.code} is locked` : `Remove ${m.code}`}
                          >
                            <span className="mission-action-glyph">
                              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
                                <path
                                  fill="currentColor"
                                  d="M6 7h12v2H6V7zm2 3h2v8H8v-8zm3 0h2v8h-2v-8zm3 0h2v8h-2v-8zM9 4h6l1 1h4v2H4V5h4l1-1z"
                                />
                              </svg>
                              {lockPlan && <LockIcon />}
                            </span>
                            <span className="mission-action-label">Remove</span>
                          </button>
                        </>
                      )}
                    </div>
            </li>
                  )
                })}
          </ul>
              </div>
            ) : null}

            <div
              role="tabpanel"
              id="haul-panel-commodity"
              aria-labelledby="haul-tab-commodity"
              hidden={haulPanelCollapsed || haulSourceTab !== 'commodity'}
            >
              <PanelErrorBoundary label="Commodity hauling">
                <Suspense
                  fallback={<p className="hint">Loading commodity hauling…</p>}
                >
                  <CommodityHaulPanel
                    capacityScu={capacityScu}
                    active={
                      !haulPanelCollapsed && haulSourceTab === 'commodity'
                    }
                  />
                </Suspense>
              </PanelErrorBoundary>
            </div>
          </section>
          {planGroups.length > 0 && (
            <section className="panel plan-map-panel">
              <RouteMap
                missions={missions}
                routeGroups={planGroups}
                startId={startId}
                step={0}
                doneGroups={planDone}
                placeKey={placeKey}
                prefsKey="sc-hauling-plan-map-ui-v1"
                title="Plan map"
                className="plan-map"
              />
              <MissingPositions
                missions={missions}
                routeGroups={planGroups}
                startId={startId}
                step={0}
                placeKey={placeKey}
                readOnly={viewOnly}
                onReadings={setPlaceReadings}
              />
            </section>
          )}
        </aside>

        <div className="route-column">
          <p className="column-kicker">Route</p>
        <section className={`route-panel panel${viewOnly ? ' plan-locked' : ''}`}>
          <div className="panel-head route-summary-head">
            <div className="route-summary-title-row">
              <h2>Route summary</h2>
              {routeMissionTags.length > 0 && (
                <div className="route-mission-tags" aria-label="Missions on this route">
                  {routeMissionTags.map((tag) => {
                    const mission = missions.find((item) => item.id === tag.id)
                    if (!mission) return null
                    const state = tag.done
                      ? 'completed'
                      : tag.current
                        ? 'track for this stop'
                        : tag.next
                          ? 'track for the next stop'
                          : ''
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        className={`mission-code${tag.done ? ' is-done' : ''}${tag.here ? ' is-here' : ''}${tag.current ? ' is-current' : ''}${tag.next ? ' is-next' : ''}`}
                        onClick={() => setMissionPopupId(tag.id)}
                        aria-current={tag.current ? 'true' : undefined}
                        aria-label={`Open mission ${mission.code}${state ? `, ${state}` : ''}`}
                        title={[contractSummary(mission), state].filter(Boolean).join(' · ')}
                      >
                        {mission.code}
                      </button>
                    )
                  })}
                </div>
              )}
              <div className="route-status-tags">
                {liveRole && (
                  <span
                    className={`route-status-pill${liveConn === 'live' ? ' is-live' : ' is-wait'}${selfIsLiveHost ? ' is-hosting' : ''}`}
                    title={
                      liveRole === 'edit'
                        ? 'Hosting this haul'
                        : liveRole === 'run'
                          ? 'Loads and stops link'
                          : publicEditGranted
                            ? 'Joined with edit from host'
                            : 'Joined — view only'
                    }
                  >
                    {liveConn !== 'live'
                      ? 'Connecting…'
                      : selfIsLiveHost
                        ? 'Hosting'
                        : liveRole === 'view'
                          ? publicEditGranted
                            ? 'Joined · edit'
                            : 'Joined'
                          : liveRole === 'run'
                            ? 'Loads & stops'
                            : 'Live'}
                  </span>
                )}
                {liveRole && liveConn === 'live' && (
                  <span
                    className="route-status-pill route-party-count-pill"
                    title="Players in this party"
                  >
                    {partyCount} {partyCount === 1 ? 'player' : 'players'}
                  </span>
                )}
                {route && (
                  <span className="route-status-pill route-method-pill">
                    {route.method}
                  </span>
                )}
              </div>
            </div>
            {liveRole && partyMembers.length > 0 && (
              <div className="route-party" aria-label="Party">
                <div className="route-party-chips">
                  {partyMembers.map((member) => (
                    <span
                      key={member.key}
                      className={`route-party-chip${member.isHost ? ' is-host' : ''}${member.isYou ? ' is-you' : ''}${member.nameVerified ? ' is-verified' : ''}`}
                      title={
                        [
                          member.name,
                          member.isHost ? 'host' : '',
                          member.isYou ? 'you' : '',
                          member.nameVerified ? 'RSI verified' : '',
                          member.ids.length > 1
                            ? `${member.ids.length} devices`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      }
                    >
                      {member.name}
                      {member.ids.length > 1 ? (
                        <span
                          className="route-party-device-count"
                          title={`${member.ids.length} connected devices`}
                        >
                          [{member.ids.length}]
                        </span>
                      ) : null}
                      {member.nameVerified ? (
                        <span
                          className="route-party-verified-mark"
                          title="RSI verified"
                        >
                          RSI
                        </span>
                      ) : null}
                      {member.isHost ? (
                        <span className="route-party-host-mark">host</span>
                      ) : null}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {!route && liveRole === 'view' && (
            <p className="hint">
              {liveConn === 'live'
                ? 'Waiting for the shared route. It will show up here on its own.'
                : 'Connecting to the live route…'}
            </p>
          )}

          {!route && liveRole !== 'view' && (
            <p className="hint">
              Same locations are grouped. Each pickup lists individual crates. Amend
              actual SCU on site to re-spread remaining cargo across following pickups
              on that mission.
            </p>
          )}

          {!route && planGroups.length > 0 && (
            <>
              <RouteMap
                missions={missions}
                routeGroups={planGroups}
                startId={startId}
                step={0}
                doneGroups={planDone}
                placeKey={placeKey}
                title="Planned stops"
              />
              <MissingPositions
                missions={missions}
                routeGroups={planGroups}
                startId={startId}
                step={0}
                placeKey={placeKey}
                readOnly={viewOnly}
                onReadings={setPlaceReadings}
              />
            </>
          )}

          {route && (
            <RouteSummary
              route={route}
              missions={missions}
              startId={startId}
              capacityScu={capacityScu}
              doneGroups={doneGroups}
              doneActions={doneActions}
              rearrange={routeRearrange}
              step={routeStep}
              onStepChange={setRouteStep}
              onToggleDone={toggleRouteDone}
              onToggleKind={toggleRouteKind}
              onToggleAction={toggleRouteAction}
              onCalculateRest={calculateRest}
              onToggleRearrange={() => setRouteRearrange((v) => !v)}
              onMoveGroup={moveRemainingGroup}
              onAmendPickup={amendPickup}
              onLoadNote={setCargoLoadNote}
              readOnly={viewOnly}
              limited={liveRole === 'run'}
              onOpenMission={setMissionPopupId}
              map={
                <RouteMap
                  missions={missions}
                  routeGroups={routeGroups}
                  startId={startId}
                  step={routeStep}
                  doneGroups={doneGroups}
                  placeKey={placeKey}
                />
              }
              locate={
                <MissingPositions
                  missions={missions}
                  routeGroups={routeGroups}
                  startId={startId}
                  step={routeStep}
                  placeKey={placeKey}
                  readOnly={viewOnly}
                  onReadings={setPlaceReadings}
                  showCalculateRest={placeRestDirty}
                  onCalculateRest={calculateRestAfterPlace}
                />
              }
            />
          )}
        </section>
        </div>
      </main>

      <footer className="foot">
        Ships & commodities from{' '}
        <a href="https://uexcorp.space/" target="_blank" rel="noreferrer">
          UEX API
        </a>
        ; modular SCU from{' '}
        <a href="https://erkul.games/" target="_blank" rel="noreferrer">
          Erkul
        </a>
        {' '}
        and{' '}
        <a
          href="https://star-citizen.wiki/"
          target="_blank"
          rel="noreferrer"
        >
          Star Citizen Wiki
        </a>
        ; locations from UEX terminals + scunpacked coords. Unofficial community
        tool.
      </footer>

      {shareLinks && (
        <div
          className="modal-backdrop share-backdrop"
          role="presentation"
          onClick={() => setShareLinks(null)}
        >
          <div
            className="modal panel confirm-modal share-modal"
            role="dialog"
            aria-labelledby="share-title"
            aria-describedby="share-desc"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="share-modal-head">
              <div className="panel-head">
                <h2 id="share-title">Share</h2>
              </div>
              <p id="share-desc" className="hint share-modal-desc">
                {shareLinks.edit
                  ? 'Hosting — others join with Your name.'
                  : shareLinks.view
                    ? 'Joined their haul. Leave anytime from here.'
                    : shareLinks.run
                      ? 'On a loads-and-stops link.'
                      : 'Host with Your name, or join theirs.'}
              </p>
            </div>

            <div className="share-modal-body">
              <section
                className={`share-section share-card share-card-name${shareNameCollapsed ? ' is-collapsed' : ''}`}
                aria-labelledby="share-name-label"
              >
                <button
                  type="button"
                  className="share-card-toggle"
                  aria-expanded={!shareNameCollapsed}
                  aria-controls="share-name-body"
                  onClick={() => setShareNameCollapsed((v) => !v)}
                >
                  <h3 id="share-name-label" className="share-section-title">
                    Name
                    {rsiNameVerified ? (
                      <span
                        className="share-rsi-badge"
                        title="Verified via RSI short bio"
                      >
                        RSI verified
                      </span>
                    ) : null}
                  </h3>
                  {shareNameCollapsed &&
                  isValidViewCode(normalizeViewCode(shareDisplayName)) ? (
                    <span className="share-card-summary">
                      {normalizeViewCode(shareDisplayName)}
                    </span>
                  ) : null}
                  <span className="share-card-arrow" aria-hidden>
                    {shareNameCollapsed ? '▾' : '▴'}
                  </span>
                </button>
                {!shareNameCollapsed ? (
                  <div id="share-name-body" className="share-card-body">
                    <p className="hint share-code-hint">
                      Your RSI handle. Others join with it.
                      {!rsiNameVerified ? ' Verify with a short-bio code.' : ''}
                    </p>
                    <div className="share-field-stack">
                      <div className="share-input-copy">
                        <input
                          value={shareDisplayName}
                          spellCheck={false}
                          autoCapitalize="off"
                          autoCorrect="off"
                          maxLength={48}
                          placeholder="YourRSI_Handle"
                          disabled={hostBusy}
                          autoFocus={!shareLinks.edit && !shareLinks.view}
                          onChange={(e) => {
                            setShareDisplayName(e.target.value)
                            setShareViewCodeError('')
                          }}
                          onBlur={() => {
                            const saved = saveDisplayName(shareDisplayName)
                            shareDisplayNameRef.current = saved
                            setShareDisplayName(saved)
                            if (isValidViewCode(saved)) {
                              void publishPlayerProfile(saved)
                              playerDevicesHandle.current?.refresh()
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter') return
                            e.preventDefault()
                            if (shareLinks.edit) void applyPublicShareCode()
                            else if (!shareLinks.view && !shareLinks.run) {
                              void startHostingShare()
                            }
                          }}
                          onFocus={(e) => e.currentTarget.select()}
                        />
                        <button
                          type="button"
                          className="share-input-copy-btn"
                          disabled={
                            !isValidViewCode(normalizeViewCode(shareDisplayName))
                          }
                          aria-label="Copy Your name"
                          onClick={() => void copyShareField('name')}
                        >
                          {copiedLink === 'name' ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <div className="share-action-row">
                        {shareLinks.edit ? (
                          <button
                            type="button"
                            className="ghost"
                            disabled={hostBusy}
                            onClick={() => void applyPublicShareCode()}
                          >
                            {hostBusy ? 'Checking…' : 'Set'}
                          </button>
                        ) : null}
                        {!rsiNameVerified ? (
                          <button
                            type="button"
                            className="ghost"
                            disabled={
                              !isValidViewCode(
                                normalizeViewCode(shareDisplayName),
                              )
                            }
                            onClick={openRsiVerifyPopup}
                          >
                            Verify RSI
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {publicEditGranted ? (
                      <p className="hint share-code-hint share-uid-line">
                        Edit granted on this join
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </section>

              <section
                className={`share-section share-card share-card-devices${shareDevicesCollapsed ? ' is-collapsed' : ''}`}
                aria-labelledby="share-devices-label"
              >
                <button
                  type="button"
                  className="share-card-toggle"
                  aria-expanded={!shareDevicesCollapsed}
                  aria-controls="share-devices-body"
                  onClick={() => setShareDevicesCollapsed((v) => !v)}
                >
                  <h3 id="share-devices-label" className="share-section-title">
                    Devices
                    {hasPeerDevices ? (
                      <span className="share-card-count">
                        {playerDevices.length}
                      </span>
                    ) : null}
                  </h3>
                  {shareDevicesCollapsed ? (
                    <span className="share-card-summary">
                      {hasPeerDevices
                        ? `${playerDevices.length} linked`
                        : devicesConnected
                          ? 'Linked'
                          : 'Not linked'}
                    </span>
                  ) : null}
                  <span className="share-card-arrow" aria-hidden>
                    {shareDevicesCollapsed ? '▾' : '▴'}
                  </span>
                </button>
                {!shareDevicesCollapsed ? (
                  <div id="share-devices-body" className="share-card-body">
                    <p className="hint share-code-hint">
                      {devicesConnected
                        ? 'Same connection code on every linked device.'
                        : 'Share a code or enter one to link devices as one player.'}
                    </p>
                    {devicesConnected ? (
                      <p className="share-device-linked" role="status">
                        {hasPeerDevices
                          ? `${playerDevices.length} devices on this code`
                          : 'Linked — waiting for the other device'}
                        {linkPlayerBusy ? ' · updating Your name…' : ''}.
                      </p>
                    ) : null}
                    <div
                      className="share-device-toggle"
                      role="group"
                      aria-label="Device link"
                    >
                      <button
                        type="button"
                        className={`ghost${deviceLinkMode === 'share' ? ' is-selected' : ''}`}
                        aria-pressed={deviceLinkMode === 'share'}
                        onClick={() => {
                          setDeviceLinkMode('share')
                          setLinkPlayerError('')
                        }}
                      >
                        Share my code
                      </button>
                      <button
                        type="button"
                        className={`ghost${deviceLinkMode === 'link' ? ' is-selected' : ''}`}
                        aria-pressed={deviceLinkMode === 'link'}
                        onClick={() => {
                          setDeviceLinkMode('link')
                          setLinkPlayerError('')
                        }}
                      >
                        {devicesConnected ? 'Linked list' : 'Enter a code'}
                      </button>
                    </div>
                    <div className="share-device-panel">
                      {deviceLinkMode === 'share' ? (
                        <div className="share-field-stack">
                          <div className="share-input-copy">
                            <input
                              readOnly
                              value={playerUid}
                              spellCheck={false}
                              aria-label={
                                devicesConnected
                                  ? 'Shared connection code'
                                  : 'Your connection code'
                              }
                              onFocus={(e) => e.currentTarget.select()}
                            />
                            <button
                              type="button"
                              className="share-input-copy-btn"
                              aria-label="Copy connection code"
                              onClick={() => void copyShareField('player')}
                            >
                              {copiedLink === 'player' ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                          <label className="share-device-rename">
                            <span className="share-device-rename-label">
                              Device name
                            </span>
                            <input
                              value={deviceLabel}
                              spellCheck={false}
                              maxLength={24}
                              placeholder="Phone, PC…"
                              aria-label="Rename this device"
                              onChange={(e) => setDeviceLabel(e.target.value)}
                              onBlur={() => {
                                const saved = saveDeviceLabel(deviceLabel)
                                deviceLabelRef.current = saved
                                setDeviceLabel(saved)
                                playerDevicesHandle.current?.refresh()
                              }}
                              onKeyDown={(e) => {
                                if (e.key !== 'Enter') return
                                e.preventDefault()
                                ;(e.currentTarget as HTMLInputElement).blur()
                              }}
                            />
                          </label>
                          <p className="hint share-code-hint share-device-id-line">
                            Device id{' '}
                            <code className="share-device-id">{pageUid}</code>
                          </p>
                          <div className="share-action-row">
                            <button
                              type="button"
                              className="ghost"
                              onClick={resetDeviceIdentity}
                            >
                              Reset device id
                            </button>
                          </div>
                        </div>
                      ) : devicesConnected ? (
                        <div className="share-field-stack">
                          <ul
                            className="share-device-list"
                            aria-label="Linked devices"
                          >
                            {playerDevices.map((device) => {
                              const isYou = device.id === pageUid
                              return (
                                <li
                                  key={device.id}
                                  className={`share-device-row${isYou ? ' is-you' : ''}`}
                                >
                                  {isYou ? (
                                    <input
                                      className="share-device-rename-input"
                                      value={deviceLabel}
                                      spellCheck={false}
                                      maxLength={24}
                                      placeholder="Rename this device"
                                      aria-label="Rename this device"
                                      onChange={(e) =>
                                        setDeviceLabel(e.target.value)
                                      }
                                      onBlur={() => {
                                        const saved = saveDeviceLabel(deviceLabel)
                                        deviceLabelRef.current = saved
                                        setDeviceLabel(saved)
                                        playerDevicesHandle.current?.refresh()
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key !== 'Enter') return
                                        e.preventDefault()
                                        ;(
                                          e.currentTarget as HTMLInputElement
                                        ).blur()
                                      }}
                                    />
                                  ) : (
                                    <span className="share-device-label">
                                      {device.label || shortClientLabel(device.id)}
                                    </span>
                                  )}
                                  <code className="share-device-id">
                                    {device.id}
                                  </code>
                                </li>
                              )
                            })}
                          </ul>
                          {!hasPeerDevices ? (
                            <p className="hint share-code-hint">
                              Waiting for the other device on this code…
                            </p>
                          ) : null}
                          {playerLinked ? (
                            <div className="share-action-row">
                              <button
                                type="button"
                                className="ghost"
                                onClick={disconnectPlayerLink}
                              >
                                Disconnect
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <div className="share-field-stack">
                          <input
                            value={linkPlayerCode}
                            spellCheck={false}
                            autoCapitalize="off"
                            autoCorrect="off"
                            placeholder="Paste connection code"
                            disabled={linkPlayerBusy}
                            onChange={(e) => {
                              setLinkPlayerCode(e.target.value)
                              setLinkPlayerError('')
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return
                              e.preventDefault()
                              void linkPlayerConnection()
                            }}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                          <div className="share-action-row">
                            <button
                              type="button"
                              className="primary"
                              disabled={
                                linkPlayerBusy ||
                                !isValidPlayerCode(
                                  normalizePlayerCode(linkPlayerCode),
                                )
                              }
                              onClick={() => void linkPlayerConnection()}
                            >
                              {linkPlayerBusy ? 'Linking…' : 'Link device'}
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="share-device-error-slot" aria-live="polite">
                        {linkPlayerError ? (
                          <span className="field-error">{linkPlayerError}</span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}
              </section>

              <section
                className={`share-section share-card share-card-hosting share-section-host${shareHostingCollapsed ? ' is-collapsed' : ''}`}
                aria-labelledby="share-host-label"
              >
                <button
                  type="button"
                  className="share-card-toggle"
                  aria-expanded={!shareHostingCollapsed}
                  aria-controls="share-hosting-body"
                  onClick={() => setShareHostingCollapsed((v) => !v)}
                >
                  <h3 id="share-host-label" className="share-section-title">
                    Hosting
                    {shareLinks.edit ? (
                      <span className="share-card-count">{partyCount}</span>
                    ) : null}
                  </h3>
                  {shareHostingCollapsed ? (
                    <span className="share-card-summary">
                      {shareLinks.edit
                        ? `Live · ${partyCount} in party`
                        : shareLinks.view
                          ? 'Joined elsewhere'
                          : 'Not hosting'}
                    </span>
                  ) : null}
                  <span className="share-card-arrow" aria-hidden>
                    {shareHostingCollapsed ? '▾' : '▴'}
                  </span>
                </button>
                {!shareHostingCollapsed ? (
                  <div id="share-hosting-body" className="share-card-body">
                    {shareLinks.edit ? (
                      <>
                        <p className="hint share-code-hint">
                          Live under Your name. Set View or Edit per pilot.
                        </p>
                        <div className="share-members">
                          {partyMembers.length <= 1 ? (
                            <p className="hint share-code-hint">
                              Waiting for joiners…
                            </p>
                          ) : (
                            <ul className="share-members-list">
                              {partyMembers.map((member) => (
                                <li
                                  key={member.key}
                                  className="share-member-row"
                                >
                                  <span className="share-member-name">
                                    {member.nameIsUid ? (
                                      <code className="share-member-uid">
                                        {member.name}
                                      </code>
                                    ) : (
                                      <span className="share-member-handle">
                                        {member.name}
                                      </span>
                                    )}
                                    {member.ids.length > 1 ? (
                                      <span className="share-member-uid-sub">
                                        [{member.ids.length}]
                                      </span>
                                    ) : null}
                                    {member.nameVerified ? (
                                      <span
                                        className="share-member-uid-sub share-member-verified"
                                        title="RSI verified"
                                      >
                                        RSI
                                      </span>
                                    ) : null}
                                    {member.isHost ? (
                                      <span className="share-member-uid-sub">
                                        host
                                      </span>
                                    ) : member.isYou ? (
                                      <span className="share-member-uid-sub">
                                        you
                                      </span>
                                    ) : null}
                                  </span>
                                  {member.isHost || member.isYou ? null : (
                                    <div
                                      className="share-member-perms"
                                      role="group"
                                      aria-label={`Permission for ${member.name}`}
                                    >
                                      <label
                                        className={
                                          member.access === 'view'
                                            ? 'is-on'
                                            : undefined
                                        }
                                      >
                                        <input
                                          type="radio"
                                          name={`perm-${member.key}`}
                                          checked={member.access === 'view'}
                                          onChange={() =>
                                            applyMemberPermission(
                                              member.ids,
                                              'view',
                                              member.playerId,
                                            )
                                          }
                                        />
                                        View
                                      </label>
                                      <label
                                        className={
                                          member.access === 'edit'
                                            ? 'is-on'
                                            : undefined
                                        }
                                      >
                                        <input
                                          type="radio"
                                          name={`perm-${member.key}`}
                                          checked={member.access === 'edit'}
                                          onChange={() =>
                                            applyMemberPermission(
                                              member.ids,
                                              'edit',
                                              member.playerId,
                                            )
                                          }
                                        />
                                        Edit
                                      </label>
                                    </div>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        <label className="field share-link-field">
                          <span className="locked-label">
                            <LockIcon />
                            Public join link
                          </span>
                          <div className="share-field-stack">
                            <div className="share-input-copy">
                              <input
                                readOnly
                                value={
                                  shareLinks.view ||
                                  'Waiting for the live connection…'
                                }
                                onFocus={(e) => e.currentTarget.select()}
                              />
                              <button
                                type="button"
                                className="share-input-copy-btn"
                                disabled={!shareLinks.view}
                                aria-label="Copy public join link"
                                onClick={() => void copyShareField('view')}
                              >
                                {copiedLink === 'view' ? 'Copied' : 'Copy'}
                              </button>
                            </div>
                            <div className="share-action-row">
                              <button
                                type="button"
                                className="ghost danger"
                                onClick={stopHostingShare}
                              >
                                Stop hosting
                              </button>
                            </div>
                          </div>
                        </label>
                      </>
                    ) : (
                      <>
                        <p className="hint share-code-hint">
                          {shareLinks.view
                            ? 'You are joined to someone else’s haul.'
                            : 'Host a live haul others can join with Your name.'}
                        </p>
                        {!shareLinks.view && !shareLinks.run ? (
                          <div className="share-action-row">
                            <button
                              type="button"
                              className="primary"
                              disabled={hostBusy}
                              onClick={() => void startHostingShare()}
                            >
                              {hostBusy ? 'Checking…' : 'Host'}
                            </button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
              </section>

              {!shareLinks.edit && (
                <section
                  className={`share-section share-card share-card-join share-section-join${shareJoinCollapsed ? ' is-collapsed' : ''}`}
                  aria-labelledby="share-join-label"
                >
                  <button
                    type="button"
                    className="share-card-toggle"
                    aria-expanded={!shareJoinCollapsed}
                    aria-controls="share-join-body"
                    onClick={() => setShareJoinCollapsed((v) => !v)}
                  >
                    <h3 id="share-join-label" className="share-section-title">
                      Join
                    </h3>
                    {shareJoinCollapsed ? (
                      <span className="share-card-summary">
                        {shareLinks.view
                          ? normalizeViewCode(shareJoinCode) || 'Joined'
                          : 'Not joined'}
                      </span>
                    ) : null}
                    <span className="share-card-arrow" aria-hidden>
                      {shareJoinCollapsed ? '▾' : '▴'}
                    </span>
                  </button>
                  {!shareJoinCollapsed ? (
                    <div id="share-join-body" className="share-card-body">
                      <p className="hint share-code-hint">
                        Enter their Your name to follow their haul.
                      </p>
                      <div className="share-field-stack">
                        <div className="share-input-copy">
                          <input
                            value={shareJoinCode}
                            spellCheck={false}
                            autoCapitalize="off"
                            autoCorrect="off"
                            placeholder="TheirName_01"
                            onChange={(e) => {
                              setShareJoinCode(e.target.value)
                              setShareViewCodeError('')
                            }}
                            onBlur={() => {
                              const normalized = normalizeViewCode(shareJoinCode)
                              if (isValidViewCode(normalized)) {
                                saveJoinViewCode(normalized)
                                setShareJoinCode(normalized)
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return
                              e.preventDefault()
                              joinWithPublicCode()
                            }}
                            onFocus={(e) => e.currentTarget.select()}
                          />
                          <button
                            type="button"
                            className="share-input-copy-btn"
                            disabled={
                              !isValidViewCode(normalizeViewCode(shareJoinCode))
                            }
                            aria-label="Copy join name"
                            onClick={() => void copyShareField('join')}
                          >
                            {copiedLink === 'join' ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                        <div className="share-action-row">
                          <button
                            type="button"
                            className="primary"
                            onClick={joinWithPublicCode}
                          >
                            Join
                          </button>
                        </div>
                      </div>
                      {shareLinks.view ? (
                        <div className="share-subblock">
                          <label className="field share-link-field">
                            <span className="locked-label">
                              <LockIcon />
                              Joined link
                            </span>
                            <div className="share-field-stack">
                              <div className="share-input-copy">
                                <input
                                  readOnly
                                  value={shareLinks.view}
                                  onFocus={(e) => e.currentTarget.select()}
                                />
                                <button
                                  type="button"
                                  className="share-input-copy-btn"
                                  aria-label="Copy joined link"
                                  onClick={() => void copyShareField('view')}
                                >
                                  {copiedLink === 'view' ? 'Copied' : 'Copy'}
                                </button>
                              </div>
                              <div className="share-action-row">
                                <button
                                  type="button"
                                  className="ghost danger"
                                  onClick={leaveLiveShare}
                                >
                                  Leave
                                </button>
                              </div>
                            </div>
                          </label>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              )}

              {shareLinks.run && (
                <label className="field share-link-field share-section">
                  <span>Loads and stops</span>
                  <div className="share-field-stack">
                    <div className="share-input-copy">
                      <input
                        readOnly
                        value={shareLinks.run}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className="share-input-copy-btn"
                        aria-label="Copy loads and stops link"
                        onClick={() => void copyShareField('run')}
                      >
                        {copiedLink === 'run' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                </label>
              )}

              {shareViewCodeError && (
                <span className="field-error">{shareViewCodeError}</span>
              )}
            </div>

            <div className="share-modal-foot">
              <button
                type="button"
                className="primary share-close-btn"
                onClick={() => setShareLinks(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {rsiVerifyOpen && (
        <div
          className="modal-backdrop share-rsi-backdrop"
          role="presentation"
          onClick={closeRsiVerifyPopup}
        >
          <div
            className="modal panel confirm-modal share-rsi-modal"
            role="dialog"
            aria-labelledby="rsi-verify-title"
            aria-describedby="rsi-verify-desc"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-head">
              <h2 id="rsi-verify-title">Verify RSI</h2>
            </div>
            <p id="rsi-verify-desc" className="hint">
              Paste this code into your RSI short bio for{' '}
              <strong>{normalizeViewCode(shareDisplayName)}</strong>, save on
              RSI, then check.
            </p>
            <div className="share-field-stack">
              {rsiVerify?.code ? (
                <div className="share-input-copy">
                  <input
                    readOnly
                    value={rsiVerify.code}
                    aria-label="RSI verification code"
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <button
                    type="button"
                    className="share-input-copy-btn"
                    aria-label="Copy RSI verification code"
                    onClick={async () => {
                      if (!rsiVerify?.code) return
                      try {
                        await navigator.clipboard.writeText(rsiVerify.code)
                        setCopiedLink('rsi')
                      } catch {
                        setCopiedLink('')
                      }
                    }}
                  >
                    {copiedLink === 'rsi' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              ) : null}
              <div className="share-rsi-links">
                <a
                  href={rsiAccountProfileUrl()}
                  target="_blank"
                  rel="noreferrer"
                >
                  Edit RSI bio
                </a>
                {isValidViewCode(normalizeViewCode(shareDisplayName)) ? (
                  <a
                    href={rsiCitizenUrl(normalizeViewCode(shareDisplayName))}
                    target="_blank"
                    rel="noreferrer"
                  >
                    View profile
                  </a>
                ) : null}
              </div>
              <div className="share-device-error-slot" aria-live="polite">
                {rsiVerifyMessage ? (
                  <span className="field-error">{rsiVerifyMessage}</span>
                ) : null}
              </div>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                disabled={rsiVerifyBusy}
                onClick={closeRsiVerifyPopup}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ghost"
                disabled={rsiVerifyBusy}
                onClick={refreshRsiVerifyCode}
              >
                New code
              </button>
              <button
                type="button"
                className="primary"
                disabled={rsiVerifyBusy || !rsiVerify?.code}
                onClick={() => void checkRsiVerification()}
              >
                {rsiVerifyBusy ? 'Checking…' : 'Check bio'}
              </button>
            </div>
          </div>
        </div>
      )}

      {purgeConfirmOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setPurgeConfirmOpen(false)}
        >
          <div
            className="modal panel confirm-modal"
            role="alertdialog"
            aria-labelledby="purge-confirm-title"
            aria-describedby="purge-confirm-desc"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-head">
              <h2 id="purge-confirm-title">Purge missions?</h2>
            </div>
            <p id="purge-confirm-desc" className="hint">
              Remove all {missions.length} mission{missions.length === 1 ? '' : 's'}? This
              can be undone.
            </p>
            <div className="modal-actions">
              <button type="button" className="ghost" onClick={() => setPurgeConfirmOpen(false)}>
                Cancel
              </button>
              <button type="button" className="primary danger" onClick={confirmPurgeMissions}>
                Purge all
              </button>
            </div>
          </div>
        </div>
      )}

      {restHere && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setRestHere(null)}
        >
          <div
            className="modal panel confirm-modal"
            role="dialog"
            aria-labelledby="rest-here-title"
            aria-describedby="rest-here-desc"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-head">
              <h2 id="rest-here-title">Where are you now?</h2>
            </div>
            <p id="rest-here-desc" className="hint">
              A done stop is not before the current step. Pick the done location you
              are at. The rest of the route starts there.
            </p>
            <div className="rest-here-options">
              {restHere.options.map((option) => (
                <label key={option.locationId}>
                  <input
                    type="radio"
                    name="rest-here"
                    value={option.locationId}
                    checked={restHere.selectedId === option.locationId}
                    onChange={() =>
                      setRestHere((prev) =>
                        prev ? { ...prev, selectedId: option.locationId } : prev,
                      )
                    }
                  />
                  <span>{option.name}</span>
                </label>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="ghost" onClick={() => setRestHere(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => finishCalculateRest(restHere.currentStep, restHere.selectedId)}
              >
                Calculate rest
              </button>
            </div>
          </div>
        </div>
      )}

      {!modalStep &&
        missions
          .filter((m) => m.id === missionPopupId)
          .map((m) => (
            <MissionPopup
              key={m.id}
              mission={m}
              groups={routeGroups}
              doneActions={doneActions}
              completed={finishedMissionIds.has(m.id)}
              readOnly={viewOnly}
              canEdit={!lockPlan}
              onToggleAction={toggleRouteAction}
              onEdit={() => {
                closeMissionPopup()
                setEditingMissionId(m.id)
                setModalStep('edit')
              }}
              onClose={closeMissionPopup}
            />
          ))}

      {modalStep && (
        <MissionModal
          step={modalStep}
          mission={editingMission}
          missions={missions}
          locations={getAllLocations()}
          commodities={catalog.commodities}
          givers={catalog.givers}
          missionNames={catalog.missionNames}
          draftHaul={draftHaul}
          draft={draft}
          onDraftHaul={setDraftHaul}
          onDraft={setDraft}
          onAddManual={addMission}
          onSaveEdit={saveMission}
          ocrFormKey={ocrFormKey}
          ocrItems={ocrPending?.items ?? []}
          ocrIndex={ocrPending?.index ?? 0}
          onOcrIndex={selectOcrIndex}
          ocrFillMission={ocrFillMission}
          ocrBusy={ocrBusy}
          ocrProgress={ocrProgress}
          ocrStatus={ocrStatus}
          batchTotal={ocrPending?.batchTotal ?? 0}
          batchDone={ocrPending?.batchDone ?? 0}
          pasteOpen={pasteOpen}
          pasteText={pasteText}
          onPasteOpen={setPasteOpen}
          onPasteText={setPasteText}
          onImportPaste={importPastedText}
          onBrowse={() => fileRef.current?.click()}
          onDropFiles={(files) => {
            void runOcrFiles(files, {
              applyToMissionId:
                modalStep === 'edit' && editingMissionId ? editingMissionId : null,
            })
          }}
          onReplaceImage={replaceOcrCurrentImage}
          onRescan={rescanOcrPending}
          onAddAll={addOcrAll}
          onAddDemo={fillDraftFromDemo}
          onClose={dismissModal}
        />
      )}
    </div>
  )
}

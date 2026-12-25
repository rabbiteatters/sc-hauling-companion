import type { ShareSnapshot } from './share'

const BROKER = 'wss://broker.hivemq.com:8884/mqtt'
const ROOM_KEY = 'sc-hauling-live-room'
const ORIGIN_KEY = 'sc-hauling-live-origin'
const CLIENT_KEY = 'sc-hauling-live-client'
const PLAYER_KEY = 'sc-hauling-live-player'
/** Original device connection code — never overwritten by Link. */
const PLAYER_HOME_KEY = 'sc-hauling-live-player-home'
/** Friendly label for this device in the Devices list. */
const DEVICE_LABEL_KEY = 'sc-hauling-live-device-label'
const DISPLAY_KEY = 'sc-hauling-live-display-name'
/** Your name = host SC command name. */
const VIEW_CODE_KEY = 'sc-hauling-live-sc-name'
/** Separate: last haul SC command name used to join someone else. */
const JOIN_CODE_KEY = 'sc-hauling-live-join-code'
/** Secret room / write / run keys — long random tokens. */
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const KEY_TOKEN = '([A-Za-z0-9_-]{8,64})'
/**
 * Public view-only code — SC command-style name:
 * starts with a letter, then letters/digits/_/- (3–48 chars total).
 */
export const VIEW_CODE_RE = /^[A-Za-z][A-Za-z0-9_-]{2,47}$/
const VIEW_TOKEN = '([A-Za-z][A-Za-z0-9_-]{2,47})'
const PRESENCE_STALE_MS = 70_000
/** Host claim older than this is treated as abandoned (another host may take the name). */
export const HOST_CLAIM_STALE_MS = 90_000

export type LiveRole = 'edit' | 'run' | 'view'
export type LiveConnection = 'connecting' | 'live' | 'offline'
export type MemberAccess = 'view' | 'edit'

export type LiveRoom = {
  roomId: string
  viewId: string
  writeKey: string
  runKey: string
  /** Per-joiner access keyed by live client id. */
  memberAccess?: Record<string, MemberAccess>
}

/** Keys handed to a joiner when the host grants edit. */
export type PublicGrant = {
  access: MemberAccess
  roomId?: string
  writeKey?: string
}

export type LiveMember = {
  id: string
  /** Shared connection code — same value on linked devices = same player. */
  playerId: string
  name: string
  /** True when the display name was auto-filled from the UID. */
  nameIsUid: boolean
  /** RSI short-bio ownership check passed for this name. */
  nameVerified?: boolean
  /** True when this client is the live host for the SC command name. */
  isHost: boolean
  access: MemberAccess
  updated: number
}

export type LiveStatusMeta = {
  viewId?: string
  runKey?: string
  /** Grant for this client (from host grants map). */
  grant?: PublicGrant
  /** True when this envelope included a grants map (view-topic permission sync). */
  hasGrants?: boolean
}

/** Short label from a client UID for host lists. */
export function shortClientLabel(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || id.slice(0, 8)
}

export type LiveAccess =
  | { role: 'edit'; roomId: string; writeKey: string }
  | { role: 'run'; roomId: string; runKey: string }
  | { role: 'view'; viewId: string }

type Envelope = {
  v: 1
  updated: number
  from?: string
  view?: string
  run?: string
  /** @deprecated global grant — prefer grants[clientId] */
  grant?: PublicGrant
  /** Per-client grants keyed by live client id. */
  grants?: Record<string, PublicGrant>
  snap: ShareSnapshot
}

type PresenceEnvelope = {
  v: 1
  kind: 'presence'
  from: string
  /** Connection code shared across this player's devices. */
  playerId?: string
  name: string
  /** When true, `name` is just the UID label — joiner has not set a personal name. */
  nameIsUid?: boolean
  /** RSI short-bio ownership check passed for this name. */
  nameVerified?: boolean
  /** Origin host for this SC command name. */
  isHost?: boolean
  updated: number
}

/** Retained lock on a public SC command name — only one live host per name. */
type HostClaimEnvelope = {
  v: 1
  kind: 'host'
  roomId: string
  from: string
  updated: number
}

export type ViewHostClaim = {
  roomId: string
  from: string
  updated: number
}

export function liveAccessFromHash(
  hash = typeof location === 'undefined' ? '' : location.hash,
): LiveAccess | null {
  const edit = new RegExp(`^#(?:e|edit)\\.${KEY_TOKEN}\\.${KEY_TOKEN}$`).exec(hash)
  if (edit) return { role: 'edit', roomId: edit[1], writeKey: edit[2] }
  const run = new RegExp(`^#(?:s|run)\\.${KEY_TOKEN}\\.${KEY_TOKEN}$`).exec(hash)
  if (run) return { role: 'run', roomId: run[1], runKey: run[2] }
  const view = new RegExp(`^#(?:v|view)\\.${VIEW_TOKEN}$`).exec(hash)
  if (view) return { role: 'view', viewId: view[1] }
  return null
}

/** Turn free text into an SC command-style public share code, or '' if empty. */
export function normalizeViewCode(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '')
  if (!cleaned) return ''
  const withLetter = /^[A-Za-z]/.test(cleaned) ? cleaned : `H_${cleaned}`
  return withLetter.slice(0, 48)
}

export function isValidViewCode(code: string): boolean {
  return VIEW_CODE_RE.test(code)
}

/** Your name / host SC command name. */
export function loadPreferredViewCode(): string {
  try {
    const normalized = normalizeViewCode(localStorage.getItem(VIEW_CODE_KEY) || '')
    return isValidViewCode(normalized) ? normalized : ''
  } catch {
    return ''
  }
}

/** Remember your host SC command name (linked to Your name). */
export function savePreferredViewCode(code: string): string {
  const normalized = normalizeViewCode(code)
  if (!isValidViewCode(normalized)) return ''
  try {
    localStorage.setItem(VIEW_CODE_KEY, normalized)
  } catch {
    // Private mode can block storage; callers still keep in-memory state.
  }
  return normalized
}

/** Last join-target SC command name (someone else’s haul). */
export function loadJoinViewCode(): string {
  try {
    const normalized = normalizeViewCode(localStorage.getItem(JOIN_CODE_KEY) || '')
    return isValidViewCode(normalized) ? normalized : ''
  } catch {
    return ''
  }
}

export function saveJoinViewCode(code: string): string {
  const normalized = normalizeViewCode(code)
  if (!isValidViewCode(normalized)) return ''
  try {
    localStorage.setItem(JOIN_CODE_KEY, normalized)
  } catch {
    // Private mode can block storage.
  }
  return normalized
}

/** Joiner / host display label (1–32 chars). Prefer SC-command style. */
export function normalizeDisplayName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, 32)
}

export function isValidDisplayName(name: string): boolean {
  return normalizeDisplayName(name).length >= 1
}

/**
 * Your name is the host SC command name when valid.
 * Keeps display-name storage and preferred view code in sync.
 */
export function loadDisplayName(): string {
  try {
    const preferred = loadPreferredViewCode()
    if (preferred) return preferred
    const legacy = normalizeDisplayName(sessionStorage.getItem(DISPLAY_KEY) || '')
    const asCode = normalizeViewCode(legacy)
    if (isValidViewCode(asCode)) {
      savePreferredViewCode(asCode)
      return asCode
    }
    return legacy
  } catch {
    return loadPreferredViewCode()
  }
}

export function saveDisplayName(name: string): string {
  const asCode = normalizeViewCode(name)
  if (isValidViewCode(asCode)) {
    savePreferredViewCode(asCode)
    try {
      sessionStorage.setItem(DISPLAY_KEY, asCode)
    } catch {
      // Private mode can block storage.
    }
    return asCode
  }
  const normalized = normalizeDisplayName(name)
  try {
    if (normalized) sessionStorage.setItem(DISPLAY_KEY, normalized)
    else sessionStorage.removeItem(DISPLAY_KEY)
  } catch {
    // Private mode can block storage.
  }
  return normalized
}

function pageUrl(hash: string): string {
  const url = new URL(import.meta.env.BASE_URL || '/', location.origin)
  url.hash = hash
  return url.href
}

export function editShareUrl(room: { roomId: string; writeKey: string }): string {
  return pageUrl(`e.${room.roomId}.${room.writeKey}`)
}

export function runShareUrl(room: { roomId: string; runKey: string }): string {
  return pageUrl(`s.${room.roomId}.${room.runKey}`)
}

export function viewShareUrl(viewId: string): string {
  return pageUrl(`v.${viewId}`)
}

export function liveSnapKey(snap: ShareSnapshot): string {
  return JSON.stringify({
    capacityMode: snap.capacityMode,
    shipId: snap.shipId,
    customScu: snap.customScu,
    capacityScu: snap.capacityScu,
    startId: snap.startId,
    missions: snap.missions,
    route: snap.route,
    done: [...snap.done].sort((a, b) => a - b),
    actions: [...(snap.actions ?? [])].sort(),
    step: snap.step,
  })
}

export function isValidPlayerCode(code: string): boolean {
  return ID_RE.test(code.trim())
}

export function normalizePlayerCode(raw: string): string {
  return raw.trim().replace(/\s+/g, '')
}

function rememberHomePlayerId(id: string) {
  try {
    if (!localStorage.getItem(PLAYER_HOME_KEY) && ID_RE.test(id)) {
      localStorage.setItem(PLAYER_HOME_KEY, id)
    }
  } catch {
    try {
      if (!sessionStorage.getItem(PLAYER_HOME_KEY) && ID_RE.test(id)) {
        sessionStorage.setItem(PLAYER_HOME_KEY, id)
      }
    } catch {
      // ignore
    }
  }
}

/**
 * Stable connection code for this player — share to another device to count as
 * the same party user. Independent of per-device MQTT client id.
 */
export function livePlayerId(): string {
  try {
    const existing = localStorage.getItem(PLAYER_KEY)
    if (existing && ID_RE.test(existing)) {
      rememberHomePlayerId(existing)
      return existing
    }
    const legacy = localStorage.getItem(CLIENT_KEY)
    if (legacy && ID_RE.test(legacy)) {
      localStorage.setItem(PLAYER_KEY, legacy)
      rememberHomePlayerId(legacy)
      return legacy
    }
    const id = newRoomId()
    localStorage.setItem(PLAYER_KEY, id)
    rememberHomePlayerId(id)
    return id
  } catch {
    try {
      const existing = sessionStorage.getItem(PLAYER_KEY)
      if (existing && ID_RE.test(existing)) {
        rememberHomePlayerId(existing)
        return existing
      }
      const id = newRoomId()
      sessionStorage.setItem(PLAYER_KEY, id)
      rememberHomePlayerId(id)
      return id
    } catch {
      return newRoomId()
    }
  }
}

/** This device’s original connection code (before any Link). */
export function liveHomePlayerId(): string {
  try {
    const home = localStorage.getItem(PLAYER_HOME_KEY)
    if (home && ID_RE.test(home)) return home
  } catch {
    try {
      const home = sessionStorage.getItem(PLAYER_HOME_KEY)
      if (home && ID_RE.test(home)) return home
    } catch {
      // ignore
    }
  }
  const id = livePlayerId()
  rememberHomePlayerId(id)
  return id
}

/** True when this device adopted another device’s connection code. */
export function isPlayerLinked(): boolean {
  try {
    return livePlayerId() !== liveHomePlayerId()
  } catch {
    return false
  }
}

/** Adopt a shared connection code so this device counts as that player. */
export function savePlayerId(code: string): string {
  const normalized = normalizePlayerCode(code)
  if (!isValidPlayerCode(normalized)) return ''
  // Ensure home id exists before overwriting the active code.
  liveHomePlayerId()
  try {
    localStorage.setItem(PLAYER_KEY, normalized)
  } catch {
    try {
      sessionStorage.setItem(PLAYER_KEY, normalized)
    } catch {
      // Private mode can block storage.
    }
  }
  return normalized
}

function persistId(key: string, id: string) {
  try {
    localStorage.setItem(key, id)
  } catch {
    try {
      sessionStorage.setItem(key, id)
    } catch {
      // Private mode can block storage.
    }
  }
}

/**
 * Restore this device’s own connection code (unlink), or mint a fresh code
 * when already on the home id.
 */
export function resetPlayerId(): string {
  const home = liveHomePlayerId()
  if (isPlayerLinked()) {
    persistId(PLAYER_KEY, home)
    return home
  }
  const id = newRoomId()
  persistId(PLAYER_KEY, id)
  persistId(PLAYER_HOME_KEY, id)
  return id
}

/** Mint a new per-device id (presence / Devices list). */
export function resetLiveClientId(): string {
  const id = newRoomId()
  persistId(CLIENT_KEY, id)
  return id
}

export function normalizeDeviceLabel(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, 24)
}

export function isValidDeviceLabel(label: string): boolean {
  return label.length >= 1 && label.length <= 24
}

export function loadDeviceLabel(): string {
  try {
    const saved = normalizeDeviceLabel(localStorage.getItem(DEVICE_LABEL_KEY) || '')
    if (isValidDeviceLabel(saved)) return saved
  } catch {
    try {
      const saved = normalizeDeviceLabel(sessionStorage.getItem(DEVICE_LABEL_KEY) || '')
      if (isValidDeviceLabel(saved)) return saved
    } catch {
      // ignore
    }
  }
  return ''
}

export function saveDeviceLabel(raw: string): string {
  const label = normalizeDeviceLabel(raw)
  if (!isValidDeviceLabel(label)) {
    try {
      localStorage.removeItem(DEVICE_LABEL_KEY)
    } catch {
      try {
        sessionStorage.removeItem(DEVICE_LABEL_KEY)
      } catch {
        // ignore
      }
    }
    return ''
  }
  persistId(DEVICE_LABEL_KEY, label)
  return label
}

function playerProfileTopic(playerId: string): string {
  return `sc-hauling/v1/p/${playerId}/profile`
}

type PlayerProfileEnvelope = {
  v: 1
  kind: 'profile'
  playerId: string
  name: string
  updated: number
}

/** Publish this player’s SC command name for devices that link the connection code. */
export function publishPlayerProfile(name: string, playerId = livePlayerId()): Promise<void> {
  const id = normalizePlayerCode(playerId)
  const code = normalizeViewCode(name)
  if (!isValidPlayerCode(id) || !isValidViewCode(code)) return Promise.resolve()

  return new Promise((resolve) => {
    let settled = false
    let socket: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const parser = new FrameParser()
    let chain = Promise.resolve()

    const finish = () => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        socket?.close()
      } catch {
        // ignore
      }
      socket = null
      resolve()
    }

    timer = setTimeout(finish, 2500)

    try {
      const ws = new WebSocket(BROKER, ['mqtt'])
      ws.binaryType = 'arraybuffer'
      socket = ws
      ws.onopen = () => {
        if (settled || socket !== ws) return
        ws.send(wire(connectPacket(`schpp${Math.random().toString(36).slice(2, 8)}`)))
      }
      ws.onmessage = (ev) => {
        chain = chain
          .then(async () => {
            if (settled || socket !== ws) return
            parser.push(await toBytes(ev.data))
            for (const frame of parser.drain()) {
              if (frame.type === 0x20) {
                const ack = frame.body[1] ?? 0xff
                if (ack !== 0) {
                  finish()
                  return
                }
                const body = new TextEncoder().encode(
                  JSON.stringify({
                    v: 1,
                    kind: 'profile',
                    playerId: id,
                    name: code,
                    updated: Date.now(),
                  } satisfies PlayerProfileEnvelope),
                )
                ws.send(wire(publishPacket(playerProfileTopic(id), body, true)))
                // Give the broker a moment to accept the retained publish.
                setTimeout(finish, 250)
                return
              }
            }
          })
          .catch(() => finish())
      }
      ws.onerror = () => finish()
      ws.onclose = () => finish()
    } catch {
      finish()
    }
  })
}

/** Read the SC command name published for a connection code. */
export function probePlayerProfile(
  playerId: string,
  options?: { timeoutMs?: number },
): Promise<string | null> {
  const id = normalizePlayerCode(playerId)
  if (!isValidPlayerCode(id)) return Promise.resolve(null)
  const timeoutMs = options?.timeoutMs ?? 4500

  return new Promise((resolve) => {
    let settled = false
    let socket: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const parser = new FrameParser()
    let chain = Promise.resolve()

    const finish = (name: string | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        socket?.close()
      } catch {
        // ignore
      }
      socket = null
      resolve(name)
    }

    timer = setTimeout(() => finish(null), timeoutMs)

    try {
      const ws = new WebSocket(BROKER, ['mqtt'])
      ws.binaryType = 'arraybuffer'
      socket = ws
      ws.onopen = () => {
        if (settled || socket !== ws) return
        ws.send(wire(connectPacket(`schpr${Math.random().toString(36).slice(2, 8)}`)))
      }
      ws.onmessage = (ev) => {
        chain = chain
          .then(async () => {
            if (settled || socket !== ws) return
            parser.push(await toBytes(ev.data))
            for (const frame of parser.drain()) {
              if (frame.type === 0x20) {
                const ack = frame.body[1] ?? 0xff
                if (ack !== 0) {
                  finish(null)
                  return
                }
                ws.send(wire(subscribePacket(playerProfileTopic(id))))
              } else if ((frame.type & 0xf0) === 0x30) {
                if (frame.body.length < 2) continue
                const topicLen = (frame.body[0] << 8) | frame.body[1]
                if (frame.body.length < 2 + topicLen) continue
                const topicName = new TextDecoder().decode(
                  frame.body.subarray(2, 2 + topicLen),
                )
                if (topicName !== playerProfileTopic(id)) continue
                const payload = frame.body.subarray(2 + topicLen)
                if (!payload.length) {
                  finish(null)
                  return
                }
                let msg: PlayerProfileEnvelope
                try {
                  msg = JSON.parse(new TextDecoder().decode(payload)) as PlayerProfileEnvelope
                } catch {
                  continue
                }
                if (!msg || msg.v !== 1 || msg.kind !== 'profile') continue
                const name = normalizeViewCode(msg.name || '')
                finish(isValidViewCode(name) ? name : null)
                return
              }
            }
          })
          .catch(() => finish(null))
      }
      ws.onerror = () => finish(null)
      ws.onclose = () => {
        if (!settled) finish(null)
      }
    } catch {
      finish(null)
    }
  })
}

export type PlayerDevice = {
  id: string
  /** SC command name announced by this device, when set. */
  name?: string
  /** Friendly device label (rename). */
  label?: string
  updated: number
}

type PlayerDeviceEnvelope = {
  v: 1
  kind: 'device'
  playerId: string
  clientId: string
  name?: string
  label?: string
  updated: number
}

function playerDeviceTopic(playerId: string, clientId: string): string {
  return `sc-hauling/v1/p/${playerId}/dev/${clientId}`
}

function playerDeviceWildcard(playerId: string): string {
  return `sc-hauling/v1/p/${playerId}/dev/+`
}

/**
 * Announce this device under a connection code and watch sibling devices.
 * Used so linked phones/PCs share one code and can list each other’s ids.
 */
export function startPlayerDevices(options: {
  playerId: string
  clientId: string
  getDisplayName?: () => string
  getDeviceLabel?: () => string
  onDevices?: (devices: PlayerDevice[]) => void
  onConnection?: (state: LiveConnection) => void
}): { close: () => void; refresh: () => void } {
  const playerId = normalizePlayerCode(options.playerId)
  const clientId = options.clientId.trim()
  if (!isValidPlayerCode(playerId) || !ID_RE.test(clientId)) {
    options.onDevices?.([{ id: clientId || 'local', updated: Date.now() }])
    return { close: () => {}, refresh: () => {} }
  }

  let closed = false
  let socket: WebSocket | null = null
  let connack = false
  let attempt = 0
  let ping: ReturnType<typeof setInterval> | null = null
  let beat: ReturnType<typeof setInterval> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let chain = Promise.resolve()
  const parser = new FrameParser()
  const devices = new Map<string, PlayerDevice>()

  const resolveName = () => {
    const raw = normalizeViewCode(options.getDisplayName?.() || '')
    return isValidViewCode(raw) ? raw : ''
  }

  const resolveLabel = () => {
    const raw = normalizeDeviceLabel(options.getDeviceLabel?.() || '')
    return isValidDeviceLabel(raw) ? raw : ''
  }

  const emit = () => {
    options.onDevices?.(
      [...devices.values()].sort((a, b) => a.id.localeCompare(b.id)),
    )
  }

  const publishSelf = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return
    const name = resolveName()
    const label = resolveLabel()
    const body = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        kind: 'device',
        playerId,
        clientId,
        ...(name ? { name } : {}),
        ...(label ? { label } : {}),
        updated: Date.now(),
      } satisfies PlayerDeviceEnvelope),
    )
    socket.send(wire(publishPacket(playerDeviceTopic(playerId, clientId), body, true)))
    devices.set(clientId, {
      id: clientId,
      ...(name ? { name } : {}),
      ...(label ? { label } : {}),
      updated: Date.now(),
    })
    emit()
  }

  const clearSelf = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return
    socket.send(
      wire(publishPacket(playerDeviceTopic(playerId, clientId), new Uint8Array(), true)),
    )
  }

  const stopTimers = () => {
    if (ping) clearInterval(ping)
    if (beat) clearInterval(beat)
    if (retry) clearTimeout(retry)
    ping = null
    beat = null
    retry = null
  }

  const connect = () => {
    if (closed) return
    stopTimers()
    connack = false
    try {
      socket?.close()
    } catch {
      // ignore
    }
    socket = null
    options.onConnection?.('connecting')

    try {
      const ws = new WebSocket(BROKER, ['mqtt'])
      ws.binaryType = 'arraybuffer'
      socket = ws
      ws.onopen = () => {
        if (closed || socket !== ws) return
        ws.send(wire(connectPacket(`schdv${Math.random().toString(36).slice(2, 8)}`)))
      }
      ws.onmessage = (ev) => {
        chain = chain
          .then(async () => {
            if (closed || socket !== ws) return
            parser.push(await toBytes(ev.data))
            for (const frame of parser.drain()) {
              if (frame.type === 0x20) {
                const ack = frame.body[1] ?? 0xff
                if (ack !== 0) {
                  options.onConnection?.('offline')
                  ws.close()
                  return
                }
                connack = true
                attempt = 0
                options.onConnection?.('live')
                ws.send(wire(subscribePacket(playerDeviceWildcard(playerId))))
                publishSelf()
                ping = setInterval(() => {
                  if (!socket || socket.readyState !== WebSocket.OPEN) return
                  socket.send(wire(packet(0xc0, new Uint8Array())))
                }, 25000)
                beat = setInterval(publishSelf, 20000)
              } else if ((frame.type & 0xf0) === 0x30) {
                if (frame.body.length < 2) continue
                const topicLen = (frame.body[0] << 8) | frame.body[1]
                if (frame.body.length < 2 + topicLen) continue
                const topicName = new TextDecoder().decode(
                  frame.body.subarray(2, 2 + topicLen),
                )
                const prefix = `sc-hauling/v1/p/${playerId}/dev/`
                if (!topicName.startsWith(prefix)) continue
                const id = topicName.slice(prefix.length)
                if (!ID_RE.test(id)) continue
                const payload = frame.body.subarray(2 + topicLen)
                if (!payload.length) {
                  devices.delete(id)
                  emit()
                  continue
                }
                let msg: PlayerDeviceEnvelope
                try {
                  msg = JSON.parse(
                    new TextDecoder().decode(payload),
                  ) as PlayerDeviceEnvelope
                } catch {
                  continue
                }
                if (!msg || msg.v !== 1 || msg.kind !== 'device') continue
                const deviceId =
                  msg.clientId && ID_RE.test(msg.clientId) ? msg.clientId : id
                const peerName = normalizeViewCode(msg.name || '')
                const peerLabel = normalizeDeviceLabel(msg.label || '')
                devices.set(deviceId, {
                  id: deviceId,
                  ...(isValidViewCode(peerName) ? { name: peerName } : {}),
                  ...(isValidDeviceLabel(peerLabel) ? { label: peerLabel } : {}),
                  updated: typeof msg.updated === 'number' ? msg.updated : Date.now(),
                })
                emit()
              }
            }
          })
          .catch(() => {})
      }
      ws.onerror = () => {
        options.onConnection?.('offline')
      }
      ws.onclose = () => {
        connack = false
        stopTimers()
        if (closed) return
        options.onConnection?.('offline')
        attempt += 1
        const delay = Math.min(8000, 600 * 2 ** Math.min(attempt, 4))
        retry = setTimeout(connect, delay)
      }
    } catch {
      options.onConnection?.('offline')
      attempt += 1
      retry = setTimeout(connect, 2000)
    }
  }

  // Always include this device immediately while MQTT connects.
  {
    const name = resolveName()
    const label = resolveLabel()
    devices.set(clientId, {
      id: clientId,
      ...(name ? { name } : {}),
      ...(label ? { label } : {}),
      updated: Date.now(),
    })
  }
  emit()
  connect()

  return {
    refresh: () => {
      if (!closed) publishSelf()
    },
    close: () => {
      if (closed) return
      closed = true
      stopTimers()
      try {
        clearSelf()
      } catch {
        // ignore
      }
      try {
        socket?.close()
      } catch {
        // ignore
      }
      socket = null
    },
  }
}

/** Per-device MQTT connection id (presence topic / this machine). */
export function liveClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_KEY)
    if (existing && ID_RE.test(existing)) return existing
    const legacy = sessionStorage.getItem(CLIENT_KEY)
    if (legacy && ID_RE.test(legacy)) {
      localStorage.setItem(CLIENT_KEY, legacy)
      return legacy
    }
    const id = newRoomId()
    localStorage.setItem(CLIENT_KEY, id)
    livePlayerId()
    return id
  } catch {
    try {
      const existing = sessionStorage.getItem(CLIENT_KEY)
      if (existing && ID_RE.test(existing)) return existing
      const id = newRoomId()
      sessionStorage.setItem(CLIENT_KEY, id)
      return id
    } catch {
      return newRoomId()
    }
  }
}

/** @deprecated Prefer connection code (playerId). Kept for name-only fallbacks. */
export function partyIdentityKey(name: string): string {
  const code = normalizeViewCode(name)
  return isValidViewCode(code) ? code.toLowerCase() : name.trim().toLowerCase()
}

export function loadLiveRoom(): LiveRoom | null {
  try {
    const raw = localStorage.getItem(ROOM_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as LiveRoom
    if (!parsed || !ID_RE.test(parsed.roomId) || !ID_RE.test(parsed.writeKey)) {
      return null
    }
    let dirty = false
    if (!isValidViewCode(parsed.viewId)) {
      if (ID_RE.test(parsed.viewId)) {
        parsed.viewId = ensureViewCode(parsed.viewId)
        dirty = true
      } else {
        return null
      }
    }
    if (!ID_RE.test(parsed.runKey)) {
      parsed.runKey = newRoomId()
      dirty = true
    }
    if (!parsed.memberAccess || typeof parsed.memberAccess !== 'object') {
      parsed.memberAccess = {}
      dirty = true
    }
    if (dirty) saveLiveRoom(parsed)
    return parsed
  } catch {
    return null
  }
}

function saveLiveRoom(room: LiveRoom): void {
  try {
    localStorage.setItem(ROOM_KEY, JSON.stringify(room))
  } catch {
    // Private mode can block storage; in-memory room still works this tab.
  }
}

/**
 * Set the public view-only code (SC command-style name) for this browser's room.
 * Returns the updated room, or null if the code is invalid / no room yet.
 */
export function setLiveViewCode(code: string): LiveRoom | null {
  const normalized = savePreferredViewCode(code)
  if (!normalized) return null
  const room = loadLiveRoom()
  if (!room) return null
  if (room.viewId === normalized) return room
  const next = { ...room, viewId: normalized }
  saveLiveRoom(next)
  return next
}

/** Host: set one joiner's access (view or edit). */
export function setMemberAccess(
  clientId: string,
  access: MemberAccess,
): LiveRoom | null {
  if (!ID_RE.test(clientId)) return null
  const room = loadLiveRoom()
  if (!room) return null
  const memberAccess = { ...(room.memberAccess ?? {}) }
  if (memberAccess[clientId] === access) return room
  memberAccess[clientId] = access
  const next = { ...room, memberAccess }
  saveLiveRoom(next)
  return next
}

export function getMemberAccessMap(): Record<string, MemberAccess> {
  return { ...(loadLiveRoom()?.memberAccess ?? {}) }
}

/** @deprecated Prefer per-member access. Kept for older UI paths. */
export function setLivePublicEdit(_allow: boolean): LiveRoom | null {
  const room = loadLiveRoom()
  if (!room) return null
  // No-op global flag — individual grants are source of truth.
  return room
}

/** @deprecated Prefer per-member access. */
export function getLivePublicEdit(): boolean {
  return false
}

export function markLiveOrigin(roomId: string) {
  try {
    sessionStorage.setItem(ORIGIN_KEY, roomId)
  } catch {
    // Private mode can block storage; this tab still publishes until it closes.
  }
}

export function clearLiveOrigin() {
  try {
    sessionStorage.removeItem(ORIGIN_KEY)
  } catch {
    // Private mode can block storage.
  }
}

export function isLiveOrigin(roomId: string): boolean {
  try {
    return sessionStorage.getItem(ORIGIN_KEY) === roomId
  } catch {
    return false
  }
}

/** Reuse this browser's room so the same links keep working. */
export function claimLiveRoom(): LiveRoom {
  const preferred = loadPreferredViewCode()
  const existing = loadLiveRoom()
  if (existing) {
    // Keep host room + preferred SC name linked.
    if (preferred && existing.viewId !== preferred) {
      const next = { ...existing, viewId: preferred }
      saveLiveRoom(next)
      return next
    }
    if (!preferred && isValidViewCode(existing.viewId)) {
      savePreferredViewCode(existing.viewId)
    }
    return existing
  }
  const room: LiveRoom = {
    roomId: newRoomId(),
    viewId: preferred || ensureViewCode(newRoomId()),
    writeKey: newRoomId(),
    runKey: newRoomId(),
    memberAccess: {},
  }
  savePreferredViewCode(room.viewId)
  saveLiveRoom(room)
  return room
}

function newRoomId(): string {
  const bytes = new Uint8Array(6)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function ensureViewCode(raw: string): string {
  const normalized = normalizeViewCode(raw) || `Haul_${newRoomId()}`
  return isValidViewCode(normalized)
    ? normalized
    : `H_${normalized}`.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48)
}

function whoTopic(viewId: string, clientId: string): string {
  return `sc-hauling/v1/v/${viewId}/who/${clientId}`
}

function whoWildcard(viewId: string): string {
  return `sc-hauling/v1/v/${viewId}/who/+`
}

function hostClaimTopic(viewId: string): string {
  return `sc-hauling/v1/v/${viewId}/host`
}

/**
 * Check whether an SC command name already has a live host.
 * Returns the claim if another room holds a fresh lock; null if free / stale / ours.
 */
export function probeViewHost(
  viewId: string,
  options?: { ignoreRoomId?: string; timeoutMs?: number },
): Promise<ViewHostClaim | null> {
  const normalized = normalizeViewCode(viewId)
  if (!isValidViewCode(normalized)) return Promise.resolve(null)
  const timeoutMs = options?.timeoutMs ?? 2500
  const ignoreRoomId = options?.ignoreRoomId

  return new Promise((resolve) => {
    let settled = false
    let socket: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const parser = new FrameParser()
    let chain = Promise.resolve()

    const finish = (claim: ViewHostClaim | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        socket?.close()
      } catch {
        // ignore
      }
      socket = null
      resolve(claim)
    }

    timer = setTimeout(() => finish(null), timeoutMs)

    try {
      const ws = new WebSocket(BROKER, ['mqtt'])
      ws.binaryType = 'arraybuffer'
      socket = ws
      ws.onopen = () => {
        if (settled || socket !== ws) return
        ws.send(wire(connectPacket(`schp${Math.random().toString(36).slice(2, 10)}`)))
      }
      ws.onmessage = (ev) => {
        chain = chain
          .then(async () => {
            if (settled || socket !== ws) return
            parser.push(await toBytes(ev.data))
            for (const frame of parser.drain()) {
              if (frame.type === 0x20) {
                const code = frame.body[1] ?? 0xff
                if (code !== 0) {
                  finish(null)
                  return
                }
                ws.send(wire(subscribePacket(hostClaimTopic(normalized))))
              } else if ((frame.type & 0xf0) === 0x30) {
                if (frame.body.length < 2) continue
                const topicLen = (frame.body[0] << 8) | frame.body[1]
                if (frame.body.length < 2 + topicLen) continue
                const topicName = new TextDecoder().decode(
                  frame.body.subarray(2, 2 + topicLen),
                )
                if (topicName !== hostClaimTopic(normalized)) continue
                const payload = frame.body.subarray(2 + topicLen)
                if (!payload.length) {
                  finish(null)
                  return
                }
                let msg: HostClaimEnvelope
                try {
                  msg = JSON.parse(new TextDecoder().decode(payload)) as HostClaimEnvelope
                } catch {
                  continue
                }
                if (!msg || msg.v !== 1 || msg.kind !== 'host' || !ID_RE.test(msg.roomId)) {
                  continue
                }
                const updated = msg.updated || 0
                if (Date.now() - updated > HOST_CLAIM_STALE_MS) {
                  finish(null)
                  return
                }
                if (ignoreRoomId && msg.roomId === ignoreRoomId) {
                  finish(null)
                  return
                }
                finish({
                  roomId: msg.roomId,
                  from: msg.from || '',
                  updated,
                })
                return
              }
            }
          })
          .catch(() => {})
      }
      ws.onerror = () => finish(null)
      ws.onclose = () => {
        if (!settled) finish(null)
      }
    } catch {
      finish(null)
    }
  })
}

export function startLiveLink(options: {
  role: LiveRole
  topicId: string
  clientId: string
  /** Origin tab publishes immediately. Other links wait for the current status first. */
  eager?: boolean
  getViewId?: () => string | null
  getRunKey?: () => string | null
  getDisplayName?: () => string
  /** True when Your name passed RSI short-bio verification. */
  getNameVerified?: () => boolean
  /** Shared connection code for this player (linked devices). */
  getPlayerId?: () => string
  getMemberAccess?: () => Record<string, MemberAccess>
  getPublicGrantKeys?: () => { roomId: string; writeKey: string } | null
  /**
   * Public joiner with in-memory edit grant — room id to publish edits without
   * putting secrets in the URL.
   */
  getGuestEditRoomId?: () => string | null
  getStatus: () => ShareSnapshot
  onStatus: (snap: ShareSnapshot, meta?: LiveStatusMeta) => void
  onPresence?: (members: LiveMember[]) => void
  onConnection?: (state: LiveConnection) => void
}): { publish: () => void; close: () => void } {
  const topic =
    options.role === 'view'
      ? `sc-hauling/v1/v/${options.topicId}`
      : `sc-hauling/v1/${options.topicId}`
  let closed = false
  let socket: WebSocket | null = null
  let connack = false
  let attempt = 0
  let ping: ReturnType<typeof setInterval> | null = null
  let presenceBeat: ReturnType<typeof setInterval> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null
  let chain = Promise.resolve()
  let lastUpdated = 0
  let lastGrantUpdated = 0
  let claimedHostViewId = ''
  /** Client id of the live host — from claim topic and/or presence. */
  let hostClientId =
    options.role === 'edit' && options.eager ? options.clientId : ''
  const parser = new FrameParser()
  const presence = new Map<string, LiveMember>()

  const resolveViewId = () =>
    options.role === 'view' ? options.topicId : options.getViewId?.() || ''

  const isOriginHost = () => options.role === 'edit' && !!options.eager

  const memberLooksLikeHost = (member: {
    id: string
    name: string
    isHost?: boolean
  }) => {
    if (member.isHost) return true
    if (hostClientId && member.id === hostClientId) return true
    const viewId = resolveViewId()
    if (!viewId) return false
    return normalizeViewCode(member.name) === viewId
  }

  const clearHostClaim = (viewId = claimedHostViewId) => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return
    if (!viewId) return
    socket.send(
      wire(publishPacket(hostClaimTopic(viewId), new Uint8Array(), true)),
    )
    if (viewId === claimedHostViewId) claimedHostViewId = ''
  }

  const publishHostClaim = () => {
    if (!isOriginHost()) return
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return
    const viewId = resolveViewId()
    const keys = options.getPublicGrantKeys?.()
    if (!viewId || !keys || !ID_RE.test(keys.roomId)) return
    if (claimedHostViewId && claimedHostViewId !== viewId) {
      clearHostClaim(claimedHostViewId)
    }
    claimedHostViewId = viewId
    hostClientId = options.clientId
    const body = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        kind: 'host',
        roomId: keys.roomId,
        from: options.clientId,
        updated: Date.now(),
      } satisfies HostClaimEnvelope),
    )
    socket.send(wire(publishPacket(hostClaimTopic(viewId), body, true)))
  }

  const resolvePlayerId = () => {
    const id = options.getPlayerId?.() || ''
    return ID_RE.test(id) ? id : options.clientId
  }

  const memberAccessFor = (
    accessMap: Record<string, MemberAccess>,
    member: { id: string; playerId: string; access: MemberAccess },
  ) =>
    accessMap[member.id] ??
    accessMap[member.playerId] ??
    member.access

  const emitPresence = () => {
    const accessMap = options.getMemberAccess?.() ?? {}
    const now = Date.now()
    for (const [id, member] of [...presence.entries()]) {
      if (now - member.updated > PRESENCE_STALE_MS) presence.delete(id)
      else {
        presence.set(id, {
          ...member,
          access: memberAccessFor(accessMap, member),
          isHost: memberLooksLikeHost(member),
        })
      }
    }
    options.onPresence?.(
      [...presence.values()].sort((a, b) => {
        if (a.isHost !== b.isHost) return a.isHost ? -1 : 1
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      }),
    )
  }

  const publishPresence = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return
    const viewId = resolveViewId()
    if (!viewId) return
    const custom = normalizeDisplayName(options.getDisplayName?.() || '')
    const nameIsUid = !custom
    const name = custom || shortClientLabel(options.clientId)
    const nameVerified = !nameIsUid && options.getNameVerified?.() === true
    const body = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        kind: 'presence',
        from: options.clientId,
        playerId: resolvePlayerId(),
        name,
        nameIsUid,
        ...(nameVerified ? { nameVerified: true } : {}),
        isHost: isOriginHost(),
        updated: Date.now(),
      } satisfies PresenceEnvelope),
    )
    socket.send(wire(publishPacket(whoTopic(viewId, options.clientId), body, true)))
  }

  const clearPresence = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return
    const viewId = resolveViewId()
    if (!viewId) return
    socket.send(
      wire(publishPacket(whoTopic(viewId, options.clientId), new Uint8Array(), true)),
    )
  }

  const publish = () => {
    if (!socket || socket.readyState !== WebSocket.OPEN || !connack) return

    // Public joiner: always refresh presence. Edit grant publishes to the host
    // room only — the address bar stays on #v… so perm is never bookmarkable.
    if (options.role === 'view') {
      const roomId = options.getGuestEditRoomId?.() || ''
      if (roomId && ID_RE.test(roomId)) {
        const shared: Envelope = {
          v: 1,
          updated: Date.now(),
          from: options.clientId,
          view: options.topicId,
          snap: options.getStatus(),
        }
        const body = new TextEncoder().encode(JSON.stringify(shared))
        socket.send(wire(publishPacket(`sc-hauling/v1/${roomId}`, body, true)))
      }
      publishPresence()
      return
    }

    const viewId = options.getViewId?.() || ''
    const runKey = options.getRunKey?.() || ''
    const shared: Envelope = {
      v: 1,
      updated: Date.now(),
      from: options.clientId,
      ...(viewId ? { view: viewId } : {}),
      snap: options.getStatus(),
    }
    const editBody = new TextEncoder().encode(
      JSON.stringify(runKey ? { ...shared, run: runKey } : shared),
    )
    socket.send(wire(publishPacket(topic, editBody, true)))
    if (viewId) {
      const keys = options.getPublicGrantKeys?.()
      const accessMap = options.getMemberAccess?.() ?? {}
      const toGrant = (access: MemberAccess): PublicGrant =>
        access === 'edit' && keys && ID_RE.test(keys.roomId) && ID_RE.test(keys.writeKey)
          ? { access: 'edit', roomId: keys.roomId, writeKey: keys.writeKey }
          : { access: 'view' }
      const grants: Record<string, PublicGrant> = {}
      for (const [key, access] of Object.entries(accessMap)) {
        grants[key] = toGrant(access)
      }
      // Also key grants by connection code so every linked device receives them.
      for (const member of presence.values()) {
        const access = memberAccessFor(accessMap, member)
        grants[member.id] = toGrant(access)
        if (member.playerId) grants[member.playerId] = toGrant(access)
      }
      const viewBody = new TextEncoder().encode(
        JSON.stringify({ ...shared, grants }),
      )
      socket.send(wire(publishPacket(`sc-hauling/v1/v/${viewId}`, viewBody, true)))
      publishHostClaim()
      publishPresence()
      emitPresence()
    }
  }

  const connect = () => {
    if (closed) return
    options.onConnection?.('connecting')
    connack = false
    const ws = new WebSocket(BROKER, ['mqtt'])
    ws.binaryType = 'arraybuffer'
    socket = ws
    ws.onopen = () => {
      if (socket !== ws) return
      ws.send(wire(connectPacket(`sch${Math.random().toString(36).slice(2, 12)}`)))
    }
    ws.onmessage = (ev) => {
      chain = chain
        .then(async () => {
          if (socket !== ws) return
          parser.push(await toBytes(ev.data))
          for (const frame of parser.drain()) {
            if (frame.type === 0x20) {
              const code = frame.body[1] ?? 0xff
              if (code !== 0) {
                ws.close()
                return
              }
              connack = true
              attempt = 0
              options.onConnection?.('live')
              ws.send(wire(subscribePacket(topic)))
              const viewId = resolveViewId()
              if (viewId) {
                ws.send(wire(subscribePacket(whoWildcard(viewId))))
                // Joiners need the host claim to label the host chip.
                ws.send(wire(subscribePacket(hostClaimTopic(viewId))))
              }
              if (viewId) publishPresence()
              if (options.role === 'edit' && options.eager) publish()
              if (options.role === 'view') publishPresence()
            } else if ((frame.type & 0xf0) === 0x30) {
              deliver(frame.body)
            }
          }
        })
        .catch(() => {})
    }
    ws.onclose = () => {
      if (socket !== ws || closed) return
      connack = false
      socket = null
      options.onConnection?.('offline')
      const wait = Math.min(15000, 1000 * 2 ** attempt)
      attempt += 1
      retry = setTimeout(connect, wait)
    }
    ws.onerror = () => {
      ws.close()
    }
  }

  function deliver(body: Uint8Array) {
    if (body.length < 2) return
    const topicLen = (body[0] << 8) | body[1]
    if (body.length < 2 + topicLen) return
    const topicName = new TextDecoder().decode(body.subarray(2, 2 + topicLen))
    const payload = body.subarray(2 + topicLen)

    if (/\/who\//.test(topicName)) {
      if (!payload.length) {
        const id = topicName.split('/').pop() || ''
        if (id && id !== options.clientId) {
          presence.delete(id)
          emitPresence()
        }
        return
      }
      let msg: PresenceEnvelope
      try {
        msg = JSON.parse(new TextDecoder().decode(payload)) as PresenceEnvelope
      } catch {
        return
      }
      if (!msg || msg.v !== 1 || msg.kind !== 'presence' || !msg.from) return
      if (msg.from === options.clientId) return
      const accessMap = options.getMemberAccess?.() ?? {}
      const custom = normalizeDisplayName(msg.name || '')
      const nameIsUid = msg.nameIsUid === true || !custom
      const name = nameIsUid ? shortClientLabel(msg.from) : custom
      const playerId =
        msg.playerId && ID_RE.test(msg.playerId) ? msg.playerId : msg.from
      if (msg.isHost === true) hostClientId = msg.from
      const draft = {
        id: msg.from,
        playerId,
        name,
        nameIsUid,
        nameVerified: !nameIsUid && msg.nameVerified === true,
        isHost: false,
        access: 'view' as MemberAccess,
        updated: msg.updated || Date.now(),
      }
      draft.isHost = memberLooksLikeHost({
        id: draft.id,
        name: draft.name,
        isHost: msg.isHost === true,
      })
      draft.access = memberAccessFor(accessMap, draft)
      presence.set(msg.from, draft)
      emitPresence()
      return
    }

    if (/\/host$/.test(topicName)) {
      if (!payload.length) {
        if (!isOriginHost()) hostClientId = ''
        emitPresence()
        return
      }
      let claim: HostClaimEnvelope
      try {
        claim = JSON.parse(new TextDecoder().decode(payload)) as HostClaimEnvelope
      } catch {
        return
      }
      if (!claim || claim.v !== 1 || claim.kind !== 'host' || !claim.from) return
      if (Date.now() - (claim.updated || 0) > HOST_CLAIM_STALE_MS) return
      hostClientId = claim.from
      emitPresence()
      return
    }

    if (!payload.length) return
    let envelope: Envelope
    try {
      envelope = JSON.parse(new TextDecoder().decode(payload)) as Envelope
    } catch {
      return
    }
    if (!envelope || envelope.v !== 1 || !envelope.snap) return
    if (envelope.from && envelope.from === options.clientId) return

    const hasGrants = envelope.grants != null || envelope.grant != null
    const playerId = resolvePlayerId()
    const grant =
      envelope.grants?.[options.clientId] ??
      envelope.grants?.[playerId] ??
      (options.role === 'view' ? envelope.grant : undefined)

    // Permission sync on the public topic — apply even when snap timestamp ties.
    if (hasGrants && envelope.updated >= lastGrantUpdated) {
      lastGrantUpdated = envelope.updated
      if (envelope.updated >= lastUpdated) lastUpdated = envelope.updated
      options.onStatus(envelope.snap, {
        viewId: envelope.view,
        runKey: envelope.run,
        grant: grant ?? { access: 'view' },
        hasGrants: true,
      })
      return
    }

    if (envelope.updated < lastUpdated) return
    lastUpdated = envelope.updated
    options.onStatus(envelope.snap, {
      viewId: envelope.view,
      runKey: envelope.run,
      grant,
      hasGrants,
    })
  }

  ping = setInterval(() => {
    if (socket && socket.readyState === WebSocket.OPEN && connack) {
      socket.send(wire(new Uint8Array([0xc0, 0x00])))
    }
  }, 25000)

  presenceBeat = setInterval(() => {
    publishHostClaim()
    publishPresence()
    emitPresence()
  }, 20000)

  connect()

  return {
    publish,
    close: () => {
      closed = true
      if (ping) clearInterval(ping)
      if (presenceBeat) clearInterval(presenceBeat)
      if (retry) clearTimeout(retry)
      try {
        if (isOriginHost()) clearHostClaim()
        clearPresence()
      } catch {
        // Best-effort leave notice.
      }
      socket?.close()
      socket = null
    },
  }
}

function wire(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

function toBytes(data: unknown): Promise<Uint8Array> {
  if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data))
  if (ArrayBuffer.isView(data)) {
    return Promise.resolve(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    )
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return data.arrayBuffer().then((buf) => new Uint8Array(buf))
  }
  return Promise.resolve(new Uint8Array())
}

class FrameParser {
  private buf = new Uint8Array()

  push(chunk: Uint8Array) {
    if (!chunk.length) return
    const next = new Uint8Array(this.buf.length + chunk.length)
    next.set(this.buf)
    next.set(chunk, this.buf.length)
    this.buf = next
  }

  drain(): { type: number; body: Uint8Array }[] {
    const frames: { type: number; body: Uint8Array }[] = []
    while (this.buf.length >= 2) {
      let multiplier = 1
      let value = 0
      let i = 1
      let digit = 0
      do {
        if (i >= this.buf.length) return frames
        digit = this.buf[i++]
        value += (digit & 127) * multiplier
        multiplier *= 128
        if (multiplier > 128 * 128 * 128 * 128) return frames
      } while (digit & 128)
      if (this.buf.length < i + value) return frames
      frames.push({ type: this.buf[0], body: this.buf.slice(i, i + value) })
      this.buf = this.buf.slice(i + value)
    }
    return frames
  }
}

function remaining(len: number): number[] {
  const out: number[] = []
  do {
    let digit = len % 128
    len = Math.floor(len / 128)
    if (len > 0) digit |= 128
    out.push(digit)
  } while (len > 0)
  return out
}

function utf8(text: string): Uint8Array {
  const body = new TextEncoder().encode(text)
  const out = new Uint8Array(2 + body.length)
  out[0] = body.length >> 8
  out[1] = body.length & 255
  out.set(body, 2)
  return out
}

function packet(type: number, body: Uint8Array): Uint8Array {
  const head = remaining(body.length)
  const out = new Uint8Array(1 + head.length + body.length)
  out[0] = type
  out.set(head, 1)
  out.set(body, 1 + head.length)
  return out
}

function connectPacket(clientId: string): Uint8Array {
  const id = utf8(clientId)
  const body = new Uint8Array(utf8('MQTT').length + 4 + id.length)
  const proto = utf8('MQTT')
  body.set(proto)
  let i = proto.length
  body[i++] = 4
  body[i++] = 0x02
  body[i++] = 0
  body[i++] = 60
  body.set(id, i)
  return packet(0x10, body)
}

function subscribePacket(topic: string): Uint8Array {
  const name = utf8(topic)
  const body = new Uint8Array(2 + name.length + 1)
  body[0] = 0
  body[1] = 1
  body.set(name, 2)
  return packet(0x82, body)
}

function publishPacket(topic: string, payload: Uint8Array, retain: boolean): Uint8Array {
  const name = utf8(topic)
  const body = new Uint8Array(name.length + payload.length)
  body.set(name)
  body.set(payload, name.length)
  return packet(retain ? 0x31 : 0x30, body)
}

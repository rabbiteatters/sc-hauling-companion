import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { Line2 } from 'three/addons/lines/Line2.js'
import { LineGeometry } from 'three/addons/lines/LineGeometry.js'
import { LineMaterial } from 'three/addons/lines/LineMaterial.js'
import type { MapSceneData, MapStop, PathRole, V3 } from '../lib/mapData'
import { TEXT_ZOOM_EVENT } from '../lib/textZoom'

export type MapFocusMode = 'whole' | 'route' | 'stop'

export interface MapFocus {
  mode: MapFocusMode
  /** Bump to re-apply the same mode. */
  nonce: number
}

export interface MapTravel {
  from: number
  to: number
  nonce: number
}

interface Props {
  data: MapSceneData
  focus: MapFocus
  /** Animate the hop from one route step to the next. */
  travel: MapTravel | null
  onTravelEnd: () => void
  /** Name tags on stops and places */
  showNames: boolean
  /** Distance tags on route legs */
  showLegs: boolean
}

type LabelKind = 'leg' | 'stop' | 'place' | 'zone'

const COLOR = {
  mint: '#4ecf7e',
  amber: '#d48c30',
  muted: '#8fa5b5',
  steel: '#9bb4c6',
  fog: '#e8eef3',
  doneLine: '#2f6b4a',
  body: '#22323c',
  grid: '#3f5868',
  dark: '#152028',
}

const BADGE_PX = 26
const PICK_PX = 18
const LABEL_PX = 18
/** Rough width of one label character at the label font size */
const LABEL_CHAR_PX = 6.2
const MAX_LABELS = 160

function textScale() {
  const px = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(px) && px > 0 ? px / 16 : 1
}

type Tip = { x: number; y: number; text: string }

type Engine = {
  setData: (data: MapSceneData) => void
  focus: (mode: MapFocusMode) => void
  setTravel: (travel: MapTravel | null, onEnd: () => void) => void
  setLabels: (show: Record<'names' | 'legs', boolean>) => void
  dispose: () => void
}

export default function MapScene({ data, focus, travel, onTravelEnd, showNames, showLegs }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<Engine | null>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const [failed] = useState(() => !webglAvailable())

  useEffect(() => {
    const host = hostRef.current
    if (!host || failed) return
    const engine = createEngine(host, setTip)
    engineRef.current = engine
    return () => {
      engine.dispose()
      engineRef.current = null
    }
  }, [failed])

  useEffect(() => {
    engineRef.current?.setTravel(travel, onTravelEnd)
  }, [travel, onTravelEnd])

  useEffect(() => {
    engineRef.current?.setData(data)
  }, [data])

  useEffect(() => {
    engineRef.current?.focus(focus.mode)
  }, [focus])

  useEffect(() => {
    engineRef.current?.setLabels({ names: showNames, legs: showLegs })
  }, [showNames, showLegs])

  return (
    <div className="map-canvas" ref={hostRef}>
      {failed && <p className="hint map-fallback">This browser could not start 3D graphics.</p>}
      {tip && (
        <div className="map-tip" style={{ left: tip.x, top: tip.y }}>
          {tip.text}
        </div>
      )}
    </div>
  )
}

const vec = (p: V3) => new THREE.Vector3(p[0], p[1], p[2])

function midpoint(points: V3[]): THREE.Vector3 {
  if (points.length === 2) return vec(points[0]).add(vec(points[1])).multiplyScalar(0.5)
  return vec(points[Math.floor(points.length / 2)])
}

function webglAvailable(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2')
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    return Boolean(gl)
  } catch {
    return false
  }
}

function createEngine(host: HTMLDivElement, onTip: (tip: Tip | null) => void): Engine {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, logarithmicDepthBuffer: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.setClearColor(0x000000, 0)
  host.appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1e7)
  scene.add(camera)
  scene.add(new THREE.AmbientLight(0xffffff, 0.7))
  const lamp = new THREE.DirectionalLight(0xffffff, 1.5)
  lamp.position.set(0.5, 0.7, 0)
  lamp.target.position.set(0, 0, -1)
  camera.add(lamp, lamp.target)

  const controls = new OrbitControls(camera, renderer.domElement)
  controls.zoomSpeed = 2.2
  controls.zoomToCursor = true
  controls.rotateSpeed = 0.7

  let content = new THREE.Group()
  scene.add(content)
  let data: MapSceneData | null = null
  let badges: {
    sprite: THREE.Sprite
    pos: THREE.Vector3
    aspect: number
    grow: number
    role: 'current' | 'next' | 'stop' | 'halo'
    key: string
  }[] = []
  let lineMats: LineMaterial[] = []
  let picks: { pos: THREE.Vector3; text: string; weight: number; key: string }[] = []
  let hoverKey: string | null = null
  let badgeScale = 0.05
  let frame = 0
  let pendingTravel: MapTravel | null = null
  let travelEnd: (() => void) | null = null
  let trip: {
    points: THREE.Vector3[]
    lengths: number[]
    total: number
    start: number
    duration: number
    fromDist: number
    toDist: number
  } | null = null
  const traveler = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: shipTexture(),
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: false,
      transparent: true,
    }),
  )
  traveler.visible = false
  traveler.renderOrder = 30
  scene.add(traveler)
  let shipAnchor: THREE.Vector3 | null = null
  let pathDots: THREE.Sprite[] = []
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const cueMark = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: circleTexture(),
      color: COLOR.amber,
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: false,
      transparent: true,
    }),
  )
  cueMark.visible = false
  cueMark.renderOrder = 28
  scene.add(cueMark)
  let nextCue: {
    name: string
    approx: boolean
    stopPos: THREE.Vector3
    path: THREE.Vector3[]
    distance: string | null
    distanceApprox: boolean
  } | null = null
  let cueScreen: { sx: number; sy: number } | null = null

  const labelLayer = document.createElement('div')
  labelLayer.className = 'map-labels'
  host.appendChild(labelLayer)
  const labelPool: HTMLDivElement[] = []
  /** In draw priority: legs, then stops, then other places. */
  let labels: {
    pos: THREE.Vector3
    text: string
    kind: LabelKind
    approx?: boolean
    tone?: string
    cue?: 'stop' | 'leg'
    key?: string
  }[] = []
  let showLabels = { names: true, legs: true }

  const facing = (pos: THREE.Vector3) => {
    const r = data?.sphereRadius
    if (!r) return true
    const toCam = camera.position.clone().sub(pos)
    return toCam.dot(pos.clone().normalize()) > -r * 0.002
  }

  const inFront = (pos: THREE.Vector3) => {
    const dir = camera.getWorldDirection(new THREE.Vector3())
    return pos.clone().sub(camera.position).dot(dir) > 0
  }

  const projectScreen = (pos: THREE.Vector3, w: number, h: number) => {
    const p = pos.clone().project(camera)
    return { x: p.x, y: p.y, z: p.z, sx: ((p.x + 1) / 2) * w, sy: ((1 - p.y) / 2) * h }
  }

  const onScreen = (pos: THREE.Vector3, w: number, h: number, pad: number) => {
    if (!inFront(pos) || !facing(pos)) return false
    const p = projectScreen(pos, w, h)
    if (p.z > 1) return false
    return p.sx >= pad && p.sy >= pad && p.sx <= w - pad && p.sy <= h - pad
  }

  const surfaceLift = () => {
    const r = data?.sphereRadius
    return r ? Math.max(0.15, r * 0.0003) : 0
  }

  const alongSurface = (from: THREE.Vector3, to: THREE.Vector3, t: number) => {
    const point = from.clone().lerp(to, t)
    const r = data?.sphereRadius
    if (r && point.lengthSq() > 0) point.setLength(r + surfaceLift())
    return point
  }

  /** Last point that is still in view, walking from a visible point toward a hidden one. */
  const edgeToward = (visible: THREE.Vector3, hidden: THREE.Vector3, w: number, h: number) => {
    let shown = visible.clone()
    let gone = hidden.clone()
    for (let i = 0; i < 14; i++) {
      const mid = alongSurface(shown, gone, 0.5)
      if (onScreen(mid, w, h, 10)) shown = mid
      else gone = mid
    }
    return shown
  }

  const limbToward = (target: THREE.Vector3) => {
    const r = data?.sphereRadius
    if (!r) return null
    const camDir = camera.position.clone().normalize()
    const nextDir = target.clone().normalize()
    const side = nextDir.clone().addScaledVector(camDir, -nextDir.dot(camDir))
    if (side.lengthSq() < 1e-10) {
      side.set(0, 1, 0).addScaledVector(camDir, -camDir.y)
      if (side.lengthSq() < 1e-10) side.set(1, 0, 0).addScaledVector(camDir, -camDir.x)
    }
    return side.normalize().multiplyScalar(r + surfaceLift())
  }

  const updateNextCue = () => {
    cueScreen = null
    cueMark.visible = false
    if (!nextCue) return
    const showName = showLabels.names
    const showDistance = showLabels.legs && Boolean(nextCue.distance)
    if (!showName && !showDistance) return
    const w = host.clientWidth || 1
    const h = host.clientHeight || 1
    if (onScreen(nextCue.stopPos, w, h, BADGE_PX)) return

    let anchor: THREE.Vector3 | null = null
    const path = nextCue.path
    for (let i = path.length - 1; i >= 0; i--) {
      if (!onScreen(path[i], w, h, 10)) continue
      anchor = i < path.length - 1 ? edgeToward(path[i], path[i + 1], w, h) : path[i].clone()
      break
    }
    if (!anchor) anchor = limbToward(nextCue.stopPos)

    const aim = anchor ?? nextCue.stopPos
    const projected = projectScreen(aim, w, h)
    let sx = projected.sx
    let sy = projected.sy
    if (!inFront(aim) || projected.z > 1) {
      sx = w - sx
      sy = h - sy
    }
    const inset = 28
    sx = Math.min(w - inset, Math.max(inset, sx))
    sy = Math.min(h - inset, Math.max(inset, sy))
    cueScreen = { sx, sy }
    if (anchor && onScreen(anchor, w, h, 4)) {
      cueMark.position.copy(anchor)
      cueMark.visible = true
    }
  }

  const layoutLabels = () => {
    const w = host.clientWidth
    const h = host.clientHeight
    const taken: [number, number, number, number][] = []
    const p = new THREE.Vector3()
    const half = BADGE_PX / 2
    const markers: { key: string; sx: number; sy: number }[] = []
    for (const b of badges) {
      if (!b.sprite.visible || b.role === 'halo') continue
      p.copy(b.pos).project(camera)
      const sx = ((p.x + 1) / 2) * w
      const sy = ((1 - p.y) / 2) * h
      markers.push({ key: b.key, sx, sy })
      taken.push([sx - half * b.aspect, sy - half, sx + half * b.aspect, sy + half])
    }
    for (const item of labels) {
      if (item.kind !== 'place' || !item.key || !facing(item.pos)) continue
      p.copy(item.pos).project(camera)
      if (p.z > 1) continue
      markers.push({ key: item.key, sx: ((p.x + 1) / 2) * w, sy: ((1 - p.y) / 2) * h })
    }
    const crowded = (key: string | undefined, sx: number, sy: number) => {
      if (!key) return false
      const reach = BADGE_PX * 2.4
      return markers.some((marker) => marker.key !== key && Math.hypot(marker.sx - sx, marker.sy - sy) < reach)
    }
    if (cueMark.visible) {
      p.copy(cueMark.position).project(camera)
      const sx = ((p.x + 1) / 2) * w
      const sy = ((1 - p.y) / 2) * h
      taken.push([sx - half, sy - half, sx + half, sy + half])
    }
    let used = 0
    const place = (text: string, className: string, x0: number, y0: number) => {
      let el = labelPool[used]
      if (!el) {
        el = document.createElement('div')
        labelLayer.appendChild(el)
        labelPool.push(el)
      }
      el.className = className
      el.textContent = text
      el.style.transform = `translate(${Math.round(x0)}px, ${Math.round(y0)}px)`
      el.style.display = ''
      used++
    }
    if (cueScreen && nextCue) {
      const scale = textScale()
      const labelPx = LABEL_PX * scale
      const gap = 4 * scale
      const lines: { text: string; className: string; approx?: boolean }[] = []
      if (showLabels.names) {
        lines.push({
          text: nextCue.name,
          className: `map-label stop next cue${nextCue.approx ? ' approx' : ''}`,
        })
      }
      if (showLabels.legs && nextCue.distance) {
        lines.push({
          text: nextCue.distance,
          className: `map-label leg next cue${nextCue.distanceApprox ? ' approx' : ''}`,
        })
      }
      const stackH = lines.length * labelPx + Math.max(0, lines.length - 1) * gap
      let top = cueScreen.sy - stackH - 12 * scale
      if (top < 6) top = cueScreen.sy + 12 * scale
      top = Math.max(6, Math.min(top, h - stackH - 6))
      for (const line of lines) {
        const tw = line.text.length * LABEL_CHAR_PX * scale + 10 * scale
        const x0 = Math.min(w - tw - 6, Math.max(6, cueScreen.sx - tw / 2))
        taken.push([x0, top, x0 + tw, top + labelPx])
        place(line.text, line.className, x0, top)
        top += labelPx + gap
      }
    }
    const pinned = (item: (typeof labels)[number]) => item.tone === 'current' || item.tone === 'next'
    const drawLabel = (item: (typeof labels)[number], force: boolean) => {
      if (used >= MAX_LABELS) return
      if (item.kind === 'leg' || item.kind === 'zone' ? !showLabels.legs : !showLabels.names) return
      if (cueScreen && item.cue === 'stop' && showLabels.names) return
      if (cueScreen && item.cue === 'leg' && showLabels.legs && nextCue?.distance) return
      if (!facing(item.pos)) return
      p.copy(item.pos).project(camera)
      if (p.z > 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) return
      const sx = ((p.x + 1) / 2) * w
      const sy = ((1 - p.y) / 2) * h
      const hovered = Boolean(item.key && item.key === hoverKey)
      if (!force && !pinned(item) && item.kind !== 'leg' && crowded(item.key, sx, sy) && !hovered) return
      const scale = textScale()
      const labelPx = LABEL_PX * scale
      const tw = item.text.length * LABEL_CHAR_PX * scale + 10 * scale
      const x0 = item.kind === 'leg' || item.kind === 'zone' ? sx - tw / 2 : sx + (item.kind === 'stop' ? 17 : 6) * scale
      let y0 = sy - labelPx / 2
      if (item.tone === 'next') {
        const clash = taken.some((b) => x0 < b[2] && x0 + tw > b[0] && y0 < b[3] && y0 + labelPx > b[1])
        if (clash) y0 += labelPx + 3 * scale
      }
      const box: [number, number, number, number] = [x0, y0, x0 + tw, y0 + labelPx]
      if (!force && !pinned(item) && taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return
      taken.push(box)
      place(
        item.text,
        `map-label ${item.kind}${item.approx ? ' approx' : ''}${item.tone ? ` ${item.tone}` : ''}`,
        x0,
        y0,
      )
    }
    for (const item of labels) if (pinned(item)) drawLabel(item, true)
    const hoveredLabel = labels.find((item) => item.key && item.key === hoverKey && !pinned(item))
    if (hoveredLabel) drawLabel(hoveredLabel, true)
    for (const item of labels) {
      if (pinned(item) || item === hoveredLabel) continue
      drawLabel(item, false)
    }
    for (let i = used; i < labelPool.length; i++) labelPool[i].style.display = 'none'
  }

  const render = () => {
    frame = 0
    if (trip) stepTravel()
    for (const b of badges) {
      b.sprite.visible = facing(b.pos)
      const hot = hoverKey != null && b.key === hoverKey
      b.sprite.renderOrder = hot ? (b.role === 'halo' ? 35 : 36) : b.role === 'current' ? 26 : b.role === 'next' ? 22 : b.role === 'halo' ? 19 : 10
      b.sprite.scale.set(badgeScale * b.aspect * b.grow, badgeScale * b.grow, 1)
    }
    placeShip()
    if (traveler.visible) traveler.scale.set(badgeScale * 1.35, badgeScale * 1.35, 1)
    paintPathDots()
    updateNextCue()
    if (cueMark.visible) cueMark.scale.set(badgeScale * 0.9, badgeScale * 0.9, 1)
    renderer.render(scene, camera)
    layoutLabels()
    if (trip || (pathDots.length > 0 && !reduceMotion())) requestRender()
  }
  const requestRender = () => {
    if (!frame) frame = requestAnimationFrame(render)
  }
  controls.addEventListener('change', () => {
    onTip(null)
    requestRender()
  })

  const resize = () => {
    const w = host.clientWidth || 1
    const h = host.clientHeight || 1
    renderer.setSize(w, h)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    badgeScale = BADGE_PX / (camera.projectionMatrix.elements[5] * (h / 2))
    for (const mat of lineMats) mat.resolution.set(w, h)
    requestRender()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  const onTextZoom = () => requestRender()
  window.addEventListener(TEXT_ZOOM_EVENT, onTextZoom)
  resize()

  const pickAt = (clientX: number, clientY: number) => {
    const rect = renderer.domElement.getBoundingClientRect()
    const x = clientX - rect.left
    const y = clientY - rect.top
    let best: { d: number; text: string; sx: number; sy: number; key: string } | null = null
    const p = new THREE.Vector3()
    for (const item of picks) {
      if (!facing(item.pos)) continue
      p.copy(item.pos).project(camera)
      if (p.z > 1) continue
      const sx = ((p.x + 1) / 2) * rect.width
      const sy = ((1 - p.y) / 2) * rect.height
      const d = Math.hypot(sx - x, sy - y)
      if (d <= PICK_PX + item.weight && (!best || d < best.d)) best = { d, text: item.text, sx, sy, key: item.key }
    }
    const nextHover = best?.key ?? null
    if (hoverKey !== nextHover) {
      hoverKey = nextHover
      requestRender()
    }
    onTip(best ? { x: best.sx, y: best.sy, text: best.text } : null)
  }

  let down: { x: number; y: number } | null = null
  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.buttons === 0) pickAt(e.clientX, e.clientY)
  }
  const onDown = (e: PointerEvent) => {
    down = { x: e.clientX, y: e.clientY }
  }
  const onUp = (e: PointerEvent) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) pickAt(e.clientX, e.clientY)
    down = null
  }
  const onLeave = () => {
    if (hoverKey) {
      hoverKey = null
      requestRender()
    }
    onTip(null)
  }
  const canvas = renderer.domElement
  canvas.addEventListener('pointermove', onMove)
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointerup', onUp)
  canvas.addEventListener('pointerleave', onLeave)

  const clear = () => {
    scene.remove(content)
    content.traverse((obj) => {
      const o = obj as THREE.Mesh
      o.geometry?.dispose()
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []
      for (const m of mats) {
        ;(m as THREE.SpriteMaterial).map?.dispose()
        m.dispose()
      }
    })
    content = new THREE.Group()
    scene.add(content)
    badges = []
    picks = []
    labels = []
    hoverKey = null
    lineMats = []
    pathDots = []
  }

  const dotTexture = circleTexture()
  const haloTexture = ringTexture()

  let focusMode: MapFocusMode = 'stop'
  const zoneKey = (scene: MapSceneData | null) =>
    scene
      ? [
          scene.currentFocus?.extent.toFixed(2) ?? '',
          scene.routeFocus?.extent.toFixed(2) ?? '',
          ...scene.shells.map((shell) => shell.radius.toFixed(2)),
          ...scene.rings.map((ring) => ring.radius.toFixed(2)),
          ...scene.zones.map((zone) => String(zone.points.length)),
        ].join('|')
      : ''

  const setData = (next: MapSceneData) => {
    const bodyChanged = data?.key !== next.key
    const prevStop = data?.currentFocus?.center.join(',') ?? ''
    const nextStop = next.currentFocus?.center.join(',') ?? ''
    const zoneChanged = zoneKey(data) !== zoneKey(next)
    trip = null
    traveler.visible = false
    shipAnchor = null
    clear()
    data = next
    const r = next.sphereRadius
    const lift = r ? Math.max(0.15, r * 0.0003) : 0

    if (r) {
      const globe = new THREE.Mesh(
        new THREE.SphereGeometry(r, 128, 96),
        new THREE.MeshStandardMaterial({ color: COLOR.body, roughness: 1, metalness: 0 }),
      )
      content.add(globe)
      content.add(graticule(r * 1.0002))
    }

    if (next.points.length) {
      const geo = new THREE.BufferGeometry()
      geo.setAttribute('position', new THREE.Float32BufferAttribute(next.points.flatMap((p) => p.pos), 3))
      const mat = new THREE.PointsMaterial({
        size: next.kind === 'system' ? 9 : 6,
        sizeAttenuation: false,
        color: COLOR.steel,
        map: dotTexture,
        transparent: true,
        alphaTest: 0.3,
        depthWrite: false,
      })
      content.add(new THREE.Points(geo, mat))
      for (const p of next.points) picks.push({ pos: vec(p.pos), text: p.name, weight: 0, key: `place:${p.name}` })
    }

    for (const path of next.paths) {
      content.add(pathLine(path, host.clientWidth || 1, host.clientHeight || 1, lineMats))
    }
    const nextPath = next.paths.find((path) => path.role === 'next')
    if (nextPath) showPathDots(nextPath.points.map(vec), COLOR.amber)

    for (const shell of next.shells) {
      const radius = Math.max(shell.radius, 0.05)
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(radius, 48, 32),
        new THREE.MeshBasicMaterial({
          color: COLOR.amber,
          transparent: true,
          opacity: shell.role === 'zone' ? 0.2 : 0.08,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      )
      mesh.position.copy(vec(shell.center))
      mesh.renderOrder = 2
      content.add(mesh)
      for (const axis of ['xy', 'xz', 'yz'] as const) {
        const pts: THREE.Vector3[] = []
        for (let i = 0; i <= 96; i++) {
          const t = (i / 96) * Math.PI * 2
          const c = Math.cos(t) * radius
          const s = Math.sin(t) * radius
          pts.push(
            axis === 'xy'
              ? new THREE.Vector3(c, s, 0)
              : axis === 'xz'
                ? new THREE.Vector3(c, 0, s)
                : new THREE.Vector3(0, c, s),
          )
        }
        const ring = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({
            color: COLOR.amber,
            transparent: true,
            opacity: shell.role === 'zone' ? 0.9 : 0.45,
          }),
        )
        ring.position.copy(mesh.position)
        content.add(ring)
      }
      picks.push({
        pos: vec(shell.center).add(new THREE.Vector3(0, radius, 0)),
        text: shell.tip,
        weight: 2,
        key: `zone:${shell.tip}`,
      })
    }

    for (const ring of next.rings) {
      const axis = vec(ring.axis).normalize()
      const helper = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
      const e1 = axis.clone().cross(helper).normalize()
      const e2 = axis.clone().cross(e1)
      const c = vec(ring.center)
      const pts: THREE.Vector3[] = []
      for (let i = 0; i <= 256; i++) {
        const t = (i / 256) * Math.PI * 2
        const pt = c
          .clone()
          .addScaledVector(e1, ring.radius * Math.cos(t))
          .addScaledVector(e2, ring.radius * Math.sin(t))
        if (r) pt.setLength(r + lift * 0.6)
        pts.push(pt)
      }
      const zone = ring.role === 'zone'
      const geo = new THREE.BufferGeometry().setFromPoints(pts)
      const line = new THREE.Line(
        geo,
        new THREE.LineDashedMaterial({
          color: zone ? COLOR.mint : COLOR.amber,
          dashSize: Math.max(0.2, ring.radius * 0.03),
          gapSize: Math.max(0.15, ring.radius * 0.02),
          transparent: true,
          opacity: zone ? 0.95 : 0.85,
        }),
      )
      line.computeLineDistances()
      content.add(line)
      if (ring.band && ring.band > 0 && pts.length > 2) {
        const curve = new THREE.CatmullRomCurve3(pts, true)
        const tube = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 128, ring.band, 6, true),
          new THREE.MeshBasicMaterial({
            color: COLOR.amber,
            transparent: true,
            opacity: 0.22,
            depthWrite: false,
          }),
        )
        tube.renderOrder = 2
        content.add(tube)
      }
      if (ring.tip) {
        picks.push({ pos: pts[0], text: ring.tip, weight: 2, key: `zone:${ring.tip}` })
      }
    }

    for (const zone of next.zones) {
      if (zone.points.length < 2) continue
      const pts = zone.points.map((p) => {
        const v = vec(p)
        if (r) v.setLength(r + lift * 0.8)
        return v
      })
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: COLOR.mint, transparent: true, opacity: 0.95 }),
      )
      content.add(line)
      if (zone.tip) picks.push({ pos: pts[Math.floor(pts.length / 2)], text: zone.tip, weight: 3, key: `zone:${zone.tip}` })
    }

    const addBadge = (
      pos: V3,
      stop: Pick<MapStop, 'label' | 'state' | 'unplaced'>,
      text: string,
      key: string,
    ) => {
      const { texture, aspect } = badgeTexture(stop)
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, sizeAttenuation: false }),
      )
      const at = vec(pos)
      if (r) at.setLength(at.length() + lift)
      sprite.position.copy(at)
      const role = stop.state === 'current' ? 'current' : stop.state === 'next' ? 'next' : 'stop'
      sprite.renderOrder = role === 'current' ? 26 : role === 'next' ? 22 : 10
      content.add(sprite)
      badges.push({ sprite, pos: at, aspect, grow: stop.state === 'current' ? 1.2 : 1, role, key })
      if (stop.state === 'current') {
        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: haloTexture,
            depthTest: false,
            depthWrite: false,
            sizeAttenuation: false,
            transparent: true,
          }),
        )
        halo.position.copy(at)
        halo.renderOrder = 19
        content.add(halo)
        badges.push({ sprite: halo, pos: at, aspect: 1, grow: 2.1, role: 'halo', key })
      }
      picks.push({ pos: at, text, weight: 6, key })
      return at
    }

    for (const [index, alt] of next.alternatives.entries()) {
      addBadge(alt.pos, { label: '?', state: 'todo', unplaced: true }, alt.name, `alt:${index}`)
    }
    const stopLabels: typeof labels = []
    const nextLabels: typeof labels = []
    for (const stop of next.stops) {
      const prefix = stop.state === 'start' ? 'Start' : `Stop ${stop.label}`
      const key = `stop:${stop.routeIndex}:${stop.name}`
      const at = addBadge(stop.pos, stop, `${prefix} · ${stop.name}${stop.unplaced ? ' (not located yet)' : ''}`, key)
      const entry = {
        pos: at,
        text: stop.name,
        kind: 'stop' as const,
        approx: stop.unplaced,
        tone: stop.state === 'current' || stop.state === 'next' ? stop.state : undefined,
        cue: stop.state === 'next' ? ('stop' as const) : undefined,
        key,
      }
      if (stop.state === 'current') stopLabels.unshift(entry)
      else if (stop.state === 'next') nextLabels.push(entry)
      else stopLabels.push(entry)
    }
    stopLabels.push(...nextLabels)
    const legLabels: typeof labels = next.paths
      .filter((path) => path.label)
      .map((path) => ({
        pos: midpoint(path.points),
        text: path.label!,
        kind: 'leg' as const,
        approx: path.approx,
        tone: path.role === 'current' || path.role === 'next' ? path.role : undefined,
        cue: path.role === 'next' ? ('leg' as const) : undefined,
      }))
    const zoneLabels: typeof labels = []
    for (const shell of next.shells) {
      zoneLabels.push({
        pos: vec(shell.center).add(new THREE.Vector3(0, shell.radius * 1.08, 0)),
        text: shell.label,
        kind: 'zone',
      })
    }
    for (const ring of next.rings) {
      if (!ring.label) continue
      const axis = vec(ring.axis).normalize()
      const helper = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
      const e1 = axis.clone().cross(helper).normalize()
      const pos = vec(ring.center).addScaledVector(e1, ring.radius)
      if (r) pos.setLength(r + lift)
      zoneLabels.push({ pos, text: ring.label, kind: 'zone' })
    }
    for (const zone of next.zones) {
      if (!zone.label || zone.points.length < 2) continue
      const pos = vec(zone.points[Math.floor(zone.points.length / 2)])
      if (r) pos.setLength(r + lift)
      zoneLabels.push({ pos, text: zone.label, kind: 'zone' })
    }
    const stopNames = new Set(next.stops.map((s) => s.name))
    labels = [
      ...legLabels,
      ...zoneLabels,
      ...stopLabels,
      ...next.points
        .filter((p) => !stopNames.has(p.name))
        .map((p) => ({ pos: vec(p.pos), text: p.name, kind: 'place' as const, key: `place:${p.name}` })),
    ]

    const upcoming = next.stops.find((stop) => stop.state === 'next')
    const nextLeg = next.paths.find((path) => path.role === 'next')
    if (upcoming) {
      const stopPos = vec(upcoming.pos)
      if (next.sphereRadius) stopPos.setLength(stopPos.length() + lift)
      let path = (nextLeg?.points ?? []).map(vec)
      const current = next.stops.find((stop) => stop.state === 'current')
      if (path.length >= 2 && current) {
        const here = vec(current.pos)
        if (path[0].distanceToSquared(here) > path[path.length - 1].distanceToSquared(here)) path = path.reverse()
      } else if (current) {
        const here = vec(current.pos)
        if (next.sphereRadius) here.setLength(here.length() + lift)
        path = [here, stopPos]
      }
      nextCue = {
        name: upcoming.name,
        approx: upcoming.unplaced,
        stopPos,
        path,
        distance: nextLeg?.label ?? null,
        distanceApprox: Boolean(nextLeg?.approx),
      }
    } else nextCue = null
    parkShip()
    if (pendingTravel && startTravel(pendingTravel)) return
    if (bodyChanged || prevStop !== nextStop) focus(next.currentFocus ? 'stop' : next.routeFocus ? 'route' : 'whole')
    else if (zoneChanged) focus(focusMode)
    else requestRender()
  }

  const parkShip = () => {
    const current = data?.stops.find((stop) => stop.state === 'current')
    if (!current || !data) {
      shipAnchor = null
      if (!trip) traveler.visible = false
      return
    }
    const at = vec(current.pos)
    const radius = data.sphereRadius
    if (radius) at.setLength(at.length() + Math.max(0.15, radius * 0.0003))
    shipAnchor = at
    if (!trip) {
      traveler.visible = true
      traveler.material.rotation = 0
    }
  }

  const showPathDots = (points: THREE.Vector3[], color: string) => {
    for (const dot of pathDots) {
      content.remove(dot)
      dot.material.map?.dispose()
      dot.material.dispose()
    }
    pathDots = []
    if (points.length < 2) return
    const samples = samplePath(points, 14)
    const lift = data?.sphereRadius ? Math.max(0.15, data.sphereRadius * 0.0003) : 0
    for (const point of samples) {
      const at = point.clone()
      if (data?.sphereRadius) at.setLength(at.length() + lift)
      const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: dotTexture.clone(),
          color,
          depthTest: false,
          depthWrite: false,
          sizeAttenuation: false,
          transparent: true,
          opacity: 0.35,
        }),
      )
      sprite.position.copy(at)
      sprite.renderOrder = 12
      content.add(sprite)
      pathDots.push(sprite)
    }
  }

  const paintPathDots = () => {
    if (!pathDots.length) return
    const flow = reduceMotion() ? 0 : performance.now() / 140
    pathDots.forEach((dot, index) => {
      dot.visible = facing(dot.position)
      // A bright pulse travels toward the next stop and repeats without a pause.
      const wave = reduceMotion() ? 0.55 : 0.5 + 0.5 * Math.sin((index - flow) * 0.95)
      const glow = wave * wave
      dot.material.opacity = 0.22 + glow * 0.78
      const grow = 0.3 + glow * 0.42
      dot.scale.set(badgeScale * grow, badgeScale * grow, 1)
    })
  }

  const placeShip = () => {
    if (trip || !shipAnchor) return
    traveler.visible = facing(shipAnchor)
    if (!traveler.visible) return
    // Stay on the stop so body framing can put the ship on the view center.
    traveler.position.copy(shipAnchor)
    traveler.material.rotation = 0
  }

  const stopPose = (center: V3, extent: number) => {
    const r = data?.sphereRadius ?? null
    const target = vec(center)
    const dir = new THREE.Vector3()
    let dist: number
    if (data?.kind === 'body') {
      if (r && target.lengthSq() > 0) target.setLength(r)
      const up = target.lengthSq() > 0 ? target.clone().normalize() : new THREE.Vector3(0, 1, 0)
      const north = new THREE.Vector3(0, 1, 0).addScaledVector(up, -up.y)
      if (north.lengthSq() < 1e-6) north.set(0, 0, -1)
      dir.copy(up).multiplyScalar(0.82).addScaledVector(north.normalize(), -0.57)
      dist = Math.max(extent * 3.8, 8)
    } else {
      dir.set(0.25, 1, 0.6)
      dist = Math.max(extent * 2.6, (data?.extent ?? extent) * 0.08)
    }
    dir.normalize()
    return { target, dir, dist }
  }

  const lookAtTravel = (point: THREE.Vector3, dist: number) => {
    const target = point.clone()
    const dir = new THREE.Vector3()
    if (data?.kind === 'body') {
      frameBody(target, dist)
      return
    }
    dir.set(0.25, 1, 0.6)
    dir.normalize()
    camera.position.copy(target).addScaledVector(dir, dist)
    camera.near = Math.max(dist * 1e-4, 1e-4)
    camera.far = dist * 50 + (data?.extent ?? dist) * 10
    camera.updateProjectionMatrix()
    controls.target.copy(target)
    controls.enablePan = true
    controls.update()
  }

  /** Aim the camera at a surface point while orbit stays on the planet center. */
  const frameBody = (surface: THREE.Vector3, height: number) => {
    const radius = data?.sphereRadius ?? Math.max(surface.length(), 1)
    const radial = surface.lengthSq() > 0 ? surface.clone().normalize() : new THREE.Vector3(0, 1, 0)
    const reach = radius + Math.max(height, 1)
    camera.position.copy(radial).multiplyScalar(reach)
    camera.near = Math.max(height * 1e-4, 1e-4)
    camera.far = reach * 50 + (data?.extent ?? radius) * 10
    camera.updateProjectionMatrix()
    controls.target.set(0, 0, 0)
    controls.enablePan = false
    controls.minDistance = radius * 1.01
    controls.maxDistance = radius * 25
    controls.update()
    onTip(null)
    requestRender()
  }

  const finishTravel = (snap: boolean) => {
    const ended = trip != null || pendingTravel != null
    trip = null
    pendingTravel = null
    host.dataset.traveling = ''
    if (snap && data) focus(data.currentFocus ? 'stop' : data.routeFocus ? 'route' : 'whole')
    const nextPath = data?.paths.find((path) => path.role === 'next')
    if (nextPath) showPathDots(nextPath.points.map(vec), COLOR.amber)
    else showPathDots([], COLOR.amber)
    parkShip()
    if (ended) travelEnd?.()
  }

  const startTravel = (request: MapTravel) => {
    if (!data) return false
    const points = travelPoints(data, request.from, request.to)
    if (!points || points.length < 2) {
      finishTravel(true)
      return true
    }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      finishTravel(true)
      return true
    }
    const lengths = [0]
    for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]))
    const total = lengths[lengths.length - 1] || 1
    const fromExtent = Math.max(total, data.currentFocus?.extent ?? 8)
    const toExtent = data.currentFocus?.extent ?? fromExtent
    trip = {
      points,
      lengths,
      total,
      start: performance.now(),
      duration: 1200,
      fromDist: stopPose(data.currentFocus?.center ?? [points[0].x, points[0].y, points[0].z], fromExtent).dist,
      toDist: stopPose(data.currentFocus?.center ?? [points[points.length - 1].x, points[points.length - 1].y, points[points.length - 1].z], toExtent).dist,
    }
    // Hold the destination framing wide enough to see the hop, then settle on the stop.
    trip.fromDist = Math.max(trip.fromDist, total * 0.7)
    trip.toDist = Math.max(data.kind === 'body' ? toExtent * 3.8 : toExtent * 2.6, 8)
    traveler.visible = true
    showPathDots(points, COLOR.mint)
    host.dataset.traveling = '1'
    onTip(null)
    requestRender()
    return true
  }

  const stepTravel = () => {
    if (!trip) return
    const raw = Math.min(1, (performance.now() - trip.start) / trip.duration)
    const t = raw * raw * (3 - 2 * raw)
    const point = pointAlong(trip.points, trip.lengths, trip.total * t)
    const lift = data?.sphereRadius ? Math.max(0.15, data.sphereRadius * 0.0003) : 0
    if (data?.sphereRadius) point.setLength(point.length() + lift)
    traveler.position.copy(point)
    traveler.visible = true
    const cruise = Math.max(trip.fromDist, trip.toDist, trip.total * 0.85)
    const dist = raw < 0.5
      ? THREE.MathUtils.lerp(trip.fromDist, cruise, raw * 2)
      : THREE.MathUtils.lerp(cruise, trip.toDist, (raw - 0.5) * 2)
    // Keep the ship on the camera target so it stays centered for the whole hop.
    lookAtTravel(point, dist)
    const ahead = pointAlong(trip.points, trip.lengths, Math.min(trip.total, trip.total * t + trip.total * 0.02))
    aimShip(point, ahead)
    if (raw >= 1) finishTravel(true)
  }

  const aimShip = (from: THREE.Vector3, to: THREE.Vector3) => {
    const a = from.clone().project(camera)
    const b = to.clone().project(camera)
    traveler.material.rotation = Math.atan2(b.x - a.x, b.y - a.y)
  }

  const focus = (mode: MapFocusMode) => {
    focusMode = mode
    if (trip || pendingTravel) finishTravel(false)
    if (!data) return
    const r = data.sphereRadius
    const target = new THREE.Vector3()
    const dir = new THREE.Vector3()
    let dist: number
    const route = data.routeFocus
    const stop = data.currentFocus
    if (mode === 'stop' && stop) {
      target.copy(vec(stop.center))
      if (data.kind === 'body') {
        if (r && target.lengthSq() > 0) target.setLength(r)
        const up = target.lengthSq() > 0 ? target.clone().normalize() : new THREE.Vector3(0, 1, 0)
        const north = new THREE.Vector3(0, 1, 0).addScaledVector(up, -up.y)
        if (north.lengthSq() < 1e-6) north.set(0, 0, -1)
        dir.copy(up).multiplyScalar(0.82).addScaledVector(north.normalize(), -0.57)
        dist = Math.max(stop.extent * 3.8, 8)
      } else {
        dir.set(0.25, 1, 0.6)
        dist = Math.max(stop.extent * 2.6, data.extent * 0.08)
      }
    } else if (mode === 'route' && route) {
      target.copy(vec(route.center))
      if (data.kind === 'body') {
        const extent = Math.max(route.extent, 1.5)
        if (r && target.lengthSq() > 0) target.setLength(r)
        const up = target.lengthSq() > 0 ? target.clone().normalize() : new THREE.Vector3(0, 1, 0)
        const north = new THREE.Vector3(0, 1, 0).addScaledVector(up, -up.y)
        if (north.lengthSq() < 1e-6) north.set(0, 0, -1)
        dir.copy(up).multiplyScalar(0.82).addScaledVector(north.normalize(), -0.57)
        dist = extent * 3.2
      } else {
        dir.set(0.25, 1, 0.6)
        dist = Math.max(route.extent, data.extent * 0.01) * 3
      }
    } else {
      const along = route && data.kind === 'body' ? vec(route.center) : new THREE.Vector3(0.6, 0.5, 0.8)
      if (along.lengthSq() < 1e-9) along.set(0.6, 0.5, 0.8)
      dir.copy(along.normalize()).add(new THREE.Vector3(0, 0.35, 0))
      if (data.kind === 'system') dir.set(0.2, 1, 0.45)
      dist = (r ?? data.extent) * (data.kind === 'system' ? 2.4 : 3.2)
    }
    dir.normalize()
    if (data.kind === 'body' && r) {
      const surface = target.lengthSq() > 0 ? target : dir
      const height = mode === 'whole' ? Math.max(dist - r, r * 0.4) : dist
      frameBody(surface, height)
      return
    }
    camera.position.copy(target).addScaledVector(dir, dist)
    camera.near = Math.max(dist * 1e-4, 1e-4)
    camera.far = dist * 50 + data.extent * 10
    camera.updateProjectionMatrix()
    controls.target.copy(target)
    controls.enablePan = true
    controls.minDistance = data.kind === 'system' ? data.extent * 1e-4 : 0.05
    controls.maxDistance = (r ?? data.extent) * 25
    controls.update()
    onTip(null)
    requestRender()
  }

  return {
    setData,
    focus,
    setTravel: (travel, onEnd) => {
      travelEnd = onEnd
      if (!travel) {
        pendingTravel = null
        return
      }
      pendingTravel = travel
      if (data) startTravel(travel)
    },
    setLabels: (show) => {
      showLabels = show
      requestRender()
    },
    dispose: () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener(TEXT_ZOOM_EVENT, onTextZoom)
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointerleave', onLeave)
      controls.dispose()
      trip = null
      traveler.material.map?.dispose()
      traveler.material.dispose()
      cueMark.material.map?.dispose()
      cueMark.material.dispose()
      clear()
      dotTexture.dispose()
      haloTexture.dispose()
      renderer.dispose()
      canvas.remove()
      labelLayer.remove()
    },
  }
}

function graticule(radius: number): THREE.LineSegments {
  const pts: number[] = []
  const seg = 96
  const push = (a: THREE.Vector3, b: THREE.Vector3) => pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
  const onSphere = (lat: number, lon: number) =>
    new THREE.Vector3(
      radius * Math.cos(lat) * Math.cos(lon),
      radius * Math.sin(lat),
      -radius * Math.cos(lat) * Math.sin(lon),
    )
  for (let lat = -75; lat <= 75; lat += 15) {
    const phi = (lat * Math.PI) / 180
    for (let i = 0; i < seg; i++) {
      push(onSphere(phi, (i / seg) * Math.PI * 2), onSphere(phi, ((i + 1) / seg) * Math.PI * 2))
    }
  }
  for (let lon = 0; lon < 360; lon += 15) {
    const lam = (lon * Math.PI) / 180
    for (let i = 0; i < seg / 2; i++) {
      const a = -Math.PI / 2 + (i / (seg / 2)) * Math.PI
      const b = -Math.PI / 2 + ((i + 1) / (seg / 2)) * Math.PI
      push(onSphere(a, lam), onSphere(b, lam))
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  return new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ color: COLOR.grid, transparent: true, opacity: 0.35 }),
  )
}

function travelPoints(data: MapSceneData, from: number, to: number): THREE.Vector3[] | null {
  const path = data.paths.find(
    (item) =>
      (item.fromIndex === from && item.toIndex === to) || (item.fromIndex === to && item.toIndex === from),
  )
  if (path && path.points.length >= 2) {
    const points = path.points.map(vec)
    const forward = path.fromIndex === from && path.toIndex === to
    return forward ? points : points.reverse()
  }
  const start = stopForStep(data, from)
  const end = stopForStep(data, to)
  if (!start || !end) return null
  if (start.pos.every((n, i) => Math.abs(n - end.pos[i]) < 1e-6)) return null
  return [vec(start.pos), vec(end.pos)]
}

function stopForStep(data: MapSceneData, step: number): MapStop | undefined {
  return data.stops.find((stop) => step >= stop.routeIndex && step <= stop.routeEnd)
}

function samplePath(points: THREE.Vector3[], count: number): THREE.Vector3[] {
  const lengths = [0]
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1] + points[i].distanceTo(points[i - 1]))
  const total = lengths[lengths.length - 1] || 1
  const dots = Math.max(4, count)
  const out: THREE.Vector3[] = []
  for (let i = 1; i <= dots; i++) out.push(pointAlong(points, lengths, (total * i) / (dots + 1)))
  return out
}

function pointAlong(points: THREE.Vector3[], lengths: number[], distance: number): THREE.Vector3 {
  if (distance <= 0) return points[0].clone()
  const total = lengths[lengths.length - 1]
  if (distance >= total) return points[points.length - 1].clone()
  let i = 1
  while (i < lengths.length && lengths[i] < distance) i++
  const span = lengths[i] - lengths[i - 1] || 1
  const t = (distance - lengths[i - 1]) / span
  return points[i - 1].clone().lerp(points[i], t)
}

function shipTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.fillStyle = 'rgba(11, 26, 17, 0.72)'
  g.beginPath()
  g.arc(32, 32, 30, 0, Math.PI * 2)
  g.fill()
  g.strokeStyle = COLOR.mint
  g.lineWidth = 3
  g.stroke()
  g.fillStyle = COLOR.fog
  g.strokeStyle = COLOR.mint
  g.lineWidth = 2
  g.beginPath()
  g.moveTo(32, 8)
  g.lineTo(40, 28)
  g.lineTo(54, 40)
  g.lineTo(40, 38)
  g.lineTo(38, 52)
  g.lineTo(32, 46)
  g.lineTo(26, 52)
  g.lineTo(24, 38)
  g.lineTo(10, 40)
  g.lineTo(24, 28)
  g.closePath()
  g.fill()
  g.stroke()
  const texture = new THREE.CanvasTexture(c)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function pathLine(
  path: MapSceneData['paths'][number],
  width: number,
  height: number,
  lineMats: LineMaterial[],
): THREE.Object3D {
  const role: PathRole = path.role
  if (role === 'current' || role === 'next') {
    const geo = new LineGeometry()
    geo.setPositions(path.points.flatMap((point) => point))
    const mat = new LineMaterial({
      color: role === 'next' ? COLOR.amber : COLOR.mint,
      linewidth: role === 'current' ? 4.5 : 2.2,
      transparent: true,
      opacity: role === 'next' ? 0.28 : 1,
    })
    mat.resolution.set(width, height)
    lineMats.push(mat)
    const line = new Line2(geo, mat)
    line.computeLineDistances()
    return line
  }
  const geo = new THREE.BufferGeometry().setFromPoints(path.points.map(vec))
  const mat = new THREE.LineBasicMaterial({
    color: role === 'done' ? COLOR.doneLine : COLOR.mint,
    transparent: true,
    opacity: role === 'done' ? 0.55 : 0.45,
  })
  return new THREE.Line(geo, mat)
}

function ringTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  g.strokeStyle = COLOR.mint
  g.lineWidth = 5
  g.beginPath()
  g.arc(32, 32, 24, 0, Math.PI * 2)
  g.stroke()
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function circleTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 32
  const g = c.getContext('2d')!
  g.fillStyle = '#ffffff'
  g.beginPath()
  g.arc(16, 16, 13, 0, Math.PI * 2)
  g.fill()
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

function badgeTexture(stop: Pick<MapStop, 'label' | 'state' | 'unplaced'>) {
  const h = 64
  const font = '700 34px "Exo 2", system-ui, sans-serif'
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = font
  const label = stop.unplaced && stop.label !== '?' ? `${stop.label}?` : stop.label
  const w = Math.max(h, Math.ceil(measure.measureText(label).width) + 30)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')!
  const palette = {
    start: { fill: COLOR.dark, stroke: COLOR.steel, text: COLOR.steel },
    done: { fill: '#1d3327', stroke: COLOR.doneLine, text: COLOR.muted },
    current: { fill: COLOR.mint, stroke: COLOR.fog, text: '#0b1a11' },
    next: { fill: COLOR.dark, stroke: COLOR.amber, text: COLOR.amber },
    todo: { fill: COLOR.dark, stroke: COLOR.mint, text: COLOR.mint },
  }[stop.state]
  const stroke = stop.unplaced ? COLOR.amber : palette.stroke
  const text = stop.unplaced && stop.state !== 'current' ? COLOR.amber : palette.text
  g.lineWidth = 5
  g.fillStyle = palette.fill
  g.strokeStyle = stroke
  if (stop.unplaced) g.setLineDash([9, 6])
  g.beginPath()
  g.roundRect(4, 4, w - 8, h - 8, (h - 8) / 2)
  g.fill()
  g.stroke()
  g.setLineDash([])
  g.fillStyle = text
  g.font = font
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(label, w / 2, h / 2 + 2)
  const texture = new THREE.CanvasTexture(c)
  texture.colorSpace = THREE.SRGBColorSpace
  return { texture, aspect: w / h }
}

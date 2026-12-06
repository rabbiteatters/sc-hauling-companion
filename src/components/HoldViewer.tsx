import { Canvas, type ThreeEvent, useThree } from '@react-three/fiber'
import { Edges, GizmoHelper, Html, OrbitControls } from '@react-three/drei'
import { HoldViewcube } from './HoldViewcube'
import {
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  PerspectiveCamera,
  Vector3,
  type Camera,
  type Object3D,
} from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import type { ShipLayout } from '../api/cargoGrids'
import {
  orderRacks,
  rackFullLabel,
  type OrderedRack,
} from '../lib/holdRacks'
import type { PackedCrate } from '../lib/cargoPack'
import {
  getRackNamesForShip,
  setRackCustomName,
} from '../lib/rackNames'

interface HoldViewerProps {
  layout: ShipLayout
  placed: PackedCrate[]
}

function dimLabel(a: number, b: number, c: number) {
  return `${a}×${b}×${c}`
}

const _labelScreen = new Vector3()

/**
 * Project a label anchor to screen space and keep the chip fully inside the
 * canvas (accounts for Html `center` = translate -50%/−50%).
 */
function clampLabelScreenPos(
  el: Object3D,
  camera: Camera,
  size: { width: number; height: number },
  halfW: number,
  halfH: number,
): [number, number] {
  _labelScreen.setFromMatrixPosition(el.matrixWorld)
  _labelScreen.project(camera)
  const wh = size.width / 2
  const hh = size.height / 2
  let x = _labelScreen.x * wh + wh
  let y = -(_labelScreen.y * hh) + hh
  const padX = Math.min(halfW, size.width / 2)
  const padY = Math.min(halfH, size.height / 2)
  x = Math.min(Math.max(x, padX), size.width - padX)
  y = Math.min(Math.max(y, padY), size.height - padY)
  return [x, y]
}

const rackLabelScreenPos = (
  el: Object3D,
  camera: Camera,
  size: { width: number; height: number },
) => clampLabelScreenPos(el, camera, size, 78, 22)

const crateLabelScreenPos = (
  el: Object3D,
  camera: Camera,
  size: { width: number; height: number },
) => clampLabelScreenPos(el, camera, size, 28, 14)

const tagLabelScreenPos = (
  el: Object3D,
  camera: Camera,
  size: { width: number; height: number },
) => clampLabelScreenPos(el, camera, size, 28, 14)

/**
 * World-Y headroom above rack tops so Html rack labels stay inside the
 * fitted frustum (title + meta chip ≈ 1.6–2.2 screen units).
 */
const LABEL_HEADROOM = 3.4

function layoutBounds(layout: ShipLayout) {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (const r of layout.racks) {
    const [ox, oy, oz] = r.origin
    minX = Math.min(minX, ox)
    minY = Math.min(minY, oy)
    minZ = Math.min(minZ, oz)
    maxX = Math.max(maxX, ox + r.grid.length)
    maxY = Math.max(maxY, oy + r.grid.width)
    maxZ = Math.max(maxZ, oz + r.grid.stack + LABEL_HEADROOM)
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ }
}

/** Bow (+X) arrow and Port / Stbd / Bow / Aft markers in packer→three space. */
function ShipHeading({ layout }: { layout: ShipLayout }) {
  const b = useMemo(() => layoutBounds(layout), [layout])
  const cx = (b.minX + b.maxX) / 2
  const cy = (b.minY + b.maxY) / 2
  const floor = b.minZ
  const spanX = Math.max(4, b.maxX - b.minX)
  const spanY = Math.max(4, b.maxY - b.minY)
  const bowX = b.maxX + Math.max(1.2, spanX * 0.06)
  const aftX = b.minX - Math.max(1.2, spanX * 0.06)
  // Bow-up view: packer −Y / three −Z = left (port), +Y = right (stbd).
  const leftZ = b.minY - Math.max(1.2, spanY * 0.08)
  const rightZ = b.maxY + Math.max(1.2, spanY * 0.08)
  const shaftLen = Math.max(3, spanX * 0.28)
  const shaftStart = b.maxX - shaftLen * 0.15
  const shaftMidX = (shaftStart + bowX) / 2

  return (
    <group>
      {/* Deck centerline toward bow (+X → three X, screen-up) */}
      <mesh position={[shaftMidX, floor + 0.04, cy]}>
        <boxGeometry args={[shaftLen, 0.06, 0.18]} />
        <meshStandardMaterial color="#d8e6f5" emissive="#6a90b8" emissiveIntensity={0.25} />
      </mesh>
      {/* Arrow head pointing bow */}
      <mesh position={[bowX, floor + 0.05, cy]} rotation={[0, 0, -Math.PI / 2]}>
        <coneGeometry args={[0.55, 1.4, 3]} />
        <meshStandardMaterial color="#f0f6ff" emissive="#8eb4d8" emissiveIntensity={0.35} />
      </mesh>
      <Html
        position={[bowX + 0.2, floor + 1.1, cy]}
        center
        calculatePosition={tagLabelScreenPos}
        style={{ pointerEvents: 'none' }}
      >
        <div className="hold-heading-tag">BOW</div>
      </Html>
      <Html
        position={[aftX, floor + 1.1, cy]}
        center
        calculatePosition={tagLabelScreenPos}
        style={{ pointerEvents: 'none' }}
      >
        <div className="hold-heading-tag">AFT</div>
      </Html>
      <Html
        position={[cx, floor + 1.1, leftZ]}
        center
        calculatePosition={tagLabelScreenPos}
        style={{ pointerEvents: 'none' }}
      >
        <div className="hold-heading-tag">PORT</div>
      </Html>
      <Html
        position={[cx, floor + 1.1, rightZ]}
        center
        calculatePosition={tagLabelScreenPos}
        style={{ pointerEvents: 'none' }}
      >
        <div className="hold-heading-tag">STBD</div>
      </Html>
    </group>
  )
}

function RackMesh({
  ordered,
  displayName,
  highlight,
  showLabel,
}: {
  ordered: OrderedRack
  displayName: string
  highlight?: boolean
  showLabel: boolean
}) {
  const { rack, sideLabel, depthLabel } = ordered
  const { length, width, stack } = rack.grid
  const [ox, oy, oz] = rack.origin
  const cx = ox + length / 2
  const cy = oy + width / 2
  const cz = oz + stack / 2
  const labelY = oz + stack + 0.55
  const sideBits = [sideLabel, depthLabel].filter(Boolean).join(' · ')

  return (
    <group>
      <mesh position={[cx, oz + 0.02, cy]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[length, width]} />
        <meshStandardMaterial
          color={highlight ? '#7eb0d8' : '#3d556c'}
          transparent
          opacity={highlight ? 0.55 : 0.4}
          depthWrite={false}
        />
      </mesh>
      <mesh position={[cx, cz, cy]}>
        <boxGeometry args={[length, stack, width]} />
        <meshStandardMaterial
          color={highlight ? '#8ec0e8' : '#6b8cae'}
          transparent
          opacity={highlight ? 0.28 : 0.14}
          depthWrite={false}
        />
        <Edges threshold={12} color={highlight ? '#e8f4ff' : '#b4cce0'} />
      </mesh>
      {showLabel && (
        <Html
          position={[cx, labelY, cy]}
          center
          calculatePosition={rackLabelScreenPos}
          style={{ pointerEvents: 'none' }}
          zIndexRange={[80, 40]}
        >
          <div className={`hold-rack-label${highlight ? ' is-hot' : ''}`}>
            <span className="hold-label-title">{displayName}</span>
            <span className="hold-label-meta">
              {sideBits}
              {sideBits ? ' · ' : ''}
              {dimLabel(length, width, stack)} · {rack.capacityScu} SCU
            </span>
          </div>
        </Html>
      )}
    </group>
  )
}

function CrateMesh({
  crate,
  crateKey,
  showDims,
  showLabel,
  onHover,
  onPress,
}: {
  crate: PackedCrate
  crateKey: string
  showDims: boolean
  showLabel: boolean
  onHover: (key: string | null) => void
  onPress: (key: string) => void
}) {
  const [dx, dy, dz] = crate.size
  const [px, py, pz] = crate.position

  const stop = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
  }

  const label = showDims ? dimLabel(dx, dy, dz) : `${crate.sizeScu}`
  const boxW = dx * 0.92
  const boxH = dz * 0.92
  const boxD = dy * 0.92

  return (
    <mesh
      position={[px, pz, py]}
      onPointerOver={(e) => {
        stop(e)
        onHover(crateKey)
      }}
      onPointerOut={() => onHover(null)}
      onPointerDown={(e) => {
        stop(e)
        onPress(crateKey)
      }}
    >
      <boxGeometry args={[boxW, boxH, boxD]} />
      <meshStandardMaterial
        color={crate.color}
        roughness={0.45}
        metalness={0.1}
        transparent
        opacity={0.92}
        emissive={showDims ? crate.color : '#000000'}
        emissiveIntensity={showDims ? 0.22 : 0}
      />
      <Edges threshold={15} color={showDims ? '#f0f6ff' : '#0c1220'} />
      {showLabel && (
        <Html
          center
          calculatePosition={crateLabelScreenPos}
          style={{ pointerEvents: 'none' }}
          zIndexRange={[100, 50]}
        >
          <div
            className={`hold-crate-label${showDims ? ' is-dims' : ''}`}
            aria-label={
              showDims ? `Dimensions ${label}` : `${crate.sizeScu} SCU`
            }
          >
            <span className="hold-label-title">{label}</span>
          </div>
        </Html>
      )}
    </mesh>
  )
}

export type CameraFocus =
  | { mode: 'ship'; token: number; keepOrientation?: boolean }
  | { mode: 'rack'; rackId: string; token: number }

/** Top–port–aft corner direction (three: X aft−, Y up+, Z port−). */
const DEFAULT_VIEW_DIR = new Vector3(-0.72, 0.85, -0.72).normalize()

type FitBox = {
  center: Vector3
  /** Half-extents in three axes (X fore/aft, Y up, Z lateral). */
  half: Vector3
}

function holdFitBox(layout: ShipLayout): FitBox {
  const b = layoutBounds(layout)
  return {
    center: new Vector3(
      (b.minX + b.maxX) / 2,
      (b.minZ + b.maxZ) / 2,
      (b.minY + b.maxY) / 2,
    ),
    half: new Vector3(
      Math.max((b.maxX - b.minX) / 2, 0.5),
      Math.max((b.maxZ - b.minZ) / 2, 0.5),
      Math.max((b.maxY - b.minY) / 2, 0.5),
    ),
  }
}

function holdCenter(layout: ShipLayout): Vector3 {
  return holdFitBox(layout).center
}

function rackFitBox(rack: OrderedRack['rack']): FitBox {
  const { length, width, stack } = rack.grid
  const [ox, oy, oz] = rack.origin
  const top = oz + stack + LABEL_HEADROOM
  const minY = oz
  return {
    center: new Vector3(
      ox + length / 2,
      (minY + top) / 2,
      oy + width / 2,
    ),
    half: new Vector3(
      Math.max(length / 2, 0.5),
      Math.max((top - minY) / 2, 0.5),
      Math.max(width / 2, 0.5),
    ),
  }
}

/**
 * Tight zoom-to-fit: project AABB half-extents onto the camera right/up axes
 * (far tighter than a bounding-sphere fit for flat holds).
 */
function fitDistanceForBox(
  camera: PerspectiveCamera,
  half: Vector3,
  direction: Vector3,
  padding = 1.14,
): number {
  const dir = direction.clone().normalize()
  const worldUp = new Vector3(0, 1, 0)
  const right = new Vector3().crossVectors(dir, worldUp)
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0)
  else right.normalize()
  const camUp = new Vector3().crossVectors(right, dir).normalize()

  const halfW =
    half.x * Math.abs(right.x) +
    half.y * Math.abs(right.y) +
    half.z * Math.abs(right.z)
  const halfH =
    half.x * Math.abs(camUp.x) +
    half.y * Math.abs(camUp.y) +
    half.z * Math.abs(camUp.z)

  const vFov = (camera.fov * Math.PI) / 180
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(camera.aspect, 0.01))
  const distV = halfH / Math.tan(vFov / 2)
  const distH = halfW / Math.tan(hFov / 2)
  return Math.max(distV, distH, 4) * padding
}

function applyFramedView(
  camera: Camera,
  controls: OrbitControlsImpl | null,
  box: FitBox,
  direction: Vector3,
  aspect?: number,
) {
  const dir =
    direction.lengthSq() > 1e-8
      ? direction.clone().normalize()
      : DEFAULT_VIEW_DIR.clone()
  let dist = 40
  if (camera instanceof PerspectiveCamera) {
    if (aspect && aspect > 0) {
      camera.aspect = aspect
    }
    dist = fitDistanceForBox(camera, box.half, dir)
    camera.near = 0.1
    camera.far = Math.max(800, dist * 12)
    camera.updateProjectionMatrix()
  }
  camera.up.set(0, 1, 0)
  camera.position.copy(box.center).addScaledVector(dir, dist)
  camera.lookAt(box.center)
  if (controls) {
    controls.object.up.set(0, 1, 0)
    controls.target.copy(box.center)
    controls.maxDistance = Math.max(controls.maxDistance, dist * 2.5)
    controls.update()
  }
}

function viewDirection(
  camera: Camera,
  controls: OrbitControlsImpl | null,
): Vector3 {
  if (controls) {
    const offset = camera.position.clone().sub(controls.target)
    if (offset.lengthSq() > 1e-6) return offset.normalize()
  }
  return DEFAULT_VIEW_DIR.clone()
}

/** Default: top–port–aft corner, zoomed to fit the whole hold. */
function frameShip(
  layout: ShipLayout,
  camera: Camera,
  controls: OrbitControlsImpl | null,
  keepOrientation = false,
  aspect?: number,
) {
  const box = holdFitBox(layout)
  const dir = keepOrientation
    ? viewDirection(camera, controls)
    : DEFAULT_VIEW_DIR.clone()
  applyFramedView(camera, controls, box, dir, aspect)
}

/** Focus a rack while keeping the current orbit orientation. */
function frameRack(
  rack: OrderedRack['rack'],
  camera: Camera,
  controls: OrbitControlsImpl | null,
  aspect?: number,
) {
  applyFramedView(
    camera,
    controls,
    rackFitBox(rack),
    viewDirection(camera, controls),
    aspect,
  )
}

/** Fit + center on the whole hold without changing orientation (view cube). */
function fitCenterShip(
  layout: ShipLayout,
  camera: Camera,
  controls: OrbitControlsImpl | null,
  aspect?: number,
) {
  frameShip(layout, camera, controls, true, aspect)
}

function CameraController({
  layout,
  focus,
  controlsRef,
  ordered,
}: {
  layout: ShipLayout
  focus: CameraFocus
  controlsRef: React.RefObject<OrbitControlsImpl | null>
  ordered: OrderedRack[]
}) {
  const { camera, size } = useThree()
  useEffect(() => {
    const controls = controlsRef.current
    const aspect = size.width / Math.max(size.height, 1)
    if (focus.mode === 'ship') {
      frameShip(
        layout,
        camera,
        controls,
        focus.keepOrientation === true,
        aspect,
      )
      return
    }
    const hit = ordered.find((o) => o.rack.id === focus.rackId)
    if (hit) frameRack(hit.rack, camera, controls, aspect)
    else frameShip(layout, camera, controls, false, aspect)
  }, [camera, layout, focus, controlsRef, ordered, size.width, size.height])
  return null
}

function Scene({
  layout,
  placed,
  hovered,
  pressed,
  selectedRackId,
  cameraFocus,
  showLabels,
  ordered,
  displayNames,
  onHover,
  onPress,
}: HoldViewerProps & {
  hovered: string | null
  pressed: string | null
  selectedRackId: string | null
  cameraFocus: CameraFocus
  showLabels: boolean
  ordered: OrderedRack[]
  displayNames: Record<string, string>
  onHover: (key: string | null) => void
  onPress: (key: string) => void
}) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null)
  const { camera, size } = useThree()
  const center = useMemo(() => {
    const c = holdCenter(layout)
    return [c.x, c.y, c.z] as [number, number, number]
  }, [layout])

  const centerVec = useMemo(
    () => new Vector3(center[0], center[1], center[2]),
    [center],
  )

  const fitAndCenterHold = () => {
    fitCenterShip(
      layout,
      camera,
      controlsRef.current,
      size.width / Math.max(size.height, 1),
    )
  }

  const active = hovered ?? pressed

  return (
    <>
      <CameraController
        layout={layout}
        focus={cameraFocus}
        controlsRef={controlsRef}
        ordered={ordered}
      />
      <ambientLight intensity={0.55} />
      <directionalLight position={[12, 18, 8]} intensity={1.1} />
      <directionalLight position={[-10, 6, -8]} intensity={0.35} />
      <group>
        <ShipHeading layout={layout} />
        {ordered.map((o) => (
          <RackMesh
            key={o.rack.id}
            ordered={o}
            displayName={displayNames[o.rack.id] ?? o.label}
            highlight={selectedRackId === o.rack.id}
            showLabel={showLabels}
          />
        ))}
        {placed.map((c, i) => {
          const crateKey = `${c.rackId}-${i}`
          return (
            <CrateMesh
              key={crateKey}
              crate={c}
              crateKey={crateKey}
              showDims={active === crateKey}
              showLabel={showLabels}
              onHover={onHover}
              onPress={onPress}
            />
          )
        })}
      </group>
      <OrbitControls
        ref={controlsRef}
        makeDefault
        target={center}
        enableDamping
        dampingFactor={0.05}
        rotateSpeed={1.15}
        panSpeed={1}
        zoomSpeed={1}
        minDistance={3}
        maxDistance={400}
      />
      <GizmoHelper
        alignment="top-right"
        margin={[72, 72]}
        onTarget={() => {
          fitAndCenterHold()
          return centerVec
        }}
      >
        <HoldViewcube onSnap={fitAndCenterHold} />
      </GizmoHelper>
    </>
  )
}

function rackDisplayName(
  o: OrderedRack,
  custom: Record<string, string>,
): string {
  return custom[o.rack.id]?.trim() || o.label
}

export function HoldViewer({ layout, placed }: HoldViewerProps) {
  const [hovered, setHovered] = useState<string | null>(null)
  const [pressed, setPressed] = useState<string | null>(null)
  const [selectedRackId, setSelectedRackId] = useState<string | null>(null)
  const [cameraFocus, setCameraFocus] = useState<CameraFocus>({
    mode: 'ship',
    token: 0,
  })
  const [showLabels, setShowLabels] = useState(true)
  const [editingNames, setEditingNames] = useState(false)
  const [customNames, setCustomNames] = useState<Record<string, string>>(() =>
    getRackNamesForShip(layout.id),
  )
  const [draftNames, setDraftNames] = useState<Record<string, string>>({})
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const ordered = useMemo(() => orderRacks(layout.racks), [layout.racks])

  useEffect(() => {
    setCustomNames(getRackNamesForShip(layout.id))
    setSelectedRackId(null)
    setCameraFocus({ mode: 'ship', token: Date.now() })
    setEditingNames(false)
  }, [layout.id])

  const displayNames = useMemo(() => {
    const map: Record<string, string> = {}
    for (const o of ordered) {
      map[o.rack.id] = rackDisplayName(o, customNames)
    }
    return map
  }, [ordered, customNames])

  const recenterShip = () => {
    setSelectedRackId(null)
    setCameraFocus({
      mode: 'ship',
      token: Date.now(),
      keepOrientation: true,
    })
  }

  const selectRack = (rackId: string) => {
    if (selectedRackId === rackId) {
      recenterShip()
      return
    }
    setSelectedRackId(rackId)
  }

  const focusRackCamera = (rackId: string) => {
    setSelectedRackId(rackId)
    setCameraFocus({ mode: 'rack', rackId, token: Date.now() })
  }

  const handleRackClick = (rackId: string) => {
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current)
      clickTimerRef.current = null
      focusRackCamera(rackId)
      return
    }
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null
      selectRack(rackId)
    }, 220)
  }

  const startEditing = () => {
    const drafts: Record<string, string> = {}
    for (const o of ordered) {
      drafts[o.rack.id] = customNames[o.rack.id] ?? ''
    }
    setDraftNames(drafts)
    setEditingNames(true)
  }

  const saveEditing = () => {
    const next: Record<string, string> = { ...customNames }
    for (const o of ordered) {
      const value = (draftNames[o.rack.id] ?? '').trim()
      setRackCustomName(layout.id, o.rack.id, value)
      if (value) next[o.rack.id] = value
      else delete next[o.rack.id]
    }
    setCustomNames(next)
    setEditingNames(false)
  }

  const cancelEditing = () => {
    setEditingNames(false)
    setDraftNames({})
  }

  return (
    <div className="hold-viewer">
      <div className="hold-viewer-toolbar">
        <label className="hold-label-toggle">
          <input
            type="checkbox"
            checked={showLabels}
            onChange={(e) => setShowLabels(e.target.checked)}
          />
          <span>Labels</span>
        </label>
        <span className="hold-label-toggle-hint">
          click highlight · double-click focus (keep angle) · cube fits
        </span>
      </div>
      <div className="hold-canvas-shell">
        <div className="hold-canvas">
          <Canvas
            camera={{ position: [18, 14, 22], fov: 42, near: 0.1, far: 800 }}
            dpr={[1, 1.75]}
            gl={{ antialias: true, alpha: true }}
            onPointerMissed={() => {
              setHovered(null)
              setPressed(null)
            }}
          >
            <Suspense fallback={null}>
              <Scene
                layout={layout}
                placed={placed}
                hovered={hovered}
                pressed={pressed}
                selectedRackId={selectedRackId}
                cameraFocus={cameraFocus}
                showLabels={showLabels}
                ordered={ordered}
                displayNames={displayNames}
                onHover={setHovered}
                onPress={(key) =>
                  setPressed((prev) => (prev === key ? null : key))
                }
              />
            </Suspense>
          </Canvas>
        </div>
        <div className="hold-heading-legend" aria-hidden>
          <span>PORT</span>
          <span className="hold-heading-legend-bow">BOW ↑ · AFT ↓</span>
          <span>STBD</span>
        </div>
      </div>
      <div className="hold-rack-roster-wrap">
        <div className="hold-rack-roster-bar">
          <span className="hold-rack-roster-title">Racks</span>
          {editingNames ? (
            <div className="hold-rack-roster-actions">
              <button
                type="button"
                className="hold-rack-edit-btn"
                onClick={cancelEditing}
              >
                Cancel
              </button>
              <button
                type="button"
                className="hold-rack-edit-btn is-primary"
                onClick={saveEditing}
              >
                Save
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="hold-rack-edit-btn"
              onClick={startEditing}
            >
              Edit
            </button>
          )}
        </div>
        <ul className="hold-rack-roster" aria-label="Cargo racks">
          {ordered.map((o) => {
            const name = displayNames[o.rack.id]
            if (editingNames) {
              return (
                <li key={o.rack.id}>
                  <label className="hold-rack-chip hold-rack-chip-edit">
                    <span className="hold-rack-edit-default">{o.label}</span>
                    <input
                      type="text"
                      className="hold-rack-name-input"
                      value={draftNames[o.rack.id] ?? ''}
                      placeholder={o.label}
                      maxLength={40}
                      onChange={(e) =>
                        setDraftNames((prev) => ({
                          ...prev,
                          [o.rack.id]: e.target.value,
                        }))
                      }
                      aria-label={`Rename ${o.label}`}
                    />
                  </label>
                </li>
              )
            }
            return (
              <li key={o.rack.id}>
                <button
                  type="button"
                  className={`hold-rack-chip${selectedRackId === o.rack.id ? ' is-hot' : ''}`}
                  onClick={() => handleRackClick(o.rack.id)}
                  title={`${rackFullLabel(o)} — click highlight, double-click focus`}
                >
                  <strong>{name}</strong>
                  <span>
                    {[o.sideLabel, o.depthLabel].filter(Boolean).join(' · ')}
                    {' · '}
                    {dimLabel(
                      o.rack.grid.length,
                      o.rack.grid.width,
                      o.rack.grid.stack,
                    )}{' '}
                    · {o.rack.capacityScu} SCU
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

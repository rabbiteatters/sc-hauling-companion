import { useGizmoContext } from '@react-three/drei'
import { useThree, type ThreeEvent } from '@react-three/fiber'
import { useMemo, useRef, useState } from 'react'
import { CanvasTexture, Vector3 } from 'three'

const FACES = ['BOW', 'AFT', 'TOP', 'BOTTOM', 'STBD', 'PORT'] as const
const DRAG_PX = 5

const makePos = (xyz: [number, number, number]) =>
  new Vector3(...xyz).multiplyScalar(0.38)

const corners = (
  [
    [1, 1, 1],
    [1, 1, -1],
    [1, -1, 1],
    [1, -1, -1],
    [-1, 1, 1],
    [-1, 1, -1],
    [-1, -1, 1],
    [-1, -1, -1],
  ] as [number, number, number][]
).map(makePos)

const edges = (
  [
    [1, 1, 0],
    [1, 0, 1],
    [1, 0, -1],
    [1, -1, 0],
    [0, 1, 1],
    [0, 1, -1],
    [0, -1, 1],
    [0, -1, -1],
    [-1, 1, 0],
    [-1, 0, 1],
    [-1, 0, -1],
    [-1, -1, 0],
  ] as [number, number, number][]
).map(makePos)

const edgeDimensions = edges.map((edge) =>
  edge.toArray().map((axis) => (axis === 0 ? 0.5 : 0.25)),
)

function useDragClickGuard() {
  const drag = useRef({ x: 0, y: 0, moved: false })
  return {
    onPointerDown: (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation()
      drag.current = { x: e.clientX, y: e.clientY, moved: false }
    },
    onPointerMove: (e: ThreeEvent<PointerEvent>) => {
      if (drag.current.moved) return
      const dx = e.clientX - drag.current.x
      const dy = e.clientY - drag.current.y
      if (dx * dx + dy * dy > DRAG_PX * DRAG_PX) drag.current.moved = true
    },
    wasDrag: () => drag.current.moved,
  }
}

function FaceMaterial({
  hover,
  index,
}: {
  hover: boolean
  index: number
}) {
  const gl = useThree((s) => s.gl)
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 128
    canvas.height = 128
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#1a2838'
    ctx.fillRect(0, 0, 128, 128)
    ctx.strokeStyle = '#8aa4c0'
    ctx.strokeRect(0, 0, 128, 128)
    ctx.font = 'bold 18px ui-monospace, Cascadia Code, Consolas, monospace'
    ctx.textAlign = 'center'
    ctx.fillStyle = '#e8f0f8'
    ctx.fillText(FACES[index], 64, 76)
    return new CanvasTexture(canvas)
  }, [index])

  return (
    <meshBasicMaterial
      map={texture}
      map-anisotropy={gl.capabilities.getMaxAnisotropy() || 1}
      attach={`material-${index}`}
      color={hover ? '#3d6a94' : 'white'}
      transparent
      opacity={0.95}
    />
  )
}

function FaceCube({ onSnap }: { onSnap: () => void }) {
  const { tweenCamera } = useGizmoContext()
  const [hover, setHover] = useState<number | null>(null)
  const guard = useDragClickGuard()

  return (
    <mesh
      onPointerDown={guard.onPointerDown}
      onPointerMove={(e) => {
        guard.onPointerMove(e)
        e.stopPropagation()
        setHover(Math.floor(e.faceIndex / 2))
      }}
      onPointerOut={(e) => {
        e.stopPropagation()
        setHover(null)
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (guard.wasDrag() || !e.face) return
        onSnap()
        tweenCamera(e.face.normal)
      }}
    >
      {FACES.map((_, index) => (
        <FaceMaterial key={index} index={index} hover={hover === index} />
      ))}
      <boxGeometry />
    </mesh>
  )
}

function EdgeCube({
  position,
  dimensions,
  onSnap,
}: {
  position: Vector3
  dimensions: number[]
  onSnap: () => void
}) {
  const { tweenCamera } = useGizmoContext()
  const [hover, setHover] = useState(false)
  const guard = useDragClickGuard()

  return (
    <mesh
      scale={1.01}
      position={position}
      onPointerDown={guard.onPointerDown}
      onPointerMove={guard.onPointerMove}
      onPointerOver={(e) => {
        e.stopPropagation()
        setHover(true)
      }}
      onPointerOut={(e) => {
        e.stopPropagation()
        setHover(false)
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (guard.wasDrag()) return
        onSnap()
        tweenCamera(position)
      }}
    >
      <meshBasicMaterial
        color={hover ? '#3d6a94' : 'white'}
        transparent
        opacity={0.6}
        visible={hover}
      />
      <boxGeometry args={dimensions as [number, number, number]} />
    </mesh>
  )
}

/** AutoCAD-like view cube; ignores drag so only a real click snaps the camera. */
export function HoldViewcube({ onSnap }: { onSnap: () => void }) {
  return (
    <group scale={[60, 60, 60]}>
      <FaceCube onSnap={onSnap} />
      {edges.map((edge, i) => (
        <EdgeCube
          key={`e${i}`}
          position={edge}
          dimensions={edgeDimensions[i]}
          onSnap={onSnap}
        />
      ))}
      {corners.map((corner, i) => (
        <EdgeCube
          key={`c${i}`}
          position={corner}
          dimensions={[0.25, 0.25, 0.25]}
          onSnap={onSnap}
        />
      ))}
    </group>
  )
}

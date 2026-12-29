import type { OcrRegionId, OcrRegionMap, OcrRegionRect } from '../types'

/** Layout used for OCR runs (last Save / Mark as default). */
const ACTIVE_KEY = 'sc-hauling-ocr-regions-active-v4'
/** Personal default — “Mark as default”. */
const DEFAULT_KEY = 'sc-hauling-ocr-regions-default-v4'

export const DEFAULT_OCR_REGIONS: OcrRegionMap = {
  // Tall enough for titles that wrap onto a second line.
  title: { x: 0.348, y: 0.178, w: 0.31, h: 0.078 },
  // The contract panel drifts a little between screenshots, so leave margin.
  reward: { x: 0.83, y: 0.162, w: 0.1, h: 0.04 },
  giver: { x: 0.675, y: 0.209, w: 0.255, h: 0.04 },
  info: { x: 0.348, y: 0.27, w: 0.262, h: 0.48 },
  objectives: { x: 0.635, y: 0.27, w: 0.285, h: 0.46 },
}

/** Earlier built-in layout; saved copies of it move to the current one. */
const OLD_DEFAULT_REGIONS: Partial<OcrRegionMap> = {
  title: { x: 0.348, y: 0.185, w: 0.3, h: 0.05 },
  reward: { x: 0.84, y: 0.167, w: 0.08, h: 0.04 },
  giver: { x: 0.675, y: 0.212, w: 0.24, h: 0.04 },
  objectives: { x: 0.635, y: 0.27, w: 0.285, h: 0.38 },
}

function sameRect(a: OcrRegionRect, b: OcrRegionRect | undefined): boolean {
  return (
    b != null &&
    (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(a[k] - b[k]) < 0.0005)
  )
}

export const OCR_REGION_LABELS: Record<OcrRegionId, string> = {
  title: 'Mission title',
  reward: 'Reward',
  giver: 'Giver',
  info: 'Mission info',
  objectives: 'Objectives',
}

export const OCR_REGION_IDS: OcrRegionId[] = [
  'title',
  'reward',
  'giver',
  'info',
  'objectives',
]

const MIN_SIZE = 0.04

export function clampRect(r: OcrRegionRect): OcrRegionRect {
  let w = Math.min(1, Math.max(MIN_SIZE, Number(r.w) || MIN_SIZE))
  let h = Math.min(1, Math.max(MIN_SIZE, Number(r.h) || MIN_SIZE))
  let x = Number(r.x) || 0
  let y = Number(r.y) || 0

  if (x + w > 1) x = 1 - w
  if (y + h > 1) y = 1 - h
  x = Math.max(0, Math.min(x, 1 - MIN_SIZE))
  y = Math.max(0, Math.min(y, 1 - MIN_SIZE))
  w = Math.min(Math.max(MIN_SIZE, w), 1 - x)
  h = Math.min(Math.max(MIN_SIZE, h), 1 - y)
  return { x, y, w, h }
}

export function clampRegionMap(regions: OcrRegionMap): OcrRegionMap {
  const out = { ...DEFAULT_OCR_REGIONS }
  for (const id of OCR_REGION_IDS) {
    out[id] = clampRect(regions[id] ?? DEFAULT_OCR_REGIONS[id])
  }
  return out
}

function parseStored(raw: string): OcrRegionMap | null {
  try {
    const parsed = JSON.parse(raw) as Partial<OcrRegionMap> & Record<string, OcrRegionRect>
    const out = { ...DEFAULT_OCR_REGIONS }
    let any = false
    for (const id of OCR_REGION_IDS) {
      const rect = parsed[id] ?? (id === 'title' ? parsed.header : undefined)
      if (rect) {
        const clamped = clampRect(rect)
        out[id] = sameRect(clamped, OLD_DEFAULT_REGIONS[id]) ? DEFAULT_OCR_REGIONS[id] : clamped
        any = true
      }
    }
    return any ? out : null
  } catch {
    return null
  }
}

function readKey(key: string): OcrRegionMap | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    return parseStored(raw)
  } catch {
    return null
  }
}

function writeKey(key: string, regions: OcrRegionMap): void {
  localStorage.setItem(key, JSON.stringify(clampRegionMap(regions)))
}

export function loadOcrRegions(): OcrRegionMap {
  return (
    readKey(DEFAULT_KEY) ??
    readKey(ACTIVE_KEY) ??
    { ...DEFAULT_OCR_REGIONS }
  )
}

export function loadMarkedDefaultRegions(): OcrRegionMap | null {
  return readKey(DEFAULT_KEY)
}

export function hasMarkedDefaultRegions(): boolean {
  return readKey(DEFAULT_KEY) != null
}

export function getEditorStartRegions(): OcrRegionMap {
  return (
    loadMarkedDefaultRegions() ??
    readKey(ACTIVE_KEY) ??
    { ...DEFAULT_OCR_REGIONS }
  )
}

export function saveOcrRegions(regions: OcrRegionMap): void {
  writeKey(ACTIVE_KEY, regions)
}

export function markOcrRegionsAsDefault(regions: OcrRegionMap): void {
  const clean = clampRegionMap(regions)
  writeKey(DEFAULT_KEY, clean)
  writeKey(ACTIVE_KEY, clean)
}

export type CropEnhance =
  | 'none'
  | 'invert'
  | 'ink'
  | 'contrast'
  | 'blue'
  | 'blueMask'
  | 'flatten'
  | 'tophat'

function isUiBlue(r: number, g: number, b: number): boolean {
  // SC contract “N SCU” accent — cyan/blue, not white/gray chrome
  return b > 88 && b >= r + 22 && b >= g + 8 && b - Math.min(r, g) > 18
}

/**
 * Continuous grayscale — no hard 0/255 cut (that caused 6/8/9 swaps).
 * invert: white UI text → dark ink
 * blue: blue crate “N SCU” → dark ink (helps 8 not read as 4)
 */
function softEnhance(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  mode: 'invert' | 'blue',
): void {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    const lum = 0.299 * r + 0.587 * g + 0.114 * b
    let bright = lum
    if (mode === 'blue') {
      const blueExcess = Math.max(0, b - (r + g) / 2)
      bright = Math.max(lum * 0.35, blueExcess * 2.4 + b * 0.2)
    }
    const v = Math.max(0, Math.min(255, Math.round(255 - bright)))
    d[i] = v
    d[i + 1] = v
    d[i + 2] = v
    d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

/**
 * White UI glyphs → dark ink; dark holes stay white.
 * Full invert fills the gap in “9” so Tesseract reads “8”.
 */
function whiteInkEnhance(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
    let v = 255
    if (lum > 125) {
      v = Math.max(0, Math.min(255, Math.round(255 - (lum - 125) * 2.4)))
    }
    d[i] = v
    d[i + 1] = v
    d[i + 2] = v
    d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

/**
 * Stretch between the crop's own background and text levels, then darken the
 * mid-tones so blurred digit holes stay open. Light text → dark ink.
 */
function contrastEnhance(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const img = ctx.getImageData(0, 0, w, h)
  const n = w * h
  const bright = luminance(img.data, n)
  const hist = new Uint32Array(256)
  for (let p = 0; p < n; p++) hist[Math.round(bright[p])]++
  const level = (frac: number) => {
    let seen = 0
    for (let v = 0; v < 256; v++) {
      seen += hist[v]
      if (seen >= frac * n) return v
    }
    return 255
  }
  const lo = level(0.5)
  const span = Math.max(40, level(0.995) - lo)
  writeInk(img, (p) => Math.pow(Math.max(0, Math.min(1, (bright[p] - lo) / span)), 1.8) * 255)
  ctx.putImageData(img, 0, 0)
}

function luminance(d: Uint8ClampedArray, n: number): Float32Array {
  const out = new Float32Array(n)
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    out[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
  }
  return out
}

function writeInk(img: ImageData, ink: (p: number) => number): void {
  const d = img.data
  for (let p = 0, i = 0; i < d.length; p++, i += 4) {
    const v = 255 - Math.max(0, Math.min(255, ink(p)))
    d[i] = v
    d[i + 1] = v
    d[i + 2] = v
    d[i + 3] = 255
  }
}

/**
 * Glare-proof ink for text blocks: each pixel is compared with its
 * neighbourhood mean instead of a fixed level, so white text on a bright
 * bloom still reads. Light text → dark ink.
 */
function flattenEnhance(ctx: CanvasRenderingContext2D, w: number, h: number, radius: number): void {
  const img = ctx.getImageData(0, 0, w, h)
  const bright = luminance(img.data, w * h)

  const stride = w + 1
  const sat = new Float64Array(stride * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) {
      row += bright[y * w + x]
      sat[(y + 1) * stride + x + 1] = sat[y * stride + x + 1] + row
    }
  }

  writeInk(img, (p) => {
    const x = p % w
    const y = (p - x) / w
    const x0 = Math.max(0, x - radius)
    const x1 = Math.min(w, x + radius + 1)
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(h, y + radius + 1)
    const sum = sat[y1 * stride + x1] - sat[y0 * stride + x1] - sat[y1 * stride + x0] + sat[y0 * stride + x0]
    const mean = sum / ((x1 - x0) * (y1 - y0))
    return (bright[p] - mean - FLATTEN_FLOOR) * FLATTEN_GAIN
  })
  ctx.putImageData(img, 0, 0)
}

function rankFilter(src: Float32Array, w: number, h: number, r: number, useMax: boolean): Float32Array {
  const pick = useMax ? Math.max : Math.min
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = src[y * w + x]
      for (let k = Math.max(0, x - r), end = Math.min(w - 1, x + r); k <= end; k++) {
        v = pick(v, src[y * w + k])
      }
      tmp[y * w + x] = v
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = tmp[y * w + x]
      for (let k = Math.max(0, y - r), end = Math.min(h - 1, y + r); k <= end; k++) {
        v = pick(v, tmp[k * w + x])
      }
      out[y * w + x] = v
    }
  }
  return out
}

/**
 * Glare-proof ink for short value lines (reward, giver): a white top-hat keeps
 * only bright strokes thinner than the radius, dropping the soft bloom behind
 * them, then stretches what is left so faint text becomes solid ink.
 */
function tophatEnhance(ctx: CanvasRenderingContext2D, w: number, h: number, radius: number): void {
  const img = ctx.getImageData(0, 0, w, h)
  const n = w * h
  const bright = luminance(img.data, n)
  const opened = rankFilter(rankFilter(bright, w, h, radius, false), w, h, radius, true)
  const top = new Float32Array(n)
  for (let p = 0; p < n; p++) top[p] = Math.max(0, bright[p] - opened[p] - TOPHAT_FLOOR)
  const sorted = Float32Array.from(top).sort()
  const span = Math.max(TOPHAT_MIN_SPAN, sorted[Math.floor(TOPHAT_STRETCH_AT * (n - 1))])
  writeInk(img, (p) => (top[p] / span) * 255)
  ctx.putImageData(img, 0, 0)
}

const FLATTEN_FLOOR = 8
const FLATTEN_GAIN = 3
const FLATTEN_RADIUS = 0.025
const TOPHAT_RADIUS = 0.004
const TOPHAT_FLOOR = 2
const TOPHAT_STRETCH_AT = 0.99
const TOPHAT_MIN_SPAN = 24
const GLARE_PASS_SCALE = 2

/** Hard mask: only blue pixels → black ink on white (isolates max-crate “N SCU”). */
function blueMaskEnhance(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const v = isUiBlue(d[i], d[i + 1], d[i + 2]) ? 0 : 255
    d[i] = v
    d[i + 1] = v
    d[i + 2] = v
    d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

/**
 * Crop info region down to the blue-ink bounding box, then upscale.
 * Returns null when too little blue is present.
 */
export async function cropBlueScuBlob(
  source: ImageBitmap | HTMLImageElement,
  rect: OcrRegionRect,
  opts?: { minEdge?: number },
): Promise<Blob | null> {
  const r = clampRect(rect)
  const srcW = 'width' in source ? source.width : (source as HTMLImageElement).naturalWidth
  const srcH = 'height' in source ? source.height : (source as HTMLImageElement).naturalHeight
  const sx = Math.floor(r.x * srcW)
  const sy = Math.floor(r.y * srcH)
  const sw = Math.max(1, Math.min(srcW - sx, Math.floor(r.w * srcW)))
  const sh = Math.max(1, Math.min(srcH - sy, Math.floor(r.h * srcH)))

  const probe = document.createElement('canvas')
  probe.width = sw
  probe.height = sh
  const pctx = probe.getContext('2d', { willReadFrequently: true })!
  pctx.drawImage(source as CanvasImageSource, sx, sy, sw, sh, 0, 0, sw, sh)
  const img = pctx.getImageData(0, 0, sw, sh)
  const d = img.data

  let minX = sw
  let minY = sh
  let maxX = -1
  let maxY = -1
  let count = 0
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4
      if (!isUiBlue(d[i], d[i + 1], d[i + 2])) continue
      count++
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  if (count < 40 || maxX < minX || maxY < minY) return null

  const padX = Math.max(4, Math.round((maxX - minX) * 0.2))
  const padY = Math.max(4, Math.round((maxY - minY) * 0.35))
  const bx = Math.max(0, minX - padX)
  const by = Math.max(0, minY - padY)
  const bw = Math.min(sw - bx, maxX - minX + 1 + padX * 2)
  const bh = Math.min(sh - by, maxY - minY + 1 + padY * 2)

  const target = opts?.minEdge ?? 280
  const scale = Math.max(2, target / Math.min(bw, bh))
  const dw = Math.max(1, Math.round(bw * scale))
  const dh = Math.max(1, Math.round(bh * scale))

  const canvas = document.createElement('canvas')
  canvas.width = dw
  canvas.height = dh
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, dw, dh)
  ctx.drawImage(probe, bx, by, bw, bh, 0, 0, dw, dh)
  blueMaskEnhance(ctx, dw, dh)

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Blue blob crop failed'))),
      'image/png',
    )
  })
}

/**
 * Tight box around the reward digits inside the reward zone, without the
 * currency icon in front of them. Null when no clear text line is found.
 */
export function findRewardAmountRect(
  source: ImageBitmap,
  rect: OcrRegionRect,
): OcrRegionRect | null {
  const r = clampRect(rect)
  const unit = source.height / 1080
  const sx = Math.floor(r.x * source.width)
  const sy = Math.floor(r.y * source.height)
  const sw = Math.max(1, Math.min(source.width - sx, Math.floor(r.w * source.width)))
  const sh = Math.max(1, Math.min(source.height - sy, Math.floor(r.h * source.height)))
  const probe = document.createElement('canvas')
  probe.width = sw
  probe.height = sh
  const ctx = probe.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh)
  const bright = luminance(ctx.getImageData(0, 0, sw, sh).data, sw * sh)
  const sorted = Float32Array.from(bright).sort()
  const lo = sorted[Math.floor(sorted.length * 0.5)]
  const hi = sorted[Math.floor(sorted.length * 0.99)]
  if (hi - lo < 50) return null
  const lit = (x: number, y: number) => bright[y * sw + x] > lo + (hi - lo) * 0.5

  const rows = Array.from({ length: sh }, (_, y) => {
    let count = 0
    for (let x = 0; x < sw; x++) if (lit(x, y)) count++
    return count
  })
  // The busiest band of rows is the amount; a neighbouring line may peek in.
  let top = -1
  let bottom = -1
  let most = 0
  for (let y = 0; y < sh; y++) {
    if (rows[y] === 0) continue
    let end = y
    let total = 0
    while (end < sh && rows[end] > 0) total += rows[end++]
    if (total > most) {
      most = total
      top = y
      bottom = end - 1
    }
    y = end
  }
  const textH = bottom - top + 1
  if (top < 0 || textH < 6 * unit || textH > 30 * unit) return null

  const runs: [number, number][] = []
  let start = -1
  for (let x = 0; x <= sw; x++) {
    let on = false
    if (x < sw) for (let y = top; y <= bottom && !on; y++) on = lit(x, y)
    if (on && start < 0) start = x
    else if (!on && start >= 0) {
      runs.push([start, x - 1])
      start = -1
    }
  }
  if (!runs.length) return null
  // Split into clusters at wide gaps; the widest cluster is the amount.
  const clusters: [number, number][] = [[...runs[0]]]
  for (const [a, b] of runs.slice(1)) {
    const last = clusters[clusters.length - 1]
    if (a - last[1] >= textH * 0.42) clusters.push([a, b])
    else last[1] = b
  }
  const [left, right] = clusters.reduce((best, c) => (c[1] - c[0] > best[1] - best[0] ? c : best))
  if (right - left < textH * 2) return null

  const pad = Math.round(3 * unit)
  const x0 = Math.max(0, sx + left - pad)
  const y0 = Math.max(0, sy + top - pad)
  return {
    x: x0 / source.width,
    y: y0 / source.height,
    w: (right - left + 1 + pad * 2) / source.width,
    h: (textH + pad * 2) / source.height,
  }
}

/**
 * Plain crop + mild upscale. Optional soft enhance for reward/info digits.
 * `scale` is relative to a 1080p screenshot and may crop below the minimum
 * zone size; `pad` adds a white margin around an enhanced crop.
 */
export async function cropImageRegion(
  source: ImageBitmap | HTMLImageElement,
  rect: OcrRegionRect,
  regionId?: OcrRegionId,
  opts?: { enhance?: CropEnhance; minEdge?: number; smooth?: boolean; scale?: number; pad?: number },
): Promise<Blob> {
  const r = opts?.scale ? rect : clampRect(rect)
  const srcW = 'width' in source ? source.width : (source as HTMLImageElement).naturalWidth
  const srcH = 'height' in source ? source.height : (source as HTMLImageElement).naturalHeight
  const sx = Math.max(0, Math.floor(r.x * srcW))
  const sy = Math.max(0, Math.floor(r.y * srcH))
  const sw = Math.max(1, Math.min(srcW - sx, Math.floor(r.w * srcW)))
  const sh = Math.max(1, Math.min(srcH - sy, Math.floor(r.h * srcH)))

  const enhance = opts?.enhance ?? 'none'
  const glarePass = enhance === 'flatten' || enhance === 'tophat'
  const target =
    opts?.minEdge ??
    (regionId === 'reward' || regionId === 'info' ? 520 : 400)
  const scale = opts?.scale
    ? (opts.scale * 1080) / srcH
    : glarePass
      ? Math.max(1, (GLARE_PASS_SCALE * 1080) / srcH)
      : Math.max(1, target / Math.min(sw, sh))
  const dw = Math.max(1, Math.round(sw * scale))
  const dh = Math.max(1, Math.round(sh * scale))

  const smooth = opts?.smooth ?? (glarePass || Boolean(opts?.scale) || regionId !== 'reward')
  const canvas = document.createElement('canvas')
  canvas.width = dw
  canvas.height = dh
  const ctx = canvas.getContext('2d', { willReadFrequently: enhance !== 'none' })!
  ctx.imageSmoothingEnabled = smooth
  if (smooth) ctx.imageSmoothingQuality = 'high'
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, dw, dh)
  ctx.drawImage(source as CanvasImageSource, sx, sy, sw, sh, 0, 0, dw, dh)

  if (enhance === 'invert' || enhance === 'blue') softEnhance(ctx, dw, dh, enhance)
  else if (enhance === 'ink') whiteInkEnhance(ctx, dw, dh)
  else if (enhance === 'contrast') contrastEnhance(ctx, dw, dh)
  else if (enhance === 'blueMask') blueMaskEnhance(ctx, dw, dh)
  else if (enhance === 'flatten') {
    flattenEnhance(ctx, dw, dh, Math.max(4, Math.round(FLATTEN_RADIUS * srcH * scale)))
  } else if (enhance === 'tophat') {
    tophatEnhance(ctx, dw, dh, Math.max(2, Math.round(TOPHAT_RADIUS * srcH * scale)))
  }

  let output = canvas
  const pad = opts?.pad ?? 0
  if (pad > 0 && enhance !== 'none') {
    output = document.createElement('canvas')
    output.width = dw + pad * 2
    output.height = dh + pad * 2
    const octx = output.getContext('2d')!
    octx.fillStyle = '#ffffff'
    octx.fillRect(0, 0, output.width, output.height)
    octx.drawImage(canvas, pad, pad)
  }

  return new Promise((resolve, reject) => {
    output.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Crop failed'))),
      'image/png',
    )
  })
}

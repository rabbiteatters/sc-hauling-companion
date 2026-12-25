const STORAGE_KEY = 'sc-hauling-text-zoom-v1'

export const TEXT_ZOOM_MIN = 100
export const TEXT_ZOOM_MAX = 180
export const TEXT_ZOOM_STEP = 10
export const TEXT_ZOOM_EVENT = 'sc-text-zoom'

export function clampTextZoom(value: number): number {
  if (!Number.isFinite(value)) return TEXT_ZOOM_MIN
  const stepped = Math.round(value / TEXT_ZOOM_STEP) * TEXT_ZOOM_STEP
  return Math.min(TEXT_ZOOM_MAX, Math.max(TEXT_ZOOM_MIN, stepped))
}

export function loadTextZoom(): number {
  try {
    return clampTextZoom(Number(localStorage.getItem(STORAGE_KEY)))
  } catch {
    return TEXT_ZOOM_MIN
  }
}

export function saveTextZoom(percent: number) {
  try {
    localStorage.setItem(STORAGE_KEY, String(clampTextZoom(percent)))
  } catch {
    // Private mode: keep the choice for this visit only.
  }
}

/** Scale rem-based text. 100% is the browser default of 16px. */
export function applyTextZoom(percent: number) {
  const next = clampTextZoom(percent)
  document.documentElement.style.fontSize = `${(16 * next) / 100}px`
  window.dispatchEvent(new Event(TEXT_ZOOM_EVENT))
}

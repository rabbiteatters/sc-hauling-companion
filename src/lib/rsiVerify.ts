import { isValidViewCode, normalizeViewCode } from './liveShare'

const VERIFY_KEY = 'sc-hauling-rsi-verify'
const RSI_ORIGIN = 'https://robertsspaceindustries.com'

export type RsiVerifyState = {
  handle: string
  code: string
  verified: boolean
  verifiedAt?: number
}

export function normalizeRsiHandle(raw: string): string {
  return normalizeViewCode(raw)
}

export function isValidRsiHandle(handle: string): boolean {
  return isValidViewCode(handle)
}

export function loadRsiVerifyState(): RsiVerifyState | null {
  try {
    const raw = localStorage.getItem(VERIFY_KEY) || sessionStorage.getItem(VERIFY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as RsiVerifyState
    const handle = normalizeRsiHandle(parsed?.handle || '')
    const code = String(parsed?.code || '').trim().toUpperCase()
    if (!isValidRsiHandle(handle) || !/^SCH-[A-F0-9]{8}$/.test(code)) return null
    return {
      handle,
      code,
      verified: !!parsed.verified,
      verifiedAt: typeof parsed.verifiedAt === 'number' ? parsed.verifiedAt : undefined,
    }
  } catch {
    return null
  }
}

export function saveRsiVerifyState(state: RsiVerifyState | null) {
  try {
    if (!state) {
      localStorage.removeItem(VERIFY_KEY)
      sessionStorage.removeItem(VERIFY_KEY)
      return
    }
    const payload = JSON.stringify(state)
    localStorage.setItem(VERIFY_KEY, payload)
  } catch {
    try {
      if (!state) sessionStorage.removeItem(VERIFY_KEY)
      else sessionStorage.setItem(VERIFY_KEY, JSON.stringify(state))
    } catch {
      // Private mode can block storage.
    }
  }
}

/** One-time code to place in the RSI short bio. */
export function generateRsiVerifyCode(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  let hex = ''
  for (const b of bytes) hex += b.toString(16).padStart(2, '0')
  return `SCH-${hex.toUpperCase()}`
}

export function rsiCitizenUrl(handle: string): string {
  const h = normalizeRsiHandle(handle)
  return `${RSI_ORIGIN}/en/citizens/${encodeURIComponent(h)}`
}

export function rsiAccountProfileUrl(): string {
  return `${RSI_ORIGIN}/account/profile`
}

function decodeEntities(raw: string): string {
  if (typeof document === 'undefined') {
    return raw
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
  }
  const el = document.createElement('textarea')
  el.innerHTML = raw
  return el.value
}

function stripTags(raw: string): string {
  return raw.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
}

/** Pull short bio text from an RSI citizen HTML dossier. */
export function extractRsiBio(html: string): string {
  const bioBlock = html.match(
    /class=["']entry\s+bio["'][\s\S]*?class=["']value["'][^>]*>([\s\S]*?)<\/div>/i,
  )
  if (bioBlock) {
    return decodeEntities(stripTags(bioBlock[1])).replace(/\s+/g, ' ').trim()
  }
  // Empty bio section still counts as readable profile with no text.
  if (/class=["']entry\s+bio["']/i.test(html) || /class=["']right-col["']/i.test(html)) {
    return ''
  }
  return ''
}

function citizenFetchUrls(handle: string): string[] {
  const h = normalizeRsiHandle(handle)
  const target = `${rsiCitizenUrl(h)}?_=${Date.now()}`
  const urls: string[] = []
  // Vite / Pages-friendly same-origin proxy path when available.
  if (typeof location !== 'undefined') {
    urls.push(`/rsi-citizen/en/citizens/${encodeURIComponent(h)}?_=${Date.now()}`)
  }
  urls.push(`https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`)
  urls.push(`https://corsproxy.io/?${encodeURIComponent(target)}`)
  return urls
}

export async function fetchRsiCitizenBio(handle: string): Promise<{
  bio: string
  html: string
}> {
  const h = normalizeRsiHandle(handle)
  if (!isValidRsiHandle(h)) {
    throw new Error('Enter a valid RSI handle first (letter first, 3–48 chars).')
  }

  let lastError = 'Could not reach the RSI profile.'
  for (const url of citizenFetchUrls(h)) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'text/html,application/xhtml+xml' },
        cache: 'no-store',
      })
      if (!res.ok) {
        lastError = `RSI profile request failed (${res.status}).`
        continue
      }
      const html = await res.text()
      if (!/public-profile|citizen-record|Handle name/i.test(html)) {
        lastError = 'Could not read that RSI profile page.'
        continue
      }
      // Missing handle usually means 404 soft-page or wrong citizen.
      const handleMatch = html.match(
        /Handle name[\s\S]*?class=["']value["'][^>]*>([\s\S]*?)<\//i,
      )
      if (handleMatch) {
        const pageHandle = decodeEntities(stripTags(handleMatch[1])).trim()
        if (pageHandle && pageHandle.toLowerCase() !== h.toLowerCase()) {
          lastError = `Profile handle mismatch (found ${pageHandle}).`
          continue
        }
      }
      return { bio: extractRsiBio(html), html }
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError
    }
  }
  throw new Error(lastError)
}

export type RsiVerifyResult =
  | { ok: true; state: RsiVerifyState; bio: string }
  | { ok: false; error: string; bio?: string }

/** Ensure pending code exists for this handle, generating one when needed. */
export function ensureRsiVerifyCode(
  handle: string,
  options?: { fresh?: boolean },
): RsiVerifyState {
  const h = normalizeRsiHandle(handle)
  const existing = loadRsiVerifyState()
  if (
    !options?.fresh &&
    existing &&
    existing.handle.toLowerCase() === h.toLowerCase() &&
    existing.code
  ) {
    return existing
  }
  const next: RsiVerifyState = {
    handle: h,
    code: generateRsiVerifyCode(),
    verified: false,
  }
  saveRsiVerifyState(next)
  return next
}

export function clearRsiVerification() {
  saveRsiVerifyState(null)
}

/**
 * Fetch the RSI short bio for `handle` and confirm it contains the verify code.
 */
export async function verifyRsiHandle(
  handle: string,
  code?: string,
): Promise<RsiVerifyResult> {
  const h = normalizeRsiHandle(handle)
  if (!isValidRsiHandle(h)) {
    return {
      ok: false,
      error: 'Your name must match an RSI handle (letter first, then letters, numbers, _ or -).',
    }
  }
  const pending = ensureRsiVerifyCode(h)
  const expect = (code || pending.code).trim().toUpperCase()
  if (!/^SCH-[A-F0-9]{8}$/.test(expect)) {
    return { ok: false, error: 'Generate a verification code first.' }
  }

  try {
    const { bio } = await fetchRsiCitizenBio(h)
    const haystack = bio.toUpperCase()
    if (!haystack.includes(expect)) {
      return {
        ok: false,
        bio,
        error: bio
          ? `Code ${expect} was not found in the RSI short bio yet. Paste it, save on RSI, then check again.`
          : `No short bio found on that profile. Add ${expect} to your RSI short bio, save, then check again.`,
      }
    }
    const state: RsiVerifyState = {
      handle: h,
      code: expect,
      verified: true,
      verifiedAt: Date.now(),
    }
    saveRsiVerifyState(state)
    return { ok: true, state, bio }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not verify against RSI.',
    }
  }
}

export function isHandleRsiVerified(handle: string): boolean {
  const state = loadRsiVerifyState()
  if (!state?.verified) return false
  return state.handle.toLowerCase() === normalizeRsiHandle(handle).toLowerCase()
}

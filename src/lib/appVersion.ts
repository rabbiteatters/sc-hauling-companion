export const APP_VERSION = __APP_VERSION__
export const APP_BUILD_TIME = __APP_BUILD_TIME__

export interface RemoteVersion {
  version: string
  builtAt: string
}

const DISMISS_KEY = 'sc-hauling-update-dismissed'

function versionUrl(): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`
  return `${base}version.json`
}

export async function fetchRemoteVersion(): Promise<RemoteVersion | null> {
  try {
    const res = await fetch(`${versionUrl()}?t=${Date.now()}`, {
      cache: 'no-store',
    })
    if (!res.ok) return null
    const data = (await res.json()) as Partial<RemoteVersion>
    const version = String(data.version || '').trim()
    const builtAt = String(data.builtAt || '').trim()
    if (!version) return null
    return { version, builtAt }
  } catch {
    return null
  }
}

export function isNewerBuild(remote: RemoteVersion): boolean {
  if (remote.version !== APP_VERSION) return true
  if (remote.builtAt && APP_BUILD_TIME && remote.builtAt !== APP_BUILD_TIME) return true
  return false
}

export function isUpdateDismissed(remote: RemoteVersion): boolean {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === dismissToken(remote)
  } catch {
    return false
  }
}

export function dismissUpdate(remote: RemoteVersion): void {
  try {
    sessionStorage.setItem(DISMISS_KEY, dismissToken(remote))
  } catch {
    /* ignore */
  }
}

function dismissToken(remote: RemoteVersion): string {
  return `${remote.version}|${remote.builtAt || ''}`
}

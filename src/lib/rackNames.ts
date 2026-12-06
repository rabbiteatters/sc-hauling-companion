const STORAGE_KEY = 'sc-hauling-rack-names-v1'

type NameMap = Record<string, string>

function storageKey(shipId: string, rackId: string): string {
  return `${shipId}::${rackId}`
}

function readAll(): NameMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    return parsed as NameMap
  } catch {
    return {}
  }
}

function writeAll(map: NameMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
  } catch {
    /* ignore quota */
  }
}

export function getRackCustomName(shipId: string, rackId: string): string {
  return readAll()[storageKey(shipId, rackId)]?.trim() ?? ''
}

export function setRackCustomName(
  shipId: string,
  rackId: string,
  name: string,
): void {
  const map = readAll()
  const key = storageKey(shipId, rackId)
  const trimmed = name.trim().slice(0, 40)
  if (!trimmed) delete map[key]
  else map[key] = trimmed
  writeAll(map)
}

export function getRackNamesForShip(shipId: string): Record<string, string> {
  const prefix = `${shipId}::`
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(readAll())) {
    if (key.startsWith(prefix) && value.trim()) {
      out[key.slice(prefix.length)] = value.trim()
    }
  }
  return out
}

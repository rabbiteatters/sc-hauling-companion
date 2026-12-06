/**
 * Erkul.games CDN — LIVE/PTU game-data dumps (deflate-raw JSON .bin).
 * Modular cargo SCU from ship `precomputed.cargo` + module `capacityMicroSCU`.
 * https://cdn.erkul.games/{LIVE|PTU}/
 */

export type GameChannel = 'live' | 'ptu'

const ERKUL_CDN = 'https://cdn.erkul.games'

export interface ErkulModularFit {
  shipName: string
  classPrefix: string
  baseScu: number
  moduleScu: number
  fittedScu: number
  cargoName: string
  dataVersion: string | null
}

interface ErkulCatalog {
  branch?: string
  dataVersion?: string
  groups?: Array<{ kind: string; indexPath: string }>
  families?: Array<{ kind: string; path: string }>
}

interface ErkulShipBlob {
  id: string
  path: string
}

interface ErkulModule {
  className?: string
  i18n?: { name?: string }
  slots?: unknown
}

/** Inflate Erkul .bin (raw deflate). */
async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw')
  // Copy into a concrete ArrayBuffer so BlobPart typing accepts it.
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const stream = new Blob([copy]).stream().pipeThrough(ds)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function fetchBinJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { Accept: 'application/octet-stream,application/json,*/*' },
  })
  if (!res.ok) throw new Error(`Erkul ${url} failed (${res.status})`)
  const buf = new Uint8Array(await res.arrayBuffer())
  const inflated = await inflateRaw(buf)
  return JSON.parse(new TextDecoder().decode(inflated)) as T
}

function branchFor(channel: GameChannel): 'LIVE' | 'PTU' {
  return channel === 'ptu' ? 'PTU' : 'LIVE'
}

/** Sum cargo grids from module slots (capacityMicroSCU / 1e6 = SCU). */
function moduleCargoScu(mod: ErkulModule): number {
  let micro = 0
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const x of n) visit(x)
      return
    }
    const obj = n as Record<string, unknown>
    const cap = obj.capacityMicroSCU
    if (typeof cap === 'number' && Number.isFinite(cap) && cap > 0) micro += cap
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') visit(v)
    }
  }
  visit(mod.slots)
  return Math.round(micro / 1_000_000)
}

function parentClassFromModule(className: string): string | null {
  const m = className.match(
    /^(.+)_module_(?:front_|rear_|bow_|stern_)?cargo(?:_.*)?$/i,
  )
  return m?.[1]?.toLowerCase() ?? null
}

function isCargoModuleClass(className: string): boolean {
  return /_module_(?:front_|rear_|bow_|stern_)?cargo/i.test(className)
}

function titleFromClass(className: string): string {
  return className
    .replace(/^(aegs|rsi|anvl|argo|cnou|crus|drak|misc|orig|xian)_/i, '')
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ')
}

/**
 * Modular cargo fits from Erkul LIVE or PTU.
 * Base = ship precomputed.cargo; modules = summed capacityMicroSCU.
 */
export async function fetchErkulModularFits(
  channel: GameChannel,
): Promise<{ fits: ErkulModularFit[]; dataVersion: string | null }> {
  const branch = branchFor(channel)
  const catalog = await fetchBinJson<ErkulCatalog>(
    `${ERKUL_CDN}/${branch}/catalog.bin`,
  )
  const dataVersion = catalog.dataVersion || null
  const shipsGroup = catalog.groups?.find((g) => g.kind === 'ships')
  const modulesFam = catalog.families?.find((f) => f.kind === 'modules')
  if (!shipsGroup?.indexPath || !modulesFam?.path) {
    return { fits: [], dataVersion }
  }

  const [group, modules] = await Promise.all([
    fetchBinJson<{ blobs?: ErkulShipBlob[] }>(
      `${ERKUL_CDN}/${branch}/${shipsGroup.indexPath}`,
    ),
    fetchBinJson<ErkulModule[]>(`${ERKUL_CDN}/${branch}/${modulesFam.path}`),
  ])

  const moduleScuByParent = new Map<string, number>()
  for (const mod of modules) {
    const cls = (mod.className || '').toLowerCase()
    if (!isCargoModuleClass(cls)) continue
    const parent = parentClassFromModule(cls)
    if (!parent) continue
    const scu = moduleCargoScu(mod)
    if (scu <= 0) continue
    moduleScuByParent.set(parent, (moduleScuByParent.get(parent) ?? 0) + scu)
  }

  if (!moduleScuByParent.size) return { fits: [], dataVersion }

  const blobs = group.blobs || []
  const fits: ErkulModularFit[] = []

  await Promise.all(
    [...moduleScuByParent.entries()].map(async ([parentId, moduleScu]) => {
      const blob = blobs.find((b) => b.id.toLowerCase() === parentId)
      if (!blob) return
      try {
        const ship = await fetchBinJson<{
          name?: string
          i18n?: { name?: string; shortName?: string; displayName?: string }
          precomputed?: { cargo?: number }
        }>(`${ERKUL_CDN}/${branch}/${blob.path}`)
        const baseScu = Math.round(Number(ship.precomputed?.cargo) || 0)
        const shipName = (
          ship.i18n?.shortName ||
          ship.i18n?.displayName ||
          ship.name ||
          titleFromClass(parentId)
        )
          .replace(/^(RSI|Aegis|AEGS)\s+/i, '')
          .trim()
        if (moduleScu <= 0) return
        const fittedScu = baseScu + moduleScu
        fits.push({
          shipName,
          classPrefix: parentId,
          baseScu,
          moduleScu,
          fittedScu: fittedScu > 0 ? fittedScu : moduleScu,
          cargoName: `${shipName} + Cargo Module`,
          dataVersion,
        })
      } catch {
        /* skip ship */
      }
    }),
  )

  return { fits, dataVersion }
}

export function findErkulFit(
  fits: ErkulModularFit[],
  shipName: string,
): ErkulModularFit | undefined {
  const n = shipName
    .trim()
    .toLowerCase()
    .replace(
      /^(rsi|aegis|aegs|drake|origin|anvil|crusader|misc|consolidated outland|argo|banu|esperia|kruger|mirai|gatac|cnoi)\s+/i,
      '',
    )
  if (!n) return undefined
  return fits.find((f) => f.shipName.toLowerCase() === n)
}

/**
 * Star Citizen Wiki API — version-scoped vehicle + module cargo from game files.
 * Used to correct UEX modular-ship SCU (often 0 / outdated) for LIVE and PTU.
 * https://api.star-citizen.wiki
 */

const SCW_BASE = 'https://api.star-citizen.wiki/api'

export type GameChannel = 'live' | 'ptu'

export interface ScWikiVersion {
  code: string
  channel: string
  is_default?: boolean
}

export interface ModularCargoFit {
  /** Short hull name, e.g. "Galaxy", "Aurora Mk II", "Retaliator" */
  shipName: string
  /** Wiki class prefix, e.g. RSI_Galaxy */
  classPrefix: string
  baseScu: number
  moduleScu: number
  fittedScu: number
  /** Display name for the cargo-module fit */
  cargoName: string
  /** Max box size from module/hull cargo grids when known */
  maxContainer?: number
}

interface ScWikiVehicle {
  uuid: string
  name: string
  class_name: string
  cargo_capacity: number | null
  chassis_id?: number | null
  manufacturer?: { name?: string | null } | null
  is_spaceship?: boolean
  is_vehicle?: boolean
  cargo_grids?: Array<{ scu?: number; max_scu_box?: number }> | null
  version?: string
}

interface ScWikiItem {
  uuid: string
  slug: string
  name: string
  class_name: string
  type?: string
  ports?: unknown
}

interface Paginated<T> {
  data: T[]
  meta?: { last_page?: number; current_page?: number }
}

function versionQuery(version: string | null | undefined): string {
  return version ? `&version=${encodeURIComponent(version)}` : ''
}

async function scwGet<T>(path: string): Promise<T> {
  const res = await fetch(`${SCW_BASE}${path}`, {
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) throw new Error(`SC Wiki ${path} failed (${res.status})`)
  return (await res.json()) as T
}

async function scwListAll<T>(pathWithQuery: string): Promise<T[]> {
  const out: T[] = []
  let page = 1
  let last = 1
  while (page <= last && page <= 30) {
    const sep = pathWithQuery.includes('?') ? '&' : '?'
    const json = await scwGet<Paginated<T>>(
      `${pathWithQuery}${sep}page[size]=200&page[number]=${page}`,
    )
    if (!Array.isArray(json.data)) break
    out.push(...json.data)
    last = Number(json.meta?.last_page) || 1
    page += 1
  }
  return out
}

/** List published game-data versions (LIVE / PTU builds). */
export async function fetchScWikiGameVersions(): Promise<ScWikiVersion[]> {
  const rows = await scwListAll<ScWikiVersion>('/game-versions')
  return rows.filter((v) => v?.code)
}

/**
 * Pick the wiki build that best matches UEX LIVE/PTU patch (e.g. "4.10.3" →
 * "4.10.3-LIVE.…"). Falls back to latest matching channel, then default.
 */
export async function resolveScWikiVersion(
  channel: GameChannel,
  uexPatch: string | null | undefined,
): Promise<string | null> {
  let versions: ScWikiVersion[] = []
  try {
    versions = await fetchScWikiGameVersions()
  } catch {
    return null
  }
  if (!versions.length) return null

  const wantPtu = channel === 'ptu'
  const channelPool = versions.filter((v) => {
    const code = v.code || ''
    const ch = (v.channel || '').toLowerCase()
    if (wantPtu) return ch === 'ptu' || /ptu/i.test(code)
    return ch === 'live' || /live/i.test(code)
  })
  const pool = channelPool.length ? channelPool : versions

  const patch = (uexPatch || '').trim()
  if (patch) {
    const starts = pool.find((v) => v.code.startsWith(patch))
    if (starts) return starts.code
    const includes = pool.find((v) => v.code.includes(patch))
    if (includes) return includes.code
  }

  const def = pool.find((v) => v.is_default) ?? pool[0]
  return def?.code ?? null
}

/** Walk nested ports JSON and sum cargo_grid.scu (+ track max box). */
function sumCargoGrids(node: unknown): { scu: number; maxBox: number } {
  let scu = 0
  let maxBox = 0
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const x of n) visit(x)
      return
    }
    const obj = n as Record<string, unknown>
    const grid = obj.cargo_grid
    if (grid && typeof grid === 'object') {
      const g = grid as { scu?: number; max_scu_box?: number }
      const s = Number(g.scu)
      if (Number.isFinite(s) && s > 0) scu += s
      const box = Number(g.max_scu_box)
      if (Number.isFinite(box) && box > maxBox) maxBox = box
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') visit(v)
    }
  }
  visit(node)
  return { scu, maxBox }
}

/** `RSI_Galaxy_Module_Cargo` → `RSI_Galaxy`; `AEGS_Retaliator_Module_Front_Cargo` → `AEGS_Retaliator` */
function parentClassFromModule(className: string): string | null {
  const m = className.match(
    /^(.+)_Module_(?:Front_|Rear_|Bow_|Stern_)?Cargo(?:_.*)?$/i,
  )
  return m?.[1] ?? null
}

function isCargoModuleClass(className: string): boolean {
  return /_Module_(?:Front_|Rear_|Bow_|Stern_)?Cargo/i.test(className)
}

function maxGridBox(grids: ScWikiVehicle['cargo_grids']): number {
  if (!grids?.length) return 0
  return grids.reduce((m, g) => Math.max(m, Number(g.max_scu_box) || 0), 0)
}

/**
 * Cargo-module fits from game files for a wiki build.
 * Prefer TEMP_* vehicle cargo for fitted totals when CIG publishes them
 * (Galaxy hangar + module); otherwise base vehicle + summed module grids.
 */
export async function fetchModularCargoFits(
  version: string | null,
): Promise<ModularCargoFit[]> {
  const vq = versionQuery(version)

  const modules = await scwListAll<ScWikiItem>(`/items?filter[type]=Module${vq}`)
  const cargoModules = modules.filter((m) =>
    isCargoModuleClass(m.class_name || ''),
  )
  if (!cargoModules.length) return []

  // Need ports for grid SCU — list payload often omits deep ports; fetch details.
  const moduleDetails = await Promise.all(
    cargoModules.map(async (m) => {
      try {
        const id = m.uuid || m.slug
        const q = version
          ? `?include=ports&version=${encodeURIComponent(version)}`
          : '?include=ports'
        const detail = await scwGet<{ data: ScWikiItem }>(`/items/${id}${q}`)
        return detail.data ?? m
      } catch {
        return m
      }
    }),
  )

  const moduleScuByParent = new Map<
    string,
    { scu: number; maxBox: number; labels: string[] }
  >()
  for (const mod of moduleDetails) {
    const parent = parentClassFromModule(mod.class_name || '')
    if (!parent) continue
    const { scu, maxBox } = sumCargoGrids(mod.ports ?? mod)
    if (scu <= 0) continue
    const prev = moduleScuByParent.get(parent) ?? {
      scu: 0,
      maxBox: 0,
      labels: [],
    }
    prev.scu += scu
    prev.maxBox = Math.max(prev.maxBox, maxBox)
    if (mod.name) prev.labels.push(mod.name)
    moduleScuByParent.set(parent, prev)
  }

  // Only pull hulls related to cargo modules (base + TEMP_* configs).
  const parentPrefixes = [...moduleScuByParent.keys()]
  const vehicleLists = await Promise.all(
    parentPrefixes.map(async (prefix) => {
      try {
        return await scwListAll<ScWikiVehicle>(
          `/vehicles?filter[class_name]=${encodeURIComponent(prefix)}${vq}`,
        )
      } catch {
        return [] as ScWikiVehicle[]
      }
    }),
  )
  const vehicles = vehicleLists.flat()

  const byClass = new Map<string, ScWikiVehicle>()
  for (const v of vehicles) {
    if (!v.class_name) continue
    byClass.set(v.class_name, v)
  }

  const fits: ModularCargoFit[] = []
  const seenPrefix = new Set<string>()

  const pushFit = (fit: ModularCargoFit) => {
    if (seenPrefix.has(fit.classPrefix)) return
    if (fit.moduleScu <= 0 && fit.fittedScu <= fit.baseScu) return
    seenPrefix.add(fit.classPrefix)
    fits.push(fit)
  }

  for (const [prefix, mod] of moduleScuByParent) {
    const base = byClass.get(prefix)
    const tempCargo = byClass.get(`${prefix}_TEMP_Cargo`)
    const baseScu = Math.round(Number(base?.cargo_capacity) || 0)
    const tempFitted = Math.round(Number(tempCargo?.cargo_capacity) || 0)
    const moduleScu = mod.scu
    const fittedScu =
      tempFitted > 0 ? tempFitted : baseScu > 0 ? baseScu + moduleScu : moduleScu
    if (moduleScu <= 0 && fittedScu <= 0) continue

    const shipName = (base?.name || tempCargo?.name || prefix.replace(/_/g, ' ')).trim()
    const maxContainer = Math.max(
      maxGridBox(tempCargo?.cargo_grids),
      maxGridBox(base?.cargo_grids),
      mod.maxBox,
    )
    pushFit({
      shipName,
      classPrefix: prefix,
      baseScu,
      moduleScu,
      fittedScu,
      cargoName: `${shipName} + Cargo Module`,
      ...(maxContainer > 0 ? { maxContainer } : {}),
    })
  }

  return fits
}

/** Match a wiki fit to a UEX short/full ship name (exact hull only, no variants). */
export function findModularFit(
  fits: ModularCargoFit[],
  shipName: string,
): ModularCargoFit | undefined {
  const n = shipName
    .trim()
    .toLowerCase()
    .replace(/^(rsi|aegis|aegs|drake|origin|anvil|crusader|misc|consolidated outland|argo|banu|esperia|krugt|mirai|gatac|cnoi)\s+/i, '')
  if (!n) return undefined
  return fits.find((f) => f.shipName.toLowerCase() === n)
}

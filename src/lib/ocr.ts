/**
 * Contract OCR — region crops + full-image fallback.
 * Keep parsing simple; no digit “fixes” that corrupt 6/8/9.
 */
import { createWorker, PSM } from 'tesseract.js'
import {
  getAllLocations,
  getNyxGatewayPyro,
  matchOcrLocationName,
  createLocationResolveCtx,
  resolveContractLocation,
  type HaulMatchContext,
} from '../store/catalog'
import { haulScopeOf, locationsShareScope, type HaulScope } from './haulScope'
import type { HaulType, Location, Mission, OcrRegionId, OcrRegionMap } from '../types'
import {
  DEFAULT_HAUL_TYPE,
  inferHaulType,
  buildAutoMissionName,
  parseHaulRank,
  parseHaulType,
} from './haulTypes'
import {
  parseAllDeliverLines,
  parseConstructionLegs,
  parseConstructionTitle,
  parseGiverName,
  parseRewardAmount,
  parseRewardAmountFromFull,
  pickBestRewardText,
  pickMaxCrateSize,
  reconstructHaulTitle,
  unwrapObjectiveText,
} from './ocrEnhance'
import { createEmptyObjective } from './objectives'
import {
  clampRegionMap,
  cropBlueScuBlob,
  cropImageRegion,
  loadOcrRegions,
  OCR_REGION_IDS,
  OCR_REGION_LABELS,
} from './ocrRegions'
import { DEFAULT_MAX_UNIT_SCU, buildStops, createMission } from './spread'

export interface OcrProgress {
  status: string
  progress: number
}

export interface OcrRegionTexts {
  title: string
  reward: string
  giver: string
  info: string
  objectives: string
  full: string
}

type TessWorker = Awaited<ReturnType<typeof createWorker>>

/**
 * Reward crop is already large enough for icon + amount.
 * Run sharp + smooth + ink passes; if they only disagree on 8↔9, keep the 9.
 */
async function readRewardRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: Parameters<typeof cropImageRegion>[1],
): Promise<string> {
  const tryCrop = async (
    enhance: 'none' | 'ink',
    smooth: boolean,
  ) => {
    const blob = await cropImageRegion(bitmap, rect, 'reward', {
      enhance,
      minEdge: 480,
      smooth,
    })
    try {
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789,. ',
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
      })
      const { data } = await worker.recognize(blob)
      return (data.text ?? '').trim()
    } finally {
      await worker.setParameters({
        tessedit_char_whitelist: '',
        tessedit_pageseg_mode: PSM.AUTO,
      })
    }
  }

  // Img4 needs sharp; img3 often needs smooth — vote when they only differ by 8↔9
  const tryTophat = async () => {
    const blob = await cropImageRegion(bitmap, rect, 'reward', {
      enhance: 'tophat',
      minEdge: 480,
      smooth: true,
    })
    try {
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789,. ',
        tessedit_pageseg_mode: PSM.SINGLE_LINE,
      })
      const { data } = await worker.recognize(blob)
      return (data.text ?? '').trim()
    } finally {
      await worker.setParameters({
        tessedit_char_whitelist: '',
        tessedit_pageseg_mode: PSM.AUTO,
      })
    }
  }

  // Img4 needs sharp; img3 often needs smooth — vote when they only differ by 8↔9.
  // Tophat recovers the amount when a glare bloom sits on the payout.
  const candidates = [
    await tryCrop('none', false),
    await tryCrop('none', true),
    await tryCrop('ink', false),
    await tryTophat(),
  ]
  return pickBestRewardText(candidates)
}

type TessPage = Awaited<ReturnType<TessWorker['recognize']>>['data']

/** Lines Tesseract is fairly sure of — drops glare blotches read as letters. */
const CONFIDENT_LINE = 60

function pageLines(page: TessPage) {
  return (page.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines))
}

/** Letters and digits in confidently read words, weighted by confidence. */
function readQuality(page: TessPage): number {
  let score = 0
  for (const line of pageLines(page)) {
    for (const w of line.words) {
      if (w.confidence < CONFIDENT_LINE) continue
      score += (w.text.replace(/[^\p{L}\p{N}]/gu, '').length * w.confidence) / 100
    }
  }
  return score
}

/**
 * Plain crop, then a glare-proof crop; keeps whichever read more text with
 * confidence. Glare blooms hide whole lines in the plain pass.
 */
async function readTextRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: Parameters<typeof cropImageRegion>[1],
  key: OcrRegionId,
): Promise<string> {
  const shortLine = key === 'giver'
  let best = { score: -1, text: '' }
  for (const enhance of ['none', shortLine ? 'tophat' : 'flatten'] as const) {
    const blob = await cropImageRegion(bitmap, rect, key, { enhance })
    const { data } = await worker.recognize(blob, {}, { text: true, blocks: true })
    const score = readQuality(data)
    if (score <= best.score) continue
    const confident = shortLine
      ? pageLines(data)
          .filter((l) => l.confidence >= CONFIDENT_LINE)
          .map((l) => l.text.trim())
          .join('\n')
      : ''
    const text = confident || (data.text ?? '').trim()
    best = { score, text }
  }
  return best.text
}

/** Full-image read, with a flatten pass when the plain page is thin or unsure. */
async function readFullImage(
  worker: TessWorker,
  file: File | Blob,
  bitmap: ImageBitmap,
): Promise<string> {
  const first = await worker.recognize(file, {}, { text: true, blocks: true })
  let text = (first.data.text ?? '').trim()
  let score = readQuality(first.data)
  if (score >= 80 && text.length >= 80) return text
  try {
    const blob = await cropImageRegion(
      bitmap,
      { x: 0, y: 0, w: 1, h: 1 },
      undefined,
      { enhance: 'flatten' },
    )
    const again = await worker.recognize(blob, {}, { text: true, blocks: true })
    if (readQuality(again.data) > score) text = (again.data.text ?? '').trim()
  } catch {
    // Keep the plain full-image read.
  }
  return text
}

async function ocrDigitsScu(worker: TessWorker, blob: Blob): Promise<string> {
  try {
    await worker.setParameters({
      tessedit_char_whitelist: '0123456789BbSCUscu ',
    })
    const { data } = await worker.recognize(blob)
    return (data.text ?? '').trim()
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '' })
  }
}

/**
 * Info / max crate: plain + soft-blue + blue-mask + blue-blob.
 * Blue “8 SCU” often reads as 4 unless isolated.
 */
async function readInfoRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: Parameters<typeof cropImageRegion>[1],
): Promise<{ display: string; plain: string; blue: string; mask: string; blob: string }> {
  const recognize = async (
    enhance: 'none' | 'flatten' | 'blue' | 'blueMask',
    minEdge: number,
  ) => {
    const crop = await cropImageRegion(bitmap, rect, 'info', { enhance, minEdge })
    const { data } = await worker.recognize(crop)
    return (data.text ?? '').trim()
  }

  const plain = await recognize('none', 560)
  const flatten = await recognize('flatten', 560)
  const blue = await recognize('blue', 560)
  const mask = await recognize('blueMask', 640)

  let blobText = ''
  try {
    const blob = await cropBlueScuBlob(bitmap, rect, { minEdge: 300 })
    if (blob) blobText = await ocrDigitsScu(worker, blob)
  } catch {
    blobText = ''
  }

  const display =
    /\d\s*scu/i.test(mask) || /[bB]\s*scu/i.test(mask)
      ? mask
      : /\d\s*scu/i.test(blobText)
        ? blobText
        : /\d\s*scu/i.test(blue)
          ? blue
          : /\d\s*scu/i.test(flatten)
            ? flatten
            : plain || flatten || blue || mask || blobText
  return { display, plain: plain || flatten, blue, mask, blob: blobText }
}

export async function readMissionImage(
  file: File | Blob,
  onProgress?: (p: OcrProgress) => void,
  regions?: OcrRegionMap,
): Promise<{ text: string; missions: Mission[]; regions: OcrRegionTexts }> {
  const map = clampRegionMap(regions ?? loadOcrRegions())
  const bitmap = await createImageBitmap(file)

  // One continuum for the whole image: full pass + each region (not per Tesseract call).
  const phaseCount = 1 + OCR_REGION_IDS.length
  let phaseIndex = 0
  let phaseLabel = 'Starting OCR…'
  let lastProgress = 0
  const report = (local = 0) => {
    const frac = Math.min(1, Math.max(0, local))
    // Never go backwards when a region runs multiple recognize passes.
    const progress = Math.max(
      lastProgress,
      Math.min(0.99, (phaseIndex + frac) / phaseCount),
    )
    lastProgress = progress
    onProgress?.({ status: phaseLabel, progress })
  }

  const worker = await createWorker('eng', 1, {
    logger: (m) => {
      if (typeof m.progress === 'number') report(m.progress)
    },
  })

  try {
    const texts: OcrRegionTexts = {
      title: '',
      reward: '',
      giver: '',
      info: '',
      objectives: '',
      full: '',
    }

    // 1) Full image first — most reliable baseline
    phaseIndex = 0
    phaseLabel = 'Reading image…'
    report(0)
    const fullText = await readFullImage(worker, file, bitmap)
    texts.full = fullText

    // Extra info texts for crate 4↔8 voting (not shown separately in preview)
    let infoPlain = ''
    let infoBlue = ''
    let infoMask = ''
    let infoBlob = ''

    // 2) Region crops — plain upscale; reward/info get soft enhance retries
    let step = 0
    for (const key of OCR_REGION_IDS) {
      phaseIndex = 1 + step
      phaseLabel = `Reading ${OCR_REGION_LABELS[key]}…`
      report(0)
      try {
        if (key === 'reward') {
          texts.reward = await readRewardRegion(worker, bitmap, map.reward)
        } else if (key === 'info') {
          const info = await readInfoRegion(worker, bitmap, map.info)
          texts.info = info.display
          infoPlain = info.plain
          infoBlue = info.blue
          infoMask = info.mask
          infoBlob = info.blob
        } else {
          texts[key] = await readTextRegion(worker, bitmap, map[key], key)
        }
      } catch {
        texts[key] = ''
      }
      step += 1
    }
    onProgress?.({ status: 'Parsing…', progress: 1 })

    // Keep raw reward crop for preview (region already covers the full amount).
    // Parse falls back to full image only if the crop amount can’t be read.
    const merged: OcrRegionTexts = {
      title: texts.title,
      reward: texts.reward,
      giver: texts.giver,
      info: texts.info,
      objectives: texts.objectives,
      full: fullText,
    }

    const debugDump = [
      '--- FULL ---',
      fullText || '(empty)',
      ...OCR_REGION_IDS.map(
        (k) => `--- ${OCR_REGION_LABELS[k].toUpperCase()} ---\n${texts[k] || '(empty)'}`,
      ),
      `--- INFO PLAIN ---\n${infoPlain || '(empty)'}`,
      `--- INFO BLUE ---\n${infoBlue || '(empty)'}`,
      `--- INFO MASK ---\n${infoMask || '(empty)'}`,
      `--- INFO BLOB ---\n${infoBlob || '(empty)'}`,
    ].join('\n\n')

    let missions = parseRegionTexts(merged, {
      infoPlain,
      infoBlue,
      infoMask,
      infoBlob,
    })
    if (!missions.length && fullText) {
      missions = parseMissionText(fullText)
    }
    // Last resort: parse joined region+full dump
    if (!missions.length && (fullText || texts.objectives)) {
      missions = parseMissionText(
        [fullText, texts.title, texts.objectives, texts.info].filter(Boolean).join('\n'),
      )
    }

    bitmap.close()
    return { text: debugDump, missions, regions: merged }
  } finally {
    await worker.terminate()
  }
}

export type InfoOcrExtra = {
  infoPlain?: string
  infoBlue?: string
  infoMask?: string
  infoBlob?: string
}

export function parseRegionTexts(
  texts: OcrRegionTexts,
  infoExtra?: InfoOcrExtra,
): Mission[] {
  const fromRegions = parseStellarHaul(
    [texts.title, texts.reward, texts.giver, texts.info, texts.objectives].join('\n'),
    texts,
    infoExtra,
  )
  if (fromRegions) return [fromRegions]
  return parseMissionText(texts.full || texts.objectives)
}

export function parseMissionText(text: string): Mission[] {
  const cleaned = unwrapObjectiveText(text.replace(/\r/g, '\n'))
  const stellar = parseStellarHaul(cleaned)
  if (stellar) return [stellar]
  // A Construction Run that failed to parse must not fall through to the
  // loose “16 SCU” block parser — that invents the wrong cargo and stops.
  if (parseConstructionTitle(cleaned) || /del[il1]ver\s+[A-Za-z].+\sto\s+/i.test(cleaned)) {
    return []
  }

  const missions: Mission[] = []
  for (const block of splitBlocks(cleaned)) {
    const parsed = parseBlock(block)
    if (parsed) missions.push(parsed)
  }
  return missions
}

const RE_COLLECT = /col+ect\s+(.+?)\s+from\s+(.+)/gi
const RE_ELEVATOR = /freight\s+elevator\s+at\s+(.+?)(?:\s+at\s+the|\s*$)/gi
const RE_FROM = /\bfrom\s+([A-Za-z][A-Za-z0-9\s'&.-]{2,40})/gi

/** Prefer catalog shortName for “| to Dest”; fall back to objectives dropoff. */
function alignTitleDestination(
  title: string | undefined,
  dropoffShortName: string,
  match?: HaulMatchContext,
): string | undefined {
  if (!title) return undefined
  const m = title.match(/^(.*?\|\s*to\s+)(.+)$/i)
  if (!m) {
    // Rank | Haul without dest — append resolved dropoff
    if (/\|/.test(title) && !/\bto\s+/i.test(title)) {
      return `${title} | to ${dropoffShortName}`
    }
    return title
  }
  const matched = matchOcrLocationName(m[2], match)
  return `${m[1]}${matched?.shortName ?? dropoffShortName}`
}

/** Prefer objectives crop when it has Deliver; otherwise full image. */
function objectivesText(regions: OcrRegionTexts | undefined, text: string): string {
  const full = unwrapObjectiveText(regions?.full?.trim() || text)
  const obj = unwrapObjectiveText(regions?.objectives?.trim() || '')
  if (obj.length >= 24 && /del[il1]ver|\d+\s*\/\s*\d+\s*scu/i.test(obj)) return obj
  return full || obj || unwrapObjectiveText(text)
}

/** Objectives crop only — used for Nyx duplicate detection. */
function objectivesCropOnly(regions: OcrRegionTexts | undefined): string {
  return unwrapObjectiveText(regions?.objectives?.trim() || '')
}

function cleanPlaceRaw(raw: string): string {
  return raw
    .replace(/\s+at\s+the\s+L\d.*/i, '')
    .replace(/\s+at\s+the\s+.*/i, '')
    .replace(/\s+above\s+.*/i, '')
    .replace(/\s+in\s+any\s+order.*/i, '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[.\u2022©]+$/g, '')
    .trim()
}

/** Normalize place OCR for exact duplicate-name checks. */
function placeKey(raw: string): string {
  return cleanPlaceRaw(raw)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Deliver → Collect → Deliver → Collect … (2+ of each).
 * Same place names on separate legs are normal — not the Nyx duplicate quirk.
 */
function isAlternatingDeliverCollectOrder(objText: string): boolean {
  const events: { index: number; kind: 'deliver' | 'collect' }[] = []
  const pushAll = (re: RegExp, kind: 'deliver' | 'collect') => {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(objText)) !== null) {
      events.push({ index: m.index, kind })
    }
  }
  pushAll(/del[il1]ver/gi, 'deliver')
  pushAll(/col+ect/gi, 'collect')
  pushAll(/freight\s+elevator/gi, 'collect')
  events.sort((a, b) => a.index - b.index || (a.kind === 'deliver' ? -1 : 1))
  if (events.length < 4) return false
  for (let i = 0; i < events.length; i++) {
    const expect = i % 2 === 0 ? 'deliver' : 'collect'
    if (events[i].kind !== expect) return false
  }
  let delivers = 0
  let collects = 0
  for (const e of events) {
    if (e.kind === 'deliver') delivers += 1
    else collects += 1
  }
  return delivers >= 2 && collects >= 2
}

/**
 * Collect place strings in order from objectives.
 * Keeps duplicate names (2nd “Checkmate” → Nyx) unless D↔C alternating order.
 * Does not use broad “from X” alongside Collect lines (that caused false Nyx).
 */
function extractPickupRaws(objText: string): string[] {
  const raws: string[] = []
  const add = (raw: string) => {
    const cleaned = cleanPlaceRaw(raw)
    if (!cleaned || /^(any order|locations?)$/i.test(cleaned)) return
    if (!placeKey(cleaned)) return
    raws.push(cleaned)
  }

  for (const re of [RE_COLLECT, RE_ELEVATOR]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(objText)) !== null) {
      add(m[2] ?? m[1])
    }
  }
  if (!raws.length) {
    RE_FROM.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = RE_FROM.exec(objText)) !== null) {
      add(m[1])
    }
  }

  return raws
}

function findPickupsInText(
  objText: string,
  dropoffIds: string[],
  /** 2nd identical collect name → Nyx (objectives crop only). */
  nyxOnDuplicateCollect: boolean,
  match?: HaulMatchContext,
): string[] {
  const dropSet = new Set(dropoffIds.filter(Boolean))
  const pickupIds: string[] = []
  const seenPlaceKeys = new Set<string>()
  const nyx = getNyxGatewayPyro()
  const ctx = createLocationResolveCtx({ nyxOnDuplicate: false })
  const anchors = [...(match?.anchors ?? [])]
  const liveMatch = (): HaulMatchContext | undefined =>
    match ? { scope: match.scope, anchors: [...anchors] } : undefined

  for (const raw of extractPickupRaws(objText)) {
    const key = placeKey(raw)
    // In-game quirk: same collect place listed twice → 2nd is Nyx Gateway (Pyro).
    // That stop stays even when Nyx is outside the haul's system.
    if (nyxOnDuplicateCollect && key && seenPlaceKeys.has(key)) {
      if (!dropSet.has(nyx.id) && !pickupIds.includes(nyx.id)) {
        pickupIds.push(nyx.id)
        anchors.push(nyx)
      }
      continue
    }
    if (key) seenPlaceKeys.add(key)

    const loc = resolveContractLocation(raw, ctx, liveMatch())
    if (!loc) continue
    if (!dropSet.has(loc.id) && !pickupIds.includes(loc.id)) {
      pickupIds.push(loc.id)
      anchors.push(loc)
    }
  }

  // Last resort: catalog names mentioned in objectives (excluding dropoffs) — no Nyx
  if (!pickupIds.length) {
    const lower = objText.toLowerCase()
    const hits: { id: string; len: number }[] = []
    for (const loc of getAllLocations()) {
      if (dropSet.has(loc.id)) continue
      if (
        match &&
        anchors.length > 0 &&
        !anchors.every((anchor) => locationsShareScope(anchor, loc, match.scope))
      ) {
        continue
      }
      const names = [loc.shortName, loc.name, ...(loc.aliases ?? [])]
      let bestLen = 0
      for (const name of names) {
        if (!name || name.length < 5) continue
        if (lower.includes(name.toLowerCase()) && name.length > bestLen) bestLen = name.length
      }
      if (bestLen) hits.push({ id: loc.id, len: bestLen })
    }
    hits.sort((a, b) => b.len - a.len)
    for (const hit of hits) {
      if (!pickupIds.includes(hit.id)) pickupIds.push(hit.id)
      if (pickupIds.length >= 6) break
    }
  }

  return pickupIds
}

function constructionTitleOf(...parts: string[]): string | undefined {
  for (const part of parts) {
    const title = parseConstructionTitle(part)
    if (title) return title
  }
  return undefined
}

function haulTypeForStops(title: string, locs: Location[]): HaulType {
  const size = /\blarge\b/i.test(title) ? 'Large' : /\bsmall\b/i.test(title) ? 'Small' : 'Medium'
  const scope: HaulScope =
    locs.length < 2
      ? 'planetary'
      : locs.every((loc) => locationsShareScope(locs[0], loc, 'local'))
        ? 'local'
        : locs.every((loc) => locationsShareScope(locs[0], loc, 'planetary'))
          ? 'planetary'
          : locs.every((loc) => locationsShareScope(locs[0], loc, 'stellar'))
            ? 'stellar'
            : 'interstellar'
  // There is no "Local Large Haul" type, so a Large run keeps its size as planetary.
  const named = scope === 'local' && size === 'Large' ? 'planetary' : scope
  return `${named[0].toUpperCase()}${named.slice(1)} ${size} Haul` as HaulType
}

function parseConstructionHaul(
  text: string,
  regions: OcrRegionTexts | undefined,
  infoExtra: InfoOcrExtra | undefined,
): Mission | null {
  const fullFallback = unwrapObjectiveText(regions?.full?.trim() || text)
  const objText = objectivesText(regions, text)
  const titleText = regions?.title?.trim() || ''
  const rewardText = regions?.reward?.trim() || ''
  const giverText = regions?.giver?.trim() || ''
  const infoText = regions?.info?.trim() || ''
  const objectivesCrop = objectivesCropOnly(regions)
  const title =
    constructionTitleOf(titleText, fullFallback, objText, text) ??
    parseConstructionTitle(titleText)

  let legs = parseConstructionLegs(objectivesCrop)
  if (!legs.length) legs = parseConstructionLegs(objText)
  if (!legs.length) legs = parseConstructionLegs(fullFallback)
  if (!legs.length) legs = parseConstructionLegs(text)
  if (!legs.length) return null
  if (!title && !/multi-delivery/i.test(`${titleText}\n${fullFallback}\n${text}`)) {
    // Old “Deliver 0/N SCU of X to Y” contracts stay on the stellar parser.
    if (!legs.every((leg) => leg.pickupRaw)) return null
  }

  const dropCtx = createLocationResolveCtx({ nyxOnDuplicate: false })
  const pickCtx = createLocationResolveCtx({ nyxOnDuplicate: false })
  const objectives = []
  const resolvedLocs: Location[] = []
  for (const leg of legs) {
    const drop = resolveContractLocation(leg.dropRaw, dropCtx)
    const pickupRaw = leg.pickupRaw
    const pickup = pickupRaw ? resolveContractLocation(pickupRaw, pickCtx) : undefined
    if (!drop || !pickup) continue
    resolvedLocs.push(pickup, drop)
    objectives.push(
      createEmptyObjective({
        commodity: leg.commodity,
        totalScu: leg.totalScu,
        pickups: [{ locationId: pickup.id, scu: leg.totalScu, confirmed: false }],
        dropoffs: [{ locationId: drop.id, scu: leg.totalScu }],
      }),
    )
  }
  if (!objectives.length) return null

  const pickupIds = [...new Set(objectives.flatMap((o) => o.pickups.map((p) => p.locationId)))]
  const dropoffIds = [...new Set(objectives.flatMap((o) => o.dropoffs.map((d) => d.locationId)))]
  const totalScu = objectives.reduce((s, o) => s + o.totalScu, 0)
  const haulTitle = title ?? 'Multi-Delivery Construction Run'
  // Size comes from this contract's title only; the sidebar lists other sizes.
  const haulType = haulTypeForStops(haulTitle, resolvedLocs)
  const giver =
    parseGiverName(giverText, { regionCrop: true }) ??
    parseGiverName(fullFallback, { regionCrop: false }) ??
    parseGiverName(text, { regionCrop: false })
  const name = buildAutoMissionName({
    giver,
    haulType,
    from: pickupIds.length === 1 ? resolvedLocs.find((l) => l.id === pickupIds[0])?.shortName : 'MULTI',
    to: dropoffIds.length === 1 ? resolvedLocs.find((l) => l.id === dropoffIds[0])?.shortName : 'MULTI',
    pickupCount: pickupIds.length,
    dropoffCount: dropoffIds.length,
  }) || `${haulTitle} | ${totalScu} SCU`

  const maxUnitScu =
    pickMaxCrateSize([
      { text: infoExtra?.infoBlob, loose: true, weight: 4 },
      { text: infoExtra?.infoMask, loose: true, weight: 3 },
      { text: infoExtra?.infoBlue, loose: true, weight: 2 },
      { text: infoExtra?.infoPlain, loose: true, weight: 1 },
      { text: infoText, loose: true, weight: 1 },
      { text: fullFallback, loose: false, weight: 2 },
      { text, loose: false, weight: 1 },
    ]) ?? DEFAULT_MAX_UNIT_SCU

  return createMission({
    name: name || haulTitle,
    haulType,
    giver,
    commodity: objectives[0]?.commodity,
    totalScu,
    maxUnitScu,
    rewardAuec: parseRewardAmount(rewardText) ?? parseRewardAmountFromFull(fullFallback),
    pickupIds,
    dropoffIds,
    source: 'ocr',
    objectives,
  })
}

function parseStellarHaul(
  text: string,
  regions?: OcrRegionTexts,
  infoExtra?: InfoOcrExtra,
): Mission | null {
  const construction = parseConstructionHaul(text, regions, infoExtra)
  if (construction) return construction

  const fullFallback = unwrapObjectiveText(regions?.full?.trim() || text)
  const objText = objectivesText(regions, text)
  const titleText = regions?.title?.trim() || ''
  const rewardText = regions?.reward?.trim() || ''
  const giverText = regions?.giver?.trim() || ''
  const infoText = regions?.info?.trim() || ''

  const objectivesCrop = objectivesCropOnly(regions)
  let delivers = parseAllDeliverLines(objectivesCrop)
  if (!delivers.length) delivers = parseAllDeliverLines(objText)
  if (!delivers.length) delivers = parseAllDeliverLines(fullFallback)
  if (!delivers.length) delivers = parseAllDeliverLines(text)
  if (!delivers.length) return null

  const earlyTitle =
    reconstructHaulTitle(titleText) || reconstructHaulTitle(fullFallback)
  const parsedHaul =
    parseHaulType(titleText) ??
    parseHaulType(fullFallback) ??
    parseHaulType(earlyTitle ?? '')
  const scope = parsedHaul ? haulScopeOf(parsedHaul) : undefined
  const anchors: Location[] = []
  const matchFor = (): HaulMatchContext | undefined =>
    scope ? { scope, anchors: [...anchors] } : undefined

  const dropCtx = createLocationResolveCtx({ nyxOnDuplicate: false })
  const dropoffs: { locationId: string; scu: number; shortName: string }[] = []
  for (const d of delivers) {
    const loc = resolveContractLocation(d.dropRaw, dropCtx, matchFor())
    if (!loc) continue
    anchors.push(loc)
    const existing = dropoffs.find((x) => x.locationId === loc.id)
    if (existing) {
      existing.scu += d.totalScu
    } else {
      dropoffs.push({
        locationId: loc.id,
        scu: d.totalScu,
        shortName: loc.shortName,
      })
    }
  }
  if (!dropoffs.length) return null

  const totalScu = dropoffs.reduce((s, d) => s + d.scu, 0)
  const commodity = delivers[0].commodity
  const dropoffIds = dropoffs.map((d) => d.locationId)
  const primaryDrop = dropoffs[0]

  // Nyx quirk: 2nd identical *collect* name in OBJECTIVES → Nyx Gateway (Pyro).
  // Skip when objectives alternate Deliver/Collect/Deliver/Collect (multi-leg).
  const pickupIds: string[] = []
  if (objectivesCrop) {
    const nyxOnDup = !isAlternatingDeliverCollectOrder(objectivesCrop)
    pickupIds.push(...findPickupsInText(objectivesCrop, dropoffIds, nyxOnDup, matchFor()))
  }
  if (!pickupIds.length) {
    const fallbackText =
      objectivesCrop && objectivesCrop !== fullFallback ? fullFallback : objText
    if (fallbackText && fallbackText !== objectivesCrop) {
      pickupIds.push(...findPickupsInText(fallbackText, dropoffIds, false, matchFor()))
    }
  }
  if (!pickupIds.length) return null

  const maxUnitScu =
    pickMaxCrateSize([
      { text: infoExtra?.infoBlob, loose: true, weight: 4 },
      { text: infoExtra?.infoMask, loose: true, weight: 3 },
      { text: infoExtra?.infoBlue, loose: true, weight: 2 },
      { text: infoExtra?.infoPlain, loose: true, weight: 1 },
      { text: infoText, loose: true, weight: 1 },
      // Full image: strict phrases only — loose “N SCU” is too noisy
      { text: fullFallback, loose: false, weight: 2 },
    ]) ?? DEFAULT_MAX_UNIT_SCU

  const reward =
    parseRewardAmount(rewardText) ?? parseRewardAmountFromFull(fullFallback)

  const rawTitle =
    reconstructHaulTitle(titleText) || reconstructHaulTitle(fullFallback)
  const destLabel = dropoffs.length > 1 ? 'MULTI' : primaryDrop.shortName
  const name =
    alignTitleDestination(rawTitle, destLabel, matchFor()) ||
    `Stellar Haul | ${totalScu} SCU ${commodity} → ${destLabel}`

  const haulType: HaulType =
    parseHaulType(titleText || name) ??
    parseHaulType(name) ??
    inferHaulType(pickupIds.length, dropoffs.length, name) ??
    DEFAULT_HAUL_TYPE

  const giver =
    parseGiverName(giverText, { regionCrop: true }) ??
    parseGiverName(fullFallback, { regionCrop: false })

  const pickups =
    pickupIds.length === 1
      ? [{ locationId: pickupIds[0], scu: totalScu, confirmed: false }]
      : buildStops(pickupIds, totalScu, maxUnitScu)

  return createMission({
    name,
    haulType,
    rank: parseHaulRank(titleText || name),
    giver,
    commodity,
    totalScu,
    maxUnitScu,
    rewardAuec: reward,
    pickupIds,
    dropoffIds,
    source: 'ocr',
    objectives: [
      createEmptyObjective({
        commodity,
        totalScu,
        pickups,
        dropoffs: dropoffs.map((d) => ({
          locationId: d.locationId,
          scu: d.scu,
        })),
      }),
    ],
  })
}

function splitBlocks(text: string): string[] {
  const parts = text
    .split(/\n{2,}|-{3,}|_{3,}|=+/g)
    .map((p) => p.trim())
    .filter((p) => p.length > 20)
  return parts.length ? parts : [text]
}

function parseBlock(block: string): Mission | null {
  const stellar = parseStellarHaul(block)
  if (stellar) return stellar

  const cargoMatch = block.match(/(\d+)\s*SCU/i)
  const totalScu = cargoMatch ? Number(cargoMatch[1]) : NaN
  if (!Number.isFinite(totalScu) || totalScu <= 0) return null

  const pickupRaw = block.match(/(?:pick\s*-?\s*up|from)[:\s]+([^\n|]+)/i)?.[1]
  const dropRaw = block.match(/(?:drop\s*-?\s*off|deliver(?:y)?|to)[:\s]+([^\n|]+)/i)?.[1]
  if (!pickupRaw || !dropRaw) return null

  const ctx = createLocationResolveCtx({ nyxOnDuplicate: false })
  const parsedHaul = parseHaulType(block)
  const pickupName = pickupRaw.replace(/[|•·].*$/, '').trim()
  const dropName = dropRaw.replace(/[|•·].*$/, '').trim()
  const pickup = resolveContractLocation(
    pickupName,
    ctx,
    parsedHaul ? { scope: haulScopeOf(parsedHaul), anchors: [] } : undefined,
  )
  if (!pickup) return null
  const dropoff = resolveContractLocation(
    dropName,
    ctx,
    parsedHaul
      ? { scope: haulScopeOf(parsedHaul), anchors: [pickup] }
      : undefined,
  )
  if (!dropoff || pickup.id === dropoff.id) return null

  const name = `Haul ${totalScu} SCU → ${dropoff.shortName}`
  return createMission({
    name,
    haulType: parsedHaul ?? inferHaulType(1, 1, name),
    pickupIds: [pickup.id],
    dropoffIds: [dropoff.id],
    totalScu,
    rewardAuec: parseRewardAmount(block),
    source: 'ocr',
  })
}

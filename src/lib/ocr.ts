/**
 * Contract OCR — each zone is read from its own crop; the full image is only
 * a fallback when the zones give nothing usable.
 */
import { createWorker, PSM } from 'tesseract.js'
import {
  canonicalCommodity,
  canonicalGiver,
  catalogSiteCodeSet,
  createLocationResolveCtx,
  getAllLocations,
  getNyxGatewayPyro,
  matchOcrLocationName,
  resolveContractLocation,
  unambiguousLocation,
  type HaulMatchContext,
} from '../store/catalog'
import { haulScopeOf, locationsShareScope, type HaulScope } from './haulScope'
import type {
  HaulType,
  Location,
  Mission,
  MissionStop,
  OcrRegionId,
  OcrRegionMap,
  OcrRegionRect,
} from '../types'
import {
  DEFAULT_HAUL_TYPE,
  inferHaulType,
  buildAutoMissionName,
  parseHaulRank,
  parseHaulType,
} from './haulTypes'
import {
  collectCrateSizes,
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
  voteRewardAmount,
} from './ocrEnhance'
import { createEmptyObjective } from './objectives'
import {
  clampRegionMap,
  cropBlueScuBlob,
  cropImageRegion,
  findRewardAmountRect,
  loadOcrRegions,
  OCR_REGION_IDS,
  OCR_REGION_LABELS,
  type CropEnhance,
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
type TessPage = Awaited<ReturnType<TessWorker['recognize']>>['data']

interface ZoneRead {
  text: string
  /** The crop Tesseract read, for the debug panel. */
  crop: Blob
}

async function recognizeAs(
  worker: TessWorker,
  blob: Blob,
  mode: PSM,
  whitelist = '',
): Promise<TessPage> {
  try {
    await worker.setParameters({ tessedit_char_whitelist: whitelist, tessedit_pageseg_mode: mode })
    const { data } = await worker.recognize(blob, {}, { text: true, blocks: true })
    return data
  } finally {
    await worker.setParameters({ tessedit_char_whitelist: '', tessedit_pageseg_mode: PSM.AUTO })
  }
}

function formatAuec(n: number): string {
  return new Intl.NumberFormat('en-US').format(n)
}

/** Read the reward digits alone, without the currency icon, and vote across passes. */
async function readRewardRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: OcrRegionRect,
): Promise<ZoneRead> {
  const digits = async (blob: Blob) =>
    ((await recognizeAs(worker, blob, PSM.SINGLE_LINE, '0123456789,. ')).text ?? '').trim()

  const amountRect = findRewardAmountRect(bitmap, rect)
  if (amountRect) {
    const passes: { enhance: CropEnhance; scale: number }[] = [
      { enhance: 'contrast', scale: 3 },
      { enhance: 'invert', scale: 2 },
      { enhance: 'contrast', scale: 2 },
      { enhance: 'contrast', scale: 4 },
      { enhance: 'none', scale: 2 },
    ]
    const reads: ZoneRead[] = []
    for (const pass of passes) {
      const crop = await cropImageRegion(bitmap, amountRect, 'reward', { ...pass, pad: 16 })
      reads.push({ crop, text: await digits(crop) })
      // Two matching reads in a row are enough.
      if (reads.length === 2) {
        const [a, b] = reads.map((r) => voteRewardAmount([r.text]))
        if (a != null && a === b) break
      }
    }
    const amount = voteRewardAmount(reads.map((r) => r.text))
    const winner = reads.find((r) => amount != null && parseRewardAmount(r.text) === amount)
    if (amount != null && winner) return { text: formatAuec(amount), crop: winner.crop }
  }

  // No clean digit box (glare, unusual layout): read the whole zone.
  const tryCrop = async (enhance: CropEnhance, smooth: boolean) => {
    const crop = await cropImageRegion(bitmap, rect, 'reward', { enhance, minEdge: 480, smooth })
    return { crop, text: await digits(crop) }
  }
  const reads = [
    await tryCrop('none', false),
    await tryCrop('none', true),
    await tryCrop('ink', false),
    await tryCrop('tophat', true),
  ]
  let best = pickBestRewardText(reads.map((r) => r.text))
  if (parseRewardAmount(best) == null) {
    reads.push(await tryCrop('flatten', true))
    best = pickBestRewardText([best, reads[reads.length - 1].text])
  }
  return reads.find((r) => r.text === best) ?? { text: best, crop: reads[0].crop }
}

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

/** What the objectives parser can use: parsed Deliver lines and Collect lines. */
function objectiveLineScore(text: string): number {
  const flat = unwrapObjectiveText(text)
  const collects = flat.match(/col+ect\b[^\n]*\bfrom\b/gi)?.length ?? 0
  return parseAllDeliverLines(flat).length * 2 + collects
}

/** Exact catalog site codes in the OCR text. */
function catalogCodeHits(text: string): number {
  const known = catalogSiteCodeSet()
  if (!known.size) return 0
  let hits = 0
  for (const m of text.toUpperCase().matchAll(/\b([A-Z0-9]{5,8}|[A-Z]{2,5}-\d{1,4})\b/g)) {
    const code = m[1].toLowerCase().replace(/-/g, '')
    if (known.has(code)) hits += 1
  }
  return hits
}

/** True when some code-like token is not an exact catalog code. */
function hasUnknownCode(text: string): boolean {
  const known = catalogSiteCodeSet()
  if (!known.size) return false
  for (const m of text.matchAll(/\b([A-Z0-9]{5,8})\b/g)) {
    const token = m[1]
    if (/\d/.test(token) && /[A-Z]/.test(token) && !known.has(token.toLowerCase())) return true
  }
  return false
}

/** A Deliver line that did not parse, or fewer Collects than Delivers. */
function objectivesLookPartial(text: string): boolean {
  const flat = unwrapObjectiveText(text)
  const mentions = flat.match(/del[il1]ver\b/gi)?.length ?? 0
  const parsed = parseAllDeliverLines(flat).length
  const collects = flat.match(/col+ect\b[^\n]*\bfrom\b/gi)?.length ?? 0
  return parsed === 0 || parsed < mentions || collects < parsed
}

function titleIsUsable(text: string): boolean {
  return Boolean(
    parseConstructionTitle(text) ||
      (parseHaulRank(text) && /\b(local|planetary|stellar|interstellar)\s+(small|medium|large)\b/i.test(text.replace(/\s+/g, ' '))),
  )
}

/** Title or giver: plain crop first, an enhanced crop only when that fails. */
async function readTextRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: OcrRegionRect,
  key: 'title' | 'giver',
): Promise<ZoneRead> {
  const usable = (text: string) => {
    if (key === 'title') return titleIsUsable(text)
    const giver = parseGiverName(text, { regionCrop: true })
    return Boolean(giver && /contracted/i.test(text))
  }
  let best: (ZoneRead & { score: number }) | null = null
  const passes: CropEnhance[] = ['none', 'contrast', key === 'giver' ? 'tophat' : 'flatten']
  for (const enhance of passes) {
    const crop = await cropImageRegion(bitmap, rect, key, { enhance, scale: 2, pad: 12 })
    const page = await recognizeAs(worker, crop, PSM.SINGLE_BLOCK)
    const confident = pageLines(page)
      .filter((l) => l.confidence >= CONFIDENT_LINE)
      .map((l) => l.text.trim())
      .join('\n')
    const text = confident || (page.text ?? '').trim()
    if (usable(text)) return { text, crop }
    const score = readQuality(page)
    if (!best || score > best.score) best = { text, crop, score }
  }
  return best!
}

const SCU_TOKEN = /\d\s*\/\s*(\d+)/

/**
 * Re-read each “0/N SCU” on its own at a few scales. Blurred 6/8/9 digits
 * flip between passes, so the majority reading wins.
 */
async function refineScuAmounts(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: OcrRegionRect,
  page: TessPage,
  scale: number,
): Promise<string> {
  const k = (scale * 1080) / bitmap.height
  const originX = Math.floor(rect.x * bitmap.width)
  const originY = Math.floor(rect.y * bitmap.height)
  const margin = (4 * bitmap.height) / 1080
  const passes: { enhance: CropEnhance; scale: number }[] = [
    { enhance: 'contrast', scale: 2.5 },
    { enhance: 'contrast', scale: 3 },
    { enhance: 'invert', scale: 3 },
    { enhance: 'none', scale: 2.5 },
    { enhance: 'ink', scale: 2 },
  ]
  const out: string[] = []
  for (const line of pageLines(page)) {
    let text = line.text.trim()
    const at = line.words.findIndex((w) => SCU_TOKEN.test(w.text))
    if (at >= 0) {
      const word = line.words[at]
      const original = word.text.match(SCU_TOKEN)![1]
      const last = line.words[Math.min(at + 1, line.words.length - 1)]
      const x0 = originX + word.bbox.x0 / k - margin
      const y0 = originY + line.bbox.y0 / k - margin
      const x1 = originX + last.bbox.x1 / k + margin * 1.5
      const y1 = originY + line.bbox.y1 / k + margin
      const box = {
        x: x0 / bitmap.width,
        y: y0 / bitmap.height,
        w: (x1 - x0) / bitmap.width,
        h: (y1 - y0) / bitmap.height,
      }
      const votes = new Map<string, number>([[original, 1]])
      for (const [i, pass] of passes.entries()) {
        const crop = await cropImageRegion(bitmap, box, 'objectives', { ...pass, pad: 16 })
        const read = (await recognizeAs(worker, crop, PSM.SINGLE_LINE)).text ?? ''
        const n = read.match(SCU_TOKEN)?.[1]
        if (n && n.length === original.length) votes.set(n, (votes.get(n) ?? 0) + 1)
        if (i === 1 && votes.get(original) === 3) break
      }
      let winner = original
      for (const [n, count] of votes) if (count > votes.get(winner)!) winner = n
      if (winner !== original) {
        text = text.replace(word.text, word.text.replace(SCU_TOKEN, (t) => t.replace(/\d+$/, winner)))
      }
    }
    out.push(text)
  }
  return out.join('\n') || (page.text ?? '').trim()
}

/**
 * Objectives: plain crop first. Enhanced crops run only when lines are
 * missing or a site code is unknown, and win only with more usable lines or
 * more exact catalog codes.
 */
async function readObjectivesRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: OcrRegionRect,
): Promise<ZoneRead> {
  const scale = 2.5
  let best: (ZoneRead & { rank: number; codes: number; page: TessPage; scale: number }) | null = null
  for (const enhance of ['none', 'ink', 'contrast', 'flatten'] as const) {
    if (best && !objectivesLookPartial(best.text) && (enhance === 'flatten' || !hasUnknownCode(best.text))) {
      break
    }
    const crop = await cropImageRegion(bitmap, rect, 'objectives', { enhance, scale })
    const page = await recognizeAs(worker, crop, PSM.SINGLE_BLOCK)
    const text = (page.text ?? '').trim()
    const rank = objectiveLineScore(text)
    const codes = catalogCodeHits(text)
    if (best && (rank < best.rank || (rank === best.rank && codes <= best.codes))) continue
    best = { text, crop, rank, codes, page, scale }
  }
  const text = await refineScuAmounts(worker, bitmap, rect, best!.page, best!.scale)
  return { text, crop: best!.crop }
}

/** Full-image read, with a flatten pass when the plain page is thin or unsure. */
async function readFullImage(
  worker: TessWorker,
  file: File | Blob,
  bitmap: ImageBitmap,
): Promise<string> {
  const first = await worker.recognize(file, {}, { text: true, blocks: true })
  let text = (first.data.text ?? '').trim()
  const score = readQuality(first.data)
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

/**
 * Info / max crate. The plain crop is usually enough; the glare and blue
 * passes run when it has no clear crate phrase, or reads 4/8 (blue “8” is
 * often misread as “4”).
 */
async function readInfoRegion(
  worker: TessWorker,
  bitmap: ImageBitmap,
  rect: OcrRegionRect,
): Promise<{ display: string; crop: Blob; plain: string; blue: string; mask: string; blob: string }> {
  const recognize = async (enhance: CropEnhance): Promise<ZoneRead> => {
    const crop = await cropImageRegion(bitmap, rect, 'info', { enhance, scale: 2 })
    const { data } = await worker.recognize(crop)
    return { crop, text: (data.text ?? '').trim() }
  }

  const plain = await recognize('none')
  const strict = collectCrateSizes(plain.text)
  if (strict.length && !strict.includes(4) && !strict.includes(8)) {
    return { display: plain.text, crop: plain.crop, plain: plain.text, blue: '', mask: '', blob: '' }
  }

  let shown = plain
  if (!strict.length) {
    const flat = await recognize('flatten')
    if (collectCrateSizes(flat.text).length || flat.text.length > plain.text.length * 1.2) shown = flat
  }
  const blue = (await recognize('blue')).text
  const mask = (await recognize('blueMask')).text

  let blob = ''
  try {
    const crop = await cropBlueScuBlob(bitmap, rect, { minEdge: 300 })
    if (crop) blob = ((await recognizeAs(worker, crop, PSM.AUTO, '0123456789BbSCUscu ')).text ?? '').trim()
  } catch {
    blob = ''
  }

  // Show the readable text; the blue passes only feed the max-crate vote.
  return { display: shown.text, crop: shown.crop, plain: shown.text, blue, mask, blob }
}

export async function readMissionImage(
  file: File | Blob,
  onProgress?: (p: OcrProgress) => void,
  regions?: OcrRegionMap,
): Promise<{
  text: string
  missions: Mission[]
  regions: OcrRegionTexts
  crops: Partial<Record<OcrRegionId, Blob>>
}> {
  const map = clampRegionMap(regions ?? loadOcrRegions())
  const bitmap = await createImageBitmap(file)

  // One continuum for the whole image: each region + the fallback pass.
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
    // Extra info texts for crate 4↔8 voting (not shown separately in preview)
    const extra: InfoOcrExtra = {}
    const crops: Partial<Record<OcrRegionId, Blob>> = {}

    // 1) Each zone from its own crop
    for (const [step, key] of OCR_REGION_IDS.entries()) {
      phaseIndex = step
      phaseLabel = `Reading ${OCR_REGION_LABELS[key]}…`
      report(0)
      try {
        let zone: ZoneRead
        if (key === 'reward') zone = await readRewardRegion(worker, bitmap, map.reward)
        else if (key === 'objectives') zone = await readObjectivesRegion(worker, bitmap, map.objectives)
        else if (key === 'info') {
          const info = await readInfoRegion(worker, bitmap, map.info)
          Object.assign(extra, {
            infoPlain: info.plain,
            infoBlue: info.blue,
            infoMask: info.mask,
            infoBlob: info.blob,
          })
          zone = { text: info.display, crop: info.crop }
        } else zone = await readTextRegion(worker, bitmap, map[key], key)
        texts[key] = zone.text
        crops[key] = zone.crop
      } catch {
        texts[key] = ''
        crops[key] ??= await cropImageRegion(bitmap, map[key], key, { scale: 1 }).catch(() => undefined)
      }
    }

    let missions = parseRegionTexts(texts, extra)

    // 2) Full image only as a fallback when the zones came up short
    if (!missions.length || parseRewardAmount(texts.reward) == null) {
      phaseIndex = OCR_REGION_IDS.length
      phaseLabel = 'Reading image…'
      report(0)
      texts.full = await readFullImage(worker, file, bitmap)
      missions = parseRegionTexts(texts, extra)
      if (!missions.length && texts.full) missions = parseMissionText(texts.full)
      // Last resort: parse joined region+full dump
      if (!missions.length && (texts.full || texts.objectives)) {
        missions = parseMissionText(
          [texts.full, texts.title, texts.objectives, texts.info].filter(Boolean).join('\n'),
        )
      }
    }
    onProgress?.({ status: 'Parsing…', progress: 1 })

    const debugDump = [
      '--- FULL ---',
      texts.full || '(empty)',
      ...OCR_REGION_IDS.map(
        (k) => `--- ${OCR_REGION_LABELS[k].toUpperCase()} ---\n${texts[k] || '(empty)'}`,
      ),
      `--- INFO PLAIN ---\n${extra.infoPlain || '(empty)'}`,
      `--- INFO BLUE ---\n${extra.infoBlue || '(empty)'}`,
      `--- INFO MASK ---\n${extra.infoMask || '(empty)'}`,
      `--- INFO BLOB ---\n${extra.infoBlob || '(empty)'}`,
    ].join('\n\n')

    return { text: debugDump, missions, regions: texts, crops }
  } finally {
    bitmap.close()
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

/** Objectives come from their own zone; the full image only when that zone has none. */
function objectivesText(regions: OcrRegionTexts | undefined, text: string): string {
  const obj = unwrapObjectiveText(regions?.objectives?.trim() || '')
  if (obj && /del[il1]ver|\d+\s*\/\s*\d+\s*scu/i.test(obj)) return obj
  return unwrapObjectiveText(regions?.full?.trim() || text)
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

type LegGroup = {
  commodity: string
  totalScu: number
  pickups: MissionStop[]
  dropoffs: MissionStop[]
  /** Some pickup amounts are estimates split across several Collects. */
  estimated: boolean
}

function addStops(into: MissionStop[], stops: MissionStop[]) {
  for (const stop of stops) {
    const hit = into.find((s) => s.locationId === stop.locationId)
    if (hit) hit.scu += stop.scu
    else into.push({ ...stop })
  }
}

/**
 * Merge a leg into an earlier one of the same commodity when they share their
 * single pickup or single dropoff. Merging legs that would fan out on both
 * sides is skipped, since that would lose which pickup feeds which dropoff.
 */
function addToLegGroups(groups: LegGroup[], leg: LegGroup) {
  const only = (stops: MissionStop[]) => (stops.length === 1 ? stops[0].locationId : undefined)
  const group = groups.find((g) => {
    if (g.commodity.toLowerCase() !== leg.commodity.toLowerCase()) return false
    const sharedPickup = only(g.pickups) != null && only(g.pickups) === only(leg.pickups)
    const sharedDrop = only(g.dropoffs) != null && only(g.dropoffs) === only(leg.dropoffs)
    return sharedPickup || sharedDrop
  })
  if (!group) {
    groups.push(leg)
    return
  }
  group.totalScu += leg.totalScu
  group.estimated ||= leg.estimated
  addStops(group.pickups, leg.pickups)
  addStops(group.dropoffs, leg.dropoffs)
}

/** Modern objectives: “Deliver X to Y: 0/N SCU” followed by one or more Collects. */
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
  // Without a title zone, only trust a full-image title that has a rank beside it.
  const haulSource = titleText || (regions?.full ?? text).split('\n').find((l) => parseHaulRank(l) && /\bhaul\b/i.test(l)) || ''
  const namedHaul = title ? undefined : parseHaulType(haulSource.replace(/\s+/g, ' '))
  const rank = title ? undefined : parseHaulRank(haulSource)
  if (!title && !/multi-delivery/i.test(`${titleText}\n${fullFallback}\n${text}`)) {
    // Old “Deliver 0/N SCU of X to Y” contracts stay on the stellar parser.
    if (!legs.some((leg) => leg.pickupRaws.length)) return null
  }

  // Learn the contract's system first so “Stanton Gateway” picks the right side.
  const scope: HaulScope = namedHaul ? haulScopeOf(namedHaul) : 'stellar'
  const anchor = legs
    .flatMap((leg) => [leg.dropRaw, ...leg.pickupRaws])
    .map(unambiguousLocation)
    .find((loc) => loc != null)
  const match: HaulMatchContext | undefined = anchor ? { scope, anchors: [anchor] } : undefined
  const resolve = (raw: string): Location | undefined => {
    const ctx = createLocationResolveCtx({ nyxOnDuplicate: false })
    return resolveContractLocation(raw, ctx, match) ?? resolveContractLocation(raw, ctx)
  }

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

  const resolvedLocs: Location[] = []
  const groups: LegGroup[] = []
  for (const leg of legs) {
    const drop = resolve(leg.dropRaw)
    const pickups = [...new Map(
      leg.pickupRaws
        .map(resolve)
        .filter((loc): loc is Location => loc != null && loc.id !== drop?.id)
        .map((loc) => [loc.id, loc] as const),
    ).values()]
    if (!drop || !pickups.length) continue
    resolvedLocs.push(...pickups, drop)
    addToLegGroups(groups, {
      commodity: canonicalCommodity(leg.commodity),
      totalScu: leg.totalScu,
      pickups: buildStops(pickups.map((p) => p.id), leg.totalScu, maxUnitScu),
      dropoffs: [{ locationId: drop.id, scu: leg.totalScu }],
      estimated: pickups.length > 1,
    })
  }
  if (!groups.length) return null
  // Amounts read straight from the contract are not auto-balanced estimates.
  const objectives = groups.map(({ estimated, ...g }) =>
    createEmptyObjective({
      ...g,
      ...(g.dropoffs.length > 1 ? { dropoffAuto: false } : {}),
      ...(g.pickups.length > 1 && !estimated ? { pickupAuto: false } : {}),
    }),
  )

  const pickupIds = [...new Set(objectives.flatMap((o) => o.pickups.map((p) => p.locationId)))]
  const dropoffIds = [...new Set(objectives.flatMap((o) => o.dropoffs.map((d) => d.locationId)))]
  const totalScu = objectives.reduce((s, o) => s + o.totalScu, 0)
  const haulTitle = title ?? namedHaul ?? 'Haul'
  // Size comes from this contract's title only; the sidebar lists other sizes.
  const haulType = namedHaul ?? haulTypeForStops(haulTitle, resolvedLocs)
  const giverRaw =
    parseGiverName(giverText, { regionCrop: true }) ??
    parseGiverName(fullFallback, { regionCrop: false }) ??
    parseGiverName(text, { regionCrop: false })
  const giver = giverRaw && canonicalGiver(giverRaw)
  const name = buildAutoMissionName({
    giver,
    rank,
    haulType,
    from: pickupIds.length === 1 ? resolvedLocs.find((l) => l.id === pickupIds[0])?.shortName : 'MULTI',
    to: dropoffIds.length === 1 ? resolvedLocs.find((l) => l.id === dropoffIds[0])?.shortName : 'MULTI',
    pickupCount: pickupIds.length,
    dropoffCount: dropoffIds.length,
  }) || `${haulTitle} | ${totalScu} SCU`

  return createMission({
    name: name || haulTitle,
    haulType,
    rank,
    giver,
    commodity: objectives[0]?.commodity,
    totalScu,
    maxUnitScu,
    rewardAuec:
      parseRewardAmount(rewardText) ??
      parseRewardAmountFromFull(infoText) ??
      parseRewardAmountFromFull(fullFallback),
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

  const giverRaw =
    parseGiverName(giverText, { regionCrop: true }) ??
    parseGiverName(fullFallback, { regionCrop: false })
  const giver = giverRaw && canonicalGiver(giverRaw)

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

export type LocationBody = string

export interface Location {
  id: string
  name: string
  shortName: string
  body: LocationBody
  type: 'city' | 'outpost' | 'station' | 'rest' | 'landing'
  /** Position in Gm (UEX meters / 1e9) for routing — same unit as sc-hauling.tools */
  x: number
  y: number
  z: number
  system?: string
  aliases?: string[]
  /**
   * Exterior loading dock / zero-G freight elevator (UEX `has_loading_dock`).
   * True only when UEX reports a loading dock at this place.
   */
  hasExteriorElevator?: boolean
  /** Custom stop whose position is only a guess near its mission's other stops. */
  unplaced?: boolean
}

export interface Ship {
  id: string
  name: string
  manufacturer: string
  cargoScu: number
  containerSizes?: number[]
}

/** In-game haul contract kinds (rank is separate in the title). */
export type HaulType =
  | 'Local Small Haul'
  | 'Local Medium Haul'
  | 'Planetary Small Haul'
  | 'Planetary Medium Haul'
  | 'Planetary Large Haul'
  | 'Stellar Small Haul'
  | 'Stellar Medium Haul'
  | 'Stellar Large Haul'
  | 'Interstellar Small Haul'
  | 'Interstellar Medium Haul'
  | 'Interstellar Large Haul'

/** In-game hauling contract ranks. */
export type HaulRank =
  | 'Trainee'
  | 'Rookie'
  | 'Junior'
  | 'Experienced'
  | 'Senior'
  | 'Expert'
  | 'Master'

/** @deprecated use HaulType */
export type MissionType = HaulType

export interface MissionStop {
  locationId: string
  /** Planned or confirmed SCU at this stop */
  scu: number
  /** User confirmed actual amount on site — following stops re-spread around this */
  confirmed?: boolean
  /** Crates the user set for this pickup. Shown as-is instead of repacking into the largest size. */
  boxes?: number[]
}

/** One commodity leg within a mission (cargo source of truth). */
export interface MissionObjective {
  id: string
  commodity: string
  totalScu: number
  pickups: MissionStop[]
  dropoffs: MissionStop[]
  /**
   * Per-stop pickup SCU is unknown. Only the total was given, so the loads
   * are a calculated balance. False means the amounts were entered.
   */
  pickupAuto?: boolean
  /** Same as pickupAuto, for dropoff loads. */
  dropoffAuto?: boolean
  /** Where this cargo sits in the hold, so the right stack is unloaded. */
  loadNote?: string
}

export interface Mission {
  id: string
  /** Short label e.g. c01, c02 — stable while the mission is in the list */
  code: string
  name: string
  /** Title matches the generated haul name, so a share can rebuild it. */
  nameAuto?: boolean
  /** In-game haul kind: Stellar Medium Haul, Planetary, Interstellar, … */
  haulType: HaulType
  /** Contract rank: Trainee, Rookie, Junior, … */
  rank?: HaulRank | string
  /** Contract giver / org from OCR */
  giver?: string
  /** Aggregated from objectives (first / joined) for list display */
  commodity?: string
  rewardAuec?: number
  /** Sum of objective totals */
  totalScu: number
  maxUnitScu: number
  /** Flattened from objectives for legacy UI / amend helpers */
  pickups: MissionStop[]
  dropoffs: MissionStop[]
  /** Cargo legs — source of truth when present */
  objectives: MissionObjective[]
  source: 'manual' | 'ocr' | 'demo'
  /** When false, listed but skipped by routing. Default true. */
  enabled?: boolean
  /** Distance readings that locate this contract's custom stops, by stop id. */
  places?: Record<string, MissionPlace>
}

/** In-game marker distance to an unknown stop, read while at a known one. */
export interface PlaceReading {
  fromId: string
  km: number
}

/**
 * Campsites and similar stops spawn somewhere new for every contract, so their
 * position lives on the mission rather than in the location catalog.
 */
export interface MissionPlace {
  readings: PlaceReading[]
}

/** Normalized OCR crop rectangles (fractions of image width/height). */
export interface OcrRegionRect {
  x: number
  y: number
  w: number
  h: number
}

export type OcrRegionId = 'title' | 'reward' | 'giver' | 'info' | 'objectives'

export type OcrRegionMap = Record<OcrRegionId, OcrRegionRect>

export type StopKind = 'pickup' | 'dropoff'

export interface RouteStop {
  missionId: string
  missionName: string
  kind: StopKind
  locationId: string
  locationName: string
  cargoDelta: number
  cargoAfter: number
  legDistance: number
  trip: number
  stopRemaining?: number
  /** Individual crate sizes for this action (max-unit breakdown) */
  boxes?: number[]
  commodity?: string
  confirmed?: boolean
  /** SCU was split across stops automatically and has not been confirmed on site. */
  balanced?: boolean
  /** Copied from the cargo leg for display. */
  loadNote?: string
}

/** Consecutive route actions at the same place, collapsed for display */
export interface RouteLocationGroup {
  locationId: string
  locationName: string
  trip: number
  legDistance: number
  /** Leg runs to or from a stop that has not been located yet. */
  approx?: boolean
  actions: RouteStop[]
  totalLoad: number
  totalDrop: number
}

export interface OptimizedRoute {
  selectedMissionIds: string[]
  skippedMissionIds: string[]
  stops: RouteStop[]
  totalDistance: number
  totalReward: number
  totalCargoScu: number
  capacityScu: number
  tripCount: number
  method: 'exact' | 'heuristic' | 'multitrip' | 'following'
  peakLoad: number
}

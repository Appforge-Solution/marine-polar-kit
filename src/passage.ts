import {
  assertBounded,
  assertFinite,
  assertNonNegative,
  DEG_TO_RAD,
  MAX_SPEED_KT,
  normalizeBearing,
  normalizeSignedAngle,
  RAD_TO_DEG,
  vectorBearing,
} from "./angles.js"
import { CURRENT_RELATIVE_EPS, solveCurrentTriangle } from "./current.js"
import { bracketCurves, interpolateBoatSpeed, POLAR_LIMITS, polarTwaRange, TWA_EDGE_EPS_DEG, type OutOfRangeMode, type Polar } from "./polar.js"
import { goldenMax, solveOptimalVmg, type Board, type Tack, type VmgPoint } from "./vmg.js"
import { trueWindAngle } from "./wind.js"

/** Mean Earth radius (IUGG, 6371.0088 km) in nautical miles. */
export const EARTH_RADIUS_NM = 6371.0088 / 1.852

export interface Waypoint {
  readonly lat: number
  readonly lon: number
  readonly name?: string
}

function checkWaypoint(point: Waypoint, label: string): void {
  assertFinite(point.lat, `${label}.lat`)
  assertFinite(point.lon, `${label}.lon`)
  if (point.lat < -90 || point.lat > 90) throw new RangeError(`${label}.lat must be within -90..90`)
  if (point.lon < -180 || point.lon > 180) throw new RangeError(`${label}.lon must be within -180..180`)
}

/** Great-circle (haversine) distance in nautical miles. Handles the antimeridian. */
export function greatCircleDistanceNm(from: Waypoint, to: Waypoint): number {
  checkWaypoint(from, "from")
  checkWaypoint(to, "to")
  const phi1 = from.lat * DEG_TO_RAD
  const phi2 = to.lat * DEG_TO_RAD
  const dPhi = phi2 - phi1
  const dLambda = (to.lon - from.lon) * DEG_TO_RAD
  const a = Math.sin(dPhi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2
  return 2 * EARTH_RADIUS_NM * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
}

/** Initial great-circle true bearing in `[0, 360)`. Returns 0 for coincident points. */
export function initialBearingDeg(from: Waypoint, to: Waypoint): number {
  checkWaypoint(from, "from")
  checkWaypoint(to, "to")
  const phi1 = from.lat * DEG_TO_RAD
  const phi2 = to.lat * DEG_TO_RAD
  const dLambda = (to.lon - from.lon) * DEG_TO_RAD
  const y = Math.sin(dLambda) * Math.cos(phi2)
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda)
  if (Math.abs(x) < 1e-15 && Math.abs(y) < 1e-15) return 0
  return normalizeBearing(Math.atan2(y, x) * RAD_TO_DEG)
}

/** Forecast for one leg. Current uses the nautical convention: set = direction it flows towards. */
export interface LegConditions {
  readonly twdDeg: number
  readonly twsKt: number
  readonly currentSetDeg?: number
  readonly currentDriftKt?: number
  readonly seaStateFactor?: number
}

export interface EngineConfig {
  /** Speed through the water under engine (motor-sailing). */
  readonly cruiseSpeedKt: number
  /** Fuel burn at cruise speed, litres per hour. */
  readonly fuelBurnLph: number
  /** Motor when the sailing speed along the course would drop below this. Default 0 (motor only when sailing fails). */
  readonly motorThresholdBoatSpeedKt?: number
  readonly tankCapacityLiters?: number
  /** Fuel aboard at departure. Defaults to a full tank. */
  readonly initialFuelLiters?: number
  /** Share of tank capacity to keep in reserve. Default 0.20. */
  readonly reserveFraction?: number
}

export interface PassageInput {
  readonly waypoints: readonly Waypoint[]
  /** One entry per leg (`waypoints.length - 1`). */
  readonly legs: readonly LegConditions[]
  readonly polar: Polar
  readonly engine?: EngineConfig
  readonly departureTime?: Date | string | number
  /** Seconds lost per tack or gybe. One manoeuvre is counted per tacking or gybing leg. Default 0. */
  readonly tackPenaltySec?: number
  readonly outOfRange?: OutOfRangeMode
}

export type LegMode = "sail" | "tack" | "gybe" | "motor"

/**
 * One board of a tacking or gybing passage leg, corrected for current. The boards' ground velocities,
 * weighted by `distanceFraction`, point exactly along the leg's course.
 */
export interface PassageBoard extends Board {
  /**
   * Share of the leg's sailing time on this board. Both boards sail at the same polar speed, so this is
   * also the share of the distance sailed through the water. Boards sum to 1.
   */
  readonly distanceFraction: number
  /** Ground track while on this board (water track plus current). */
  readonly courseOverGroundDeg: number
  readonly speedOverGroundKt: number
  /** Time on this board, excluding the manoeuvre penalty. */
  readonly durationHours: number
}

export interface PlannedLeg {
  readonly index: number
  readonly from: Waypoint
  readonly to: Waypoint
  readonly distanceNm: number
  readonly initialBearingDeg: number
  readonly mode: LegMode
  /** False when the leg cannot be completed: no geometric solution, or the engine runs the tank dry on it. */
  readonly feasible: boolean
  /** True when wind, current and engine speed allow the leg, ignoring fuel. */
  readonly geometricallyFeasible: boolean
  /** Signed TWA of the direct course (positive = starboard). */
  readonly courseTwaDeg: number
  /** Heading to steer: course to steer for direct and motor legs, first-board heading for tack/gybe legs. */
  readonly headingTrueDeg: number | null
  readonly boards: readonly PassageBoard[] | null
  /** Polar boat speed through the water (cruise speed when motoring). */
  readonly boatSpeedKt: number
  /** Component of the water velocity along the course, time-averaged over both boards on tacking/gybing legs. */
  readonly speedMadeGoodThroughWaterKt: number
  readonly speedOverGroundKt: number | null
  readonly durationHours: number | null
  readonly fuelLiters: number
  readonly fuelRemainingLiters: number | null
  readonly departureTime: string | null
  readonly arrivalTime: string | null
  readonly note: string | null
}

export interface PassagePlan {
  /** True only when every leg is geometrically feasible and the fuel aboard lasts (`fuelExhausted` is false). */
  readonly feasible: boolean
  /** True when every leg is achievable from wind, current and engine speed alone, ignoring fuel. */
  readonly geometricallyFeasible: boolean
  readonly legs: readonly PlannedLeg[]
  readonly totalDistanceNm: number
  readonly totalDurationHours: number | null
  readonly sailingHours: number | null
  readonly motoringHours: number | null
  readonly totalFuelLiters: number
  readonly fuelRemainingLiters: number | null
  readonly reserveLiters: number | null
  /** True when fuel aboard drops below the reserve at any point. */
  readonly fuelReserveExceeded: boolean
  /** True when fuel aboard would go negative. Forces `feasible: false`. */
  readonly fuelExhausted: boolean
  readonly departureTime: string | null
  readonly arrivalTime: string | null
  readonly warnings: readonly string[]
}

interface SailResult {
  readonly mode: "sail" | "tack" | "gybe"
  readonly feasible: boolean
  readonly headingTrueDeg: number | null
  readonly boards: readonly PassageBoard[] | null
  readonly boatSpeedKt: number
  readonly smgKt: number
  readonly sogKt: number | null
  readonly penaltyHours: number
}

const MAX_WAYPOINTS = 10_000
/** Largest absolute epoch milliseconds a JavaScript `Date` can represent. */
const MAX_DATE_MS = 8.64e15
/** Legs slower than this over the ground are reported as not achievable (about 114 years). */
const MAX_LEG_HOURS = 1_000_000
const MAX_FUEL_BURN_LPH = 100_000
const MAX_FUEL_LITERS = 1e9
const MAX_TACK_PENALTY_SEC = 86_400
/** Relative residual accepted for the current-corrected heading and board solutions. */
const SOLVER_RELATIVE_TOL = 1e-9
const HEADING_GRID_STEP_DEG = 0.25

function parseDeparture(value: PassageInput["departureTime"]): number | null {
  if (value === undefined) return null
  const ms = value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value)
  if (!Number.isFinite(ms)) throw new RangeError("departureTime is not a valid date")
  if (Math.abs(ms) > MAX_DATE_MS) throw new RangeError("departureTime is outside the representable date range")
  return ms
}

function isoTime(ms: number | null): string | null {
  return ms === null || !(Math.abs(ms) <= MAX_DATE_MS) ? null : new Date(ms).toISOString()
}

function ensureFinite(value: number, what: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${what} is not a finite number; check the input magnitudes`)
  return value
}

function validateEngine(engine: EngineConfig) {
  const cruise = assertBounded(engine.cruiseSpeedKt, "engine.cruiseSpeedKt", POLAR_LIMITS.maxBoatSpeedKt)
  if (cruise <= 0) throw new RangeError("engine.cruiseSpeedKt must be positive")
  const burn = assertBounded(engine.fuelBurnLph, "engine.fuelBurnLph", MAX_FUEL_BURN_LPH)
  const threshold = assertBounded(engine.motorThresholdBoatSpeedKt ?? 0, "engine.motorThresholdBoatSpeedKt", POLAR_LIMITS.maxBoatSpeedKt)
  const reserveFraction = assertNonNegative(engine.reserveFraction ?? 0.2, "engine.reserveFraction")
  if (reserveFraction >= 1) throw new RangeError("engine.reserveFraction must be below 1")
  let tank: number | null = null
  let initial: number | null = null
  if (engine.tankCapacityLiters !== undefined) {
    tank = assertBounded(engine.tankCapacityLiters, "engine.tankCapacityLiters", MAX_FUEL_LITERS)
    if (tank <= 0) throw new RangeError("engine.tankCapacityLiters must be positive")
    initial = assertNonNegative(engine.initialFuelLiters ?? tank, "engine.initialFuelLiters")
    if (initial > tank) throw new RangeError("engine.initialFuelLiters exceeds tank capacity")
  } else if (engine.initialFuelLiters !== undefined) {
    initial = assertBounded(engine.initialFuelLiters, "engine.initialFuelLiters", MAX_FUEL_LITERS)
  }
  return { cruise, burn, threshold, reserveFraction, tank, initial }
}

interface CurrentFrame {
  readonly course: number
  /** Current component along the course (positive = favourable). */
  readonly along: number
  /** Current component across the course (positive = setting to starboard). */
  readonly cross: number
  readonly drift: number
}

interface Candidate extends SailResult {
  readonly timeHours: number
}

/** Ground velocity `[along, cross]` relative to the course for a water track `heading` at `speed`. */
function groundVelocity(frame: CurrentFrame, heading: number, speed: number): [number, number] {
  const rel = (heading - frame.course) * DEG_TO_RAD
  return [speed * Math.cos(rel) + frame.along, speed * Math.sin(rel) + frame.cross]
}

/**
 * Direct sailing with current: finds every heading within ±90° of the course whose polar speed makes the
 * ground track run exactly along the course.
 *
 * Scan knots are a dense heading grid plus every polar table angle (both tacks), the no-go and polar-span
 * boundaries and the head-to-wind / dead-downwind folds, so boat speed is linear in heading between knots.
 * Sign changes of the cross-track ground velocity are bisected. On intervals whose ends share a sign, a
 * Lipschitz bound decides whether a root could hide inside; if so the interior extremum is located by
 * golden-section search and, when it crosses zero, both halves are bisected. This brackets narrow double
 * roots that straddle a table angle. Residuals are verified and the root with the highest SOG is kept.
 */
function solveDirect(
  polar: Polar,
  frame: CurrentFrame,
  conditions: LegConditions,
  speedOptions: { outOfRange?: OutOfRangeMode; seaStateFactor?: number },
): Omit<Candidate, "timeHours"> | null {
  const { minDeg, maxDeg } = polarTwaRange(polar, conditions.twsKt)
  const speedAt = (offset: number) => {
    const heading = frame.course + offset
    const twa = Math.abs(trueWindAngle(heading, conditions.twdDeg))
    const speed = interpolateBoatSpeed(polar, conditions.twsKt, twa, speedOptions)
    return { twa, speed, valid: twa >= minDeg - TWA_EDGE_EPS_DEG && speed > 0 }
  }
  const cross = (offset: number, speed: number) => speed * Math.sin(offset * DEG_TO_RAD) + frame.cross
  const crossAt = (offset: number) => cross(offset, speedAt(offset).speed)

  const offsets = new Set<number>([0, -90, 90])
  for (let x = -90 + HEADING_GRID_STEP_DEG; x < 90; x += HEADING_GRID_STEP_DEG) offsets.add(x)
  const { lower, upper } = bracketCurves(polar, conditions.twsKt)
  const knotTwas = new Set<number>([0, 180, minDeg, maxDeg, ...lower.twaDeg, ...upper.twaDeg])
  for (const twa of knotTwas) {
    for (const heading of [conditions.twdDeg - twa, conditions.twdDeg + twa]) {
      const offset = normalizeSignedAngle(heading - frame.course)
      if (offset >= -90 && offset <= 90) offsets.add(offset)
    }
  }
  const grid = [...offsets].sort((a, b) => a - b).map((offset) => {
    const sample = speedAt(offset)
    return { offset, ...sample, f: cross(offset, sample.speed) }
  })

  const roots: number[] = []
  const bisect = (from: number, to: number, fFrom: number) => {
    let lo = from
    let hi = to
    let fLo = fFrom
    for (let k = 0; k < 200 && hi - lo > 1e-13; k++) {
      const mid = (lo + hi) / 2
      const fMid = crossAt(mid)
      if (fMid === 0) {
        lo = hi = mid
        break
      }
      if (Math.sign(fMid) === Math.sign(fLo)) {
        lo = mid
        fLo = fMid
      } else hi = mid
    }
    roots.push((lo + hi) / 2)
  }
  for (let i = 0; i < grid.length; i++) {
    const p = grid[i]!
    if (p.valid && p.f === 0) roots.push(p.offset)
    const q = grid[i + 1]
    if (!q || !p.valid || !q.valid || p.f === 0 || q.f === 0) continue
    if (Math.sign(p.f) !== Math.sign(q.f)) {
      bisect(p.offset, q.offset, p.f)
      continue
    }
    // Same sign at both ends. Speed is linear in heading here, so |f'| ≤ |ds/dh| + max speed (per radian).
    // A root needs f to travel |f(p)| + |f(q)| over the interval, which the bound rules out unless close to zero.
    const widthRad = (q.offset - p.offset) * DEG_TO_RAD
    const slope = Math.abs(q.speed - p.speed) / widthRad
    const lipschitz = 2 * (slope + Math.max(p.speed, q.speed))
    if (Math.abs(p.f) + Math.abs(q.f) > lipschitz * widthRad) continue
    const sign = Math.sign(p.f)
    const extremum = goldenMax((offset) => -sign * crossAt(offset), p.offset, q.offset)
    const fExt = crossAt(extremum.x)
    if (fExt === 0) roots.push(extremum.x)
    else if (Math.sign(fExt) !== sign) {
      bisect(p.offset, extremum.x, p.f)
      bisect(extremum.x, q.offset, fExt)
    }
  }

  let best: Omit<Candidate, "timeHours"> | null = null
  for (const offset of roots) {
    const heading = normalizeBearing(frame.course + offset)
    const { speed, valid } = speedAt(offset)
    // Verify against the reported heading exactly as a caller would recompute it.
    const twa = Math.abs(trueWindAngle(heading, conditions.twdDeg))
    const reportedSpeed = interpolateBoatSpeed(polar, conditions.twsKt, twa, speedOptions)
    const [along, residual] = groundVelocity(frame, heading, reportedSpeed)
    const scale = Math.max(1, reportedSpeed, frame.drift)
    if (!valid || twa < minDeg - TWA_EDGE_EPS_DEG || !(reportedSpeed > 0)) continue
    if (Math.abs(residual) > SOLVER_RELATIVE_TOL * scale) continue
    if (Math.abs(reportedSpeed - speed) > SOLVER_RELATIVE_TOL * scale) continue
    if (!(along > CURRENT_RELATIVE_EPS * Math.max(reportedSpeed, frame.drift))) continue
    if (best && best.sogKt !== null && along <= best.sogKt) continue
    best = {
      mode: "sail",
      feasible: true,
      headingTrueDeg: heading,
      boards: null,
      boatSpeedKt: reportedSpeed,
      smgKt: reportedSpeed * Math.cos((heading - frame.course) * DEG_TO_RAD),
      sogKt: along,
      penaltyHours: 0,
    }
  }
  return best
}

/**
 * Two-board tacking or gybing at the optimal VMG angle with current: the time split between the boards is
 * solved from their ground velocities so the averaged ground track has zero cross-track component.
 */
function solveBoards(
  kind: "tack" | "gybe",
  point: VmgPoint,
  frame: CurrentFrame,
  twdDeg: number,
  firstTack: Tack,
  distance: number,
  penaltyHours: number,
): Candidate | null {
  const bsp = point.boatSpeedKt
  const legs = (["starboard", "port"] as const).map((tack) => {
    const heading = normalizeBearing(tack === "starboard" ? twdDeg - point.twaDeg : twdDeg + point.twaDeg)
    const [along, cross] = groundVelocity(frame, heading, bsp)
    return { tack, heading, along, cross }
  })
  const [s, p] = legs as [(typeof legs)[0], (typeof legs)[0]]
  const scale = Math.max(1, bsp, frame.drift)
  if (s.cross * p.cross > 0) return null
  if (Math.abs(s.cross) <= SOLVER_RELATIVE_TOL * scale && Math.abs(p.cross) <= SOLVER_RELATIVE_TOL * scale) return null
  const starboardShare = Math.min(1, Math.max(0, p.cross / (p.cross - s.cross)))
  const shares = { starboard: starboardShare, port: 1 - starboardShare }
  const sog = shares.starboard * s.along + shares.port * p.along
  const residual = shares.starboard * s.cross + shares.port * p.cross
  if (Math.abs(residual) > SOLVER_RELATIVE_TOL * scale) return null
  if (!(sog > CURRENT_RELATIVE_EPS * Math.max(bsp, frame.drift))) return null
  const sailingHours = distance / sog
  const board = (leg: (typeof legs)[0]): PassageBoard => {
    const north = leg.along * Math.cos(frame.course * DEG_TO_RAD) - leg.cross * Math.sin(frame.course * DEG_TO_RAD)
    const east = leg.along * Math.sin(frame.course * DEG_TO_RAD) + leg.cross * Math.cos(frame.course * DEG_TO_RAD)
    return {
      tack: leg.tack,
      headingTrueDeg: leg.heading,
      twaDeg: leg.tack === "starboard" ? point.twaDeg : -point.twaDeg,
      distanceFraction: shares[leg.tack],
      courseOverGroundDeg: vectorBearing(north, east),
      speedOverGroundKt: Math.hypot(leg.along, leg.cross),
      durationHours: shares[leg.tack] * sailingHours,
    }
  }
  const ordered = firstTack === "starboard" ? [board(s), board(p)] : [board(p), board(s)]
  const waterAlong = (leg: (typeof legs)[0]) => bsp * Math.cos((leg.heading - frame.course) * DEG_TO_RAD)
  return {
    mode: kind,
    feasible: true,
    headingTrueDeg: ordered[0]!.headingTrueDeg,
    boards: ordered,
    boatSpeedKt: bsp,
    smgKt: shares.starboard * waterAlong(s) + shares.port * waterAlong(p),
    sogKt: sog,
    penaltyHours,
    timeHours: sailingHours + penaltyHours,
  }
}

/**
 * Chooses the fastest current-corrected way to sail a leg: direct on a single heading, two-board tacking at
 * the optimal upwind angle, or two-board gybing at the optimal downwind angle (one manoeuvre penalty each).
 */
function planSail(
  polar: Polar,
  course: number,
  distance: number,
  conditions: LegConditions,
  penaltySec: number,
  outOfRange: OutOfRangeMode | undefined,
): SailResult {
  const set = conditions.currentSetDeg ?? 0
  const drift = conditions.currentDriftKt ?? 0
  const speedOptions: { outOfRange?: OutOfRangeMode; seaStateFactor?: number } = {}
  if (outOfRange !== undefined) speedOptions.outOfRange = outOfRange
  if (conditions.seaStateFactor !== undefined) speedOptions.seaStateFactor = conditions.seaStateFactor
  const relative = normalizeSignedAngle(set - course) * DEG_TO_RAD
  const frame: CurrentFrame = { course, along: drift * Math.cos(relative), cross: drift * Math.sin(relative), drift }
  const timeOf = (sog: number, penalty: number) => (distance === 0 ? penalty : distance / sog + penalty)

  const candidates: Candidate[] = []
  const direct = solveDirect(polar, frame, conditions, speedOptions)
  if (direct && direct.sogKt !== null) candidates.push({ ...direct, timeHours: timeOf(direct.sogKt, 0) })
  const optimal = solveOptimalVmg(polar, conditions.twsKt, speedOptions)
  const firstTack: Tack = trueWindAngle(course, conditions.twdDeg) < 0 ? "port" : "starboard"
  const penaltyHours = penaltySec / 3600
  if (optimal.upwind) {
    const tack = solveBoards("tack", optimal.upwind, frame, conditions.twdDeg, firstTack, distance, penaltyHours)
    if (tack) candidates.push(tack)
  }
  if (optimal.downwind) {
    const gybe = solveBoards("gybe", optimal.downwind, frame, conditions.twdDeg, firstTack, distance, penaltyHours)
    if (gybe) candidates.push(gybe)
  }

  let best: Candidate | null = null
  for (const candidate of candidates) {
    if (!best) best = candidate
    else if (distance === 0 ? candidate.sogKt! > best.sogKt! : candidate.timeHours < best.timeHours) best = candidate
  }
  if (best) {
    const { timeHours: _time, ...result } = best
    return result
  }
  return {
    mode: "sail",
    feasible: false,
    headingTrueDeg: null,
    boards: null,
    boatSpeedKt: interpolateBoatSpeed(polar, conditions.twsKt, trueWindAngle(course, conditions.twdDeg), speedOptions),
    smgKt: 0,
    sogKt: null,
    penaltyHours: 0,
  }
}

/**
 * Plans a multi-leg passage: great-circle distance and initial bearing per leg, sail/tack/gybe/motor
 * choice from the polar and engine threshold, set-and-drift correction, durations, ETAs and fuel.
 *
 * Simplifications: each leg is sailed on its initial great-circle bearing with constant conditions.
 * Direct legs steer the current-corrected heading; tacking and gybing legs split time between two boards at
 * the optimal VMG angle so the current-corrected ground track follows the course, and count one manoeuvre.
 * `feasible` is false when any leg is unachievable or the fuel aboard runs out; `geometricallyFeasible`
 * ignores fuel.
 */
export function planPassage(input: PassageInput): PassagePlan {
  const { waypoints, legs, polar } = input
  if (waypoints.length < 2) throw new RangeError("a passage needs at least two waypoints")
  if (waypoints.length > MAX_WAYPOINTS) throw new RangeError(`a passage is limited to ${MAX_WAYPOINTS} waypoints`)
  if (legs.length !== waypoints.length - 1) throw new RangeError(`expected ${waypoints.length - 1} leg conditions, received ${legs.length}`)
  waypoints.forEach((point, i) => checkWaypoint(point, `waypoints[${i}]`))
  legs.forEach((leg, i) => {
    assertFinite(leg.twdDeg, `legs[${i}].twdDeg`)
    assertBounded(leg.twsKt, `legs[${i}].twsKt`, MAX_SPEED_KT)
    if (leg.currentSetDeg !== undefined) assertFinite(leg.currentSetDeg, `legs[${i}].currentSetDeg`)
    if (leg.currentDriftKt !== undefined) assertBounded(leg.currentDriftKt, `legs[${i}].currentDriftKt`, MAX_SPEED_KT)
    if (leg.seaStateFactor !== undefined) {
      assertFinite(leg.seaStateFactor, `legs[${i}].seaStateFactor`)
      if (leg.seaStateFactor < 0 || leg.seaStateFactor > 1) throw new RangeError(`legs[${i}].seaStateFactor must be within 0..1`)
    }
  })
  const penaltySec = assertBounded(input.tackPenaltySec ?? 0, "tackPenaltySec", MAX_TACK_PENALTY_SEC)
  const engine = input.engine ? validateEngine(input.engine) : null
  const departure = parseDeparture(input.departureTime)
  const reserveLiters = engine?.tank != null ? engine.tank * engine.reserveFraction : null

  const planned: PlannedLeg[] = []
  const warnings: string[] = []
  let clock = departure
  let elapsed: number | null = 0
  let sailingHours: number | null = 0
  let motoringHours: number | null = 0
  let totalFuel = 0
  let fuel = engine?.initial ?? null
  let reserveExceeded = false
  let exhausted = false
  let dateOverflow = false
  let totalDistance = 0

  for (let i = 0; i < legs.length; i++) {
    const from = waypoints[i]!
    const to = waypoints[i + 1]!
    const conditions = legs[i]!
    const distanceNm = greatCircleDistanceNm(from, to)
    const bearing = initialBearingDeg(from, to)
    totalDistance += distanceNm
    const courseTwaDeg = trueWindAngle(bearing, conditions.twdDeg)
    const label = `Leg ${i + 1}${from.name || to.name ? ` (${from.name ?? "?"} → ${to.name ?? "?"})` : ""}`

    const sail = planSail(polar, bearing, distanceNm, conditions, penaltySec, input.outOfRange)
    let mode: LegMode = sail.mode
    let feasible = sail.feasible
    let headingTrueDeg = sail.headingTrueDeg
    let boards = sail.boards
    let boatSpeedKt = sail.boatSpeedKt
    let smg = sail.smgKt
    let sog = sail.sogKt
    let penaltyHours = sail.penaltyHours
    let note: string | null = null

    const wantsMotor = engine !== null && (!sail.feasible || sail.smgKt < engine.threshold)
    if (wantsMotor && engine) {
      const triangle = solveCurrentTriangle({
        courseOverGroundDeg: bearing,
        speedThroughWaterKt: engine.cruise,
        currentSetDeg: conditions.currentSetDeg ?? 0,
        currentDriftKt: conditions.currentDriftKt ?? 0,
      })
      mode = "motor"
      boards = null
      boatSpeedKt = engine.cruise
      smg = triangle.achievable ? engine.cruise * Math.cos(triangle.driftCorrectionAngleDeg * DEG_TO_RAD) : engine.cruise
      penaltyHours = 0
      feasible = triangle.achievable
      headingTrueDeg = triangle.achievable ? triangle.courseToSteerDeg : null
      sog = triangle.achievable ? triangle.speedOverGroundKt : null
      if (!triangle.achievable) note = "current too strong for cruise speed"
      else note = sail.feasible ? `sailing speed ${sail.smgKt.toFixed(2)} kt below motor threshold` : "course not sailable"
    }

    let durationHours: number | null = null
    if (distanceNm === 0) {
      durationHours = 0
      feasible = true
    } else if (feasible && sog !== null && sog > 0) {
      durationHours = distanceNm / sog + penaltyHours
      if (!(durationHours <= MAX_LEG_HOURS)) {
        durationHours = null
        feasible = false
        boards = null
        note = `progress over the ground too slow (leg would take more than ${MAX_LEG_HOURS} h)`
      }
    } else {
      feasible = false
      note = note ?? (mode === "motor" ? "current too strong for cruise speed" : "course not sailable and no engine configured")
    }
    if (!feasible) warnings.push(`${label} is not achievable: ${note ?? "no solution"}`)
    const geometricallyFeasible = feasible

    const fuelLiters = mode === "motor" && durationHours !== null && engine ? ensureFinite(durationHours * engine.burn, `${label} fuel`) : 0
    totalFuel = ensureFinite(totalFuel + fuelLiters, "total fuel")
    if (fuel !== null) {
      fuel -= fuelLiters
      if (fuel < 0 && fuelLiters > 0) {
        feasible = false
        note = note === null ? "fuel exhausted" : `${note}; fuel exhausted`
      }
      if (fuel < 0 && !exhausted) {
        exhausted = true
        warnings.push(`${label}: fuel exhausted`)
      }
      if (reserveLiters !== null && fuel < reserveLiters && !reserveExceeded) {
        reserveExceeded = true
        warnings.push(`${label}: fuel drops below the ${reserveLiters.toFixed(1)} L reserve`)
      }
    }

    const legDeparture = clock
    if (clock !== null && durationHours !== null) {
      clock += durationHours * 3_600_000
      if (!(Math.abs(clock) <= MAX_DATE_MS)) {
        clock = null
        if (!dateOverflow) {
          dateOverflow = true
          warnings.push(`${label}: arrival time is beyond the representable date range`)
        }
      }
    } else clock = null
    if (elapsed !== null) elapsed = durationHours === null ? null : elapsed + durationHours
    if (durationHours === null) {
      sailingHours = null
      motoringHours = null
    } else if (mode === "motor") {
      if (motoringHours !== null) motoringHours += durationHours
    } else if (sailingHours !== null) sailingHours += durationHours

    planned.push({
      index: i,
      from,
      to,
      distanceNm,
      initialBearingDeg: bearing,
      mode,
      feasible,
      geometricallyFeasible,
      courseTwaDeg,
      headingTrueDeg,
      boards,
      boatSpeedKt,
      speedMadeGoodThroughWaterKt: smg,
      speedOverGroundKt: sog,
      durationHours,
      fuelLiters,
      fuelRemainingLiters: fuel,
      departureTime: isoTime(legDeparture),
      arrivalTime: isoTime(clock),
      note,
    })
  }

  const geometricallyFeasible = planned.every((leg) => leg.geometricallyFeasible)
  return {
    feasible: geometricallyFeasible && !exhausted && planned.every((leg) => leg.feasible),
    geometricallyFeasible,
    legs: planned,
    totalDistanceNm: totalDistance,
    totalDurationHours: elapsed,
    sailingHours,
    motoringHours,
    totalFuelLiters: totalFuel,
    fuelRemainingLiters: fuel,
    reserveLiters,
    fuelReserveExceeded: reserveExceeded,
    fuelExhausted: exhausted,
    departureTime: isoTime(departure),
    arrivalTime: isoTime(clock),
    warnings,
  }
}

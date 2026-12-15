import { assertBounded, assertFinite, assertNonNegative, DEG_TO_RAD, normalizeBearing, normalizeSignedAngle } from "./angles.js"
import { bracketCurves, interpolateBoatSpeed, polarTwaRange, TWA_EDGE_EPS_DEG, type InterpolateOptions, type Polar } from "./polar.js"

/** An optimal VMG point. `vmgKt` is the positive speed made good towards (upwind) or away from (downwind) the wind. */
export interface VmgPoint {
  readonly twaDeg: number
  readonly boatSpeedKt: number
  readonly vmgKt: number
}

export interface VmgSolution {
  readonly twsKt: number
  /** Best beat, or `null` when the polar has no positive speed below 90° TWA. */
  readonly upwind: VmgPoint | null
  /** Best run, or `null` when the polar has no positive speed above 90° TWA. */
  readonly downwind: VmgPoint | null
}

const GOLDEN = (Math.sqrt(5) - 1) / 2

/** Largest leg length accepted by {@link evaluateLegHeading}, in nautical miles. */
const MAX_LEG_DISTANCE_NM = 1e9
/** Largest manoeuvre count accepted by {@link evaluateLegHeading}. */
const MAX_MANEUVER_COUNT = 1e6
/** Largest tack or gybe penalty accepted by {@link evaluateLegHeading} (one day, as in `planPassage`). */
const MAX_TACK_PENALTY_SEC = 86_400

/** Golden-section maximization of a unimodal `f` on `[a, b]`. @internal */
export function goldenMax(f: (x: number) => number, a: number, b: number): { x: number; fx: number } {
  let lo = a
  let hi = b
  let x1 = hi - GOLDEN * (hi - lo)
  let x2 = lo + GOLDEN * (hi - lo)
  let f1 = f(x1)
  let f2 = f(x2)
  for (let i = 0; i < 200 && hi - lo > 1e-10; i++) {
    if (f1 < f2) {
      lo = x1
      x1 = x2
      f1 = f2
      x2 = lo + GOLDEN * (hi - lo)
      f2 = f(x2)
    } else {
      hi = x2
      x2 = x1
      f2 = f1
      x1 = hi - GOLDEN * (hi - lo)
      f1 = f(x1)
    }
  }
  const x = (lo + hi) / 2
  return { x, fx: f(x) }
}

/**
 * Exact global maximum of VMG over `[lo, hi]`. Boat speed is piecewise linear in TWA between the polar's table
 * angles, and on every such segment `s(θ)·cos θ` (upwind, `θ ≤ 90°`) and `−s(θ)·cos θ` (downwind, `θ ≥ 90°`)
 * are unimodal: with a falling speed they are monotonic, with a rising one `s·tan θ` grows strictly so the
 * derivative changes sign at most once. Golden-section search on every segment, plus every knot itself,
 * therefore finds the true global maximum on any piecewise-linear polar.
 */
function maximize(f: (x: number) => number, lo: number, hi: number, breakpoints: readonly number[]): { x: number; fx: number } {
  const knots = [...new Set([lo, hi, ...breakpoints.filter((x) => x > lo && x < hi)])].sort((p, q) => p - q)
  let best = { x: knots[0]!, fx: f(knots[0]!) }
  for (let i = 0; i < knots.length; i++) {
    const x = knots[i]!
    const fx = i === 0 ? best.fx : f(x)
    if (fx > best.fx) best = { x, fx }
    const next = knots[i + 1]
    if (next === undefined) continue
    const refined = goldenMax(f, x, next)
    if (refined.fx > best.fx) best = refined
  }
  return best
}

/**
 * Finds the TWA maximizing upwind VMG (`bsp · cos twa` over `0..90°`) and downwind VMG
 * (`bsp · cos(180° − twa)` over `90..180°`) at `twsKt`, including optima between table rows.
 * The search is limited to the TWA span the polar actually covers at that wind speed.
 */
export function solveOptimalVmg(polar: Polar, twsKt: number, options: InterpolateOptions = {}): VmgSolution {
  assertNonNegative(twsKt, "twsKt")
  const { minDeg, maxDeg } = polarTwaRange(polar, twsKt)
  const { lower, upper } = bracketCurves(polar, twsKt)
  const breakpoints = [...lower.twaDeg, ...upper.twaDeg]
  const speed = (twa: number) => interpolateBoatSpeed(polar, twsKt, twa, options)
  const point = (twa: number, vmg: number): VmgPoint | null =>
    vmg > 1e-12 ? { twaDeg: twa, boatSpeedKt: speed(twa), vmgKt: vmg } : null
  let upwind: VmgPoint | null = null
  let downwind: VmgPoint | null = null
  if (minDeg < 90) {
    const best = maximize((twa) => speed(twa) * Math.cos(twa * DEG_TO_RAD), minDeg, Math.min(90, maxDeg), breakpoints)
    upwind = point(best.x, best.fx)
  }
  if (maxDeg > 90) {
    const best = maximize((twa) => -speed(twa) * Math.cos(twa * DEG_TO_RAD), Math.max(90, minDeg), maxDeg, breakpoints)
    downwind = point(best.x, best.fx)
  }
  return { twsKt, upwind, downwind }
}

export type Tack = "port" | "starboard"

/** One board of a tacking or gybing leg. */
export interface Board {
  readonly tack: Tack
  readonly headingTrueDeg: number
  readonly twaDeg: number
  /** Share of the total sailed distance on this board (boards sum to 1). */
  readonly distanceFraction: number
}

export interface LegHeadingInput {
  readonly polar: Polar
  /** Desired true course in degrees. */
  readonly courseTrueDeg: number
  /** True wind direction (where the wind blows from) in degrees. */
  readonly twdDeg: number
  readonly twsKt: number
  /** Seconds lost per tack or gybe. Applied only when `legDistanceNm` is given. Default 0. */
  readonly tackPenaltySec?: number
  /** Leg length; enables time comparison including manoeuvre penalties. */
  readonly legDistanceNm?: number
  /** Number of tacks or gybes on the leg when manoeuvring. Default 1 (two boards). */
  readonly maneuverCount?: number
  readonly outOfRange?: InterpolateOptions["outOfRange"]
  readonly seaStateFactor?: number
}

export interface DirectOption {
  /** False inside the no-go zone or when the polar gives zero speed. */
  readonly feasible: boolean
  readonly boatSpeedKt: number
  /** Velocity made good along the course (equals boat speed when sailing direct). */
  readonly vmcKt: number
  readonly timeHours: number | null
}

export interface ManeuverOption {
  readonly kind: "tack" | "gybe"
  readonly twaDeg: number
  readonly boatSpeedKt: number
  /** Effective speed along the course across both boards. */
  readonly vmcKt: number
  readonly maneuverCount: number
  readonly boards: readonly [Board, Board]
  readonly timeHours: number | null
}

export interface LegHeadingEvaluation {
  readonly courseTrueDeg: number
  readonly twdDeg: number
  readonly twsKt: number
  /** Signed TWA of the direct course: positive = wind on starboard, negative = port. */
  readonly twaDeg: number
  readonly tack: Tack
  /** `beat` inside the optimal upwind angle, `run` beyond the optimal gybe angle, otherwise `reach`. */
  readonly zone: "beat" | "reach" | "run"
  readonly recommendation: "direct" | "tack" | "gybe"
  readonly direct: DirectOption
  readonly maneuver: ManeuverOption | null
  readonly optimal: VmgSolution
}

function buildManeuver(
  kind: "tack" | "gybe",
  point: VmgPoint,
  alphaDeg: number,
  twdDeg: number,
  tack: Tack,
  count: number,
  timeFor: (vmc: number, maneuvers: number) => number | null,
): ManeuverOption {
  // Work in the frame of the wind axis the boat is sailing towards: upwind for tacks, downwind for gybes.
  const beta = kind === "tack" ? point.twaDeg : 180 - point.twaDeg
  const alpha = kind === "tack" ? alphaDeg : 180 - alphaDeg
  const rawVmc = point.vmgKt / Math.cos(alpha * DEG_TO_RAD)
  // Bounded by the polar speed since alpha < beta < 90°; guarded so a non-finite value can never escape.
  const vmc = Number.isFinite(rawVmc) ? rawVmc : 0
  const near = Math.sin((beta + alpha) * DEG_TO_RAD)
  const far = Math.sin((beta - alpha) * DEG_TO_RAD)
  const nearFraction = near / (near + far)
  const other: Tack = tack === "starboard" ? "port" : "starboard"
  const heading = (side: Tack) => normalizeBearing(side === "starboard" ? twdDeg - point.twaDeg : twdDeg + point.twaDeg)
  const board = (side: Tack, fraction: number): Board => ({
    tack: side,
    headingTrueDeg: heading(side),
    twaDeg: side === "starboard" ? point.twaDeg : -point.twaDeg,
    distanceFraction: fraction,
  })
  return {
    kind,
    twaDeg: point.twaDeg,
    boatSpeedKt: point.boatSpeedKt,
    vmcKt: vmc,
    maneuverCount: count,
    boards: [board(tack, nearFraction), board(other, 1 - nearFraction)],
    timeHours: timeFor(vmc, count),
  }
}

/**
 * Compares sailing a course directly with tacking (inside the upwind no-go zone) or gybing
 * (deeper than the optimal downwind angle). Board headings are the laylines through the start point.
 */
export function evaluateLegHeading(input: LegHeadingInput): LegHeadingEvaluation {
  const courseTrueDeg = normalizeBearing(input.courseTrueDeg)
  const twdDeg = normalizeBearing(input.twdDeg)
  const twsKt = assertNonNegative(input.twsKt, "twsKt")
  const penaltySec = assertBounded(input.tackPenaltySec ?? 0, "tackPenaltySec", MAX_TACK_PENALTY_SEC)
  const count = assertBounded(input.maneuverCount ?? 1, "maneuverCount", MAX_MANEUVER_COUNT)
  if (!Number.isInteger(count)) throw new RangeError("maneuverCount must be an integer")
  const distance = input.legDistanceNm === undefined ? null : assertBounded(input.legDistanceNm, "legDistanceNm", MAX_LEG_DISTANCE_NM)
  const options: { outOfRange?: "clamp" | "zero"; seaStateFactor?: number } = {}
  if (input.outOfRange !== undefined) options.outOfRange = input.outOfRange
  if (input.seaStateFactor !== undefined) options.seaStateFactor = assertFinite(input.seaStateFactor, "seaStateFactor")

  const signedTwa = normalizeSignedAngle(twdDeg - courseTrueDeg)
  const alpha = Math.abs(signedTwa)
  const tack: Tack = signedTwa < 0 ? "port" : "starboard"
  const optimal = solveOptimalVmg(input.polar, twsKt, options)
  const { minDeg } = polarTwaRange(input.polar, twsKt)

  // Never let Infinity or NaN escape: a vanishing speed (for example a tiny sea-state factor) gives no time.
  const timeFor = (vmc: number, maneuvers: number): number | null => {
    if (distance === null) return null
    if (!(vmc > 0) || !Number.isFinite(vmc)) return null
    const hours = distance / vmc + (maneuvers * penaltySec) / 3600
    return Number.isFinite(hours) ? hours : null
  }
  const directSpeed = interpolateBoatSpeed(input.polar, twsKt, alpha, options)
  // Same edge tolerance as the interpolation: 40.39999999999998° sits on a 40.4° table edge.
  const directFeasible = alpha >= minDeg - TWA_EDGE_EPS_DEG && directSpeed > 0 && Number.isFinite(directSpeed)
  const direct: DirectOption = {
    feasible: directFeasible,
    boatSpeedKt: directSpeed,
    vmcKt: directFeasible ? directSpeed : 0,
    timeHours: directFeasible ? timeFor(directSpeed, 0) : null,
  }

  let zone: LegHeadingEvaluation["zone"] = "reach"
  let maneuver: ManeuverOption | null = null
  if (optimal.upwind && alpha < optimal.upwind.twaDeg - TWA_EDGE_EPS_DEG) {
    zone = "beat"
    maneuver = buildManeuver("tack", optimal.upwind, alpha, twdDeg, tack, count, timeFor)
  } else if (optimal.downwind && alpha > optimal.downwind.twaDeg + TWA_EDGE_EPS_DEG) {
    zone = "run"
    maneuver = buildManeuver("gybe", optimal.downwind, alpha, twdDeg, tack, count, timeFor)
  }

  let recommendation: LegHeadingEvaluation["recommendation"] = "direct"
  if (maneuver) {
    let maneuverWins: boolean
    if (!direct.feasible) maneuverWins = true
    else if (maneuver.timeHours !== null && direct.timeHours !== null) maneuverWins = maneuver.timeHours < direct.timeHours
    else maneuverWins = maneuver.vmcKt > direct.vmcKt
    if (maneuverWins) recommendation = maneuver.kind
  }
  return { courseTrueDeg, twdDeg, twsKt, twaDeg: signedTwa, tack, zone, recommendation, direct, maneuver, optimal }
}

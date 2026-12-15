import {
  assertBounded,
  assertFinite,
  bearingVector,
  DEG_TO_RAD,
  MAX_SPEED_KT,
  normalizeBearing,
  normalizeSignedAngle,
  RAD_TO_DEG,
  vectorBearing,
  ZERO_VECTOR_RELATIVE_EPS,
} from "./angles.js"

/**
 * Relative tolerance for the set-and-drift solver. A course counts as achievable only when the speed over
 * ground exceeds `CURRENT_RELATIVE_EPS × max(STW, drift)`: anything smaller is floating-point cancellation
 * (for example STW equal to drift with the boat stemming the current), not real progress.
 */
export const CURRENT_RELATIVE_EPS = 1e-9

/**
 * Relative tolerance for tangency in the set-and-drift solver: a cross-current exceeding STW by no more than
 * `TANGENCY_RELATIVE_EPS × max(STW, drift)` is rounding noise (for example `6 · sin 30°` evaluating a ULP
 * above 3), so the water track is taken as exactly abeam (zero along-track water speed).
 */
const TANGENCY_RELATIVE_EPS = 1e-12

export interface SogCogInput {
  /** True heading the boat is steered on. */
  readonly headingTrueDeg: number
  /** Speed through the water. */
  readonly stwKt: number
  /** Direction the current flows towards (nautical "set"). */
  readonly currentSetDeg: number
  /** Current speed (nautical "drift"). */
  readonly currentDriftKt: number
  /** Leeway: positive when the boat slides to starboard of its heading. Default 0. */
  readonly leewayDeg?: number
}

export interface SogCog {
  readonly courseOverGroundDeg: number
  readonly speedOverGroundKt: number
  /** Heading plus leeway: the direction of motion through the water. */
  readonly courseThroughWaterDeg: number
}

export interface CurrentTriangleInput {
  /** Desired course over the ground. */
  readonly courseOverGroundDeg: number
  readonly speedThroughWaterKt: number
  readonly currentSetDeg: number
  readonly currentDriftKt: number
  /** Expected leeway, positive to starboard. The course to steer is corrected for it. Default 0. */
  readonly leewayDeg?: number
}

interface CurrentComponents {
  /** Current component along the desired course (positive = favourable). */
  readonly alongCurrentKt: number
  /** Current component across the course (positive = setting to starboard). */
  readonly crossCurrentKt: number
}

export interface CurrentTriangleSolution extends CurrentComponents {
  readonly achievable: true
  readonly courseOverGroundDeg: number
  readonly courseToSteerDeg: number
  readonly courseThroughWaterDeg: number
  readonly speedOverGroundKt: number
  /** Course through water minus COG, positive = steer to starboard of the ground track. */
  readonly driftCorrectionAngleDeg: number
  readonly leewayDeg: number
}

export interface CurrentTriangleFailure extends CurrentComponents {
  readonly achievable: false
  readonly courseOverGroundDeg: number
  /**
   * `cross-current` when the cross component exceeds STW; `head-current` when the boat would make no
   * forward progress (speed over ground at or below `CURRENT_RELATIVE_EPS × max(STW, drift)`).
   */
  readonly reason: "cross-current" | "head-current"
}

export type CurrentTriangleResult = CurrentTriangleSolution | CurrentTriangleFailure

/** Forward vector composition: water track plus current gives ground track. */
export function computeSogCog(input: SogCogInput): SogCog {
  const heading = assertFinite(input.headingTrueDeg, "headingTrueDeg")
  const stw = assertBounded(input.stwKt, "stwKt", MAX_SPEED_KT)
  const set = assertFinite(input.currentSetDeg, "currentSetDeg")
  const drift = assertBounded(input.currentDriftKt, "currentDriftKt", MAX_SPEED_KT)
  const leeway = assertFinite(input.leewayDeg ?? 0, "leewayDeg")
  const courseThroughWaterDeg = normalizeBearing(heading + leeway)
  const [wn, we] = bearingVector(courseThroughWaterDeg)
  const [cn, ce] = bearingVector(set)
  const north = stw * wn + drift * cn
  const east = stw * we + drift * ce
  const speed = Math.hypot(north, east)
  // Exactly opposing water and current leave only rounding noise: report 0 kt on a canonical 0° course.
  if (speed <= ZERO_VECTOR_RELATIVE_EPS * (stw + drift)) {
    return { courseOverGroundDeg: 0, speedOverGroundKt: 0, courseThroughWaterDeg }
  }
  return {
    courseOverGroundDeg: vectorBearing(north, east),
    speedOverGroundKt: speed,
    courseThroughWaterDeg,
  }
}

/**
 * Solves the set-and-drift triangle: the heading that keeps the ground track on `courseOverGroundDeg`
 * and the resulting speed over ground. Picks the faster of the two geometric solutions.
 */
export function solveCurrentTriangle(input: CurrentTriangleInput): CurrentTriangleResult {
  const cog = normalizeBearing(input.courseOverGroundDeg)
  const stw = assertBounded(input.speedThroughWaterKt, "speedThroughWaterKt", MAX_SPEED_KT)
  const set = assertFinite(input.currentSetDeg, "currentSetDeg")
  const drift = assertBounded(input.currentDriftKt, "currentDriftKt", MAX_SPEED_KT)
  const leeway = assertFinite(input.leewayDeg ?? 0, "leewayDeg")
  // Symmetric (-180°, 180°] relative angle: equivalent bearings such as 330° and -30° give identical radians.
  const relative = normalizeSignedAngle(set - cog) * DEG_TO_RAD
  const alongCurrentKt = drift * Math.cos(relative)
  const crossCurrentKt = drift * Math.sin(relative)
  const components = { alongCurrentKt, crossCurrentKt }
  const scale = Math.max(stw, drift)
  const excess = Math.abs(crossCurrentKt) - stw
  if (excess > TANGENCY_RELATIVE_EPS * scale) {
    return { achievable: false, courseOverGroundDeg: cog, reason: "cross-current", ...components }
  }
  // waterAlong² = stw² − cross² = (stw − drift)(stw + drift) + along². This form is exact when
  // STW equals drift, where the naive difference of squares loses every significant digit. At (near-)tangency
  // the water track is exactly abeam of the course and the along-track water speed is zero.
  const waterAlongSquared = (stw - drift) * (stw + drift) + alongCurrentKt * alongCurrentKt
  const waterCross = -crossCurrentKt
  const waterAlong = excess >= 0 ? 0 : Math.sqrt(Math.max(0, waterAlongSquared))
  const speedOverGroundKt = waterAlong + alongCurrentKt
  if (!(speedOverGroundKt > CURRENT_RELATIVE_EPS * scale)) {
    return { achievable: false, courseOverGroundDeg: cog, reason: "head-current", ...components }
  }
  const driftCorrectionAngleDeg = stw === 0 ? 0 : Math.atan2(waterCross, waterAlong) * RAD_TO_DEG
  const courseThroughWaterDeg = normalizeBearing(cog + driftCorrectionAngleDeg)
  return {
    achievable: true,
    courseOverGroundDeg: cog,
    courseToSteerDeg: normalizeBearing(courseThroughWaterDeg - leeway),
    courseThroughWaterDeg,
    speedOverGroundKt,
    driftCorrectionAngleDeg,
    leewayDeg: leeway,
    ...components,
  }
}

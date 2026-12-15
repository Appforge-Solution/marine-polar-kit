import {
  assertBounded,
  assertFinite,
  DEG_TO_RAD,
  MAX_SPEED_KT,
  normalizeBearing,
  normalizeSignedAngle,
  RAD_TO_DEG,
  ZERO_VECTOR_RELATIVE_EPS,
} from "./angles.js"

function assertBoatSpeed(value: number): number {
  assertFinite(value, "boatSpeedKt")
  if (Math.abs(value) > MAX_SPEED_KT) throw new RangeError(`boatSpeedKt must be within ±${MAX_SPEED_KT}`)
  return value
}

/** Resultant `[magnitude, signed angle]` with a canonical 0° angle when the vector is effectively zero. */
function resultant(forward: number, side: number, scale: number): [number, number] {
  const magnitude = Math.hypot(forward, side)
  if (magnitude <= ZERO_VECTOR_RELATIVE_EPS * scale) return [0, 0]
  return [magnitude, normalizeSignedAngle(Math.atan2(side, forward) * RAD_TO_DEG)]
}

export interface TrueWindInput {
  readonly twsKt: number
  /** Signed true wind angle off the bow: positive = starboard, negative = port. Any value wraps to `(-180, 180]`. */
  readonly twaDeg: number
  /** Boat speed through the water along the heading. */
  readonly boatSpeedKt: number
  /** Optional true heading; when given, the result includes the apparent wind direction. */
  readonly headingTrueDeg?: number
}

export interface ApparentWind {
  readonly awsKt: number
  /** Signed apparent wind angle in `(-180, 180]`: positive = starboard, negative = port. Zero when the apparent wind is calm. */
  readonly awaDeg: number
  /** Apparent wind direction (from), when a heading was supplied. */
  readonly awdDeg?: number
}

export interface ApparentWindInput {
  readonly awsKt: number
  readonly awaDeg: number
  readonly boatSpeedKt: number
  readonly headingTrueDeg?: number
}

export interface TrueWind {
  readonly twsKt: number
  /** Signed true wind angle in `(-180, 180]`. Zero when the true wind speed is zero. */
  readonly twaDeg: number
  /** True wind direction (from), when a heading was supplied. */
  readonly twdDeg?: number
}

/**
 * Apparent wind felt aboard: the vector sum of the true wind and the head-wind created by
 * the boat's own motion. Works in the boat frame (x forward, y to starboard).
 */
export function trueToApparentWind(input: TrueWindInput): ApparentWind {
  const tws = assertBounded(input.twsKt, "twsKt", MAX_SPEED_KT)
  const bsp = assertBoatSpeed(input.boatSpeedKt)
  const twa = normalizeSignedAngle(input.twaDeg) * DEG_TO_RAD
  const forward = tws * Math.cos(twa) + bsp
  const side = tws * Math.sin(twa)
  // A dead run at exactly wind speed leaves only rounding noise: report calm (0 kt, 0°), not a 90° artefact.
  const [awsKt, awaDeg] = resultant(forward, side, tws + Math.abs(bsp))
  if (input.headingTrueDeg === undefined) return { awsKt, awaDeg }
  return { awsKt, awaDeg, awdDeg: normalizeBearing(input.headingTrueDeg + awaDeg) }
}

/** Inverse of {@link trueToApparentWind}: removes the boat-motion component from the apparent wind. */
export function apparentToTrueWind(input: ApparentWindInput): TrueWind {
  const aws = assertBounded(input.awsKt, "awsKt", MAX_SPEED_KT)
  const bsp = assertBoatSpeed(input.boatSpeedKt)
  const awa = normalizeSignedAngle(input.awaDeg) * DEG_TO_RAD
  const forward = aws * Math.cos(awa) - bsp
  const side = aws * Math.sin(awa)
  const [twsKt, twaDeg] = resultant(forward, side, aws + Math.abs(bsp))
  if (input.headingTrueDeg === undefined) return { twsKt, twaDeg }
  return { twsKt, twaDeg, twdDeg: normalizeBearing(input.headingTrueDeg + twaDeg) }
}

/** Signed TWA (`+` starboard) for a true heading and a true wind direction (from). */
export function trueWindAngle(headingTrueDeg: number, twdDeg: number): number {
  return normalizeSignedAngle(twdDeg - headingTrueDeg)
}

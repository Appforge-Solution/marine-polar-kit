/** Degrees-to-radians factor. */
export const DEG_TO_RAD = Math.PI / 180
/** Radians-to-degrees factor. */
export const RAD_TO_DEG = 180 / Math.PI

/** Throws a RangeError unless `value` is a finite number. */
export function assertFinite(value: number, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new RangeError(`${name} must be a finite number`)
  return value
}

/** Throws a RangeError unless `value` is a finite number greater than or equal to zero. */
export function assertNonNegative(value: number, name: string): number {
  assertFinite(value, name)
  if (value < 0) throw new RangeError(`${name} must not be negative`)
  return value
}

/** Throws a RangeError unless `value` is a finite number within `0..max`. */
export function assertBounded(value: number, name: string, max: number): number {
  assertNonNegative(value, name)
  if (value > max) throw new RangeError(`${name} must not exceed ${max}`)
  return value
}

/**
 * Largest speed in knots accepted by the vector solvers. Far above anything afloat, low enough that
 * squares and sums of speeds can never overflow to `Infinity`.
 */
export const MAX_SPEED_KT = 1000

/** Relative tolerance under which a resultant vector is treated as zero (its direction is undefined). */
export const ZERO_VECTOR_RELATIVE_EPS = 1e-12

/**
 * Normalizes any bearing in degrees to the half-open range `[0, 360)`.
 * Values already inside the range are returned unchanged, so `40.4` stays exactly `40.4`.
 */
export function normalizeBearing(deg: number): number {
  assertFinite(deg, "bearing")
  if (deg >= 0 && deg < 360) return deg + 0
  let wrapped = deg % 360
  if (wrapped < 0) wrapped += 360
  return wrapped >= 360 ? 0 : wrapped + 0
}

/**
 * Normalizes any angle in degrees to the signed range `(-180, 180]`.
 * Values already inside the range are returned unchanged.
 */
export function normalizeSignedAngle(deg: number): number {
  assertFinite(deg, "angle")
  if (deg > -180 && deg <= 180) return deg + 0
  const bearing = normalizeBearing(deg)
  return bearing > 180 ? bearing - 360 : bearing
}

/**
 * Folds a true wind angle onto the symmetric polar domain `[0, 180]`.
 * Port-tack negatives (`-45`) and full-circle values (`315`, `405`) all map to `45`.
 */
export function normalizeTwa(deg: number): number {
  return Math.abs(normalizeSignedAngle(deg))
}

/** Unit vector `[north, east]` for a true bearing in degrees. */
export function bearingVector(deg: number): [number, number] {
  const rad = deg * DEG_TO_RAD
  return [Math.cos(rad), Math.sin(rad)]
}

/** True bearing in `[0, 360)` of a `[north, east]` vector. Returns 0 for a zero vector. */
export function vectorBearing(north: number, east: number): number {
  if (north === 0 && east === 0) return 0
  return normalizeBearing(Math.atan2(east, north) * RAD_TO_DEG)
}

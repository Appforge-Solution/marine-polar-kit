import { describe, expect, it } from "vitest"
import {
  apparentToTrueWind,
  bearingVector,
  computeSogCog,
  normalizeSignedAngle,
  solveCurrentTriangle,
  trueToApparentWind,
  trueWindAngle,
} from "../src/index.js"

function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

const angleDiff = (a: number, b: number) => Math.abs(normalizeSignedAngle(a - b))

describe("true and apparent wind", () => {
  it("matches textbook beam-reach values", () => {
    const result = trueToApparentWind({ twsKt: 10, twaDeg: 90, boatSpeedKt: 10 })
    expect(result.awsKt).toBeCloseTo(Math.SQRT2 * 10, 12)
    expect(result.awaDeg).toBeCloseTo(45, 12)
  })

  it("keeps port angles negative and adds an apparent direction from a heading", () => {
    const result = trueToApparentWind({ twsKt: 14, twaDeg: -45, boatSpeedKt: 7.2, headingTrueDeg: 100 })
    expect(result.awaDeg).toBeLessThan(0)
    expect(result.awaDeg).toBeCloseTo(-30.068049137928, 9)
    expect(result.awdDeg).toBeCloseTo(100 + result.awaDeg, 9)
    expect(apparentToTrueWind({ awsKt: result.awsKt, awaDeg: result.awaDeg, boatSpeedKt: 7.2, headingTrueDeg: 100 }).twdDeg).toBeCloseTo(55, 9)
  })

  it("round-trips 5000 random states to better than 1e-6", () => {
    const random = rng(42)
    for (let i = 0; i < 5000; i++) {
      const twsKt = 0.5 + random() * 50
      const twaDeg = -180 + random() * 360
      const boatSpeedKt = random() * 20
      const apparent = trueToApparentWind({ twsKt, twaDeg, boatSpeedKt })
      const back = apparentToTrueWind({ awsKt: apparent.awsKt, awaDeg: apparent.awaDeg, boatSpeedKt })
      expect(Math.abs(back.twsKt - twsKt)).toBeLessThan(1e-6)
      expect(angleDiff(back.twaDeg, twaDeg)).toBeLessThan(1e-6)
    }
  })

  it("handles head-to-wind, dead-run and calm edge cases", () => {
    expect(trueToApparentWind({ twsKt: 10, twaDeg: 0, boatSpeedKt: 5 })).toEqual({ awsKt: 15, awaDeg: 0 })
    const run = trueToApparentWind({ twsKt: 10, twaDeg: 180, boatSpeedKt: 4 })
    expect(run.awsKt).toBeCloseTo(6, 12)
    expect(Math.abs(run.awaDeg)).toBeCloseTo(180, 9)
    expect(apparentToTrueWind({ awsKt: 6, awaDeg: 0, boatSpeedKt: 6 })).toEqual({ twsKt: 0, twaDeg: 0 })
    expect(trueWindAngle(350, 20)).toBe(30)
    expect(() => trueToApparentWind({ twsKt: -1, twaDeg: 0, boatSpeedKt: 0 })).toThrow(RangeError)
  })

  it("m2: reports a canonical 0° angle when the resultant wind cancels", () => {
    expect(trueToApparentWind({ twsKt: 10, twaDeg: 180, boatSpeedKt: 10 })).toEqual({ awsKt: 0, awaDeg: 0 })
    expect(trueToApparentWind({ twsKt: 7.3, twaDeg: -180, boatSpeedKt: 7.3, headingTrueDeg: 200 })).toEqual({ awsKt: 0, awaDeg: 0, awdDeg: 200 })
    expect(apparentToTrueWind({ awsKt: 6.1, awaDeg: 180, boatSpeedKt: -6.1 })).toEqual({ twsKt: 0, twaDeg: 0 })
  })

  it("M5: rejects speeds that could overflow", () => {
    expect(() => trueToApparentWind({ twsKt: 1e200, twaDeg: 0, boatSpeedKt: 1 })).toThrow(/twsKt must not exceed/)
    expect(() => trueToApparentWind({ twsKt: 10, twaDeg: 0, boatSpeedKt: -1e300 })).toThrow(/boatSpeedKt/)
  })
})

describe("set and drift", () => {
  it("satisfies v_boat + v_current == v_sog for random achievable triangles", () => {
    const random = rng(7)
    let checked = 0
    for (let i = 0; i < 3000; i++) {
      const cog = random() * 360
      const stw = 0.5 + random() * 10
      const set = random() * 360
      const drift = random() * 5
      const leeway = -8 + random() * 16
      const solution = solveCurrentTriangle({ courseOverGroundDeg: cog, speedThroughWaterKt: stw, currentSetDeg: set, currentDriftKt: drift, leewayDeg: leeway })
      if (!solution.achievable) continue
      checked++
      const [wn, we] = bearingVector(solution.courseThroughWaterDeg)
      const [cn, ce] = bearingVector(set)
      const [gn, ge] = bearingVector(cog)
      expect(stw * wn + drift * cn).toBeCloseTo(solution.speedOverGroundKt * gn, 9)
      expect(stw * we + drift * ce).toBeCloseTo(solution.speedOverGroundKt * ge, 9)
      expect(angleDiff(solution.courseToSteerDeg + leeway, solution.courseThroughWaterDeg)).toBeLessThan(1e-9)
      const forward = computeSogCog({ headingTrueDeg: solution.courseToSteerDeg, stwKt: stw, currentSetDeg: set, currentDriftKt: drift, leewayDeg: leeway })
      expect(angleDiff(forward.courseOverGroundDeg, cog)).toBeLessThan(1e-9)
      expect(forward.speedOverGroundKt).toBeCloseTo(solution.speedOverGroundKt, 9)
    }
    expect(checked).toBeGreaterThan(2000)
  })

  it("solves the classic cross-current example", () => {
    const solution = solveCurrentTriangle({ courseOverGroundDeg: 90, speedThroughWaterKt: 6.5, currentSetDeg: 180, currentDriftKt: 1.8 })
    expect(solution.achievable).toBe(true)
    if (!solution.achievable) return
    expect(solution.speedOverGroundKt).toBeCloseTo(Math.sqrt(6.5 ** 2 - 1.8 ** 2), 12)
    expect(solution.driftCorrectionAngleDeg).toBeCloseTo(-Math.asin(1.8 / 6.5) * 180 / Math.PI, 12)
    expect(solution.courseToSteerDeg).toBeCloseTo(90 - 16.0766498316, 8)
  })

  it("adds a fair tide and subtracts a foul tide", () => {
    const fair = solveCurrentTriangle({ courseOverGroundDeg: 45, speedThroughWaterKt: 5, currentSetDeg: 45, currentDriftKt: 2 })
    const foul = solveCurrentTriangle({ courseOverGroundDeg: 45, speedThroughWaterKt: 5, currentSetDeg: 225, currentDriftKt: 2 })
    expect(fair.achievable && fair.speedOverGroundKt).toBeCloseTo(7, 12)
    expect(foul.achievable && foul.speedOverGroundKt).toBeCloseTo(3, 12)
  })

  it("flags unachievable courses", () => {
    expect(solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 2, currentSetDeg: 90, currentDriftKt: 3 })).toMatchObject({ achievable: false, reason: "cross-current" })
    expect(solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 2, currentSetDeg: 180, currentDriftKt: 3 })).toMatchObject({ achievable: false, reason: "head-current" })
    expect(solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 2, currentSetDeg: 0, currentDriftKt: 3 })).toMatchObject({ achievable: true, speedOverGroundKt: 5 })
  })

  it("C3: equivalent set bearings agree bit-for-bit at exact tangency", () => {
    const wrapped = solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 3, currentSetDeg: 330, currentDriftKt: 6 })
    const signed = solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 3, currentSetDeg: -30, currentDriftKt: 6 })
    expect(wrapped).toEqual(signed)
    expect(wrapped).toMatchObject({ achievable: true })
    if (wrapped.achievable) {
      expect(wrapped.speedOverGroundKt).toBeCloseTo(5.196152, 6)
      expect(wrapped.courseToSteerDeg).toBeCloseTo(90, 9)
    }
    expect(solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 3, currentSetDeg: 690, currentDriftKt: 6 })).toEqual(signed)
    // Clearly beyond tangency is still a cross-current.
    expect(solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 2.999, currentSetDeg: 330, currentDriftKt: 6 })).toMatchObject({ achievable: false, reason: "cross-current" })
  })

  it("C3: equal STW and drift a hair abeam is a head current, not a 2.8e-9 kt crawl", () => {
    const result = solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 6, currentSetDeg: 90.000005, currentDriftKt: 6 })
    expect(result).toMatchObject({ achievable: false, reason: "head-current" })
    // Just ahead of abeam the same geometry is genuinely (if barely) achievable and exact.
    const fair = solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 6, currentSetDeg: 89.9, currentDriftKt: 6 })
    expect(fair.achievable).toBe(true)
    if (fair.achievable) expect(fair.speedOverGroundKt).toBeCloseTo(12 * Math.cos(89.9 * (Math.PI / 180)), 12)
    expect(solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 6, currentSetDeg: 90, currentDriftKt: 6 })).toMatchObject({ achievable: false, reason: "head-current" })
    expect(() => solveCurrentTriangle({ courseOverGroundDeg: 0, speedThroughWaterKt: 1e200, currentSetDeg: 90, currentDriftKt: 1 })).toThrow(/must not exceed/)
  })

  it("m2: exactly opposing water and current give 0 kt on a canonical 0° course", () => {
    expect(computeSogCog({ headingTrueDeg: 0, stwKt: 5, currentSetDeg: 180, currentDriftKt: 5 })).toEqual({ courseOverGroundDeg: 0, speedOverGroundKt: 0, courseThroughWaterDeg: 0 })
    expect(computeSogCog({ headingTrueDeg: 90, stwKt: 3.3, currentSetDeg: 270, currentDriftKt: 3.3 })).toMatchObject({ courseOverGroundDeg: 0, speedOverGroundKt: 0 })
  })

  it("composes heading, leeway and current forward", () => {
    const result = computeSogCog({ headingTrueDeg: 0, stwKt: 6, currentSetDeg: 90, currentDriftKt: 0, leewayDeg: 5 })
    expect(result.courseOverGroundDeg).toBeCloseTo(5, 12)
    expect(result.speedOverGroundKt).toBeCloseTo(6, 12)
    const drifted = computeSogCog({ headingTrueDeg: 0, stwKt: 3, currentSetDeg: 90, currentDriftKt: 4 })
    expect(drifted.speedOverGroundKt).toBeCloseTo(5, 12)
    expect(drifted.courseOverGroundDeg).toBeCloseTo(Math.atan2(4, 3) * 180 / Math.PI, 12)
  })
})

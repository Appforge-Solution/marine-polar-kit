import { describe, expect, it } from "vitest"
import {
  bearingVector,
  createPolar,
  parsePolar,
  CRUISING_CATAMARAN_45,
  CRUISING_MONOHULL_45,
  evaluateLegHeading,
  interpolateBoatSpeed,
  solveOptimalVmg,
  type Polar,
} from "../src/index.js"

const DEG = Math.PI / 180

function bruteForce(polar: Polar, tws: number, lo: number, hi: number, sign: 1 | -1) {
  let best = { twa: lo, vmg: -Infinity }
  for (let twa = lo; twa <= hi + 1e-9; twa += 0.001) {
    const vmg = sign * interpolateBoatSpeed(polar, tws, twa) * Math.cos(twa * DEG)
    if (vmg > best.vmg) best = { twa, vmg }
  }
  return best
}

describe("solveOptimalVmg", () => {
  it.each([6, 9, 12, 15.5, 20, 25])("matches a 0.001° brute-force scan at %s kt (monohull)", (tws) => {
    const solution = solveOptimalVmg(CRUISING_MONOHULL_45, tws)
    const up = bruteForce(CRUISING_MONOHULL_45, tws, 40, 90, 1)
    const down = bruteForce(CRUISING_MONOHULL_45, tws, 90, 180, -1)
    expect(solution.upwind!.vmgKt).toBeGreaterThanOrEqual(up.vmg - 1e-9)
    expect(solution.downwind!.vmgKt).toBeGreaterThanOrEqual(down.vmg - 1e-9)
    expect(solution.upwind!.twaDeg).toBeCloseTo(up.twa, 2)
    expect(solution.downwind!.twaDeg).toBeCloseTo(down.twa, 2)
  })

  it("finds the optimum between table rows", () => {
    const { upwind, downwind } = solveOptimalVmg(CRUISING_MONOHULL_45, 12)
    const rows = CRUISING_MONOHULL_45.curves[0]!.twaDeg
    expect(rows).not.toContain(Math.round(upwind!.twaDeg * 1e6) / 1e6)
    expect(upwind!.twaDeg).toBeGreaterThan(40)
    expect(upwind!.twaDeg).toBeLessThan(45)
    expect(downwind!.twaDeg).toBeGreaterThan(165)
    expect(downwind!.twaDeg).toBeLessThan(180)
    expect(upwind!.vmgKt).toBeCloseTo(upwind!.boatSpeedKt * Math.cos(upwind!.twaDeg * DEG), 12)
  })

  it("solves an analytic linear segment exactly", () => {
    // bsp = 2 + 0.1·twa on 0..90 => d/dθ[(a + bθ)cosθ] = 0 has a closed-form root.
    const polar = createPolar({ twsKt: [10], twaDeg: [0, 90, 180], speedsKt: [[2], [11], [11]] })
    const b = 0.1 / DEG
    const f = (theta: number) => b * Math.cos(theta) - (2 + b * theta) * Math.sin(theta)
    let lo = 0, hi = Math.PI / 2
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2
      if (f(mid) > 0) lo = mid
      else hi = mid
    }
    expect(solveOptimalVmg(polar, 10).upwind!.twaDeg).toBeCloseTo(lo / DEG, 6)
  })

  it("never searches outside the polar's TWA span (no clamped 0° optimum)", () => {
    const flat = createPolar({ twsKt: [10], twaDeg: [35, 180], speedsKt: [[6], [6]] })
    const solution = solveOptimalVmg(flat, 10)
    expect(solution.upwind!.twaDeg).toBe(35)
    expect(solution.downwind!.twaDeg).toBe(180)
  })

  it("returns null sides when the polar cannot provide them", () => {
    const reachOnly = createPolar({ twsKt: [10], twaDeg: [100, 180], speedsKt: [[6], [5]] })
    expect(solveOptimalVmg(reachOnly, 10).upwind).toBeNull()
    expect(solveOptimalVmg(CRUISING_MONOHULL_45, 0)).toEqual({ twsKt: 0, upwind: null, downwind: null })
  })

  it("m1: refines every local peak, not only the best grid point", () => {
    // Endpoint peak at 30° (vmg 4.614848) beats every 0.25° grid sample of the smooth peak at ~43.12°
    // (best sample 4.614835), but the refined smooth peak (4.614862) is the true optimum.
    const polar = createPolar({
      twsKt: [10],
      twaDeg: [30, 32, 40, 50, 90, 180],
      speedsKt: [[5.32877], [5.0], [6.0], [7.0333], [7.5], [6.0]],
    })
    const { upwind } = solveOptimalVmg(polar, 10)
    const brute = bruteForce(polar, 10, 30, 90, 1)
    expect(upwind!.twaDeg).toBeCloseTo(43.12, 2)
    expect(upwind!.vmgKt).toBeGreaterThan(5.32877 * Math.cos(30 * DEG))
    expect(upwind!.vmgKt).toBeGreaterThanOrEqual(brute.vmg - 1e-12)
  })

  it("keeps the same angles under a uniform sea-state factor", () => {
    const calm = solveOptimalVmg(CRUISING_CATAMARAN_45, 14)
    const rough = solveOptimalVmg(CRUISING_CATAMARAN_45, 14, { seaStateFactor: 0.85 })
    expect(rough.upwind!.twaDeg).toBeCloseTo(calm.upwind!.twaDeg, 6)
    expect(rough.upwind!.vmgKt).toBeCloseTo(calm.upwind!.vmgKt * 0.85, 9)
  })
})

describe("evaluateLegHeading", () => {
  const base = { polar: CRUISING_MONOHULL_45, twdDeg: 0, twsKt: 12 }

  it("tacks dead upwind with VMC equal to the optimal VMG", () => {
    const result = evaluateLegHeading({ ...base, courseTrueDeg: 0 })
    const best = solveOptimalVmg(CRUISING_MONOHULL_45, 12).upwind!
    expect(result.zone).toBe("beat")
    expect(result.recommendation).toBe("tack")
    expect(result.direct.feasible).toBe(false)
    expect(result.maneuver!.vmcKt).toBeCloseTo(best.vmgKt, 12)
    expect(result.maneuver!.boards.map((b) => b.distanceFraction)).toEqual([0.5, 0.5])
    expect(result.maneuver!.boards[0].headingTrueDeg).toBeCloseTo(360 - best.twaDeg, 9)
    expect(result.maneuver!.boards[1].headingTrueDeg).toBeCloseTo(best.twaDeg, 9)
  })

  it("splits boards so they add up to the desired course", () => {
    const result = evaluateLegHeading({ ...base, twdDeg: 10, courseTrueDeg: 35 })
    expect(result.tack).toBe("port")
    expect(result.twaDeg).toBeCloseTo(-25, 12)
    const boards = result.maneuver!.boards
    expect(boards[0].tack).toBe("port")
    expect(boards[0].distanceFraction + boards[1].distanceFraction).toBeCloseTo(1, 12)
    expect(boards[0].distanceFraction).toBeGreaterThan(0.5)
    let north = 0, east = 0
    for (const board of boards) {
      const [n, e] = bearingVector(board.headingTrueDeg)
      north += board.distanceFraction * n
      east += board.distanceFraction * e
    }
    const along = north * Math.cos(35 * DEG) + east * Math.sin(35 * DEG)
    const cross = -north * Math.sin(35 * DEG) + east * Math.cos(35 * DEG)
    expect(cross).toBeCloseTo(0, 12)
    expect(result.maneuver!.boatSpeedKt / (1 / along)).toBeCloseTo(result.maneuver!.vmcKt, 9)
  })

  it("sails a reach directly", () => {
    const result = evaluateLegHeading({ ...base, courseTrueDeg: 270, legDistanceNm: 10 })
    expect(result.zone).toBe("reach")
    expect(result.recommendation).toBe("direct")
    expect(result.tack).toBe("starboard")
    expect(result.direct.boatSpeedKt).toBe(7.7)
    expect(result.direct.timeHours).toBeCloseTo(10 / 7.7, 12)
  })

  it("gybes downwind unless the gybe penalty outweighs the gain", () => {
    const free = evaluateLegHeading({ ...base, courseTrueDeg: 180, legDistanceNm: 20 })
    expect(free.zone).toBe("run")
    expect(free.recommendation).toBe("gybe")
    expect(free.maneuver!.vmcKt).toBeGreaterThan(free.direct.vmcKt)
    const penalised = evaluateLegHeading({ ...base, courseTrueDeg: 180, legDistanceNm: 1, tackPenaltySec: 120 })
    expect(penalised.recommendation).toBe("direct")
    expect(penalised.maneuver!.timeHours).toBeGreaterThan(penalised.direct.timeHours!)
  })

  it("counts every manoeuvre in the time estimate", () => {
    const one = evaluateLegHeading({ ...base, courseTrueDeg: 0, legDistanceNm: 6, tackPenaltySec: 30 })
    const four = evaluateLegHeading({ ...base, courseTrueDeg: 0, legDistanceNm: 6, tackPenaltySec: 30, maneuverCount: 4 })
    expect(four.maneuver!.timeHours! - one.maneuver!.timeHours!).toBeCloseTo(90 / 3600, 12)
  })

  it("M2: applies the interpolation edge tolerance to direct feasibility", () => {
    const polar = parsePolar("10 40.4 6 180 5")
    const result = evaluateLegHeading({ polar, courseTrueDeg: 270, twdDeg: 310.4, twsKt: 10, outOfRange: "zero", legDistanceNm: 6 })
    expect(Math.abs(result.twaDeg)).not.toBe(40.4)
    expect(result.direct).toMatchObject({ feasible: true, boatSpeedKt: 6, vmcKt: 6 })
    expect(result.direct.timeHours).toBeCloseTo(1, 12)
    expect(result.recommendation).toBe("direct")
  })

  it("M5: bounds finite inputs so Infinity or NaN never escapes", () => {
    const leg = { ...base, courseTrueDeg: 0 }
    expect(() => evaluateLegHeading({ ...leg, legDistanceNm: 1e308 })).toThrow(/legDistanceNm must not exceed/)
    expect(() => evaluateLegHeading({ ...leg, legDistanceNm: 10, maneuverCount: 1e200, tackPenaltySec: 30 })).toThrow(/maneuverCount must not exceed/)
    expect(() => evaluateLegHeading({ ...leg, legDistanceNm: 10, tackPenaltySec: 1e200 })).toThrow(/tackPenaltySec must not exceed/)
    const extreme = evaluateLegHeading({ ...leg, legDistanceNm: 1e9, maneuverCount: 1e6, tackPenaltySec: 86_400 })
    expect(Number.isFinite(extreme.maneuver!.timeHours!)).toBe(true)
    const crawl = evaluateLegHeading({ ...base, courseTrueDeg: 270, legDistanceNm: 1e9, seaStateFactor: 1e-310 })
    expect(JSON.stringify(crawl)).not.toMatch(/Infinity|NaN/)
    for (const value of [crawl.direct.timeHours, crawl.direct.boatSpeedKt, crawl.direct.vmcKt]) {
      if (value !== null) expect(Number.isFinite(value)).toBe(true)
    }
  })
})

describe("m1: exact global VMG maximum", () => {
  it("optimizes every polar segment, not just sampled grid maxima", () => {
    const polar = parsePolar("10 42.99 6.308984 43 6.30999 43.25 6.3358225 43.26 6.336892")
    const upwind = solveOptimalVmg(polar, 10).upwind!
    // The old grid solver stopped at the 43.26° knot (4.61485029 kt).
    expect(upwind.twaDeg).toBeGreaterThan(43)
    expect(upwind.twaDeg).toBeLessThan(43.25)
    expect(upwind.vmgKt).toBeGreaterThan(4.61486211)
    expect(upwind.vmgKt).toBeGreaterThan(interpolateBoatSpeed(polar, 10, 43.26) * Math.cos(43.26 * DEG) + 1e-6)
    let brute = -Infinity
    for (let twa = 42.99; twa <= 43.26; twa += 1e-6) brute = Math.max(brute, interpolateBoatSpeed(polar, 10, twa) * Math.cos(twa * DEG))
    expect(upwind.vmgKt).toBeGreaterThanOrEqual(brute - 1e-12)
    expect(upwind.boatSpeedKt * Math.cos(upwind.twaDeg * DEG)).toBeCloseTo(upwind.vmgKt, 14)
  })
})

import { describe, expect, it } from "vitest"
import {
  bearingVector,
  computeSogCog,
  CRUISING_CATAMARAN_45,
  CRUISING_MONOHULL_45,
  EARTH_RADIUS_NM,
  greatCircleDistanceNm,
  initialBearingDeg,
  interpolateBoatSpeed,
  normalizeSignedAngle,
  planPassage,
  solveOptimalVmg,
  trueWindAngle,
  type LegConditions,
  type PlannedLeg,
  type Polar,
} from "../src/index.js"

const oneDegreeNm = (2 * Math.PI * EARTH_RADIUS_NM) / 360

describe("great-circle geometry", () => {
  it("measures a degree of arc on the equator and a meridian", () => {
    expect(greatCircleDistanceNm({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(oneDegreeNm, 9)
    expect(greatCircleDistanceNm({ lat: 10, lon: 5 }, { lat: 11, lon: 5 })).toBeCloseTo(oneDegreeNm, 9)
    expect(oneDegreeNm).toBeCloseTo(60.04, 2)
  })

  it("crosses the antimeridian the short way", () => {
    const west = { lat: 0, lon: 179.5 }
    const east = { lat: 0, lon: -179.5 }
    expect(greatCircleDistanceNm(west, east)).toBeCloseTo(oneDegreeNm, 9)
    expect(initialBearingDeg(west, east)).toBeCloseTo(90, 9)
    expect(initialBearingDeg(east, west)).toBeCloseTo(270, 9)
  })

  it("returns cardinal and great-circle initial bearings", () => {
    expect(initialBearingDeg({ lat: 0, lon: 0 }, { lat: 10, lon: 0 })).toBe(0)
    expect(initialBearingDeg({ lat: 10, lon: 0 }, { lat: 0, lon: 0 })).toBeCloseTo(180, 12)
    // Westbound high-latitude great circles start north of due west.
    expect(initialBearingDeg({ lat: 50, lon: -5 }, { lat: 50, lon: -60 })).toBeLessThan(270 + 30)
    expect(initialBearingDeg({ lat: 50, lon: -5 }, { lat: 50, lon: -60 })).toBeGreaterThan(270)
    expect(initialBearingDeg({ lat: 1, lon: 1 }, { lat: 1, lon: 1 })).toBe(0)
  })

  it("validates coordinates", () => {
    expect(() => greatCircleDistanceNm({ lat: 91, lon: 0 }, { lat: 0, lon: 0 })).toThrow(RangeError)
    expect(() => initialBearingDeg({ lat: 0, lon: Number.NaN }, { lat: 0, lon: 0 })).toThrow(RangeError)
  })
})

describe("planPassage", () => {
  const north = { lat: 0, lon: 0, name: "A" }
  const north1 = { lat: 0.5, lon: 0, name: "B" }
  const north2 = { lat: 1, lon: 0, name: "C" }

  it("sails, motors in light air and burns fuel only under engine", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      departureTime: "2026-07-01T06:00:00Z",
      waypoints: [north, north1, north2],
      legs: [
        { twdDeg: 90, twsKt: 14 },
        { twdDeg: 90, twsKt: 2.5 },
      ],
      engine: { cruiseSpeedKt: 6.5, fuelBurnLph: 4.5, motorThresholdBoatSpeedKt: 4, tankCapacityLiters: 200 },
    })
    expect(plan.feasible).toBe(true)
    const [sail, motor] = plan.legs
    expect(sail!.mode).toBe("sail")
    expect(sail!.boatSpeedKt).toBeCloseTo(interpolateBoatSpeed(CRUISING_MONOHULL_45, 14, 90), 12)
    expect(sail!.durationHours).toBeCloseTo(oneDegreeNm / 2 / 8.0, 9)
    expect(sail!.fuelLiters).toBe(0)
    expect(motor!.mode).toBe("motor")
    expect(motor!.note).toMatch(/below motor threshold/)
    expect(motor!.durationHours).toBeCloseTo(oneDegreeNm / 2 / 6.5, 9)
    expect(motor!.fuelLiters).toBeCloseTo(motor!.durationHours! * 4.5, 12)
    expect(plan.totalFuelLiters).toBeCloseTo(motor!.fuelLiters, 12)
    expect(plan.fuelRemainingLiters).toBeCloseTo(200 - motor!.fuelLiters, 12)
    expect(plan.reserveLiters).toBeCloseTo(40, 12)
    expect(plan.fuelReserveExceeded).toBe(false)
    expect(plan.totalDistanceNm).toBeCloseTo(oneDegreeNm, 9)
    expect(plan.sailingHours! + plan.motoringHours!).toBeCloseTo(plan.totalDurationHours!, 12)
    const expectedArrival = Date.parse("2026-07-01T06:00:00Z") + plan.totalDurationHours! * 3_600_000
    expect(Date.parse(plan.arrivalTime!)).toBeCloseTo(expectedArrival, -1)
    expect(motor!.departureTime).toBe(sail!.arrivalTime)
  })

  it("plans a beat as a tacking leg with the manoeuvre penalty", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [north, north2],
      legs: [{ twdDeg: 0, twsKt: 12 }],
      tackPenaltySec: 90,
    })
    const leg = plan.legs[0]!
    const vmg = solveOptimalVmg(CRUISING_MONOHULL_45, 12).upwind!.vmgKt
    expect(leg.mode).toBe("tack")
    expect(leg.boards).toHaveLength(2)
    expect(leg.speedMadeGoodThroughWaterKt).toBeCloseTo(vmg, 12)
    expect(leg.durationHours).toBeCloseTo(oneDegreeNm / vmg + 90 / 3600, 9)
    expect(plan.arrivalTime).toBeNull()
    expect(plan.fuelRemainingLiters).toBeNull()
  })

  it("corrects the heading for cross current on a direct leg", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [north, north2],
      legs: [{ twdDeg: 270, twsKt: 12, currentSetDeg: 90, currentDriftKt: 1.5 }],
    })
    const leg = plan.legs[0]!
    expect(leg.mode).toBe("sail")
    expect(leg.headingTrueDeg!).toBeGreaterThan(340)
    expect(leg.speedOverGroundKt!).toBeLessThan(leg.boatSpeedKt)
    const crossCheck = Math.sqrt(leg.boatSpeedKt ** 2 - 1.5 ** 2)
    expect(leg.speedOverGroundKt).toBeCloseTo(crossCheck, 9)
  })

  it("flags reserve breaches and an empty tank", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [north, north2],
      legs: [{ twdDeg: 0, twsKt: 0 }],
      engine: { cruiseSpeedKt: 6, fuelBurnLph: 10, tankCapacityLiters: 60, initialFuelLiters: 50, reserveFraction: 0.25 },
    })
    const leg = plan.legs[0]!
    expect(leg.mode).toBe("motor")
    expect(leg.note).toBe("course not sailable; fuel exhausted")
    expect(leg.feasible).toBe(false)
    expect(leg.geometricallyFeasible).toBe(true)
    expect(plan.feasible).toBe(false)
    expect(plan.geometricallyFeasible).toBe(true)
    expect(plan.totalFuelLiters).toBeCloseTo((oneDegreeNm / 6) * 10, 9)
    expect(plan.fuelReserveExceeded).toBe(true)
    expect(plan.fuelExhausted).toBe(true)
    expect(plan.warnings.join("\n")).toMatch(/reserve/)
    expect(plan.warnings.join("\n")).toMatch(/exhausted/)
  })

  it("marks calm legs without an engine as infeasible", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      departureTime: new Date("2026-07-01T06:00:00Z"),
      waypoints: [north, north1, north2],
      legs: [{ twdDeg: 0, twsKt: 0 }, { twdDeg: 90, twsKt: 14 }],
    })
    expect(plan.feasible).toBe(false)
    expect(plan.legs[0]!.feasible).toBe(false)
    expect(plan.legs[0]!.durationHours).toBeNull()
    expect(plan.totalDurationHours).toBeNull()
    expect(plan.arrivalTime).toBeNull()
    expect(plan.warnings[0]).toMatch(/Leg 1 \(A → B\) is not achievable/)
  })

  it("marks motor legs infeasible against an overwhelming head current", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [north, north2],
      legs: [{ twdDeg: 0, twsKt: 0, currentSetDeg: 180, currentDriftKt: 8 }],
      engine: { cruiseSpeedKt: 6, fuelBurnLph: 4 },
    })
    expect(plan.legs[0]!.feasible).toBe(false)
    expect(plan.legs[0]!.note).toMatch(/current too strong/)
  })

  it("validates inputs", () => {
    const polar = CRUISING_MONOHULL_45
    expect(() => planPassage({ polar, waypoints: [north], legs: [] })).toThrow(/two waypoints/)
    expect(() => planPassage({ polar, waypoints: [north, north2], legs: [] })).toThrow(/expected 1 leg/)
    expect(() => planPassage({ polar, waypoints: [north, { lat: 0, lon: 200 }], legs: [{ twdDeg: 0, twsKt: 5 }] })).toThrow(RangeError)
    expect(() => planPassage({ polar, waypoints: [north, north2], legs: [{ twdDeg: 0, twsKt: 5 }], departureTime: "not a date" })).toThrow(/departureTime/)
    expect(() => planPassage({ polar, waypoints: [north, north2], legs: [{ twdDeg: 0, twsKt: 5 }], engine: { cruiseSpeedKt: 6, fuelBurnLph: 4, reserveFraction: 1 } })).toThrow(/reserveFraction/)
  })
})

const A = { lat: 0, lon: 0, name: "A" }
const B = { lat: 1, lon: 0, name: "B" }

/**
 * Follows a planned leg through the current: every board for its own duration (or the direct heading for
 * the whole sailing time) and returns the ground displacement `[north, east]` in NM.
 */
function followLeg(leg: PlannedLeg, conditions: LegConditions): [number, number] {
  const set = conditions.currentSetDeg ?? 0
  const drift = conditions.currentDriftKt ?? 0
  const segments = leg.boards
    ? leg.boards.map((board) => ({ heading: board.headingTrueDeg, hours: board.durationHours }))
    : [{ heading: leg.headingTrueDeg!, hours: leg.durationHours! }]
  let north = 0
  let east = 0
  for (const { heading, hours } of segments) {
    const ground = computeSogCog({ headingTrueDeg: heading, stwKt: leg.boatSpeedKt, currentSetDeg: set, currentDriftKt: drift })
    const [n, e] = bearingVector(ground.courseOverGroundDeg)
    north += n * ground.speedOverGroundKt * hours
    east += e * ground.speedOverGroundKt * hours
  }
  return [north, east]
}

function planNorth(polar: Polar, conditions: LegConditions, tackPenaltySec = 0) {
  const plan = planPassage({ polar, waypoints: [A, B], legs: [conditions], tackPenaltySec })
  return { plan, leg: plan.legs[0]! }
}

function expectReachesDestination(leg: PlannedLeg, conditions: LegConditions) {
  expect(leg.feasible).toBe(true)
  const [north, east] = followLeg(leg, conditions)
  expect(north).toBeCloseTo(oneDegreeNm, 9)
  expect(Math.abs(east)).toBeLessThan(1e-9)
  expect(normalizeSignedAngle(Math.atan2(east, north) * (180 / Math.PI))).toBeCloseTo(0, 9)
}

describe("planPassage with current (audit regressions)", () => {
  it("C1: tacking boards cancel a 2 kt eastward cross-current (monohull, 12 kt)", () => {
    const conditions = { twdDeg: 0, twsKt: 12, currentSetDeg: 90, currentDriftKt: 2 }
    const { leg } = planNorth(CRUISING_MONOHULL_45, conditions, 60)
    expect(leg.mode).toBe("tack")
    const boards = leg.boards!
    expect(boards[0]!.distanceFraction + boards[1]!.distanceFraction).toBeCloseTo(1, 12)
    // The starboard board (heading west of north) must carry more time to cancel the eastward set.
    expect(boards.find((b) => b.tack === "starboard")!.distanceFraction).toBeGreaterThan(0.7)
    let crossVelocity = 0
    for (const board of boards) {
      const ground = computeSogCog({ headingTrueDeg: board.headingTrueDeg, stwKt: leg.boatSpeedKt, currentSetDeg: 90, currentDriftKt: 2 })
      expect(board.courseOverGroundDeg).toBeCloseTo(ground.courseOverGroundDeg, 9)
      expect(board.speedOverGroundKt).toBeCloseTo(ground.speedOverGroundKt, 9)
      crossVelocity += board.distanceFraction * ground.speedOverGroundKt * Math.sin(ground.courseOverGroundDeg * (Math.PI / 180))
    }
    expect(Math.abs(crossVelocity)).toBeLessThan(1e-12)
    expect(leg.durationHours).toBeCloseTo(boards[0]!.durationHours + boards[1]!.durationHours + 60 / 3600, 12)
    expect(leg.durationHours).toBeCloseTo(oneDegreeNm / leg.speedOverGroundKt! + 60 / 3600, 9)
    expectReachesDestination(leg, conditions)
  })

  it("C1: a dead run with a 2 kt eastward cross-current still tracks 000° (monohull and catamaran)", () => {
    const conditions = { twdDeg: 180, twsKt: 12, currentSetDeg: 90, currentDriftKt: 2 }
    // Monohull: gybing boards at ±10° off the course cannot cancel 2 kt of set, so it steers a corrected heading.
    const mono = planNorth(CRUISING_MONOHULL_45, conditions).leg
    expect(mono.mode).toBe("sail")
    expectReachesDestination(mono, conditions)
    // Catamaran: deep VMG angles make two current-corrected gybing boards the fastest option.
    const cat = planNorth(CRUISING_CATAMARAN_45, conditions).leg
    expect(cat.mode).toBe("gybe")
    expect(cat.boards).toHaveLength(2)
    expectReachesDestination(cat, conditions)
  })

  it("C2: catamaran in a 6.9 kt cross-current (TWD 140°, 12 kt) returns a verified, converged solution", () => {
    const conditions = { twdDeg: 140, twsKt: 12, currentSetDeg: 90, currentDriftKt: 6.9 }
    for (const polar of [CRUISING_CATAMARAN_45, CRUISING_MONOHULL_45]) {
      const { leg } = planNorth(polar, conditions)
      expectReachesDestination(leg, conditions)
      if (leg.mode === "sail") {
        const twa = trueWindAngle(leg.headingTrueDeg!, conditions.twdDeg)
        expect(Math.abs(leg.boatSpeedKt - interpolateBoatSpeed(polar, 12, twa))).toBeLessThan(1e-9)
      }
    }
  })

  it("C2: current-corrected tacking is found when the corrected direct heading falls into the no-go zone", () => {
    const conditions = { twdDeg: 45, twsKt: 12, currentSetDeg: 270, currentDriftKt: 1 }
    const { leg } = planNorth(CRUISING_MONOHULL_45, conditions)
    expect(leg.mode).toBe("tack")
    const [starboard, port] = leg.boards!
    expect(starboard!.tack).toBe("starboard")
    expect(starboard!.distanceFraction).toBeCloseTo(0.8781, 4)
    expect(port!.distanceFraction).toBeCloseTo(0.1219, 4)
    expect(leg.speedOverGroundKt).toBeCloseTo(5.5167, 4)
    expectReachesDestination(leg, conditions)
    const cat = planNorth(CRUISING_CATAMARAN_45, conditions).leg
    expect(cat.mode).toBe("tack")
    expectReachesDestination(cat, conditions)
  })

  it("C3: equal-strength current a hair abeam is a head current, and ETAs never throw", () => {
    const conditions = { twdDeg: 0, twsKt: 0, currentSetDeg: 90.000005, currentDriftKt: 6 }
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [A, B],
      legs: [conditions],
      engine: { cruiseSpeedKt: 6, fuelBurnLph: 4 },
      departureTime: "2026-07-01T06:00:00Z",
    })
    expect(plan.legs[0]!.feasible).toBe(false)
    expect(plan.legs[0]!.durationHours).toBeNull()
    expect(plan.legs[0]!.note).toMatch(/current too strong/)
    expect(plan.arrivalTime).toBeNull()
    expect(plan.departureTime).toBe("2026-07-01T06:00:00.000Z")

    const late = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [A, B],
      legs: [{ twdDeg: 90, twsKt: 14 }],
      departureTime: 8.64e15 - 1000,
    })
    expect(late.legs[0]!.durationHours).toBeGreaterThan(1)
    expect(late.arrivalTime).toBeNull()
    expect(late.warnings.join("\n")).toMatch(/representable date range/)
    expect(() => JSON.stringify(late)).not.toThrow()
    expect(() => planPassage({ polar: CRUISING_MONOHULL_45, waypoints: [A, B], legs: [{ twdDeg: 90, twsKt: 14 }], departureTime: 1e20 })).toThrow(
      /departureTime is outside the representable date range/,
    )
  })

  it("M4: a passage needing 40 L with 10 L aboard is never feasible", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [A, B],
      legs: [{ twdDeg: 0, twsKt: 0 }],
      engine: { cruiseSpeedKt: oneDegreeNm / 10, fuelBurnLph: 4, initialFuelLiters: 10 },
    })
    expect(plan.totalFuelLiters).toBeCloseTo(40, 9)
    expect(plan.fuelRemainingLiters).toBeCloseTo(-30, 9)
    expect(plan.fuelExhausted).toBe(true)
    expect(plan.geometricallyFeasible).toBe(true)
    expect(plan.feasible).toBe(false)
    expect(plan.legs[0]!.feasible).toBe(false)
    expect(plan.legs[0]!.note).toMatch(/fuel exhausted/)
  })

  it("M5: rejects magnitudes that would overflow instead of returning Infinity", () => {
    const base = { polar: CRUISING_MONOHULL_45, waypoints: [A, B], legs: [{ twdDeg: 0, twsKt: 0 }] }
    expect(() => planPassage({ ...base, engine: { cruiseSpeedKt: 1e200, fuelBurnLph: 4 } })).toThrow(/cruiseSpeedKt must not exceed/)
    expect(() => planPassage({ ...base, engine: { cruiseSpeedKt: 6, fuelBurnLph: 1e308 } })).toThrow(/fuelBurnLph must not exceed/)
    expect(() => planPassage({ ...base, legs: [{ twdDeg: 0, twsKt: 5, currentSetDeg: 0, currentDriftKt: 1e200 }] })).toThrow(/currentDriftKt must not exceed/)
    expect(() => planPassage({ ...base, tackPenaltySec: 1e308 })).toThrow(/tackPenaltySec must not exceed/)
    const plan = planPassage({ ...base, engine: { cruiseSpeedKt: 100, fuelBurnLph: 100_000, tankCapacityLiters: 1e9 } })
    expect(JSON.stringify(plan)).not.toMatch(/null,"fuel|Infinity/)
    expect(Number.isFinite(plan.totalFuelLiters)).toBe(true)
  })

  it("C2: finds a narrow double root of the cross-track velocity straddling a polar table angle", () => {
    const plan = planPassage({
      polar: CRUISING_MONOHULL_45,
      waypoints: [{ lat: 0, lon: 0 }, { lat: 0.5, lon: 0 }],
      legs: [{ twdDeg: 28.6, twsKt: 6, currentSetDeg: 90, currentDriftKt: 5.24 }],
    })
    const leg = plan.legs[0]!
    expect(plan.feasible).toBe(true)
    expect(leg.feasible).toBe(true)
    expect(leg.mode).toBe("sail")
    expect(leg.headingTrueDeg!).toBeCloseTo(278.6458, 4)
    expect(leg.boatSpeedKt).toBeCloseTo(5.300229, 6)
    expect(leg.speedOverGroundKt!).toBeCloseTo(0.7968, 4)
    // The reported heading really holds the course: forward-composed ground track is due north.
    const ground = computeSogCog({ headingTrueDeg: leg.headingTrueDeg!, stwKt: leg.boatSpeedKt, currentSetDeg: 90, currentDriftKt: 5.24 })
    expect(normalizeSignedAngle(ground.courseOverGroundDeg)).toBeCloseTo(0, 7)
    expect(ground.speedOverGroundKt).toBeCloseTo(leg.speedOverGroundKt!, 9)
  })
})

import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  createPolar,
  createPolarFromCurves,
  normalizeBearing,
  solveOptimalVmg,
  CRUISING_CATAMARAN_45,
  CRUISING_MONOHULL_45,
  formatPolar,
  interpolateBoatSpeed,
  normalizeTwa,
  parsePolar,
  POLAR_LIMITS,
  PolarParseError,
  polarTwaRange,
} from "../src/index.js"

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")

describe("parsePolar", () => {
  it("parses an ORC/standard semicolon .pol matrix", () => {
    const polar = parsePolar(fixture("generic-38.pol"))
    expect(polar.format).toBe("orc")
    expect(polar.curves.map((curve) => curve.twsKt)).toEqual([6, 8, 10, 12, 14, 16, 20])
    expect(polar.curves[0]!.twaDeg).toEqual([52, 60, 75, 90, 110, 120, 135, 150, 165, 180])
    expect(polar.curves[0]!.boatSpeedKt[0]).toBe(5.12)
    expect(polar.curves[6]!.boatSpeedKt[9]).toBe(7.8)
    expect(Object.isFrozen(polar.curves[0]!.twaDeg)).toBe(true)
  })

  it("parses tab and whitespace matrices, decimal commas and CRLF line endings", () => {
    const tab = parsePolar("TWA\\TWS\t6\t10\r\n45\t4,4\t6,1\r\n90\t5,4\t7,3\r\n")
    expect(tab.format).toBe("orc")
    expect(tab.curves[1]!.boatSpeedKt).toEqual([6.1, 7.3])
    const spaced = parsePolar("TWA 6 10\n45 4.4 6.1\n90 5.4 7.3\n")
    expect(spaced.curves[0]!.boatSpeedKt).toEqual([4.4, 5.4])
    const trailing = parsePolar("twa/tws;6;10;\n45;4.4;6.1;\n")
    expect(trailing.curves).toHaveLength(2)
  })

  it("parses Expedition rows with comments and per-TWS angle sets", () => {
    const polar = parsePolar(fixture("generic-38-expedition.txt"))
    expect(polar.format).toBe("expedition")
    expect(polar.curves.map((curve) => curve.twsKt)).toEqual([6, 10, 16])
    expect(polar.curves[0]!.twaDeg).toEqual([42, 52, 90, 135, 180])
    expect(polar.curves[2]!.twaDeg[0]).toBe(38)
    expect(polar.curves[2]!.boatSpeedKt[2]).toBe(8)
  })

  it("parses a comma-delimited CSV table", () => {
    const polar = parsePolar(fixture("generic-38.csv"))
    expect(polar.format).toBe("csv")
    expect(polar.curves.map((curve) => curve.twsKt)).toEqual([6, 8, 10, 12])
    expect(polar.curves[3]!.boatSpeedKt).toEqual([6.5, 7.7, 7.3, 5.9])
  })

  it("honours a forced format and a name", () => {
    const polar = parsePolar("6 45 4.4 90 5.4", { format: "expedition", name: "demo" })
    expect(polar.name).toBe("demo")
    expect(polar.curves[0]!.boatSpeedKt).toEqual([4.4, 5.4])
  })

  it("round-trips through formatPolar", () => {
    const text = formatPolar(CRUISING_MONOHULL_45, "csv")
    const again = parsePolar(text)
    expect(again.curves.map((c) => [...c.boatSpeedKt])).toEqual(CRUISING_MONOHULL_45.curves.map((c) => [...c.boatSpeedKt]))
    expect(() => formatPolar(parsePolar(fixture("generic-38-expedition.txt")))).toThrow(/shared TWA grid/)
  })

  it.each([
    ["empty input", "! only a comment\n\n", /no data/],
    ["non-monotonic TWS", "twa/tws;10;8\n45;5;4\n", /strictly increase/],
    ["non-monotonic TWA", "twa/tws;6;8\n90;5;6\n45;4;5\n", /strictly increase/],
    ["negative speed", "twa/tws;6;8\n45;-1;5\n", /negative/],
    ["non-numeric cell", "twa/tws;6;8\n45;abc;5\n", /invalid boat speed/],
    ["Infinity", "twa/tws;6;8\n45;Infinity;5\n", /invalid boat speed/],
    ["ragged row", "twa/tws;6;8\n45;4.4\n", /expected 3 cells/],
    ["TWA above 180", "twa/tws;6\n190;4\n", /outside 0..180/],
    ["absurd boat speed", "twa/tws;6\n45;400\n", /exceeds/],
    ["even Expedition row", "6 45 4.4 90\n", /pairs/],
    ["Expedition duplicate TWA", "6 45 4.4 45 5.0\n", /strictly increase/],
    ["unknown header", "%%;6;8\n45;4;5\n", /unrecognised/],
  ])("rejects %s", (_label, text, message) => {
    expect(() => parsePolar(text)).toThrow(PolarParseError)
    expect(() => parsePolar(text)).toThrow(message)
  })

  it("reports the original 1-based line number", () => {
    try {
      parsePolar("! header comment\ntwa/tws;6;8\n45;4;5\n\n90;x;6\n")
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(PolarParseError)
      expect((error as PolarParseError).line).toBe(5)
    }
  })

  it("bounds the input size and table dimensions", () => {
    expect(() => parsePolar("x".repeat(POLAR_LIMITS.maxInputChars + 1))).toThrow(/exceeds/)
    const wide = "twa/tws;" + Array.from({ length: POLAR_LIMITS.maxCurves + 1 }, (_, i) => i + 1).join(";")
    expect(() => parsePolar(wide + "\n45;" + "1;".repeat(POLAR_LIMITS.maxCurves + 1))).toThrow(/TWS columns/)
    const tall = ["twa/tws;6", ...Array.from({ length: 400 }, (_, i) => `${i / 3};1`)].join("\n")
    expect(() => parsePolar(tall)).toThrow(/too many rows/)
  })

  it("m4: measures the 1 MB limit in UTF-8 bytes and stops scanning rows early", () => {
    expect(POLAR_LIMITS.maxInputBytes).toBe(1_000_000)
    // 600 000 characters but 1.2 MB of UTF-8.
    const multibyte = "! " + "é".repeat(600_000) + "\ntwa/tws;6\n45;4\n"
    expect(multibyte.length).toBeLessThan(POLAR_LIMITS.maxInputBytes)
    expect(() => parsePolar(multibyte)).toThrow(/exceeds 1000000 bytes/)
    const tall = ["twa/tws;6", ...Array.from({ length: 5000 }, (_, i) => `${i};1`)].join("\n")
    try {
      parsePolar(tall)
      expect.unreachable()
    } catch (error) {
      expect((error as PolarParseError).message).toMatch(/too many rows/)
      expect((error as PolarParseError).line).toBe(363)
    }
    const wideRow = "twa/tws;6\n45;" + "1;".repeat(100_000)
    expect(() => parsePolar(wideRow)).toThrow(/more than 2 cells/)
    const wideExpedition = "6 " + "1 1 ".repeat(1000)
    expect(() => parsePolar(wideExpedition)).toThrow(/more than 723 cells/)
  })

  it("m3: keeps 1-based line numbers for axis and speed errors", () => {
    const lineOf = (text: string) => {
      try {
        parsePolar(text)
      } catch (error) {
        expect(error).toBeInstanceOf(PolarParseError)
        return (error as PolarParseError).line
      }
      throw new Error("expected a PolarParseError")
    }
    expect(lineOf("! c\ntwa/tws;6;6\n45;4;5\n")).toBe(2)
    expect(lineOf("! c\ntwa/tws;8;6\n45;4;5\n")).toBe(2)
    expect(lineOf("twa/tws;6;8\n45;4;5\n\n! c\n45;4;5\n")).toBe(5)
    expect(lineOf("twa/tws;6;8\n90;4;5\n45;4;5\n")).toBe(3)
    expect(lineOf("twa/tws;6;8\n45;4;5\n90;5;-1\n")).toBe(3)
    expect(lineOf("6 45 4.4 90 5.4\n! c\n6 45 4.4 90 5.4\n")).toBe(3)
    expect(lineOf("10 45 4.4 90 5.4\n8 45 4.4 90 5.4\n")).toBe(2)
  })

  it("M3: rejects positive boat speed in a 0 kt TWS column", () => {
    for (const [text, line] of [
      ["twa/tws;0;6\n45;0;4\n90;4;5\n", 3],
      ["0 45 0 90 4\n6 45 4 90 5\n", 1],
    ] as const) {
      try {
        parsePolar(text)
        expect.unreachable()
      } catch (error) {
        expect(error).toBeInstanceOf(PolarParseError)
        expect((error as PolarParseError).message).toMatch(/0 kt TWS is impossible/)
        expect((error as PolarParseError).line).toBe(line)
      }
    }
    expect(() => createPolar({ twsKt: [0, 6], twaDeg: [45], speedsKt: [[1, 4]] })).toThrow(/0 kt TWS is impossible/)
    expect(parsePolar("twa/tws;0;6\n45;0;4\n90;0;5\n").curves[0]!.boatSpeedKt).toEqual([0, 0])
  })

  it("M6: rejects garbage matrix headers and empty Expedition fields", () => {
    expect(() => parsePolar("garbage,6,8\n45,4,5\n")).toThrow(/TWA\/TWS label/)
    expect(() => parsePolar("garbage;6;8\n45;4;5\n")).toThrow(/TWA\/TWS label/)
    expect(() => parsePolar(",6,8\n45,4,5\n", { format: "csv" })).toThrow(/TWA\/TWS label/)
    expect(() => parsePolar("twa,,8\n45,4,5\n")).toThrow(/empty TWS cell/)
    expect(() => parsePolar("6,45,,4,90,5\n")).toThrow(/empty field at position 3/)
    expect(() => parsePolar("6;45;;4;90;5\n")).toThrow(/empty field/)
    for (const label of ["TWA", "tws", "twa/tws", "TWA\\TWS", "Twa_Tws", "TWS|TWA"]) {
      expect(parsePolar(`${label},6,8\n45,4,5\n`).curves).toHaveLength(2)
    }
    expect(parsePolar("6, 45, 4.4, 90, 5.4,\n").curves[0]!.boatSpeedKt).toEqual([4.4, 5.4])
  })

  it("M6: rejects repeated header axes and more than one trailing Expedition delimiter", () => {
    expect(() => parsePolar("TWA/TWA,6\n45,4")).toThrow(/TWA\/TWS label/)
    expect(() => parsePolar("tws/tws;6\n45;4")).toThrow(/TWA\/TWS label/)
    expect(() => parsePolar("twa\\twa 6\n45 4")).toThrow(/TWA\/TWS label/)
    for (const input of ["6,45,4,,", "6;45;4;;", "6, 45, 4 , ,"]) {
      expect(() => parsePolar(input)).toThrow(PolarParseError)
      expect(() => parsePolar(input)).toThrow(/Line 1: empty field at position 4/)
    }
    expect(parsePolar("6,45,4,").curves[0]!.boatSpeedKt).toEqual([4])
    expect(parsePolar("6;45;4;").curves[0]!.boatSpeedKt).toEqual([4])
  })

  it("M1: rejects adjacent curves whose TWA spans do not overlap", () => {
    expect(() => parsePolar("6 35 4 60 5\n10 90 6 180 5\n")).toThrow(/share no TWA range/)
    try {
      parsePolar("6 35 4 60 5\n10 90 6 180 5\n")
    } catch (error) {
      expect((error as PolarParseError).line).toBe(2)
    }
    expect(() =>
      createPolarFromCurves([
        { twsKt: 6, twaDeg: [35, 60], boatSpeedKt: [4, 5] },
        { twsKt: 10, twaDeg: [90, 180], boatSpeedKt: [6, 5] },
      ]),
    ).toThrow(/share no TWA range/)
  })
})

describe("interpolateBoatSpeed", () => {
  const polar = parsePolar(fixture("generic-38.pol"))

  it("returns exact table values at grid nodes", () => {
    expect(interpolateBoatSpeed(polar, 12, 90)).toBe(7.52)
    expect(interpolateBoatSpeed(polar, 20, 180)).toBe(7.8)
  })

  it("interpolates bilinearly between nodes", () => {
    const q11 = 6.62, q21 = 6.95, q12 = 6.85, q22 = 7.15
    const tx = (11 - 10) / 2
    const ty = (55 - 52) / 8
    const expected = q11 * (1 - tx) * (1 - ty) + q21 * tx * (1 - ty) + q12 * (1 - tx) * ty + q22 * tx * ty
    expect(interpolateBoatSpeed(polar, 11, 55)).toBeCloseTo(expected, 12)
  })

  it("is symmetric for port and starboard and wraps beyond 180°", () => {
    const starboard = interpolateBoatSpeed(polar, 13, 67)
    for (const twa of [-67, 293, 427, -293, 67 + 720]) {
      expect(interpolateBoatSpeed(polar, 13, twa)).toBeCloseTo(starboard, 12)
    }
    expect(interpolateBoatSpeed(polar, 13, 190)).toBeCloseTo(interpolateBoatSpeed(polar, 13, 170), 12)
    expect(normalizeTwa(-180)).toBe(180)
    expect(normalizeTwa(360)).toBe(0)
  })

  it("clamps or zeroes outside the table", () => {
    expect(interpolateBoatSpeed(polar, 30, 90)).toBe(8.34)
    expect(interpolateBoatSpeed(polar, 30, 90, { outOfRange: "zero" })).toBe(0)
    expect(interpolateBoatSpeed(polar, 12, 30)).toBe(6.95)
    expect(interpolateBoatSpeed(polar, 12, 30, { outOfRange: "zero" })).toBe(0)
  })

  it("scales linearly to zero below the lowest TWS curve", () => {
    expect(interpolateBoatSpeed(polar, 3, 90)).toBeCloseTo(5.58 / 2, 12)
    expect(interpolateBoatSpeed(polar, 0, 90)).toBe(0)
  })

  it("applies a sea-state degradation factor", () => {
    expect(interpolateBoatSpeed(polar, 12, 90, { seaStateFactor: 0.9 })).toBeCloseTo(7.52 * 0.9, 12)
    expect(() => interpolateBoatSpeed(polar, 12, 90, { seaStateFactor: 1.2 })).toThrow(RangeError)
  })

  it("interpolates Expedition curves with different TWA sets", () => {
    const expedition = parsePolar(fixture("generic-38-expedition.txt"))
    const at6 = 4.1 + ((47 - 42) / 10) * (5.12 - 4.1)
    const at10 = 5.6 + ((47 - 40) / 12) * (6.62 - 5.6)
    expect(interpolateBoatSpeed(expedition, 8, 47)).toBeCloseTo((at6 + at10) / 2, 12)
    expect(polarTwaRange(expedition, 8)).toEqual({ minDeg: 42, maxDeg: 180 })
  })

  it("M1: uses only the exact curve's TWA span at a curve's own TWS", () => {
    const expedition = parsePolar("10 35 6 180 6\n12 60 7 120 7\n")
    expect(polarTwaRange(expedition, 10)).toEqual({ minDeg: 35, maxDeg: 180 })
    expect(polarTwaRange(expedition, 11)).toEqual({ minDeg: 60, maxDeg: 120 })
    expect(polarTwaRange(expedition, 12)).toEqual({ minDeg: 60, maxDeg: 120 })
    const vmg = solveOptimalVmg(expedition, 10)
    expect(vmg.upwind!.twaDeg).toBe(35)
    expect(vmg.upwind!.vmgKt).toBeCloseTo(4.9149, 4)
    expect(vmg.downwind!.twaDeg).toBe(180)
    expect(vmg.downwind!.vmgKt).toBeCloseTo(6, 12)
  })

  it("M2: keeps in-range angles exact and treats wrapped table edges as on the edge", () => {
    expect(normalizeTwa(40.4)).toBe(40.4)
    expect(normalizeTwa(-40.4)).toBe(40.4)
    expect(normalizeBearing(40.4)).toBe(40.4)
    expect(normalizeBearing(-0)).toBe(0)
    expect(Object.is(normalizeBearing(-0), -0)).toBe(false)
    const edge = createPolar({ twsKt: [10], twaDeg: [40.4, 180], speedsKt: [[6], [5]] })
    for (const twa of [40.4, -40.4, 400.4, 40.4 - 360]) {
      expect(interpolateBoatSpeed(edge, 10, twa, { outOfRange: "zero" })).toBe(6)
    }
    expect(interpolateBoatSpeed(edge, 10, 40.3, { outOfRange: "zero" })).toBe(0)
  })

  it("rejects invalid inputs", () => {
    expect(() => interpolateBoatSpeed(polar, Number.NaN, 90)).toThrow(RangeError)
    expect(() => interpolateBoatSpeed(polar, -1, 90)).toThrow(RangeError)
    expect(() => interpolateBoatSpeed(polar, 10, Number.POSITIVE_INFINITY)).toThrow(RangeError)
  })
})

describe("presets and createPolar", () => {
  it("ships generic, validated monohull and catamaran polars", () => {
    for (const preset of [CRUISING_MONOHULL_45, CRUISING_CATAMARAN_45]) {
      expect(preset.name).toMatch(/^Generic 45 ft cruising/)
      expect(preset.curves.length).toBe(8)
    }
    expect(interpolateBoatSpeed(CRUISING_CATAMARAN_45, 16, 110)).toBeGreaterThan(interpolateBoatSpeed(CRUISING_MONOHULL_45, 16, 110))
  })

  it("validates matrix shape", () => {
    expect(() => createPolar({ twsKt: [6, 8], twaDeg: [45], speedsKt: [[4]] })).toThrow(/needs 2 values/)
    expect(() => createPolar({ twsKt: [6], twaDeg: [45, 90], speedsKt: [[4]] })).toThrow(/one row per TWA/)
  })
})

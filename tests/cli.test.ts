import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))

function cli(...args: string[]) {
  return spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8" })
}

describe("built CLI", () => {
  it.each([
    [["vmg", "--polar", fixture("generic-38.pol"), "--tws", "14"], { twsKt: 14, upwind: { twaDeg: expect.any(Number) } }],
    [["vmg", "--polar", "builtin:catamaran-45", "--tws", "12", "--sea-state", "0.9"], { downwind: { vmgKt: expect.any(Number) } }],
    [["speed", "--polar", fixture("generic-38.pol"), "--tws", "12", "--twa", "-90"], { boatSpeedKt: 7.52 }],
    [["speed", "--polar", fixture("generic-38-expedition.txt"), "--tws", "10", "--twa", "30", "--out-of-range", "zero"], { boatSpeedKt: 0 }],
    [["speed", "--polar", fixture("generic-38.csv"), "--tws", "8", "--twa", "90"], { boatSpeedKt: 6.6 }],
    [["wind", "--tws", "14", "--twa", "45", "--bsp", "7.2"], { awsKt: expect.closeTo(19.7584, 4), awaDeg: expect.closeTo(30.068, 3) }],
    [["wind", "--aws", "14.142135623730951", "--awa", "45", "--bsp", "10"], { twsKt: expect.closeTo(10, 9), twaDeg: expect.closeTo(90, 9) }],
    [["current", "--cog", "090", "--stw", "6.5", "--set", "180", "--drift", "1.8"], { achievable: true, courseToSteerDeg: expect.closeTo(73.923, 3) }],
    [["current", "--cog", "0", "--stw", "2", "--set", "90", "--drift", "3"], { achievable: false, reason: "cross-current" }],
    [["passage", "--polar", "builtin:monohull-45", "--plan", fixture("plan.json")], { feasible: true, legs: [{ mode: "sail" }, { mode: "motor" }] }],
  ] as const)("prints JSON for %j", (args, expected) => {
    const result = cli(...args)
    expect(result.stderr).toBe("")
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject(expected)
  })

  it("prints usage", () => {
    const result = cli("--help")
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("marine-polar-kit vmg")
  })

  it.each([
    ["bogus"],
    ["vmg", "--polar", "builtin:none", "--tws", "10"],
    ["vmg", "--polar", "builtin:constructor", "--tws", "10"],
    ["vmg", "--polar", "missing-file.pol", "--tws", "10"],
    ["speed", "--polar", "builtin:monohull-45", "--tws", "abc", "--twa", "40"],
    ["speed", "--polar", "builtin:monohull-45", "--tws", "10", "--twa", "40", "--out-of-range", "wrap"],
    ["wind", "--tws", "10", "--twa", "45"],
    ["current", "--cog", "90", "--cog", "91", "--stw", "5", "--set", "0", "--drift", "1"],
    ["current", "--cog", "90", "--stw", "5", "--set", "0", "--drift", "1", "--extra", "1"],
    ["vmg", "--polar", fixture("plan.json"), "--tws", "10"],
  ])("returns a clean error for %j", (...args) => {
    const result = cli(...args)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toMatch(/^marine-polar-kit: /)
    expect(result.stderr).not.toContain("at file:")
  })
})

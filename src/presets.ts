import { createPolar, type Polar } from "./polar.js"

/**
 * Generic 45 ft cruising monohull (loaded for cruising, fixed propeller, no spinnaker).
 * Synthetic demo data for tests and prototypes. Use a measured polar for real planning.
 */
export const CRUISING_MONOHULL_45: Polar = createPolar({
  name: "Generic 45 ft cruising monohull",
  twsKt: [6, 8, 10, 12, 14, 16, 20, 25],
  twaDeg: [40, 45, 52, 60, 75, 90, 110, 120, 135, 150, 165, 180],
  speedsKt: [
    [3.9, 4.9, 5.6, 6.0, 6.2, 6.3, 6.3, 6.1],
    [4.4, 5.4, 6.1, 6.5, 6.7, 6.8, 6.9, 6.7],
    [4.9, 5.9, 6.6, 7.0, 7.2, 7.3, 7.4, 7.3],
    [5.2, 6.2, 6.9, 7.3, 7.5, 7.6, 7.8, 7.7],
    [5.4, 6.5, 7.2, 7.6, 7.9, 8.0, 8.2, 8.2],
    [5.4, 6.6, 7.3, 7.7, 8.0, 8.2, 8.5, 8.6],
    [5.3, 6.5, 7.3, 7.8, 8.1, 8.4, 8.8, 9.1],
    [5.0, 6.3, 7.1, 7.7, 8.1, 8.4, 8.9, 9.3],
    [4.4, 5.7, 6.6, 7.3, 7.8, 8.2, 8.8, 9.3],
    [3.7, 4.9, 5.9, 6.6, 7.2, 7.7, 8.4, 9.0],
    [3.3, 4.4, 5.4, 6.2, 6.8, 7.3, 8.0, 8.6],
    [3.1, 4.1, 5.1, 5.9, 6.5, 7.0, 7.7, 8.3],
  ],
})

/**
 * Generic 45 ft cruising catamaran (cruising load, no screecher or gennaker).
 * Synthetic demo data for tests and prototypes. Use a measured polar for real planning.
 */
export const CRUISING_CATAMARAN_45: Polar = createPolar({
  name: "Generic 45 ft cruising catamaran",
  twsKt: [6, 8, 10, 12, 14, 16, 20, 25],
  twaDeg: [45, 50, 60, 75, 90, 110, 120, 135, 150, 165, 180],
  speedsKt: [
    [3.8, 4.9, 5.8, 6.4, 6.8, 7.0, 7.1, 6.9],
    [4.4, 5.6, 6.6, 7.3, 7.7, 7.9, 8.1, 7.9],
    [5.2, 6.6, 7.6, 8.3, 8.8, 9.1, 9.4, 9.3],
    [5.9, 7.4, 8.5, 9.3, 9.9, 10.3, 10.8, 10.9],
    [6.1, 7.7, 8.9, 9.8, 10.5, 11.0, 11.7, 12.0],
    [6.0, 7.7, 9.0, 10.0, 10.8, 11.4, 12.3, 12.9],
    [5.7, 7.4, 8.8, 9.9, 10.8, 11.5, 12.5, 13.2],
    [5.0, 6.7, 8.1, 9.3, 10.3, 11.1, 12.3, 13.2],
    [4.2, 5.7, 7.0, 8.2, 9.2, 10.1, 11.4, 12.5],
    [3.6, 4.9, 6.1, 7.2, 8.2, 9.0, 10.3, 11.4],
    [3.3, 4.5, 5.7, 6.7, 7.6, 8.4, 9.7, 10.8],
  ],
})

/** Built-in demo polars keyed by short name. */
export const POLAR_PRESETS: Readonly<Record<"monohull-45" | "catamaran-45", Polar>> = Object.freeze({
  "monohull-45": CRUISING_MONOHULL_45,
  "catamaran-45": CRUISING_CATAMARAN_45,
})

/** Name of a built-in preset. */
export type PolarPresetName = keyof typeof POLAR_PRESETS

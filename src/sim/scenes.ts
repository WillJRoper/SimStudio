/**
 * Starting states for the gas, in code units. Each scene is laid out to suit
 * the box it is given, whose longer side has length 1.
 */
import type { Box } from "../view";

export type FieldName = "density" | "temperature" | "speed";
export const FIELD_NAMES: FieldName[] = ["density", "temperature", "speed"];

export interface Scene {
  name: string;
  gamma: number;
  /** Lowest and highest value shown for each field. */
  ranges: Record<FieldName, [number, number]>;
  /** Primitive state (density, vx, vy, pressure) at a point in the box. */
  at(x: number, y: number, box: Box): [number, number, number, number];
}

export const SCENES: Scene[] = [
  {
    // Kelvin-Helmholtz instability: a dense band sliding through thinner gas,
    // with smoothed edges, a ripple to seed the roll-up and noise to break it into turbulence.
    name: "shear layer",
    gamma: 5 / 3,
    ranges: { density: [0.9, 2.1], temperature: [1.1, 2.7], speed: [0, 0.75] },
    at(x, y, box) {
      // The band fills the middle half of the box; a whole number of ripples fits across it.
      const lo = 0.25 * box.ly;
      const hi = 0.75 * box.ly;
      const waves = Math.max(1, Math.round(2 * box.lx));
      const edge = 0.5 * (Math.tanh((y - lo) / 0.01) - Math.tanh((y - hi) / 0.01));
      const ripple = Math.exp(-((y - lo) ** 2) / 0.005) + Math.exp(-((y - hi) ** 2) / 0.005);
      const kick = 0.05 * Math.sin((2 * Math.PI * waves * x) / box.lx) + 0.04 * (Math.random() - 0.5);
      return [1 + edge, -0.5 + edge + 0.04 * (Math.random() - 0.5) * ripple, kick * ripple, 2.5];
    },
  },
  {
    // Sod shock tube, mirrored so it fits a periodic box: high pressure in the middle half.
    name: "shock tube",
    gamma: 1.4,
    ranges: { density: [0.1, 1.05], temperature: [0.65, 1.2], speed: [0, 1] },
    at(x, _y, box) {
      return Math.abs(x / box.lx - 0.5) < 0.25 ? [1, 0, 0, 1] : [0.125, 0, 0, 0.1];
    },
  },
];

/** Sample a scene at cell centres and convert to conserved values for the solver. */
export function sample(scene: Scene, nx: number, ny: number, cellsPerUnit: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(nx * ny * 4);
  const box = { lx: nx / cellsPerUnit, ly: ny / cellsPerUnit };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const [rho, vx, vy, p] = scene.at((i + 0.5) / cellsPerUnit, (j + 0.5) / cellsPerUnit, box);
      const k = (j * nx + i) * 4;
      out[k] = rho;
      out[k + 1] = rho * vx;
      out[k + 2] = rho * vy;
      out[k + 3] = p / (scene.gamma - 1) + 0.5 * rho * (vx * vx + vy * vy);
    }
  }
  return out;
}

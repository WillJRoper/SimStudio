/**
 * Starting states, in code units. Each scene is laid out to suit the box it is
 * given, whose longer side has length 1.
 */
import type { Box } from "../view";
import type { Start } from "./gas";
import { PARTICLE_FLOATS } from "./gravity";

export type FieldName = "density" | "temperature" | "speed";
export const FIELD_NAMES: FieldName[] = ["density", "temperature", "speed"];

export interface Scene {
  name: string;
  gamma: number;
  /** Lowest and highest value shown for each field. */
  ranges: Record<FieldName, [number, number]>;
  /** Show density on a logarithmic scale. */
  logDensity?: boolean;
  /** Open edges rather than a periodic box. */
  open?: boolean;
  /** Gravitational constant; gravity is off without it. */
  gravity?: number;
  /** Primitive gas state (density, vx, vy, pressure) at a point in the box. */
  at(x: number, y: number, box: Box): [number, number, number, number];
  /** Particles as (x, y, vx, vy, mass, kind) each; kind is 0 for stars, 1 for dark matter. */
  particles?(box: Box): number[][];
}

/** `count` points spread evenly over a disc. */
export function disc(cx: number, cy: number, radius: number, count: number): [number, number][] {
  return Array.from({ length: count }, () => {
    const r = radius * Math.sqrt(Math.random());
    const angle = 2 * Math.PI * Math.random();
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  });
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
  {
    // A cold, lumpy gas cloud falling in under its own gravity until the heat
    // of being squeezed pushes back, then bouncing.
    name: "collapsing cloud",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    ranges: { density: [0.05, 300], temperature: [0, 0.3], speed: [0, 1.5] },
    at(x, y, box) {
      const r2 = (x - box.lx / 2) ** 2 + (y - box.ly / 2) ** 2;
      const size = 0.14 * Math.min(box.lx, box.ly);
      const rho = 0.01 + 6 * Math.exp(-r2 / (2 * size * size)) * (1 + 0.3 * (Math.random() - 0.5));
      return [rho, 0, 0, 0.01 * rho];
    },
  },
  {
    // A disc of stars starting at rest: it falls in, overshoots and settles.
    name: "star collapse",
    gamma: 5 / 3,
    gravity: 1,
    open: true,
    logDensity: true,
    ranges: { density: [0.003, 0.3], temperature: [0, 3], speed: [0, 1.5] },
    at() {
      return [0.01, 0, 0, 0.01];
    },
    particles(box) {
      const count = 20000;
      const radius = 0.3 * Math.min(box.lx, box.ly);
      return disc(box.lx / 2, box.ly / 2, radius, count).map(([x, y]) => [x, y, 0, 0, 1 / count, 0]);
    },
  },
];

/** Build a scene for a grid: gas sampled at cell centres as conserved values, plus any particles. */
export function sample(scene: Scene, nx: number, ny: number, cellsPerUnit: number): Start {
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
  const list = scene.particles?.(box) ?? [];
  const particles = new Float32Array(list.length * PARTICLE_FLOATS);
  list.forEach((p, i) => particles.set(p, i * PARTICLE_FLOATS));
  return { state: out, gamma: scene.gamma, gravity: scene.gravity, particles, open: scene.open };
}

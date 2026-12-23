// Numbers read off a moment of the simulation, for the readouts panel.

import { within, type Grid, type Point } from "./edit";

/** Totals over the box: mass of each kind, and the energy of motion and of heat. */
export interface Sums {
  gas: number;
  stars: number;
  /** Of the stars, the mass the gas has made: those with a birthday. */
  formed: number;
  dark: number;
  holes: number;
  motion: number;
  heat: number;
}

/** Add up a gas state and its particles. `cell` is the area of one grid cell. */
export function sums(state: Float32Array, particles: Float32Array, cell: number): Sums {
  const out = { gas: 0, stars: 0, formed: 0, dark: 0, holes: 0, motion: 0, heat: 0 };
  for (let k = 0; k < state.length; k += 4) {
    const moving = (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / state[k];
    out.gas += state[k] * cell;
    out.motion += moving * cell;
    out.heat += Math.max(state[k + 3] - moving, 0) * cell;
  }
  for (let p = 0; p < particles.length; p += 8) {
    const mass = particles[p + 4];
    out[particles[p + 5] === 1 ? "dark" : particles[p + 5] === 2 ? "holes" : "stars"] += mass;
    out.motion += 0.5 * mass * (particles[p + 2] ** 2 + particles[p + 3] ** 2);
    if (particles[p + 5] === 0 && particles[p + 7] > 0) out.formed += mass;
  }
  return out;
}

/** Decades of density and of temperature the phase diagram spans: [lowest, highest] exponents. */
export const PHASE = { density: [-4, 3], temperature: [-4, 3] } as const;

/**
 * How the gas is spread over density and temperature: mass in each of
 * `bins` × `bins` boxes, density along a row, temperature up the rows.
 */
export function phase(state: Float32Array, gamma: number, bins: number): Float32Array {
  const out = new Float32Array(bins * bins);
  const place = (value: number, [lo, hi]: readonly [number, number]) =>
    Math.min(bins - 1, Math.max(0, Math.floor(((Math.log10(Math.max(value, 1e-30)) - lo) / (hi - lo)) * bins)));
  for (let k = 0; k < state.length; k += 4) {
    const rho = state[k];
    const temperature = ((gamma - 1) * (state[k + 3] - (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / rho)) / rho;
    out[place(temperature, PHASE.temperature) * bins + place(rho, PHASE.density)] += rho;
  }
  return out;
}

/** The hottest and the densest the gas gets. */
export function extremes(state: Float32Array, gamma: number): { hottest: number; densest: number } {
  let [hottest, densest] = [0, 0];
  for (let k = 0; k < state.length; k += 4) {
    const rho = state[k];
    densest = Math.max(densest, rho);
    hottest = Math.max(hottest, ((gamma - 1) * (state[k + 3] - (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / rho)) / rho);
  }
  return { hottest, densest };
}

/** What a region holds: its area, the mass of each kind, the gas's mean temperature and speed, and its energies. */
export interface Held extends Sums {
  area: number;
  temperature: number;
  speed: number;
}

/**
 * Add up what lies inside an outline, for the probe and for a selection.
 * ponytail: the outline is not wrapped round a periodic box, so a region over an edge counts only its near side.
 */
export function held(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], gamma: number): Held {
  const out = { gas: 0, stars: 0, formed: 0, dark: 0, holes: 0, motion: 0, heat: 0, area: 0, temperature: 0, speed: 0 };
  const each = 1 / grid.cellsPerUnit;
  const span = (axis: 0 | 1, most: number) => [
    Math.max(0, Math.floor(Math.min(...region.map((p) => p[axis])) / each)),
    Math.min(most - 1, Math.ceil(Math.max(...region.map((p) => p[axis])) / each)),
  ];
  const [i0, i1] = span(0, grid.nx);
  const [j0, j1] = span(1, grid.ny);
  let pace = 0;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (!within(region, (i + 0.5) * each, (j + 0.5) * each)) continue;
      const k = (j * grid.nx + i) * 4;
      const rho = state[k];
      const moving = (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / rho;
      out.area += each * each;
      out.gas += rho * each * each;
      out.motion += moving * each * each;
      out.heat += Math.max(state[k + 3] - moving, 0) * each * each;
      pace += Math.hypot(state[k + 1], state[k + 2]) * each * each;
    }
  }
  for (let p = 0; p < particles.length; p += 8) {
    const mass = particles[p + 4];
    if (!(mass > 0) || !within(region, particles[p], particles[p + 1])) continue;
    out[particles[p + 5] === 1 ? "dark" : particles[p + 5] === 2 ? "holes" : "stars"] += mass;
    out.motion += 0.5 * mass * (particles[p + 2] ** 2 + particles[p + 3] ** 2);
  }
  if (out.gas > 0) {
    out.temperature = ((gamma - 1) * out.heat) / out.gas;
    out.speed = pace / out.gas;
  }
  return out;
}

/**
 * Whether a region's own gravity beats its heat and motion: over 1, it falls in.
 * ponytail: a rough virial estimate, G M^2 over twice the energy, as if the region were round and alone.
 */
export function pull(region: Held, gravity: number): number {
  const mass = region.gas + region.stars + region.dark + region.holes;
  const energy = 2 * (region.heat + region.motion);
  return energy > 0 ? ((gravity / (4 * Math.PI)) * mass * mass) / energy : 0;
}

/** How fast a total has been growing between each pair of moments, never below zero: [time, rate] pairs. */
export function rates(history: { time: number }[], get: (index: number) => number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i < history.length; i++) {
    const dt = history[i].time - history[i - 1].time;
    if (dt > 0) out.push([history[i].time, Math.max(0, (get(i) - get(i - 1)) / dt)]);
  }
  return out;
}

/**
 * Numbers read off a moment of the simulation, for the readouts panel.
 *
 * Everything here works on plain arrays copied back from the solver: the gas
 * state (four numbers a cell: density, x and y momentum, energy) and the
 * particles (eight numbers each).
 */

import { within, type Grid, type Point } from "./edit";

/** Totals over the box: mass of each kind, and the energy of motion and of heat. */
export interface Sums {
  /** Mass of gas. */
  gas: number;
  /** Mass of stars. */
  stars: number;
  /** Of the stars, the mass the gas has made: those with a birthday. */
  formed: number;
  /** Mass of dark matter. */
  dark: number;
  /** Mass of black holes. */
  holes: number;
  /** Energy of motion, of the gas and the particles together. */
  motion: number;
  /** Energy of heat in the gas. */
  heat: number;
}

/**
 * Add up a gas state and its particles.
 *
 * @param state The gas state, four numbers a cell.
 * @param particles The particles, eight numbers each.
 * @param cell The area of one grid cell.
 *
 * @returns The totals over the box.
 */
export function sums(state: Float32Array, particles: Float32Array, cell: number): Sums {
  const out = { gas: 0, stars: 0, formed: 0, dark: 0, holes: 0, motion: 0, heat: 0 };

  // Walk the gas, a cell at a time
  for (let k = 0; k < state.length; k += 4) {
    // The energy of motion is momentum squared over twice the density
    const moving = (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / state[k];
    out.gas += state[k] * cell;
    out.motion += moving * cell;

    // Whatever energy isn't motion is heat (never below zero)
    out.heat += Math.max(state[k + 3] - moving, 0) * cell;
  }

  // Now the particles
  for (let p = 0; p < particles.length; p += 8) {
    const mass = particles[p + 4];

    // Which kind is this one? 1 is dark matter, 2 a black hole, anything else a star
    out[particles[p + 5] === 1 ? "dark" : particles[p + 5] === 2 ? "holes" : "stars"] += mass;
    out.motion += 0.5 * mass * (particles[p + 2] ** 2 + particles[p + 3] ** 2);

    // Is this a star with a birthday? Then the gas made it
    if (particles[p + 5] === 0 && particles[p + 7] > 0) out.formed += mass;
  }
  return out;
}

/** Decades of density and of temperature the phase diagram spans: [lowest, highest] exponents. */
export const PHASE = { density: [-4, 3], temperature: [-4, 3] } as const;

/**
 * How the gas is spread over density and temperature.
 *
 * The mass is collected in each of `bins` × `bins` boxes, density along a row,
 * temperature up the rows.
 *
 * @param state The gas state, four numbers a cell.
 * @param gamma The adiabatic index of the gas.
 * @param bins How many boxes along each side of the diagram.
 *
 * @returns The mass in each box, row by row.
 */
export function phase(state: Float32Array, gamma: number, bins: number): Float32Array {
  const out = new Float32Array(bins * bins);

  /**
   * Find the box a value lands in along one side of the diagram.
   *
   * Values off either end are held in the end boxes.
   *
   * @param value The density or temperature to place.
   * @param range The [lowest, highest] exponents that side spans.
   *
   * @returns The index of the box along that side.
   */
  const place = (value: number, [lo, hi]: readonly [number, number]) =>
    Math.min(bins - 1, Math.max(0, Math.floor(((Math.log10(Math.max(value, 1e-30)) - lo) / (hi - lo)) * bins)));

  // Drop each cell's density into the box for its density and temperature
  for (let k = 0; k < state.length; k += 4) {
    const rho = state[k];

    // The temperature is pressure over density, with the motion taken out of the energy
    const temperature = ((gamma - 1) * (state[k + 3] - (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / rho)) / rho;
    out[place(temperature, PHASE.temperature) * bins + place(rho, PHASE.density)] += rho;
  }
  return out;
}

/**
 * The hottest and the densest the gas gets.
 *
 * @param state The gas state, four numbers a cell.
 * @param gamma The adiabatic index of the gas.
 *
 * @returns The highest temperature and the highest density anywhere in the box.
 */
export function extremes(state: Float32Array, gamma: number): { hottest: number; densest: number } {
  let [hottest, densest] = [0, 0];

  // Look at every cell and keep the largest of each
  for (let k = 0; k < state.length; k += 4) {
    const rho = state[k];
    densest = Math.max(densest, rho);
    hottest = Math.max(hottest, ((gamma - 1) * (state[k + 3] - (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / rho)) / rho);
  }
  return { hottest, densest };
}

/**
 * What a region holds: its area, the mass of each kind, the gas's mean temperature and speed, and
 * its energies.
 */
export interface Held extends Sums {
  /** Area of the region, counted in whole cells. */
  area: number;
  /** Mean temperature of the gas, weighted by mass. */
  temperature: number;
  /** Mean speed of the gas, weighted by mass. */
  speed: number;
}

/**
 * Add up what lies inside an outline, for the probe and for a selection.
 *
 * NOTE: the outline is not wrapped round a periodic box, so a region over an edge counts only its
 * near side.
 *
 * @param state The gas state, four numbers a cell.
 * @param particles The particles, eight numbers each.
 * @param grid The grid the gas state is laid out on.
 * @param region The outline, as points in world units.
 * @param gamma The adiabatic index of the gas.
 *
 * @returns What the region holds.
 */
export function held(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], gamma: number): Held {
  const out = { gas: 0, stars: 0, formed: 0, dark: 0, holes: 0, motion: 0, heat: 0, area: 0, temperature: 0, speed: 0 };

  // The width of one cell
  const each = 1 / grid.cellsPerUnit;

  /**
   * The range of cells the outline reaches along one axis, kept inside the grid.
   *
   * @param axis Which axis: 0 for x, 1 for y.
   * @param most How many cells the grid has along that axis.
   *
   * @returns The first and last cell indices to look at.
   */
  const span = (axis: 0 | 1, most: number) => [
    Math.max(0, Math.floor(Math.min(...region.map((p) => p[axis])) / each)),
    Math.min(most - 1, Math.ceil(Math.max(...region.map((p) => p[axis])) / each)),
  ];

  // We only need to look at the cells under the outline's bounding box
  const [i0, i1] = span(0, grid.nx);
  const [j0, j1] = span(1, grid.ny);

  // Add up the gas, along with its momentum for the mean speed later
  let pace = 0;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      // Is this cell's centre inside the outline? If not, skip it
      if (!within(region, (i + 0.5) * each, (j + 0.5) * each)) continue;

      // Ok, it's in. Split its energy into motion and heat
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

  // Now the particles
  for (let p = 0; p < particles.length; p += 8) {
    const mass = particles[p + 4];

    // Nothing to do if this one is an empty slot or sits outside the outline
    if (!(mass > 0) || !within(region, particles[p], particles[p + 1])) continue;
    out[particles[p + 5] === 1 ? "dark" : particles[p + 5] === 2 ? "holes" : "stars"] += mass;
    out.motion += 0.5 * mass * (particles[p + 2] ** 2 + particles[p + 3] ** 2);
  }

  // Is there any gas? Then we can take its mass-weighted means
  if (out.gas > 0) {
    out.temperature = ((gamma - 1) * out.heat) / out.gas;
    out.speed = pace / out.gas;
  }
  return out;
}

/**
 * Whether a region's own gravity beats its heat and motion: over 1, it falls in.
 *
 * NOTE: a rough virial estimate, G M^2 over twice the energy, as if the region were round and alone.
 *
 * @param region What the region holds.
 * @param gravity The strength of gravity.
 *
 * @returns The ratio of the pull of gravity to the energy holding the region up (0 with no energy).
 */
export function pull(region: Held, gravity: number): number {
  // Everything with mass pulls
  const mass = region.gas + region.stars + region.dark + region.holes;
  const energy = 2 * (region.heat + region.motion);
  return energy > 0 ? ((gravity / (4 * Math.PI)) * mass * mass) / energy : 0;
}

/**
 * How fast a total has been growing between each pair of moments, never below zero.
 *
 * @param history The moments, each with its time.
 * @param get Reads the total at the moment with a given index.
 *
 * @returns [time, rate] pairs, one for each pair of moments some time apart.
 */
export function rates(history: { time: number }[], get: (index: number) => number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i < history.length; i++) {
    const dt = history[i].time - history[i - 1].time;

    // Has any time passed? (no rate to take if not)
    if (dt > 0) out.push([history[i].time, Math.max(0, (get(i) - get(i - 1)) / dt)]);
  }
  return out;
}

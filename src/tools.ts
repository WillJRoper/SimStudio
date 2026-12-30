/**
 * What the painting tools put down.
 *
 * Pure: the wiring to the pointer and the GPU is in main.ts.
 */

import { clump, KEPT } from "./sim/scenes";

/** What the brush and the bucket can lay down. */
export const MATERIALS = ["gas", "stars", "dark matter"] as const;
/** One of the paintable materials. */
export type Material = (typeof MATERIALS)[number];

/** The ready-made objects the stamp tool can place. */
export const STAMPS = ["gas cloud", "star cluster", "disc galaxy", "dark halo"] as const;
/** One of the stamps. */
export type Stamp = (typeof STAMPS)[number];

/** Mass of one painted particle, close to what the scenes use. */
export const PARTICLE_MASS = 5e-5;
/** Most particles one stamp puts down; larger stamps get heavier particles instead. */
const STAMP_LIMIT = 20000;

/** A place in the box, in world units: x then y. */
type Point = [number, number];
/** A particle as the scenes write them: x, y, vx, vy, mass, kind (0 star, 1 dark matter). */
type Row = number[];

/**
 * The particle kind a material is stored as.
 *
 * @param material The material being painted.
 *
 * @returns 1 for dark matter, 0 for anything else.
 */
const kindOf = (material: Material) => (material === "dark matter" ? 1 : 0);

/**
 * A whole number near `expected`, right on average.
 *
 * @param expected The number wanted, which need not be whole.
 *
 * @returns `expected` rounded down or up at random, in proportion to its fraction.
 */
const roll = (expected: number) => Math.floor(expected + Math.random());

/**
 * Particles at rest scattered evenly under a stroke from `a` to `b`.
 *
 * They carry `mass` in total, each of mass `grain`. More than `most` of them
 * would be needed: they are made heavier instead.
 *
 * @param a Where the stroke starts.
 * @param b Where the stroke ends.
 * @param radius The radius of the brush.
 * @param mass The total mass to put down.
 * @param material What the particles are made of.
 * @param most The most particles to make.
 * @param grain The mass of one particle, unless that would take too many.
 *
 * @returns The new particles, one row each.
 */
export function scatter(a: Point, b: Point, radius: number, mass: number, material: Material, most = Infinity, grain = PARTICLE_MASS): Row[] {
  // How heavy is each particle? The grain, unless we'd go over the limit
  const each = Math.max(grain, mass / Math.max(most, 1e-9));
  return Array.from({ length: roll(mass / each) }, () => {
    // Pick a point along the stroke, then a point in the brush's disc around it
    // (the square root keeps the disc evenly covered)
    const along = Math.random();
    const r = radius * Math.sqrt(Math.random());
    const angle = 2 * Math.PI * Math.random();
    return [
      a[0] + along * (b[0] - a[0]) + r * Math.cos(angle),
      a[1] + along * (b[1] - a[1]) + r * Math.sin(angle),
      0, 0, each, kindOf(material),
    ];
  });
}

/**
 * The bucket's region: cells joined to `start` whose gas density is within a factor of two of its
 * own.
 *
 * @param state The gas state, four numbers a cell.
 * @param nx Cells across the grid.
 * @param ny Cells up the grid.
 * @param start The index of the cell the bucket was tipped into.
 * @param wraps Whether to join opposite edges, left-right and top-bottom, as in a periodic box.
 *
 * @returns The indices of the cells in the region, `start` first.
 */
export function flood(state: Float32Array, nx: number, ny: number, start: number, wraps: [boolean, boolean]): number[] {
  /**
   * Whether a cell's density is within a factor of two of the starting cell's.
   *
   * @param cell The index of the cell to compare.
   *
   * @returns True when the two densities are close enough.
   */
  const like = (cell: number) => Math.abs(Math.log(state[cell * 4] / state[start * 4])) < Math.LN2;

  // Keep track of where we've been, starting from the first cell
  const seen = new Uint8Array(nx * ny);
  const found = [start];
  seen[start] = 1;

  // Work through the cells we've found, which grows as we go
  for (let k = 0; k < found.length; k++) {
    const x = found[k] % nx;
    const y = (found[k] - x) / nx;

    // Try the four neighbours
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let [i, j] = [x + dx, y + dy];

      // Do we wrap round the edges?
      if (wraps[0]) i = (i + nx) % nx;
      if (wraps[1]) j = (j + ny) % ny;

      // Off the grid? Then there's no neighbour this way
      if (i < 0 || j < 0 || i >= nx || j >= ny) continue;

      // Have we been here already, or is it too different? If not, it joins the region
      const cell = j * nx + i;
      if (seen[cell] || !like(cell)) continue;
      seen[cell] = 1;
      found.push(cell);
    }
  }
  return found;
}

/**
 * Set cells of a conserved gas state to a density and temperature, keeping their motion.
 *
 * @param state The gas state, four numbers a cell (changed in place).
 * @param cells The indices of the cells to fill.
 * @param density The density to set.
 * @param temperature The temperature to set.
 * @param gamma The adiabatic index of the gas.
 */
export function fillGas(state: Float32Array, cells: number[], density: number, temperature: number, gamma: number) {
  for (const cell of cells) {
    const k = cell * 4;

    // Get the velocity the gas has now, so we can hand it back
    const [vx, vy] = [state[k + 1] / state[k], state[k + 2] / state[k]];

    // Write the new density, the momentum that goes with it, and the energy of heat plus motion
    state.set([density, density * vx, density * vy, density * (temperature / (gamma - 1) + 0.5 * (vx * vx + vy * vy))], k);
  }
}

/**
 * Particles at rest spread evenly through cells, to a surface density.
 *
 * A fill that would take more than a stamp's worth gets heavier particles instead.
 *
 * @param cells The indices of the cells to fill.
 * @param nx Cells across the grid.
 * @param cellsPerUnit Cells to one world unit of length.
 * @param density The surface density to fill to.
 * @param material What the particles are made of.
 * @param grain The mass of one particle, unless that would take too many.
 *
 * @returns The new particles, one row each.
 */
export function fillParticles(cells: number[], nx: number, cellsPerUnit: number, density: number, material: Material, grain = PARTICLE_MASS): Row[] {
  // The whole mass we need, and how many particles that makes (up to the limit)
  const whole = (cells.length * density) / cellsPerUnit ** 2;
  const count = Math.min(STAMP_LIMIT, roll(whole / grain));
  return Array.from({ length: count }, () => {
    // Pick a cell at random and drop the particle somewhere inside it
    const cell = cells[Math.floor(Math.random() * cells.length)];
    return [((cell % nx) + Math.random()) / cellsPerUnit, (Math.floor(cell / nx) + Math.random()) / cellsPerUnit, 0, 0, whole / count, kindOf(material)];
  });
}

/**
 * A stamped clump of particles, held up against its own gravity.
 *
 * The clump reaches out to `radius` with `density` at its centre, and has the
 * random motion or spin that holds it up under gravity of strength `gravity`.
 *
 * @param what Which stamp to make.
 * @param centre Where the middle of the clump goes.
 * @param radius How far out the clump reaches.
 * @param density The surface density at its centre.
 * @param gravity The strength of gravity.
 * @param anticlockwise Which way a disc turns on screen (where y runs down): clockwise unless this is set.
 * @param grain The mass of one particle, unless that would take too many.
 *
 * @returns The new particles, one row each.
 */
export function stamp(what: Exclude<Stamp, "gas cloud">, centre: Point, radius: number, density: number, gravity: number, anticlockwise = false, grain = PARTICLE_MASS): Row[] {
  // A cluster is a tight knot; a galaxy and a halo fill the ring.
  const a = radius / (what === "star cluster" ? 5 : 3);

  // The clump's whole mass and how many particles we split it into
  const whole = density * Math.PI * a * a;
  const count = Math.max(1, Math.min(STAMP_LIMIT, Math.round((KEPT * whole) / grain)));

  // The speeds that balance the clump's own gravity
  const spread = Math.sqrt((gravity * whole) / 2);

  // Make the clump (a disc galaxy mostly spins). A clump turns clockwise on screen as it comes,
  // so we flip the velocities to turn it the other way
  return clump(centre[0], centre[1], a, count, spread, what === "disc galaxy" ? 0.9 : 0).map(([x, y, vx, vy]) => [
    x, y, anticlockwise ? -vx : vx, anticlockwise ? -vy : vy, (KEPT * whole) / count, what === "dark halo" ? 1 : 0,
  ]);
}

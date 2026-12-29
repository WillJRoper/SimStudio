/**
 * What the editing tools do to a region of the simulation.
 *
 * Pure: the wiring to the pointer and the GPU is in main.ts.
 */

/** A place in the box, in world units: x then y. */
export type Point = [number, number];

/**
 * The gas grid: cells each way, cells per unit length, and whether it wraps round, left-right and
 * top-bottom.
 */
export interface Grid {
  /** Cells across. */
  nx: number;
  /** Cells up. */
  ny: number;
  /** Cells to one world unit of length. */
  cellsPerUnit: number;
  /** Whether it wraps round, left-right and top-bottom. */
  wrap: [boolean, boolean];
}

/** Values per particle; position, velocity and mass come first. */
const FLOATS = 8;

/**
 * A disc as a region: the outline the tools use when nothing is selected.
 *
 * @param centre The centre of the disc.
 * @param radius The radius of the disc.
 *
 * @returns The outline, as 32 points round the rim.
 */
export const disc = ([x, y]: Point, radius: number): Point[] =>
  Array.from({ length: 32 }, (_, k) => [x + radius * Math.cos((k * Math.PI) / 16), y + radius * Math.sin((k * Math.PI) / 16)]);

/**
 * The middle of a region's outline.
 *
 * @param region The outline.
 *
 * @returns The mean of its points.
 */
export const middle = (region: Point[]): Point => [
  region.reduce((sum, p) => sum + p[0], 0) / region.length,
  region.reduce((sum, p) => sum + p[1], 0) / region.length,
];

/**
 * Whether a point lies inside an outline.
 *
 * An outline that crosses itself holds everything it goes round.
 *
 * @param region The outline.
 * @param x The point's x.
 * @param y The point's y.
 *
 * @returns True when the outline goes round the point.
 */
export function within(region: Point[], x: number, y: number): boolean {
  // Count how many times the outline winds round the point
  let turns = 0;
  for (let i = 0, j = region.length - 1; i < region.length; j = i++) {
    const [xi, yi] = region[i];
    const [xj, yj] = region[j];

    // Does this side cross the level of the point, to its right? Then it counts
    // as a turn one way or the other, depending on whether it's heading up or down
    if (yi > y !== yj > y && x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) turns += yi > yj ? 1 : -1;
  }
  return turns !== 0;
}

/**
 * The area an outline encloses.
 *
 * @param region The outline.
 *
 * @returns The area, whichever way round the outline runs.
 */
export const area = (region: Point[]): number => Math.abs(region.reduce((sum, [x, y], i) => sum + x * region[(i + 1) % region.length][1] - region[(i + 1) % region.length][0] * y, 0)) / 2;

/**
 * A test for the region on a grid.
 *
 * Given a point, the test hands back the copy of it that lies in the region,
 * or null. In a periodic box that may be a copy round the back.
 *
 * @param region The outline.
 * @param grid The gas grid.
 *
 * @returns The test, taking a point's x and y.
 */
function finder(region: Point[], grid: Grid): (x: number, y: number) => Point | null {
  // The middle of the outline and the size of the box
  const [cx, cy] = middle(region);
  const [lx, ly] = [grid.nx / grid.cellsPerUnit, grid.ny / grid.cellsPerUnit];
  return (x, y) => {
    // In a periodic box we want the copy of the point nearest the middle of the region
    if (grid.wrap[0]) x -= lx * Math.round((x - cx) / lx);
    if (grid.wrap[1]) y -= ly * Math.round((y - cy) / ly);
    return within(region, x, y) ? [x, y] : null;
  };
}

/**
 * Cells whose centres lie in the region, with where each centre is.
 *
 * @param region The outline.
 * @param grid The gas grid.
 *
 * @returns For each cell, where it starts in the gas state and the copy of its centre that is in
 *   the region.
 */
function cellsIn(region: Point[], grid: Grid): { k: number; at: Point }[] {
  const find = finder(region, grid);
  const found = [];

  // Try every cell's centre
  for (let j = 0; j < grid.ny; j++) {
    for (let i = 0; i < grid.nx; i++) {
      const at = find((i + 0.5) / grid.cellsPerUnit, (j + 0.5) / grid.cellsPerUnit);
      if (at) found.push({ k: 4 * (j * grid.nx + i), at });
    }
  }
  return found;
}

/**
 * Add velocity to the gas and particles in a region.
 *
 * Gas keeps its heat: only its energy of motion changes.
 *
 * @param state The gas state, four numbers a cell (changed in place).
 * @param particles The particles, eight numbers each (changed in place).
 * @param grid The gas grid.
 * @param region The outline of the region.
 * @param extra Gives the change in velocity at a point.
 */
export function kick(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], extra: (x: number, y: number) => Point) {
  // The gas first
  for (const { k, at } of cellsIn(region, grid)) {
    const [rho, mx, my] = [state[k], state[k + 1], state[k + 2]];
    const [dvx, dvy] = extra(...at);

    // Add the momentum, and exactly the energy of motion that comes with it
    state[k + 1] = mx + rho * dvx;
    state[k + 2] = my + rho * dvy;
    state[k + 3] += mx * dvx + my * dvy + 0.5 * rho * (dvx * dvx + dvy * dvy);
  }

  // Now the particles
  const find = finder(region, grid);
  for (let p = 0; p < particles.length; p += FLOATS) {
    // Is this one in the region? If not, leave it be
    const at = find(particles[p], particles[p + 1]);
    if (!at) continue;
    const [dvx, dvy] = extra(...at);
    particles[p + 2] += dvx;
    particles[p + 3] += dvy;
  }
}

/**
 * Where the mass in a region sits.
 *
 * With nothing in the region, the centre is the middle of the outline.
 *
 * @param state The gas state, four numbers a cell.
 * @param particles The particles, eight numbers each.
 * @param grid The gas grid.
 * @param region The outline of the region.
 *
 * @returns The centre of the mass, and how far out from there it typically lies.
 */
export function balance(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[]): { centre: Point; spread: number } {
  // Collect every bit of mass as [x, y, mass], starting with the gas in each cell
  const found: [number, number, number][] = cellsIn(region, grid).map(({ k, at }) => [at[0], at[1], state[k] / grid.cellsPerUnit ** 2]);

  // Then the particles in the region (skipping empty slots)
  const find = finder(region, grid);
  for (let p = 0; p < particles.length; p += FLOATS) {
    const at = find(particles[p], particles[p + 1]);
    if (at && particles[p + 4] > 0) found.push([at[0], at[1], particles[p + 4]]);
  }

  // Nothing to do if the region is empty
  const mass = found.reduce((sum, each) => sum + each[2], 0);
  if (!(mass > 0)) return { centre: middle(region), spread: 0 };

  // The centre of mass, and the root mean square distance from it
  const centre: Point = [found.reduce((sum, each) => sum + each[0] * each[2], 0) / mass, found.reduce((sum, each) => sum + each[1] * each[2], 0) / mass];
  const spread = Math.sqrt(found.reduce((sum, [x, y, m]) => sum + m * ((x - centre[0]) ** 2 + (y - centre[1]) ** 2), 0) / mass);
  return { centre, spread };
}

// Cells over which the edge of moved gas fades out.
const FEATHER = 6;

/**
 * Carry the gas and particles in a region across by `offset`.
 *
 * The gas is lifted down to the thinnest gas in the region and laid on top of
 * what is where it lands, with its motion and heat, so nothing is made or
 * lost. The edge of the region is feathered over a few cells, so no hard cut
 * is left. Gas moves by whole cells. What leaves an open box is lost.
 *
 * @param state The gas state, four numbers a cell (changed in place).
 * @param particles The particles, eight numbers each (changed in place).
 * @param grid The gas grid.
 * @param region The outline of the region.
 * @param offset How far to carry it, in world units.
 *
 * @returns The offset actually used: a whole number of cells.
 */
export function move(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], offset: Point): Point {
  const { nx, ny, cellsPerUnit, wrap } = grid;

  // Round the offset to whole cells, and remember what that comes to
  const [di, dj] = [Math.round(offset[0] * cellsPerUnit), Math.round(offset[1] * cellsPerUnit)];
  const used: Point = [di / cellsPerUnit, dj / cellsPerUnit];

  /**
   * The cell (a, b) cells on from cell `k`, or -1 off an open box.
   *
   * @param k Where the cell starts in the gas state.
   * @param a Cells to step across.
   * @param b Cells to step up.
   *
   * @returns Where the cell stepped to starts in the gas state, or -1.
   */
  const shifted = (k: number, a: number, b: number): number => {
    let [i, j] = [((k / 4) % nx) + a, Math.floor(k / 4 / nx) + b];

    // Do we wrap round the edges?
    if (wrap[0]) i = ((i % nx) + nx) % nx;
    if (wrap[1]) j = ((j % ny) + ny) % ny;
    return i >= 0 && j >= 0 && i < nx && j < ny ? 4 * (j * nx + i) : -1;
  };

  // Keep the gas as it was, and find the cells we're lifting from
  const before = state.slice();
  const lifted = new Set(cellsIn(region, grid).map(({ k }) => k));

  // Is the gas actually going anywhere?
  if (di !== 0 || dj !== 0) {
    // Find the thinnest gas in the region: that much stays behind everywhere
    let thin = Infinity;
    for (const k of lifted) thin = Math.min(thin, before[k]);
    for (const k of lifted) {
      // How deep inside the region the cell lies, up to FEATHER cells: the share of its gas that
      // goes.
      let depth = 1;

      /**
       * Whether every cell within `reach` cells of this one is being lifted too.
       *
       * @param reach How many cells out to look, each way.
       *
       * @returns True when the whole square around the cell is in the region.
       */
      const inside = (reach: number) => {
        for (let b = -reach; b <= reach; b++) for (let a = -reach; a <= reach; a++) if (!lifted.has(shifted(k, a, b))) return false;
        return true;
      };
      while (depth < FEATHER && inside(depth)) depth++;
      const share = (depth / FEATHER) * (1 - thin / before[k]);

      // Take that share of all four quantities out of here and lay it down where it
      // lands (off an open box there's nowhere to land, so it's lost)
      const to = shifted(k, di, dj);
      for (let c = 0; c < 4; c++) {
        state[k + c] -= share * before[k + c];
        if (to >= 0) state[to + c] += share * before[k + c];
      }
    }
  }

  // Now the particles, which go by the same offset as the gas
  const find = finder(region, grid);
  const [lx, ly] = [nx / cellsPerUnit, ny / cellsPerUnit];
  for (let p = 0; p < particles.length; p += FLOATS) {
    // Is this one in the region? If not, it stays put
    if (!find(particles[p], particles[p + 1])) continue;
    let [x, y] = [particles[p] + used[0], particles[p + 1] + used[1]];

    // Do we wrap round the edges?
    if (wrap[0]) x = ((x % lx) + lx) % lx;
    if (wrap[1]) y = ((y % ly) + ly) % ly;

    // Out of the box? Then it's gone (a particle with no mass is an empty slot)
    if (x < 0 || y < 0 || x >= lx || y >= ly) particles[p + 4] = 0;
    [particles[p], particles[p + 1]] = [x, y];
  }
  return used;
}

/**
 * Black holes closer than `distance` become one.
 *
 * The one that is left has their mass and momentum between them, and sits
 * where their masses balance.
 *
 * @param particles The particles, eight numbers each (the holes that stay are changed in place).
 * @param distance How close two black holes must be to merge.
 *
 * @returns The particles left, or null when no two were that close.
 */
export function merge(particles: Float32Array<ArrayBuffer>, distance: number): Float32Array<ArrayBuffer> | null {
  // Find the black holes (kind 2, and not an empty slot)
  const holes: number[] = [];
  for (let p = 0; p < particles.length; p += FLOATS) if (particles[p + 5] === 2 && particles[p + 4] > 0) holes.push(p);

  // Try every pair, keeping track of the ones we've swallowed
  const gone = new Set<number>();
  for (const a of holes) {
    if (gone.has(a)) continue;
    for (const b of holes) {
      // Self or an earlier pair? Already swallowed? Too far apart? Then move on
      if (b <= a || gone.has(b) || Math.hypot(particles[a] - particles[b], particles[a + 1] - particles[b + 1]) > distance) continue;

      // Ok, these two merge. Mass-weight the position and velocity, and add up the mass
      const [ma, mb] = [particles[a + 4], particles[b + 4]];
      for (let k = 0; k < 4; k++) particles[a + k] = (ma * particles[a + k] + mb * particles[b + k]) / (ma + mb);
      particles[a + 4] = ma + mb;
      gone.add(b);
    }
  }

  // Nothing to do if nothing merged
  if (gone.size === 0) return null;

  // Copy across everything that's left
  const left = new Float32Array(particles.length - gone.size * FLOATS);
  let to = 0;
  for (let p = 0; p < particles.length; p += FLOATS) if (!gone.has(p)) left.set(particles.subarray(p, p + FLOATS), to++ * FLOATS);
  return left;
}

// What the editing tools do to a region of the simulation. Pure: the wiring to
// the pointer and the GPU is in main.ts.

export type Point = [number, number];

/** The gas grid: cells each way, cells per unit length, and whether its edges are open. */
export interface Grid {
  nx: number;
  ny: number;
  cellsPerUnit: number;
  open: boolean;
}

/** Values per particle; position, velocity and mass come first. */
const FLOATS = 8;

/** A disc as a region: the outline the tools use when nothing is selected. */
export const disc = ([x, y]: Point, radius: number): Point[] =>
  Array.from({ length: 32 }, (_, k) => [x + radius * Math.cos((k * Math.PI) / 16), y + radius * Math.sin((k * Math.PI) / 16)]);

/** The middle of a region's outline. */
export const middle = (region: Point[]): Point => [
  region.reduce((sum, p) => sum + p[0], 0) / region.length,
  region.reduce((sum, p) => sum + p[1], 0) / region.length,
];

/** Whether a point lies inside an outline. An outline that crosses itself holds everything it goes round. */
export function within(region: Point[], x: number, y: number): boolean {
  let turns = 0;
  for (let i = 0, j = region.length - 1; i < region.length; j = i++) {
    const [xi, yi] = region[i];
    const [xj, yj] = region[j];
    if (yi > y !== yj > y && x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) turns += yi > yj ? 1 : -1;
  }
  return turns !== 0;
}

/** The area an outline encloses. */
export const area = (region: Point[]): number => Math.abs(region.reduce((sum, [x, y], i) => sum + x * region[(i + 1) % region.length][1] - region[(i + 1) % region.length][0] * y, 0)) / 2;

/**
 * A test for the region on a grid: given a point, the copy of it that lies in
 * the region, or null. In a periodic box that may be a copy round the back.
 */
function finder(region: Point[], grid: Grid): (x: number, y: number) => Point | null {
  const [cx, cy] = middle(region);
  const [lx, ly] = [grid.nx / grid.cellsPerUnit, grid.ny / grid.cellsPerUnit];
  return (x, y) => {
    if (!grid.open) [x, y] = [x - lx * Math.round((x - cx) / lx), y - ly * Math.round((y - cy) / ly)];
    return within(region, x, y) ? [x, y] : null;
  };
}

/** Cells whose centres lie in the region, with where each centre is. */
function cellsIn(region: Point[], grid: Grid): { k: number; at: Point }[] {
  const find = finder(region, grid);
  const found = [];
  for (let j = 0; j < grid.ny; j++) {
    for (let i = 0; i < grid.nx; i++) {
      const at = find((i + 0.5) / grid.cellsPerUnit, (j + 0.5) / grid.cellsPerUnit);
      if (at) found.push({ k: 4 * (j * grid.nx + i), at });
    }
  }
  return found;
}

/**
 * Add velocity to the gas and particles in a region; `extra` gives the change
 * at a point. Gas keeps its heat: only its energy of motion changes.
 */
export function kick(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], extra: (x: number, y: number) => Point) {
  for (const { k, at } of cellsIn(region, grid)) {
    const [rho, mx, my] = [state[k], state[k + 1], state[k + 2]];
    const [dvx, dvy] = extra(...at);
    state[k + 1] = mx + rho * dvx;
    state[k + 2] = my + rho * dvy;
    state[k + 3] += mx * dvx + my * dvy + 0.5 * rho * (dvx * dvx + dvy * dvy);
  }
  const find = finder(region, grid);
  for (let p = 0; p < particles.length; p += FLOATS) {
    const at = find(particles[p], particles[p + 1]);
    if (!at) continue;
    const [dvx, dvy] = extra(...at);
    particles[p + 2] += dvx;
    particles[p + 3] += dvy;
  }
}

/**
 * Where the mass in a region sits: its centre, and how far out from there it
 * typically lies. With nothing in the region, the middle of the outline.
 */
export function balance(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[]): { centre: Point; spread: number } {
  const found: [number, number, number][] = cellsIn(region, grid).map(({ k, at }) => [at[0], at[1], state[k] / grid.cellsPerUnit ** 2]);
  const find = finder(region, grid);
  for (let p = 0; p < particles.length; p += FLOATS) {
    const at = find(particles[p], particles[p + 1]);
    if (at && particles[p + 4] > 0) found.push([at[0], at[1], particles[p + 4]]);
  }
  const mass = found.reduce((sum, each) => sum + each[2], 0);
  if (!(mass > 0)) return { centre: middle(region), spread: 0 };
  const centre: Point = [found.reduce((sum, each) => sum + each[0] * each[2], 0) / mass, found.reduce((sum, each) => sum + each[1] * each[2], 0) / mass];
  const spread = Math.sqrt(found.reduce((sum, [x, y, m]) => sum + m * ((x - centre[0]) ** 2 + (y - centre[1]) ** 2), 0) / mass);
  return { centre, spread };
}

/**
 * Carry the gas and particles in a region across by `offset`. The gas where
 * it lands changes places with it, so nothing is made or lost and what flows
 * past keeps flowing. Gas moves by whole cells; the offset actually used is
 * returned. What leaves an open box is lost, and thin still gas is left
 * where it was.
 */
export function move(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], offset: Point): Point {
  const { nx, ny, cellsPerUnit, open } = grid;
  const [di, dj] = [Math.round(offset[0] * cellsPerUnit), Math.round(offset[1] * cellsPerUnit)];
  const used: Point = [di / cellsPerUnit, dj / cellsPerUnit];

  /** The cell `steps` moves on from cell `k`, or -1 off an open box. */
  const shifted = (k: number, steps: number): number => {
    let [i, j] = [((k / 4) % nx) + steps * di, Math.floor(k / 4 / nx) + steps * dj];
    if (!open) [i, j] = [((i % nx) + nx) % nx, ((j % ny) + ny) % ny];
    return i >= 0 && j >= 0 && i < nx && j < ny ? 4 * (j * nx + i) : -1;
  };
  const before = state.slice();
  const lifted = new Set(cellsIn(region, grid).map(({ k }) => k));
  // A region that covers the same cells after the move, or does not move at all, has nothing to carry.
  if (di !== 0 || dj !== 0) {
    let thinnest = -1;
    for (const k of lifted) if (thinnest < 0 || before[k] < before[thinnest]) thinnest = k;
    const heat = thinnest < 0 ? 0 : Math.max(before[thinnest + 3] - (0.5 * (before[thinnest + 1] ** 2 + before[thinnest + 2] ** 2)) / before[thinnest], 0);
    // Cells nothing moves into are emptied first; those the displaced gas goes back to are filled below.
    for (const k of lifted) if (!lifted.has(shifted(k, -1))) state.set([before[thinnest], 0, 0, heat], k);
    for (const k of lifted) {
      const to = shifted(k, 1);
      if (to < 0) continue;
      state.set(before.subarray(k, k + 4), to);
      if (lifted.has(to)) continue;
      // The gas that was there goes back along the move to the cell left empty at the far end.
      let back = k;
      for (let n = 0; n < nx + ny && lifted.has(shifted(back, -1)); n++) back = shifted(back, -1);
      state.set(before.subarray(to, to + 4), back);
    }
  }

  const find = finder(region, grid);
  const [lx, ly] = [nx / cellsPerUnit, ny / cellsPerUnit];
  for (let p = 0; p < particles.length; p += FLOATS) {
    if (!find(particles[p], particles[p + 1])) continue;
    let [x, y] = [particles[p] + used[0], particles[p + 1] + used[1]];
    if (!open) [x, y] = [((x % lx) + lx) % lx, ((y % ly) + ly) % ly];
    else if (x < 0 || y < 0 || x >= lx || y >= ly) particles[p + 4] = 0;
    [particles[p], particles[p + 1]] = [x, y];
  }
  return used;
}

/**
 * Black holes closer than `distance` become one, with their mass and momentum
 * between them, where their masses balance. Returns the particles left, or
 * null when no two were that close.
 */
export function merge(particles: Float32Array<ArrayBuffer>, distance: number): Float32Array<ArrayBuffer> | null {
  const holes: number[] = [];
  for (let p = 0; p < particles.length; p += FLOATS) if (particles[p + 5] === 2 && particles[p + 4] > 0) holes.push(p);
  const gone = new Set<number>();
  for (const a of holes) {
    if (gone.has(a)) continue;
    for (const b of holes) {
      if (b <= a || gone.has(b) || Math.hypot(particles[a] - particles[b], particles[a + 1] - particles[b + 1]) > distance) continue;
      const [ma, mb] = [particles[a + 4], particles[b + 4]];
      for (let k = 0; k < 4; k++) particles[a + k] = (ma * particles[a + k] + mb * particles[b + k]) / (ma + mb);
      particles[a + 4] = ma + mb;
      gone.add(b);
    }
  }
  if (gone.size === 0) return null;
  const left = new Float32Array(particles.length - gone.size * FLOATS);
  let to = 0;
  for (let p = 0; p < particles.length; p += FLOATS) if (!gone.has(p)) left.set(particles.subarray(p, p + FLOATS), to++ * FLOATS);
  return left;
}

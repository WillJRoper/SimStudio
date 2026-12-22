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

/** Whether a point lies inside an outline (even-odd rule). */
export function within(region: Point[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = region.length - 1; i < region.length; j = i++) {
    const [xi, yi] = region[i];
    const [xj, yj] = region[j];
    if (yi > y !== yj > y && x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) inside = !inside;
  }
  return inside;
}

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
 * Carry the gas and particles in a region across by `offset`. What is left
 * behind is still gas like the thinnest that was lifted, which stands for the
 * surroundings: a vacuum there would pull everything round it in.
 * Gas moves by whole cells; the offset actually used is returned.
 * What leaves an open box is lost.
 */
export function move(state: Float32Array, particles: Float32Array, grid: Grid, region: Point[], offset: Point): Point {
  const { nx, ny, cellsPerUnit, open } = grid;
  const [di, dj] = [Math.round(offset[0] * cellsPerUnit), Math.round(offset[1] * cellsPerUnit)];
  const used: Point = [di / cellsPerUnit, dj / cellsPerUnit];

  const lifted = cellsIn(region, grid).map(({ k }) => ({ k, gas: state.slice(k, k + 4) }));
  const thinnest = lifted.reduce((least, each) => (each.gas[0] < least[0] ? each.gas : least), lifted[0]?.gas ?? new Float32Array(4));
  const heat = Math.max(thinnest[3] - (0.5 * (thinnest[1] ** 2 + thinnest[2] ** 2)) / thinnest[0], 0);
  for (const { k } of lifted) state.set([thinnest[0], 0, 0, heat], k);
  for (const { k, gas } of lifted) {
    let [i, j] = [((k / 4) % nx) + di, Math.floor(k / 4 / nx) + dj];
    if (!open) [i, j] = [((i % nx) + nx) % nx, ((j % ny) + ny) % ny];
    if (i >= 0 && j >= 0 && i < nx && j < ny) state.set(gas, 4 * (j * nx + i));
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

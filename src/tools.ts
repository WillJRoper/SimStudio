// What the painting tools put down. Pure: the wiring to the pointer and the GPU is in main.ts.

import { clump, KEPT } from "./sim/scenes";

export const MATERIALS = ["gas", "stars", "dark matter"] as const;
export type Material = (typeof MATERIALS)[number];

export const STAMPS = ["gas cloud", "star cluster", "disc galaxy", "dark halo"] as const;
export type Stamp = (typeof STAMPS)[number];

/** Mass of one painted particle, close to what the scenes use. */
export const PARTICLE_MASS = 5e-5;
/** Most particles one stamp puts down; larger stamps get heavier particles instead. */
const STAMP_LIMIT = 20000;

type Point = [number, number];
/** A particle as the scenes write them: x, y, vx, vy, mass, kind (0 star, 1 dark matter). */
type Row = number[];

const kindOf = (material: Material) => (material === "dark matter" ? 1 : 0);

/** A whole number near `expected`, right on average. */
const roll = (expected: number) => Math.floor(expected + Math.random());

/**
 * Particles at rest scattered evenly under a stroke from `a` to `b`, `mass` in
 * total, each of mass `grain`. More than `most` of them would be needed: they are made heavier instead.
 */
export function scatter(a: Point, b: Point, radius: number, mass: number, material: Material, most = Infinity, grain = PARTICLE_MASS): Row[] {
  const each = Math.max(grain, mass / Math.max(most, 1e-9));
  return Array.from({ length: roll(mass / each) }, () => {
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
 * The bucket's region: cells joined to `start` whose gas density is within a
 * factor of two of its own. `wraps` joins opposite edges, as in a periodic box.
 */
export function flood(state: Float32Array, nx: number, ny: number, start: number, wraps: [boolean, boolean]): number[] {
  const like = (cell: number) => Math.abs(Math.log(state[cell * 4] / state[start * 4])) < Math.LN2;
  const seen = new Uint8Array(nx * ny);
  const found = [start];
  seen[start] = 1;
  for (let k = 0; k < found.length; k++) {
    const x = found[k] % nx;
    const y = (found[k] - x) / nx;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let [i, j] = [x + dx, y + dy];
      if (wraps[0]) i = (i + nx) % nx;
      if (wraps[1]) j = (j + ny) % ny;
      if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
      const cell = j * nx + i;
      if (seen[cell] || !like(cell)) continue;
      seen[cell] = 1;
      found.push(cell);
    }
  }
  return found;
}

/** Set cells of a conserved gas state to a density and temperature, keeping their motion. */
export function fillGas(state: Float32Array, cells: number[], density: number, temperature: number, gamma: number) {
  for (const cell of cells) {
    const k = cell * 4;
    const [vx, vy] = [state[k + 1] / state[k], state[k + 2] / state[k]];
    state.set([density, density * vx, density * vy, density * (temperature / (gamma - 1) + 0.5 * (vx * vx + vy * vy))], k);
  }
}

/**
 * Particles at rest spread evenly through cells, to a surface density. A fill
 * that would take more than a stamp's worth gets heavier particles instead.
 */
export function fillParticles(cells: number[], nx: number, cellsPerUnit: number, density: number, material: Material, grain = PARTICLE_MASS): Row[] {
  const whole = (cells.length * density) / cellsPerUnit ** 2;
  const count = Math.min(STAMP_LIMIT, roll(whole / grain));
  return Array.from({ length: count }, () => {
    const cell = cells[Math.floor(Math.random() * cells.length)];
    return [((cell % nx) + Math.random()) / cellsPerUnit, (Math.floor(cell / nx) + Math.random()) / cellsPerUnit, 0, 0, whole / count, kindOf(material)];
  });
}

/**
 * A stamped clump of particles out to `radius`, `density` at its centre, with
 * the random motion or spin that holds it up under gravity of strength `gravity`.
 * A disc turns anticlockwise unless `clockwise`.
 */
export function stamp(what: Exclude<Stamp, "gas cloud">, centre: Point, radius: number, density: number, gravity: number, clockwise = false, grain = PARTICLE_MASS): Row[] {
  // A cluster is a tight knot; a galaxy and a halo fill the ring.
  const a = radius / (what === "star cluster" ? 5 : 3);
  const whole = density * Math.PI * a * a;
  const count = Math.max(1, Math.min(STAMP_LIMIT, Math.round((KEPT * whole) / grain)));
  const spread = Math.sqrt((gravity * whole) / 2);
  return clump(centre[0], centre[1], a, count, spread, what === "disc galaxy" ? 0.9 : 0).map(([x, y, vx, vy]) => [
    x, y, clockwise ? -vx : vx, clockwise ? -vy : vy, (KEPT * whole) / count, what === "dark halo" ? 1 : 0,
  ]);
}

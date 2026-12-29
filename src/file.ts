/**
 * Saving a simulation to a file and reading one back.
 *
 * A file is JSON, with the gas and the particles packed as base64 text.
 */

import type { Physics } from "./sim/physics";
import type { Edges } from "./edges";
import type { Scale } from "./units";

/** A saved simulation: the grid it was on, its settings, and its gas and particles. */
export interface Saved {
  /** Marks the file as one of ours, and which version of the format it is. */
  simstudio: 1;
  /** Cells across the grid. */
  nx: number;
  /** Cells up the grid. */
  ny: number;
  /** Cells to one world unit of length. */
  cellsPerUnit: number;
  /** Whether the box was open rather than wrapping round. */
  open: boolean;
  /** What the edges do; files from before edges could be chosen say only `open`. */
  edges?: Edges;
  /** The simulation's clock when it was saved. */
  time: number;
  /** The physics settings. */
  physics: Physics;
  /** What the box stood for. */
  scale?: Scale;
  /** The scene it began as, whose colour ranges suit it. */
  scene?: string;
  /** The gas state, four numbers a cell. */
  state: Float32Array<ArrayBuffer>;
  /** The particles, eight numbers each. */
  particles: Float32Array<ArrayBuffer>;
}

/**
 * Pack an array of numbers as base64 text.
 *
 * @param values The numbers to pack.
 *
 * @returns Their bytes, as base64.
 */
const toText = (values: Float32Array) => {
  // Look at the numbers as raw bytes
  const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  let text = "";

  // In pieces: one call with millions of arguments overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

/**
 * Unpack base64 text into an array of numbers.
 *
 * @param text The base64 text.
 *
 * @returns The numbers it held.
 */
const fromText = (text: string) => new Float32Array(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer);

/**
 * A saved simulation as the text of a file.
 *
 * @param saved The simulation to write.
 *
 * @returns The file's text.
 */
export const write = (saved: Saved) => JSON.stringify({ ...saved, state: toText(saved.state), particles: toText(saved.particles) });

/**
 * Read a file's text back.
 *
 * Throws if it is not one of ours.
 *
 * @param text The file's text.
 *
 * @returns The saved simulation.
 */
export function read(text: string): Saved {
  const file = JSON.parse(text);

  // Is this one of ours?
  if (file.simstudio !== 1) throw new Error("not a SimStudio file");

  // Ok, unpack the gas and the particles
  const saved = { ...file, state: fromText(file.state), particles: fromText(file.particles) } as Saved;

  // Lets make sure the gas matches the grid the file says it's on
  if (saved.state.length !== saved.nx * saved.ny * 4) throw new Error("file is damaged");
  return saved;
}

/**
 * Fit a saved simulation to a grid of another size.
 *
 * Gas is taken from the nearest saved cell, and particles are placed at the
 * same share of the way across.
 *
 * @param saved The saved simulation.
 * @param nx Cells across the new grid.
 * @param ny Cells up the new grid.
 * @param cellsPerUnit Cells to one world unit of length on the new grid.
 *
 * @returns The simulation on the new grid (the one given, if it already fits).
 */
export function refit(saved: Saved, nx: number, ny: number, cellsPerUnit: number): Saved {
  // Nothing to do if the grid is already the right size
  if (saved.nx === nx && saved.ny === ny) return saved;

  // TODO: nearest cell, so mass is only roughly kept; average or interpolate if files must move
  // between screens faithfully.
  const state = new Float32Array(nx * ny * 4);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      // Find the saved cell under this cell's centre and copy its four numbers across
      const from = Math.floor(((j + 0.5) / ny) * saved.ny) * saved.nx + Math.floor(((i + 0.5) / nx) * saved.nx);
      state.set(saved.state.subarray(from * 4, from * 4 + 4), (j * nx + i) * 4);
    }
  }

  // Stretch the particle positions by how much the box has changed each way
  const particles = saved.particles.slice();
  const [sx, sy] = [nx / cellsPerUnit / (saved.nx / saved.cellsPerUnit), ny / cellsPerUnit / (saved.ny / saved.cellsPerUnit)];
  for (let p = 0; p < particles.length; p += 8) {
    particles[p] *= sx;
    particles[p + 1] *= sy;
  }
  return { ...saved, nx, ny, cellsPerUnit, state, particles };
}

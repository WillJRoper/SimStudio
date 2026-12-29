// Saving a simulation to a file and reading one back.

import type { Physics } from "./sim/physics";
import type { Edges } from "./edges";
import type { Scale } from "./units";

/** A saved simulation: the grid it was on, its settings, and its gas and particles. */
export interface Saved {
  simstudio: 1;
  nx: number;
  ny: number;
  cellsPerUnit: number;
  open: boolean;
  /** What the edges do; files from before edges could be chosen say only `open`. */
  edges?: Edges;
  time: number;
  physics: Physics;
  /** What the box stood for. */
  scale?: Scale;
  /** The scene it began as, whose colour ranges suit it. */
  scene?: string;
  state: Float32Array<ArrayBuffer>;
  particles: Float32Array<ArrayBuffer>;
}

const toText = (values: Float32Array) => {
  const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  let text = "";
  // In pieces: one call with millions of arguments overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

const fromText = (text: string) => new Float32Array(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer);

/** A saved simulation as the text of a file. */
export const write = (saved: Saved) => JSON.stringify({ ...saved, state: toText(saved.state), particles: toText(saved.particles) });

/** Read a file's text back. Throws if it is not one of ours. */
export function read(text: string): Saved {
  const file = JSON.parse(text);
  if (file.simstudio !== 1) throw new Error("not a SimStudio file");
  const saved = { ...file, state: fromText(file.state), particles: fromText(file.particles) } as Saved;
  if (saved.state.length !== saved.nx * saved.ny * 4) throw new Error("file is damaged");
  return saved;
}

/**
 * Fit a saved simulation to a grid of another size: gas taken from the nearest
 * saved cell, particles placed at the same share of the way across.
 */
export function refit(saved: Saved, nx: number, ny: number, cellsPerUnit: number): Saved {
  if (saved.nx === nx && saved.ny === ny) return saved;
  // ponytail: nearest cell, so mass is only roughly kept; average or interpolate if files must move between screens faithfully.
  const state = new Float32Array(nx * ny * 4);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const from = Math.floor(((j + 0.5) / ny) * saved.ny) * saved.nx + Math.floor(((i + 0.5) / nx) * saved.nx);
      state.set(saved.state.subarray(from * 4, from * 4 + 4), (j * nx + i) * 4);
    }
  }
  const particles = saved.particles.slice();
  const [sx, sy] = [nx / cellsPerUnit / (saved.nx / saved.cellsPerUnit), ny / cellsPerUnit / (saved.ny / saved.cellsPerUnit)];
  for (let p = 0; p < particles.length; p += 8) {
    particles[p] *= sx;
    particles[p + 1] *= sy;
  }
  return { ...saved, nx, ny, cellsPerUnit, state, particles };
}

/**
 * Tests of saving a simulation to a file, reading it back, and fitting it to another grid.
 */

import { expect, test } from "vitest";
import { read, refit, write, type Saved } from "./file";
import { PLAIN } from "./sim/physics";

/** A two-cell simulation with one particle, small enough to check by eye. */
const saved: Saved = {
  simstudio: 1, nx: 2, ny: 1, cellsPerUnit: 2, open: false, time: 0.5, physics: PLAIN,
  state: Float32Array.from([1, 0, 0, 2, 3, 0, 0, 4]),
  particles: Float32Array.from([0.75, 0.25, 0, 0, 1, 0, 0, 0]),
};

/**
 * A file is only any use if what comes back is what went in, and if something that is not a file is
 * turned away.
 */
test("a saved simulation reads back as it was written", () => {
  expect(read(write(saved))).toEqual(saved);
  expect(() => read("{}")).toThrow();
});

/** A file opened on a different screen must still fill the box, with particles in the same places. */
test("refit spreads gas and particles over a finer grid", () => {
  // Double the grid each way: each saved cell becomes two across, and the box stays the same size
  const fitted = refit(saved, 4, 2, 4);
  expect([fitted.state[0], fitted.state[4], fitted.state[8], fitted.state[12]]).toEqual([1, 1, 3, 3]);
  expect(fitted.particles[0]).toBe(0.75);
});

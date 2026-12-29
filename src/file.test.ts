import { expect, test } from "vitest";
import { read, refit, write, type Saved } from "./file";
import { PLAIN } from "./sim/physics";

const saved: Saved = {
  simstudio: 1, nx: 2, ny: 1, cellsPerUnit: 2, open: false, time: 0.5, physics: PLAIN,
  state: Float32Array.from([1, 0, 0, 2, 3, 0, 0, 4]),
  particles: Float32Array.from([0.75, 0.25, 0, 0, 1, 0, 0, 0]),
};

test("a saved simulation reads back as it was written", () => {
  expect(read(write(saved))).toEqual(saved);
  expect(() => read("{}")).toThrow();
});

test("refit spreads gas and particles over a finer grid", () => {
  const fitted = refit(saved, 4, 2, 4);
  expect([fitted.state[0], fitted.state[4], fitted.state[8], fitted.state[12]]).toEqual([1, 1, 3, 3]);
  expect(fitted.particles[0]).toBe(0.75);
});

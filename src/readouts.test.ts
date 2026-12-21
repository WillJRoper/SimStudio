import { expect, test } from "vitest";
import { phase, sums } from "./readouts";

test("sums split mass by kind and energy into motion and heat", () => {
  // One cell: density 2, moving at 3 along x, with heat 5.
  const state = Float32Array.from([2, 6, 0, 9 + 5]);
  const particles = Float32Array.from([0, 0, 1, 0, 4, 0, 0, 0, 0, 0, 0, 0, 7, 1, 0, 0, 0, 0, 0, 0, 3, 2, 0, 0]);
  expect(sums(state, particles, 0.5)).toEqual({ gas: 1, stars: 4, dark: 7, holes: 3, motion: 4.5 + 2, heat: 2.5 });
});

test("phase puts gas in the box for its density and temperature", () => {
  // Density 1, at rest, temperature (gamma - 1) e / rho = 1: the middle of a 7-decade span from 1e-4.
  const boxes = phase(Float32Array.from([1, 0, 0, 1.5]), 5 / 3, 7);
  expect(boxes[4 * 7 + 4]).toBe(1);
});

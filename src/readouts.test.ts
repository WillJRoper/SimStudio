import { expect, test } from "vitest";
import { held, phase, rates, sums } from "./readouts";

test("sums split mass by kind and energy into motion and heat", () => {
  // One cell: density 2, moving at 3 along x, with heat 5.
  const state = Float32Array.from([2, 6, 0, 9 + 5]);
  const particles = Float32Array.from([0, 0, 1, 0, 4, 0, 0, 0, 0, 0, 0, 0, 7, 1, 0, 0, 0, 0, 0, 0, 3, 2, 0, 0]);
  expect(sums(state, particles, 0.5)).toEqual({ gas: 1, stars: 4, formed: 0, dark: 7, holes: 3, motion: 4.5 + 2, heat: 2.5 });
});

test("phase puts gas in the box for its density and temperature", () => {
  // Density 1, at rest, temperature (gamma - 1) e / rho = 1: the middle of a 7-decade span from 1e-4.
  const boxes = phase(Float32Array.from([1, 0, 0, 1.5]), 5 / 3, 7);
  expect(boxes[4 * 7 + 4]).toBe(1);
});

test("a region holds the gas and particles inside it and no more", () => {
  const grid = { nx: 4, ny: 4, cellsPerUnit: 4, wrap: [false, false] as [boolean, boolean] };
  // Still gas of density 2 and pressure 1 everywhere; one star inside the region and one outside.
  const state = new Float32Array(16 * 4);
  for (let k = 0; k < state.length; k += 4) [state[k], state[k + 3]] = [2, 1.5];
  const particles = new Float32Array([0.1, 0.1, 0, 0, 3, 0, 0, 0, 0.9, 0.9, 0, 0, 5, 0, 0, 0]);
  const half = held(state, particles, grid, [[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]], 5 / 3);
  expect(half.area).toBeCloseTo(0.25);
  expect(half.gas).toBeCloseTo(0.5);
  expect(half.stars).toBe(3);
  expect(half.temperature).toBeCloseTo(0.5);
});

test("rates are growth per unit time and never negative", () => {
  const history = [{ time: 0 }, { time: 1 }, { time: 1 }, { time: 3 }];
  const stars = [0, 2, 2, 1];
  expect(rates(history, (i) => stars[i])).toEqual([[1, 2], [3, 0]]);
});

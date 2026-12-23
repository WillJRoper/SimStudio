import { expect, test } from "vitest";
import { disc, kick, merge, move, within, type Point } from "./edit";

const grid = { nx: 8, ny: 8, cellsPerUnit: 8, wrap: [true, true] as [boolean, boolean] };
const gas = () => Float32Array.from({ length: 8 * 8 * 4 }, (_, k) => (k % 4 === 0 ? 1 : k % 4 === 3 ? 2 : 0));
const square: Point[] = [[0.25, 0.25], [0.5, 0.25], [0.5, 0.5], [0.25, 0.5]];
const mass = (state: Float32Array) => state.reduce((sum, v, k) => (k % 4 === 0 ? sum + v : sum), 0);

test("within tells inside from outside", () => {
  expect(within(square, 0.3, 0.3)).toBe(true);
  expect(within(square, 0.6, 0.3)).toBe(false);
  expect(within(disc([0, 0], 1), 0.5, 0.5)).toBe(true);
});

test("kick changes motion but not heat, inside only", () => {
  const state = gas();
  const particles = Float32Array.from([0.3, 0.3, 0, 0, 1, 0, 0, 0, 0.7, 0.7, 0, 0, 1, 0, 0, 0]);
  kick(state, particles, grid, square, () => [2, 0]);
  const k = 4 * (2 * 8 + 2);
  expect([...state.slice(k, k + 4)]).toEqual([1, 2, 0, 4]);
  expect([...state.slice(0, 4)]).toEqual([1, 0, 0, 2]);
  expect([particles[2], particles[10]]).toEqual([2, 0]);
});

test("move carries gas and particles, wrapping round a periodic box", () => {
  const state = gas();
  state[4 * (2 * 8 + 2)] = 5;
  const particles = Float32Array.from([0.3, 0.3, 0, 0, 1, 0, 0, 0]);
  const used = move(state, particles, grid, square, [0.74, 0]);
  expect(used).toEqual([0.75, 0]);
  // The gas above the thinnest in the region goes, or a share of it near the edge, on top of what was there.
  const left = state[4 * (2 * 8 + 2)];
  expect(left).toBeLessThan(5);
  expect(state[4 * (2 * 8 + 0)]).toBeCloseTo(1 + 5 - left, 5);
  expect(particles[0]).toBeCloseTo(0.05);
  // Nothing is gained or lost.
  expect(mass(state)).toBeCloseTo(64 + 4, 3);
});

test("move by less than the region's width loses no gas", () => {
  const state = gas();
  for (let k = 0; k < state.length; k += 4) state[k] = 1 + (k % 7);
  const total = mass(state);
  move(state, new Float32Array(0), grid, square, [0.125, 0.125]);
  expect(mass(state)).toBeCloseTo(total, 4);
});

test("black holes that meet become one with their mass and momentum", () => {
  const holes = new Float32Array([0, 0, 2, 0, 1, 2, 0, 0, 0.1, 0, -1, 0, 3, 2, 0, 0, 5, 5, 0, 0, 1, 2, 0, 0, 0.05, 0, 0, 0, 9, 0, 0, 0]);
  const left = merge(holes, 0.2)!;
  expect(left.length).toBe(24);
  expect([...left.subarray(0, 6)]).toEqual([0.1 * 0.75, 0, -0.25, 0, 4, 2].map(Math.fround));
  expect(merge(left, 0.2)).toBeNull();
});

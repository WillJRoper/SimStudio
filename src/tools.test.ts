import { expect, test } from "vitest";
import { fillGas, flood, scatter, stamp } from "./tools";

// A 4 × 3 grid of thin gas with a dense wall down column 2.
const NX = 4;
const NY = 3;
const state = new Float32Array(NX * NY * 4);
for (let cell = 0; cell < NX * NY; cell++) state.set([cell % NX === 2 ? 50 : 1, 0, 0, 1], cell * 4);

test("the bucket stops at a wall, unless the box wraps round it", () => {
  expect(flood(state, NX, NY, 0, [false, false]).sort((a, b) => a - b)).toEqual([0, 1, 4, 5, 8, 9]);
  expect(flood(state, NX, NY, 0, [true, true])).toHaveLength(9);
  expect(flood(state, NX, NY, 2, [false, false])).toHaveLength(3);
});

test("filled gas takes the new density and temperature and keeps its motion", () => {
  const moving = new Float32Array([2, 4, 0, 10]);
  fillGas(moving, [0], 3, 1.5, 5 / 3);
  expect([...moving]).toEqual([3, 6, 0, 3 * (1.5 / (2 / 3) + 2)].map((v) => expect.closeTo(v, 5)));
});

test("a stamp carries the mass its size and density call for", () => {
  const rows = stamp("star cluster", [0.5, 0.5], 0.09, 100, 1);
  const mass = rows.reduce((sum, row) => sum + row[4], 0);
  expect(mass).toBeCloseTo(0.9 * 100 * Math.PI * 0.018 ** 2, 6);
  expect(rows.every((row) => Math.hypot(row[0] - 0.5, row[1] - 0.5) <= 0.09 + 1e-9)).toBe(true);
});

test("a spray too dense for its limit keeps its mass in fewer, heavier particles", () => {
  const rows = scatter([0, 0], [1, 0], 0.1, 1, "stars", 100);
  expect(rows.length).toBeGreaterThan(90);
  expect(rows.length).toBeLessThan(110);
  expect(rows.reduce((sum, row) => sum + row[4], 0)).toBeCloseTo(rows.length / 100, 6);
});

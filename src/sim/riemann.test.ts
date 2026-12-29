/**
 * Tests of the exact Riemann solver against Sod's shock tube.
 */

import { expect, test } from "vitest";
import { sampleAt, star } from "./riemann";

// Sod's problem; reference values from Toro, "Riemann Solvers and Numerical
// Methods for Fluid Dynamics", test 1.
/** The gas to the left of the membrane. */
const L = { rho: 1, u: 0, p: 1 };
/** The gas to the right of the membrane. */
const R = { rho: 0.125, u: 0, p: 0.1 };
/** The adiabatic index Sod's problem uses. */
const G = 1.4;

/**
 * The pressure and velocity between the waves fix everything else, so they are checked against
 * published values.
 */
test("star state matches the published Sod values", () => {
  const s = star(L, R, G);
  expect(s.p).toBeCloseTo(0.30313, 4);
  expect(s.u).toBeCloseTo(0.92745, 4);
});

/**
 * Each stretch of the solution comes from a different branch of the sampler, and all of them need
 * to be right.
 */
test("sampling returns the right state in each region", () => {
  // Undisturbed left
  expect(sampleAt(L, R, G, -2).rho).toBeCloseTo(1);

  // Left of the contact
  expect(sampleAt(L, R, G, 0.5).rho).toBeCloseTo(0.42632, 4);

  // Behind the shock
  expect(sampleAt(L, R, G, 1.2).rho).toBeCloseTo(0.26557, 4);

  // Undisturbed right
  expect(sampleAt(L, R, G, 2).rho).toBeCloseTo(0.125);
});

/**
 * Nothing in the solver should prefer left over right: swapping the two sides must just flip the
 * answer.
 */
test("mirrored problem gives the mirrored answer", () => {
  // Sample the same place on either side of the mirror
  const a = sampleAt(L, R, G, 0.5);
  const b = sampleAt({ ...R, u: 0 }, { ...L, u: 0 }, G, -0.5);
  expect(b.rho).toBeCloseTo(a.rho);
  expect(b.u).toBeCloseTo(-a.u);
});

import { expect, test } from "vitest";
import { sampleAt, star } from "./riemann";

// Sod's problem; reference values from Toro, "Riemann Solvers and Numerical
// Methods for Fluid Dynamics", test 1.
const L = { rho: 1, u: 0, p: 1 };
const R = { rho: 0.125, u: 0, p: 0.1 };
const G = 1.4;

test("star state matches the published Sod values", () => {
  const s = star(L, R, G);
  expect(s.p).toBeCloseTo(0.30313, 4);
  expect(s.u).toBeCloseTo(0.92745, 4);
});

test("sampling returns the right state in each region", () => {
  expect(sampleAt(L, R, G, -2).rho).toBeCloseTo(1); // undisturbed left
  expect(sampleAt(L, R, G, 0.5).rho).toBeCloseTo(0.42632, 4); // left of the contact
  expect(sampleAt(L, R, G, 1.2).rho).toBeCloseTo(0.26557, 4); // behind the shock
  expect(sampleAt(L, R, G, 2).rho).toBeCloseTo(0.125); // undisturbed right
});

test("mirrored problem gives the mirrored answer", () => {
  const a = sampleAt(L, R, G, 0.5);
  const b = sampleAt({ ...R, u: 0 }, { ...L, u: 0 }, G, -0.5);
  expect(b.rho).toBeCloseTo(a.rho);
  expect(b.u).toBeCloseTo(-a.u);
});

/**
 * Checks of the gas solver that need a real GPU, so they run in the browser.
 * Open the app with `?check` on the address to run them.
 */
import type { Gpu } from "../gpu";
import { GasSim } from "./gas";
import { sampleAt } from "./riemann";
import { sample, SCENES, type Scene } from "./scenes";

export interface CheckResult {
  name: string;
  value: number;
  limit: number;
  pass: boolean;
}

const N = 512;

const result = (name: string, value: number, limit: number): CheckResult => ({ name, value, limit, pass: value < limit });

/** Mean absolute density error against the exact shock tube solution, along x or y. */
async function shockTube(sim: GasSim, along: "x" | "y"): Promise<CheckResult> {
  const tube = SCENES.find((s) => s.name === "shock tube")!;
  const scene: Scene = along === "x" ? tube : { ...tube, at: (x, y, box) => tube.at(y, x, box) };
  const tEnd = 0.1;
  sim.setState(sample(scene, N, N, N), scene.gamma);
  sim.runUntil(tEnd);
  // Far more steps than needed: the clock stops itself at tEnd.
  for (let i = 0; i < 8; i++) sim.step(100);
  const state = await sim.readState();

  const n = N;
  const left = { rho: 1, u: 0, p: 1 };
  const right = { rho: 0.125, u: 0, p: 0.1 };
  let error = 0;
  let count = 0;
  // Compare the half of the box around the discontinuity at 0.75, along the middle row or column.
  for (let k = n / 2; k < n; k++) {
    const cell = along === "x" ? (n / 2) * n + k : k * n + n / 2;
    const exact = sampleAt(left, right, scene.gamma, ((k + 0.5) / n - 0.75) / tEnd).rho;
    error += Math.abs(state[cell * 4] - exact);
    count++;
  }
  return result(`shock tube along ${along}: mean density error`, error / count, 0.01);
}

/** Relative change in total mass over a few hundred steps of the shear layer. */
async function massConservation(sim: GasSim): Promise<CheckResult> {
  const scene = SCENES.find((s) => s.name === "shear layer")!;
  const total = (state: Float32Array) => {
    let sum = 0;
    for (let k = 0; k < state.length; k += 4) sum += state[k];
    return sum;
  };
  sim.setState(sample(scene, N, N, N), scene.gamma);
  const before = total(await sim.readState());
  sim.step(300);
  const after = total(await sim.readState());
  return result("shear layer: relative mass change over 300 steps", Math.abs(after - before) / before, 1e-5);
}

/** Run every check on a square box of its own. */
export async function runChecks(gpu: Gpu): Promise<CheckResult[]> {
  const sim = new GasSim(gpu, N, N, N);
  const results = [await shockTube(sim, "x"), await shockTube(sim, "y"), await massConservation(sim)];
  sim.destroy();
  return results;
}

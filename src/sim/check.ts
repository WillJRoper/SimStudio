/**
 * Checks of the solvers that need a real GPU, so they run in the browser.
 * Open the app with `?check` on the address to run them.
 */
import type { Gpu } from "../gpu";
import { GasSim } from "./gas";
import { PLAIN, tuned } from "./physics";
import { sampleAt } from "./riemann";
import { PARTICLE_FLOATS } from "./gravity";
import { disc, sample, SCENES, type Scene } from "./scenes";

/** What one check found. */
export interface CheckResult {
  /** What was measured. */
  name: string;
  /** The measurement. */
  value: number;
  /** What it must stay below. */
  limit: number;
  /** Whether it did. */
  pass: boolean;
}

/** Cells along each side of the box the checks run in. */
const N = 512;

/**
 * Make a result, passing if the value is below its limit.
 *
 * @param name What was measured.
 * @param value The measurement.
 * @param limit What it must stay below.
 *
 * @returns The result.
 */
const result = (name: string, value: number, limit: number): CheckResult => ({ name, value, limit, pass: value < limit });

/** A plain periodic box of gas to build test set-ups on. */
const PERIODIC = SCENES.find((s) => s.name === "shear layer")!;

/**
 * Measure the mean absolute density error against the exact shock tube solution, along x or y.
 *
 * @param sim The simulation to run it in.
 * @param along The direction the tube lies in.
 *
 * @returns The check's result.
 */
async function shockTube(sim: GasSim, along: "x" | "y"): Promise<CheckResult> {
  // Take the shock tube scene, turned on its side if we want it along y
  const tube = SCENES.find((s) => s.name === "shock tube")!;
  const scene: Scene = along === "x" ? tube : { ...tube, at: (x, y, box) => tube.at(y, x, box) };
  const tEnd = 0.1;
  sim.setState(sample(scene, N, N, N));
  sim.runUntil(tEnd);

  // Far more steps than needed: the clock stops itself at tEnd
  for (let i = 0; i < 8; i++) sim.step(100);
  const state = await sim.readState();

  // The two states of Sod's tube
  const n = N;
  const left = { rho: 1, u: 0, p: 1 };
  const right = { rho: 0.125, u: 0, p: 0.1 };
  let error = 0;
  let count = 0;

  // Compare the half of the box around the discontinuity at 0.75, along the middle row or column
  for (let k = n / 2; k < n; k++) {
    const cell = along === "x" ? (n / 2) * n + k : k * n + n / 2;
    const exact = sampleAt(left, right, scene.gamma, ((k + 0.5) / n - 0.75) / tEnd).rho;
    error += Math.abs(state[cell * 4] - exact);
    count++;
  }
  return result(`shock tube along ${along}: mean density error`, error / count, 0.01);
}

/**
 * Measure the relative change in total mass over a few hundred steps of the shear layer.
 *
 * @param sim The simulation to run it in.
 *
 * @returns The check's result.
 */
async function massConservation(sim: GasSim): Promise<CheckResult> {
  const scene = SCENES.find((s) => s.name === "shear layer")!;

  /**
   * Add up the density in every cell.
   *
   * @param state The gas state, four values a cell.
   *
   * @returns The sum.
   */
  const total = (state: Float32Array) => {
    let sum = 0;
    for (let k = 0; k < state.length; k += 4) sum += state[k];
    return sum;
  };

  // Weigh the gas, run it and weigh it again
  sim.setState(sample(scene, N, N, N));
  const before = total(await sim.readState());
  sim.step(300);
  const after = total(await sim.readState());
  return result("shear layer: relative mass change over 300 steps", Math.abs(after - before) / before, 1e-5);
}

/**
 * Measure the largest error in the potential of a single density wave, as a fraction of its amplitude.
 *
 * @param sim The simulation to run it in.
 *
 * @returns The check's result.
 */
async function poisson(sim: GasSim): Promise<CheckResult> {
  // With 4 pi G = 1, density 1 + a cos(kx) has potential -a cos(kx) / k^2
  const k = 6 * Math.PI;
  const amplitude = 0.5;
  const scene: Scene = { ...PERIODIC, gravity: 1 / (4 * Math.PI), at: (x) => [1 + amplitude * Math.cos(k * x), 0, 0, 1] };

  // Setting the state solves for the potential, so we can read it straight back
  sim.setState(sample(scene, N, N, N));
  const phi = await sim.readBuffer(sim.gravity.phi, N * N);

  // The solution is only fixed up to a constant, so compare with the mean removed
  const mean = phi.reduce((a, b) => a + b, 0) / phi.length;
  let worst = 0;

  // Every cell along a scattering of rows is enough: the wave is the same on all of them
  for (let j = 0; j < N; j += 37) {
    for (let i = 0; i < N; i++) {
      const exact = (-amplitude * Math.cos((k * (i + 0.5)) / N)) / (k * k);
      worst = Math.max(worst, Math.abs(phi[j * N + i] - mean - exact));
    }
  }
  return result("gravity: potential of a density wave, error over amplitude", worst / (amplitude / (k * k)), 0.01);
}

/**
 * Measure the potential difference between two distances from an isolated blob, against the exact logarithm.
 *
 * @param sim The simulation to run it in.
 *
 * @returns The check's result.
 */
async function isolated(sim: GasSim): Promise<CheckResult> {
  const width = 0.02;

  /**
   * Work out the density of the blob at a point: a narrow bell at the centre of the box.
   *
   * @param x Where across the box.
   * @param y Where down the box.
   *
   * @returns The density there.
   */
  const blob = (x: number, y: number) => 50 * Math.exp(-((x - 0.5) ** 2 + (y - 0.5) ** 2) / (2 * width * width));

  // The blob alone in an open box, with next to nothing around it
  const scene: Scene = { ...PERIODIC, open: true, gravity: 1 / (4 * Math.PI), at: (x, y) => [1e-6 + blob(x, y), 0, 0, 1] };
  sim.setState(sample(scene, N, N, N));
  const phi = await sim.readBuffer(sim.gravity.phi, N * N);

  // With 4 pi G = 1, outside a round mass M the potential is M ln(r) / 2 pi
  const mass = 50 * 2 * Math.PI * width * width;

  // Two cells on a row just above the centre, and their true distances from it
  const row = N / 2;

  /**
   * Work out how far a cell on that row is from the centre of the box.
   *
   * @param i The cell's place along the row.
   *
   * @returns The distance.
   */
  const radius = (i: number) => Math.hypot((i + 0.5) / N - 0.5, (row + 0.5) / N - 0.5);
  const [near, far] = [Math.round(0.6 * N), Math.round(0.8 * N)];

  // Compare the drop in potential between them with the exact one
  const exact = (mass / (2 * Math.PI)) * Math.log(radius(far) / radius(near));
  const drop = phi[row * N + far] - phi[row * N + near];
  return result("gravity: isolated blob, error in potential drop from r = 0.1 to 0.3", Math.abs(drop - exact) / exact, 0.01);
}

/**
 * Work out the kinetic and potential energy of the particles, from the potential on the grid.
 *
 * @param sim The simulation holding the particles.
 *
 * @returns The kinetic energy, and the kinetic and potential energy together.
 */
async function energy(sim: GasSim): Promise<{ kinetic: number; total: number }> {
  // Read back the painted particles and the potential
  const count = sim.gravity.count;
  const p = await sim.readBuffer(sim.gravity.particles, count * PARTICLE_FLOATS);
  const phi = await sim.readBuffer(sim.gravity.phi, N * N);

  /**
   * Look up the potential in a cell, going round the back for one off the grid.
   *
   * @param i The cell's column.
   * @param j The cell's row.
   *
   * @returns The potential there.
   */
  const at = (i: number, j: number) => phi[(((j % N) + N) % N) * N + (((i % N) + N) % N)];

  let kinetic = 0;
  let potential = 0;
  for (let k = 0; k < p.length; k += PARTICLE_FLOATS) {
    const [x, y, vx, vy, m] = p.subarray(k, k + 5);
    kinetic += 0.5 * m * (vx * vx + vy * vy);

    // The potential at the particle, weighted as the solver weights it
    const gx = x * N - 0.5;
    const gy = y * N - 0.5;
    const i = Math.floor(gx);
    const j = Math.floor(gy);
    const fx = gx - i;
    const fy = gy - j;
    const here = (1 - fx) * (1 - fy) * at(i, j) + fx * (1 - fy) * at(i + 1, j) + (1 - fx) * fy * at(i, j + 1) + fx * fy * at(i + 1, j + 1);

    // Half of it, so each pair of particles is counted once
    potential += 0.5 * m * here;
  }
  return { kinetic, total: kinetic + potential };
}

/**
 * Measure the change in the total energy of collapsing stars in an open box, as a fraction of the
 * kinetic energy they gain.
 *
 * @param sim The simulation to run it in.
 *
 * @returns The check's result.
 */
async function energyDrift(sim: GasSim): Promise<CheckResult> {
  const stars = SCENES.find((s) => s.name === "cold star cluster")!;

  // Almost no gas, so the stars keep their energy to themselves, and a disc
  // small enough that none are flung out through the open edges.
  const count = 20000;
  const scene: Scene = {
    ...stars,
    at: () => [1e-4, 0, 0, 1e-4],
    particles: () => disc(0.5, 0.5, 0.1, count).map(([x, y]) => [x, y, 0, 0, 1 / count, 0]),
  };

  // Take the energy at the start, let the stars fall in and take it again
  sim.setState(sample(scene, N, N, N));
  const before = await energy(sim);
  sim.runUntil(0.3);
  for (let i = 0; i < 20; i++) sim.step(100);
  const after = await energy(sim);
  return result("cold star cluster: energy change over kinetic energy gained", Math.abs(after.total - before.total) / after.kinetic, 0.05);
}

/**
 * Measure the change in the mass of gas and particles together while a cloud collapses,
 * cools, and turns into stars that heat it.
 *
 * Fails if nothing formed.
 *
 * @param sim The simulation to run it in.
 *
 * @returns The check's result.
 */
async function starFormation(sim: GasSim): Promise<CheckResult> {
  // A dense blob in a periodic box of thinner gas, all of it cold
  const scene: Scene = {
    ...PERIODIC,
    gravity: 1,
    at: (x, y) => {
      const rho = 1 + 30 * Math.exp(-((x - 0.5) ** 2 + (y - 0.5) ** 2) / (2 * 0.04 ** 2));
      return [rho, 0, 0, 0.02 * rho];
    },
  };

  /**
   * Weigh the gas and the particles together.
   *
   * @returns Their mass, and how many particles there are.
   */
  const mass = async () => {
    const gas = await sim.readState();
    const particles = await sim.readParticles();
    let sum = 0;

    // The gas holds densities, so each cell counts for its area
    for (let k = 0; k < gas.length; k += 4) sum += gas[k] / (N * N);
    for (let k = 4; k < particles.length; k += PARTICLE_FLOATS) sum += particles[k];
    return { sum, formed: particles.length / PARTICLE_FLOATS };
  };

  // Switch on everything that makes stars and has them heat and push the gas
  sim.setState(sample(scene, N, N, N));
  sim.setPhysics(tuned(PLAIN, { gas: { gamma: scene.gamma }, gravity: { on: true }, cooling: { on: true }, starFormation: { on: true, efficiency: 0.5 }, feedback: { starHeat: true, starKick: true } }));
  const before = await mass();
  sim.runUntil(0.25);
  for (let i = 0; i < 12; i++) {
    sim.step(100);

    // Looking is what lets the gas go on making particles
    await sim.readClock();
  }
  const after = await mass();

  // No stars at all counts as a failure, whatever the mass did
  const change = after.formed > 0 ? Math.abs(after.sum - before.sum) / before.sum : 1;
  return result(`star formation: relative mass change with ${after.formed} stars formed`, change, 1e-4);
}

/**
 * Run every check on a square box of its own.
 *
 * @param gpu The device to run them on.
 *
 * @returns The result of each check, in the order they ran.
 */
export async function runChecks(gpu: Gpu): Promise<CheckResult[]> {
  // One simulation does for all of them, each check setting its own state
  const sim = new GasSim(gpu, N, N, N);
  const results = [
    await shockTube(sim, "x"),
    await shockTube(sim, "y"),
    await massConservation(sim),
    await poisson(sim),
    await isolated(sim),
    await energyDrift(sim),
    await starFormation(sim),
  ];
  sim.destroy();
  return results;
}

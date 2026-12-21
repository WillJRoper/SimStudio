// Numbers read off a moment of the simulation, for the readouts panel.

/** Totals over the box: mass of each kind, and the energy of motion and of heat. */
export interface Sums {
  gas: number;
  stars: number;
  dark: number;
  holes: number;
  motion: number;
  heat: number;
}

/** Add up a gas state and its particles. `cell` is the area of one grid cell. */
export function sums(state: Float32Array, particles: Float32Array, cell: number): Sums {
  const out = { gas: 0, stars: 0, dark: 0, holes: 0, motion: 0, heat: 0 };
  for (let k = 0; k < state.length; k += 4) {
    const moving = (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / state[k];
    out.gas += state[k] * cell;
    out.motion += moving * cell;
    out.heat += Math.max(state[k + 3] - moving, 0) * cell;
  }
  for (let p = 0; p < particles.length; p += 8) {
    const mass = particles[p + 4];
    out[particles[p + 5] === 1 ? "dark" : particles[p + 5] === 2 ? "holes" : "stars"] += mass;
    out.motion += 0.5 * mass * (particles[p + 2] ** 2 + particles[p + 3] ** 2);
  }
  return out;
}

/** Decades of density and of temperature the phase diagram spans: [lowest, highest] exponents. */
export const PHASE = { density: [-4, 3], temperature: [-4, 3] } as const;

/**
 * How the gas is spread over density and temperature: mass in each of
 * `bins` × `bins` boxes, density along a row, temperature up the rows.
 */
export function phase(state: Float32Array, gamma: number, bins: number): Float32Array {
  const out = new Float32Array(bins * bins);
  const place = (value: number, [lo, hi]: readonly [number, number]) =>
    Math.min(bins - 1, Math.max(0, Math.floor(((Math.log10(Math.max(value, 1e-30)) - lo) / (hi - lo)) * bins)));
  for (let k = 0; k < state.length; k += 4) {
    const rho = state[k];
    const temperature = ((gamma - 1) * (state[k + 3] - (0.5 * (state[k + 1] ** 2 + state[k + 2] ** 2)) / rho)) / rho;
    out[place(temperature, PHASE.temperature) * bins + place(rho, PHASE.density)] += rho;
  }
  return out;
}

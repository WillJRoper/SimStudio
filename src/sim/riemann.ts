/**
 * Exact solution of the 1D Riemann problem for an ideal gas (Toro's method).
 *
 * Used only to check the solver against a shock tube.
 */

/** The gas on one side of the discontinuity, or at a point of the solution. */
export interface State {
  /** Density. */
  rho: number;
  /** Velocity. */
  u: number;
  /** Pressure. */
  p: number;
}

/**
 * Find the pressure and velocity between the two outer waves.
 *
 * @param l The state on the left.
 * @param r The state on the right.
 * @param g The adiabatic index.
 *
 * @returns The pressure and velocity of the star region.
 */
export function star(l: State, r: State, g: number): { p: number; u: number } {
  // Sound speeds either side
  const cl = Math.sqrt((g * l.p) / l.rho);
  const cr = Math.sqrt((g * r.p) / r.rho);

  /**
   * Evaluate the mass flux function for one side and its derivative with respect to p.
   *
   * @param p The trial pressure between the waves.
   * @param s The state on that side.
   * @param c The sound speed on that side.
   *
   * @returns The function, then its derivative.
   */
  const side = (p: number, s: State, c: number): [number, number] => {
    // Is the trial pressure above this side's? Then the wave is a shock
    if (p > s.p) {
      const a = 2 / ((g + 1) * s.rho);
      const b = ((g - 1) / (g + 1)) * s.p;
      const root = Math.sqrt(a / (p + b));
      return [(p - s.p) * root, root * (1 - (p - s.p) / (2 * (p + b)))];
    }

    // If not, it's a rarefaction
    const ratio = p / s.p;
    return [((2 * c) / (g - 1)) * (ratio ** ((g - 1) / (2 * g)) - 1), ratio ** (-(g + 1) / (2 * g)) / (s.rho * c)];
  };

  // Start from the mean pressure and close in on the root by Newton's method, never letting
  // the pressure go below a small floor
  let p = Math.max(1e-8, 0.5 * (l.p + r.p));
  for (let i = 0; i < 50; i++) {
    const [fl, dl] = side(p, l, cl);
    const [fr, dr] = side(p, r, cr);
    const next = Math.max(1e-8, p - (fl + fr + r.u - l.u) / (dl + dr));

    // Has it stopped moving? Then we're done
    const done = Math.abs(next - p) < 1e-12 * (next + p);
    p = next;
    if (done) break;
  }

  // The velocity follows from the pressure
  const [fl] = side(p, l, cl);
  const [fr] = side(p, r, cr);
  return { p, u: 0.5 * (l.u + r.u) + 0.5 * (fr - fl) };
}

/**
 * Sample the solution at position/time ratio `xi = x / t` for a discontinuity at x = 0, t = 0.
 *
 * @param l The state on the left to begin with.
 * @param r The state on the right to begin with.
 * @param g The adiabatic index.
 * @param xi The ratio x / t to sample at.
 *
 * @returns The state there.
 */
export function sampleAt(l: State, r: State, g: number, xi: number): State {
  const { p: ps, u: us } = star(l, r, g);

  // Solve the left-hand problem; the right-hand one is its mirror image
  const mirrored = xi > us;
  const s = mirrored ? { ...r, u: -r.u } : l;
  const x = mirrored ? -xi : xi;
  const ustar = mirrored ? -us : us;
  const c = Math.sqrt((g * s.p) / s.rho);

  /**
   * Turn a state of the left-hand problem back round if we mirrored.
   *
   * @param out The state as the left-hand problem has it.
   *
   * @returns The state as the real problem has it.
   */
  const flip = (out: State): State => (mirrored ? { ...out, u: -out.u } : out);

  // Is the pressure between the waves above this side's?
  if (ps > s.p) {
    // Shock
    const ratio = ps / s.p;
    const speed = s.u - c * Math.sqrt(((g + 1) / (2 * g)) * ratio + (g - 1) / (2 * g));

    // Ahead of the shock the gas is as it was; behind it, squeezed and moving with the contact
    if (x < speed) return flip(s);
    const k = (g - 1) / (g + 1);
    return flip({ rho: (s.rho * (ratio + k)) / (k * ratio + 1), u: ustar, p: ps });
  }

  // Rarefaction fan
  const head = s.u - c;
  const cstar = c * (ps / s.p) ** ((g - 1) / (2 * g));

  // Ahead of the fan's head the gas is as it was, and behind its tail it has done expanding
  if (x < head) return flip(s);
  if (x > ustar - cstar) return flip({ rho: s.rho * (ps / s.p) ** (1 / g), u: ustar, p: ps });

  // Otherwise we are inside the fan
  const f = 2 / (g + 1) + ((g - 1) / ((g + 1) * c)) * (s.u - x);
  return flip({ rho: s.rho * f ** (2 / (g - 1)), u: (2 / (g + 1)) * (c + ((g - 1) / 2) * s.u + x), p: s.p * f ** ((2 * g) / (g - 1)) });
}

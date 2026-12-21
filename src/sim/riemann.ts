/**
 * Exact solution of the 1D Riemann problem for an ideal gas (Toro's method).
 *
 * Used only to check the solver against a shock tube.
 */

export interface State {
  rho: number;
  u: number;
  p: number;
}

/** Pressure and velocity between the two outer waves. */
export function star(l: State, r: State, g: number): { p: number; u: number } {
  const cl = Math.sqrt((g * l.p) / l.rho);
  const cr = Math.sqrt((g * r.p) / r.rho);

  // Mass flux function for one side and its derivative with respect to p.
  const side = (p: number, s: State, c: number): [number, number] => {
    if (p > s.p) {
      const a = 2 / ((g + 1) * s.rho);
      const b = ((g - 1) / (g + 1)) * s.p;
      const root = Math.sqrt(a / (p + b));
      return [(p - s.p) * root, root * (1 - (p - s.p) / (2 * (p + b)))];
    }
    const ratio = p / s.p;
    return [((2 * c) / (g - 1)) * (ratio ** ((g - 1) / (2 * g)) - 1), ratio ** (-(g + 1) / (2 * g)) / (s.rho * c)];
  };

  let p = Math.max(1e-8, 0.5 * (l.p + r.p));
  for (let i = 0; i < 50; i++) {
    const [fl, dl] = side(p, l, cl);
    const [fr, dr] = side(p, r, cr);
    const next = Math.max(1e-8, p - (fl + fr + r.u - l.u) / (dl + dr));
    const done = Math.abs(next - p) < 1e-12 * (next + p);
    p = next;
    if (done) break;
  }
  const [fl] = side(p, l, cl);
  const [fr] = side(p, r, cr);
  return { p, u: 0.5 * (l.u + r.u) + 0.5 * (fr - fl) };
}

/** The state at position/time ratio `xi = x / t` for a discontinuity at x = 0, t = 0. */
export function sampleAt(l: State, r: State, g: number, xi: number): State {
  const { p: ps, u: us } = star(l, r, g);
  // Solve the left-hand problem; the right-hand one is its mirror image.
  const mirrored = xi > us;
  const s = mirrored ? { ...r, u: -r.u } : l;
  const x = mirrored ? -xi : xi;
  const ustar = mirrored ? -us : us;
  const c = Math.sqrt((g * s.p) / s.rho);
  const flip = (out: State): State => (mirrored ? { ...out, u: -out.u } : out);

  if (ps > s.p) {
    // Shock.
    const ratio = ps / s.p;
    const speed = s.u - c * Math.sqrt(((g + 1) / (2 * g)) * ratio + (g - 1) / (2 * g));
    if (x < speed) return flip(s);
    const k = (g - 1) / (g + 1);
    return flip({ rho: (s.rho * (ratio + k)) / (k * ratio + 1), u: ustar, p: ps });
  }
  // Rarefaction fan.
  const head = s.u - c;
  const cstar = c * (ps / s.p) ** ((g - 1) / (2 * g));
  if (x < head) return flip(s);
  if (x > ustar - cstar) return flip({ rho: s.rho * (ps / s.p) ** (1 / g), u: ustar, p: ps });
  const f = 2 / (g + 1) + ((g - 1) / ((g + 1) * c)) * (s.u - x);
  return flip({ rho: s.rho * f ** (2 / (g - 1)), u: (2 / (g + 1)) * (c + ((g - 1) / 2) * s.u + x), p: s.p * f ** ((2 * g) / (g - 1)) });
}

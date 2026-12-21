// Shared by every simulation pass. Gas state is conserved: (density, x momentum, y momentum, energy).

struct Params {
  dt: f32,          // time step chosen by the clock pass
  time: f32,        // simulation time so far
  gamma: f32,       // adiabatic index
  cfl: f32,         // Courant factor
  tEnd: f32,        // steps stop advancing once time reaches this
  n: f32,           // grid cells per unit length
  dtPrev: f32,      // the time step before this one
  gravity: f32,     // 4 pi G; zero switches gravity off
  meanDensity: f32, // mean density of gas and particles together
  count: f32,       // particles in use
  nx: f32,          // grid cells across
  ny: f32,          // grid cells down
  open: f32,        // 1 for open edges, 0 for a periodic box
};

const RHO_FLOOR = 1e-6;
const P_FLOOR = 1e-8;

// Conserved state to primitive (density, vx, vy, pressure).
fn toPrim(u: vec4f, gamma: f32) -> vec4f {
  let rho = max(u.x, RHO_FLOOR);
  let v = u.yz / rho;
  let p = max((gamma - 1.0) * (u.w - 0.5 * rho * dot(v, v)), P_FLOOR);
  return vec4f(rho, v, p);
}

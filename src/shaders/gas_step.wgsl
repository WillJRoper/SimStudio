// One time step of the Euler equations on a grid of square cells. The edges
// either wrap around or let gas flow out freely.
//
// Second order in space and time (MUSCL-Hancock): limited slopes in the
// primitive variables, a half-step predictor, then a Riemann flux at each face.
// Gravity is a kick applied to the state as it is read: the second half of the
// last step's kick and the first half of this one, both from the current potential.

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<storage, read> phi: array<f32>;

struct Cell {
  w: vec4f,  // primitive state advanced half a step
  sx: vec4f, // limited difference across the cell in x
  sy: vec4f, // limited difference across the cell in y
  jump: f32, // largest fractional pressure step to a neighbour; large in a shock
};

// Pressure steps above this mark a shock.
const SHOCK = 0.5;
// Density or pressure steps above this mark a cliff.
const CLIFF = 8.0;

// The cell that stands in for `c` when it lies off the grid.
fn inGrid(c: vec2i) -> vec2i {
  let n = vec2i(textureDimensions(src));
  if (params.open > 0.0) { return clamp(c, vec2i(0), n - 1); }
  return ((c % n) + n) % n;
}

fn phiAt(c: vec2i) -> f32 {
  let w = inGrid(c);
  return phi[w.y * i32(textureDimensions(src).x) + w.x];
}

// Conserved state of a cell with the pending gravity kick applied.
fn stateAt(cell: vec2i) -> vec4f {
  let c = inGrid(cell);
  var u = textureLoad(src, c, 0);
  // Beyond an open edge is a copy of the edge cell, so gas leaves freely. If that
  // copy would flow back in, mirror its motion instead, like a wall: nothing
  // enters, and gas pulled away from the edge simply thins out behind it.
  let outward = vec2f(cell - c);
  if (params.open > 0.0 && dot(u.yz, outward) < 0.0) {
    u = vec4f(u.x, u.yz * (1.0 - 2.0 * abs(sign(outward))), u.w);
  }
  if (params.gravity == 0.0) { return u; }
  let pull = -0.5 * params.n * vec2f(
    phiAt(c + vec2i(1, 0)) - phiAt(c - vec2i(1, 0)),
    phiAt(c + vec2i(0, 1)) - phiAt(c - vec2i(0, 1)),
  );
  let tau = 0.5 * (params.dtPrev + params.dt);
  let work = tau * dot(u.yz, pull) + 0.5 * tau * tau * u.x * dot(pull, pull);
  return vec4f(u.x, u.yz + tau * u.x * pull, u.w + work);
}

fn load(c: vec2i) -> vec4f {
  return toPrim(stateAt(c), params.gamma);
}

// Monotonised central limiter: zero at extrema, otherwise the smallest of
// twice either one-sided difference and the centred difference.
fn limit(a: vec4f, b: vec4f) -> vec4f {
  let s = sign(a) * min(min(2.0 * abs(a), 2.0 * abs(b)), 0.5 * abs(a + b));
  return select(vec4f(0.0), s, a * b > vec4f(0.0));
}

fn floors(w: vec4f) -> vec4f {
  return vec4f(max(w.x, RHO_FLOOR), w.yz, max(w.w, P_FLOOR));
}

fn cell(c: vec2i) -> Cell {
  let w = load(c);
  let x0 = load(c - vec2i(1, 0));
  let x1 = load(c + vec2i(1, 0));
  let y0 = load(c - vec2i(0, 1));
  let y1 = load(c + vec2i(0, 1));
  var sx = limit(w - x0, x1 - w);
  var sy = limit(w - y0, y1 - w);
  let high = max(max(x0.w, x1.w), max(y0.w, y1.w));
  let low = min(min(x0.w, x1.w), min(y0.w, y1.w));
  let jump = max(high - w.w, w.w - low) / min(low, w.w);

  // At a cliff, where a neighbour is many times denser or at many times the
  // pressure, sloped cells can overshoot into negative density. Flat cells
  // cannot, so there the scheme drops to first order.
  let dense = max(max(x0.x, x1.x), max(y0.x, y1.x));
  let thin = min(min(x0.x, x1.x), min(y0.x, y1.x));
  if (max(jump, max(dense - w.x, w.x - thin) / min(thin, w.x)) > CLIFF) {
    sx = vec4f(0.0);
    sy = vec4f(0.0);
  }

  // Primitive-form Euler equations, with cell differences standing in for gradients.
  let g = params.gamma;
  let ddt = vec4f(
    -(w.y * sx.x + w.x * sx.y) - (w.z * sy.x + w.x * sy.z),
    -(w.y * sx.y + sx.w / w.x) - w.z * sy.y,
    -w.y * sx.z - (w.z * sy.z + sy.w / w.x),
    -(w.y * sx.w + g * w.w * sx.y) - (w.z * sy.w + g * w.w * sy.z),
  );
  let half = 0.5 * params.dt * params.n;
  return Cell(floors(w + half * ddt), sx, sy, jump);
}

fn conserved(w: vec4f) -> vec4f {
  return vec4f(w.x, w.x * w.y, w.x * w.z, w.w / (params.gamma - 1.0) + 0.5 * w.x * dot(w.yz, w.yz));
}

// Flux through a face whose normal is x. States are (density, normal
// velocity, transverse velocity, pressure); the flux is in the same order.
//
// Normally HLLC, which keeps contacts and shear layers sharp. Beside a shock
// (`rough`) it falls back to HLL, which smears them: a shock lying along the
// grid is unstable to ripples across it under HLLC, and that smearing damps them.
fn riemann(l: vec4f, r: vec4f, rough: bool) -> vec4f {
  let g = params.gamma;
  let cl = sqrt(g * l.w / l.x);
  let cr = sqrt(g * r.w / r.x);
  let sl = min(l.y - cl, r.y - cr);
  let sr = max(l.y + cl, r.y + cr);

  let ul = conserved(l);
  let ur = conserved(r);
  let fl = vec4f(ul.y, ul.y * l.y + l.w, ul.z * l.y, (ul.w + l.w) * l.y);
  let fr = vec4f(ur.y, ur.y * r.y + r.w, ur.z * r.y, (ur.w + r.w) * r.y);
  if (sl >= 0.0) { return fl; }
  if (sr <= 0.0) { return fr; }
  if (rough) { return (sr * fl - sl * fr + sl * sr * (ur - ul)) / (sr - sl); }

  // Speed of the contact between the two star states.
  let ml = l.x * (sl - l.y);
  let mr = r.x * (sr - r.y);
  let star = (r.w - l.w + ml * l.y - mr * r.y) / (ml - mr);

  if (star >= 0.0) {
    let k = ml / (sl - star);
    let us = k * vec4f(1.0, star, l.z, ul.w / l.x + (star - l.y) * (star + l.w / ml));
    return fl + sl * (us - ul);
  }
  let k = mr / (sr - star);
  let us = k * vec4f(1.0, star, r.z, ur.w / r.x + (star - r.y) * (star + r.w / mr));
  return fr + sr * (us - ur);
}

// The same flux through a face whose normal is y: swap the velocity roles in and out.
fn riemannY(l: vec4f, r: vec4f, rough: bool) -> vec4f {
  return riemann(l.xzyw, r.xzyw, rough).xzyw;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  let me = cell(c);
  let left = cell(c - vec2i(1, 0));
  let right = cell(c + vec2i(1, 0));
  let down = cell(c - vec2i(0, 1));
  let up = cell(c + vec2i(0, 1));

  // Each face is judged from the two cells it joins, so both compute the same flux.
  let fxLo = riemann(floors(left.w + 0.5 * left.sx), floors(me.w - 0.5 * me.sx), max(left.jump, me.jump) > SHOCK);
  let fxHi = riemann(floors(me.w + 0.5 * me.sx), floors(right.w - 0.5 * right.sx), max(me.jump, right.jump) > SHOCK);
  let fyLo = riemannY(floors(down.w + 0.5 * down.sy), floors(me.w - 0.5 * me.sy), max(down.jump, me.jump) > SHOCK);
  let fyHi = riemannY(floors(me.w + 0.5 * me.sy), floors(up.w - 0.5 * up.sy), max(me.jump, up.jump) > SHOCK);

  let u = stateAt(c) - params.dt * params.n * (fxHi - fxLo + fyHi - fyLo);

  // Last line of defence: no cell is left with less than the least density or
  // heat. A cell emptied that far starts again at rest, since what little
  // momentum it kept would otherwise be a huge speed and stall the clock.
  let rho = max(u.x, RHO_FLOOR);
  let mom = select(vec2f(0.0), u.yz, u.x >= RHO_FLOOR);
  let moving = 0.5 * dot(mom, mom) / rho;
  let heat = max(u.w - moving, P_FLOOR / (params.gamma - 1.0));
  textureStore(dst, c, vec4f(rho, mom, moving + heat));
}

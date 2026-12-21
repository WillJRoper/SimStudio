// One time step of the Euler equations on a periodic grid of square cells.
//
// Second order in space and time (MUSCL-Hancock): limited slopes in the
// primitive variables, a half-step predictor, then HLLC fluxes at each face.

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;

struct Cell {
  w: vec4f,  // primitive state advanced half a step
  sx: vec4f, // limited difference across the cell in x
  sy: vec4f, // limited difference across the cell in y
};

fn load(c: vec2i) -> vec4f {
  let n = vec2i(textureDimensions(src));
  return toPrim(textureLoad(src, ((c % n) + n) % n, 0), params.gamma);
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
  let sx = limit(w - load(c - vec2i(1, 0)), load(c + vec2i(1, 0)) - w);
  let sy = limit(w - load(c - vec2i(0, 1)), load(c + vec2i(0, 1)) - w);

  // Primitive-form Euler equations, with cell differences standing in for gradients.
  let g = params.gamma;
  let ddt = vec4f(
    -(w.y * sx.x + w.x * sx.y) - (w.z * sy.x + w.x * sy.z),
    -(w.y * sx.y + sx.w / w.x) - w.z * sy.y,
    -w.y * sx.z - (w.z * sy.z + sy.w / w.x),
    -(w.y * sx.w + g * w.w * sx.y) - (w.z * sy.w + g * w.w * sy.z),
  );
  let half = 0.5 * params.dt * params.n;
  return Cell(floors(w + half * ddt), sx, sy);
}

fn conserved(w: vec4f) -> vec4f {
  return vec4f(w.x, w.x * w.y, w.x * w.z, w.w / (params.gamma - 1.0) + 0.5 * w.x * dot(w.yz, w.yz));
}

// HLLC flux through a face whose normal is x. States are (density, normal
// velocity, transverse velocity, pressure); the flux is in the same order.
fn hllc(l: vec4f, r: vec4f) -> vec4f {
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
fn hllcY(l: vec4f, r: vec4f) -> vec4f {
  return hllc(l.xzyw, r.xzyw).xzyw;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let c = vec2i(id.xy);
  let me = cell(c);
  let left = cell(c - vec2i(1, 0));
  let right = cell(c + vec2i(1, 0));
  let down = cell(c - vec2i(0, 1));
  let up = cell(c + vec2i(0, 1));

  let fxLo = hllc(floors(left.w + 0.5 * left.sx), floors(me.w - 0.5 * me.sx));
  let fxHi = hllc(floors(me.w + 0.5 * me.sx), floors(right.w - 0.5 * right.sx));
  let fyLo = hllcY(floors(down.w + 0.5 * down.sy), floors(me.w - 0.5 * me.sy));
  let fyHi = hllcY(floors(me.w + 0.5 * me.sy), floors(up.w - 0.5 * up.sy));

  let u = textureLoad(src, c, 0);
  textureStore(dst, c, u - params.dt * params.n * (fxHi - fxLo + fyHi - fyLo));
}

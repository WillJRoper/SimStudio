// Painting: change the gas, or remove particles, under a brush stroke.

struct Brush {
  a: vec2f,         // start of the stroke segment, in box coordinates
  b: vec2f,         // end of it
  radius: f32,
  mode: f32,        // 0 add gas, 1 set gas, 2 erase, 3 add a cloud centred on a, 4 warm or chill, 5 stir, 6 add lumpy gas
  density: f32,     // added at the centre (0, 3) or set (1); how far 4 goes towards its temperature; speed 5 adds
  temperature: f32, // pressure over density of painted gas, or that 4 brings the gas to
  hard: f32,        // above zero the brush is full strength right to its edge
};

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<storage, read> brush: Brush;
@group(0) @binding(4) var<storage, read_write> particles: array<Particle>;

// Erased gas is thinned to this density, not to nothing: the solver needs something in every cell.
const ERASED = 1e-5;

// The shortest way from one point to another, which in a periodic box may be round the back.
fn between(d: vec2f) -> vec2f {
  let box = vec2f(params.nx, params.ny) / params.n;
  return d - box * round(d / box) * vec2f(f32(edgeKind(0) == WRAP), f32(edgeKind(1) == WRAP));
}

// Distance from a point to the stroke segment.
fn reach(p: vec2f) -> f32 {
  let pa = between(p - brush.a);
  let ab = between(brush.b - brush.a);
  let along = clamp(dot(pa, ab) / max(dot(ab, ab), 1e-12), 0.0, 1.0);
  return length(pa - along * ab);
}

@compute @workgroup_size(8, 8)
fn gas(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= params.nx || f32(id.y) >= params.ny) { return; }
  let c = vec2i(id.xy);
  var u = textureLoad(src, c, 0);
  let d = reach((vec2f(id.xy) + 0.5) / params.n);
  // Full strength out to half the radius, fading to nothing at the edge; a hard brush fades over its last hundredth.
  let soft = 1.0 - smoothstep(select(0.5, 0.99, brush.hard > 0.0) * brush.radius, brush.radius, d);

  if (soft > 0.0) {
    let rho = max(u.x, RHO_FLOOR);
    let heat = brush.temperature / (params.gamma - 1.0);
    if (brush.mode == 0.0 || brush.mode == 3.0 || brush.mode == 6.0) {
      // New gas arrives at rest, so momentum stays as it was.
      var extra = brush.density * soft;
      if (brush.mode == 3.0) {
        let a = brush.radius / 3.0;
        extra = brush.density / pow(1.0 + d * d / (a * a), 2.0) * (1.0 - smoothstep(0.8 * brush.radius, brush.radius, d));
      }
      // A blast is lumpy from cell to cell: thrown out smooth, it breaks up along the lines of the grid instead.
      if (brush.mode == 6.0) { extra *= 0.5 + fract(sin(dot(vec2f(id.xy), vec2f(12.9898, 78.233))) * 43758.5453); }
      u = u + vec4f(extra, 0.0, 0.0, extra * heat);
    } else if (brush.mode == 1.0) {
      // Painted gas keeps the motion of what it replaces.
      let v = u.yz / rho;
      let painted = brush.density * vec4f(1.0, v, heat + 0.5 * dot(v, v));
      u = mix(u, painted, soft);
    } else if (brush.mode == 4.0) {
      // Bring the gas towards the brush's temperature, most of the way after a short hold. Its motion is left alone.
      let motion = 0.5 * dot(u.yz, u.yz) / rho;
      let warm = max(u.w - motion, 0.0);
      u.w = motion + mix(warm, rho * heat, 1.0 - exp(-brush.density * soft));
    } else if (brush.mode == 5.0) {
      // Stir: eddies about as wide as the brush and a few smaller, fixed in place so a hold winds them up.
      // Each is the curl of a wave, so the push squeezes nothing.
      let p = (vec2f(id.xy) + 0.5) / params.n;
      var dv = vec2f(0.0);
      for (var e = 0; e < 3; e++) {
        let k = 3.14159265 * (1.0 + 0.7 * f32(e)) / brush.radius;
        let turn = 1.3 * f32(e);
        let q = k * vec2f(cos(turn) * p.x - sin(turn) * p.y, sin(turn) * p.x + cos(turn) * p.y);
        let local = vec2f(sin(q.x) * cos(q.y), -cos(q.x) * sin(q.y));
        dv += vec2f(cos(turn) * local.x + sin(turn) * local.y, -sin(turn) * local.x + cos(turn) * local.y) / (1.0 + f32(e));
      }
      dv *= brush.density * soft;
      u.w += dot(u.yz, dv) + 0.5 * rho * dot(dv, dv);
      u = vec4f(u.x, u.yz + rho * dv, u.w);
    } else {
      // What is left is thin, still, and no warmer than fresh paint. Left hot
      // or moving, a wiped canvas would hold the time step down to a crawl.
      let thin = min(rho, ERASED);
      let warmth = min(u.w - 0.5 * dot(u.yz, u.yz) / rho, rho * heat) / rho;
      // The eraser has a hard edge: everything inside the ring goes.
      if (d < brush.radius) { u = vec4f(thin, 0.0, 0.0, thin * max(warmth, 0.0)); }
    }
  }
  textureStore(dst, c, u);
}

@compute @workgroup_size(64)
fn erase(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= params.count + params.born) { return; }
  let i = slot(id.x);
  if (reach(particles[i].pos) < brush.radius) { particles[i].mass = 0.0; }
}

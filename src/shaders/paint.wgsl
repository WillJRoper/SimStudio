// Painting: change the gas, or remove particles, under a brush stroke.

struct Brush {
  a: vec2f,         // start of the stroke segment, in box coordinates
  b: vec2f,         // end of it
  radius: f32,
  mode: f32,        // 0 add gas, 1 set gas, 2 erase, 3 add a cloud centred on a
  density: f32,     // added at the centre (0, 3) or set (1)
  temperature: f32, // pressure over density of painted gas
};

struct Particle {
  pos: vec2f,
  vel: vec2f,
  mass: f32, // zero marks an unused slot
  kind: f32,
  pad: vec2f,
};

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;
@group(0) @binding(3) var<storage, read> brush: Brush;
@group(0) @binding(4) var<storage, read_write> particles: array<Particle>;

// Erased gas is thinned to this density, not to nothing: the solver needs something in every cell.
const ERASED = 1e-3;

// The shortest way from one point to another, which in a periodic box may be round the back.
fn between(d: vec2f) -> vec2f {
  if (params.open > 0.0) { return d; }
  let box = vec2f(params.nx, params.ny) / params.n;
  return d - box * round(d / box);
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
  // Full strength out to half the radius, fading to nothing at the edge.
  let soft = 1.0 - smoothstep(0.5 * brush.radius, brush.radius, d);

  if (soft > 0.0) {
    let rho = max(u.x, RHO_FLOOR);
    let heat = brush.temperature / (params.gamma - 1.0);
    if (brush.mode == 0.0 || brush.mode == 3.0) {
      // New gas arrives at rest, so momentum stays as it was.
      var extra = brush.density * soft;
      if (brush.mode == 3.0) {
        let a = brush.radius / 3.0;
        extra = brush.density / pow(1.0 + d * d / (a * a), 2.0) * (1.0 - smoothstep(0.8 * brush.radius, brush.radius, d));
      }
      u = u + vec4f(extra, 0.0, 0.0, extra * heat);
    } else if (brush.mode == 1.0) {
      // Painted gas keeps the motion of what it replaces.
      let v = u.yz / rho;
      let painted = brush.density * vec4f(1.0, v, heat + 0.5 * dot(v, v));
      u = mix(u, painted, soft);
    } else {
      u = u * mix(1.0, min(1.0, ERASED / rho), soft);
    }
  }
  textureStore(dst, c, u);
}

@compute @workgroup_size(64)
fn erase(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= params.count) { return; }
  if (reach(particles[id.x].pos) < 0.75 * brush.radius) { particles[id.x].mass = 0.0; }
}

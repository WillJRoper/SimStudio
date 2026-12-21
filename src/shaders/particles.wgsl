// Particles (stars, dark matter): move them, and spread their mass onto the grid.

struct Particle {
  pos: vec2f,
  vel: vec2f,
  mass: f32, // zero marks an unused slot
  kind: f32, // 0 star, 1 dark matter
  pad: vec2f,
};

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(2) var<storage, read> phi: array<f32>;
@group(0) @binding(3) var<storage, read_write> deposit: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> maxSpeed: atomic<u32>;

fn cellIndex(c: vec2i) -> u32 {
  let n = vec2i(i32(params.nx), i32(params.ny));
  var w = ((c % n) + n) % n;
  if (params.open > 0.0) { w = clamp(c, vec2i(0), n - 1); }
  return u32(w.y * n.x + w.x);
}

// Gradient of the potential at a cell centre.
fn gradAt(c: vec2i) -> vec2f {
  return 0.5 * params.n * vec2f(
    phi[cellIndex(c + vec2i(1, 0))] - phi[cellIndex(c - vec2i(1, 0))],
    phi[cellIndex(c + vec2i(0, 1))] - phi[cellIndex(c - vec2i(0, 1))],
  );
}

fn live(i: u32) -> bool {
  return f32(i) < params.count && particles[i].mass > 0.0;
}

// Feed the fastest particle into the Courant condition.
@compute @workgroup_size(64)
fn speed(@builtin(global_invocation_id) id: vec3u) {
  if (!live(id.x)) { return; }
  let v = abs(particles[id.x].vel);
  atomicMax(&maxSpeed, bitcast<u32>(max(v.x, v.y)));
}

// Leapfrog. The potential belongs to the current positions, so this kick is the
// second half of the last step and the first half of this one together.
@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
  if (!live(id.x)) { return; }
  var p = particles[id.x];

  if (params.gravity > 0.0) {
    // Interpolate between the four nearest cell centres, with the same weights as the deposit.
    let g = p.pos * params.n - 0.5;
    let c = vec2i(floor(g));
    let f = g - floor(g);
    let grad = mix(
      mix(gradAt(c), gradAt(c + vec2i(1, 0)), f.x),
      mix(gradAt(c + vec2i(0, 1)), gradAt(c + vec2i(1, 1)), f.x),
      f.y,
    );
    p.vel -= 0.5 * (params.dtPrev + params.dt) * grad;
  }

  p.pos += params.dt * p.vel;
  let box = vec2f(params.nx, params.ny) / params.n;
  if (params.open == 0.0) {
    p.pos -= box * floor(p.pos / box);
  } else if (any(p.pos < vec2f(0.0)) || any(p.pos >= box)) {
    p.mass = 0.0; // gone through an open edge
  }
  particles[id.x] = p;
}

// Add to a cell from many particles at once. Atomics are integers, so the float is swapped in by bit pattern.
fn add(c: vec2i, value: f32) {
  let k = cellIndex(c);
  loop {
    let old = atomicLoad(&deposit[k]);
    let swapped = atomicCompareExchangeWeak(&deposit[k], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (swapped.exchanged) { break; }
  }
}

// Share each particle's mass between the four nearest cells, as a density.
@compute @workgroup_size(64)
fn spread(@builtin(global_invocation_id) id: vec3u) {
  if (!live(id.x)) { return; }
  let p = particles[id.x];
  let g = p.pos * params.n - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);
  let density = p.mass * params.n * params.n;
  add(c, density * (1.0 - f.x) * (1.0 - f.y));
  add(c + vec2i(1, 0), density * f.x * (1.0 - f.y));
  add(c + vec2i(0, 1), density * (1.0 - f.x) * f.y);
  add(c + vec2i(1, 1), density * f.x * f.y);
}

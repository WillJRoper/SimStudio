// Bin the particles onto a grid so they can be drawn as maps.
// Each cell holds, for stars then dark matter: surface density, and density times speed.

const FINER = 2;

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> maps: array<atomic<u32>>;

@compute @workgroup_size(64)
fn clear(@builtin(global_invocation_id) id: vec3u) {
  let base = 4u * id.x;
  if (base >= arrayLength(&maps)) { return; }
  for (var k = 0u; k < 4u; k++) { atomicStore(&maps[base + k], 0u); }
}

// Add from many particles at once. Atomics are integers, so the float is swapped in by bit pattern.
fn add(k: u32, value: f32) {
  loop {
    let old = atomicLoad(&maps[k]);
    let swapped = atomicCompareExchangeWeak(&maps[k], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (swapped.exchanged) { break; }
  }
}

// A particle's share for the three cells around it along one axis: a smooth
// bump one and a half cells wide, given its offset from the middle cell.
fn bump(d: f32) -> vec3f {
  return vec3f(0.5 * (0.5 - d) * (0.5 - d), 0.75 - d * d, 0.5 * (0.5 + d) * (0.5 + d));
}

@compute @workgroup_size(64)
fn bin(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= params.count + params.born) { return; }
  let p = particles[slot(id.x)];
  if (p.mass <= 0.0) { return; }

  // The map is FINER times finer than the gas grid, so stars look sharper than the gas they sit in.
  let n = FINER * vec2i(i32(params.nx), i32(params.ny));
  let perUnit = f32(FINER) * params.n;
  let g = p.pos * perUnit;
  let c = vec2i(floor(g));
  let wx = bump(g.x - f32(c.x) - 0.5);
  let wy = bump(g.y - f32(c.y) - 0.5);
  let density = p.mass * perUnit * perUnit;
  let speed = length(p.vel);
  // Sinks are drawn with the stars.
  let first = select(0u, 2u, p.kind == 1.0);
  for (var j = 0; j < 3; j++) {
    for (var i = 0; i < 3; i++) {
      var w = c + vec2i(i - 1, j - 1);
      if (params.open > 0.0) {
        if (any(w < vec2i(0)) || any(w >= n)) { continue; }
      } else {
        w = (w % n + n) % n;
      }
      let k = 4u * u32(w.y * n.x + w.x) + first;
      add(k, density * wx[i] * wy[j]);
      add(k + 1u, density * wx[i] * wy[j] * speed);
    }
  }
}

// Bin the particles onto the gas grid so they can be drawn as maps.
// Each cell holds, for stars then dark matter: surface density, and density times speed.

struct Particle {
  pos: vec2f,
  vel: vec2f,
  mass: f32, // zero marks an unused slot
  kind: f32, // 0 star, 1 dark matter
  pad: vec2f,
};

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

@compute @workgroup_size(64)
fn bin(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= params.count) { return; }
  let p = particles[id.x];
  if (p.mass <= 0.0) { return; }

  // Share between the four nearest cells, as the gravity solver does.
  let n = vec2i(i32(params.nx), i32(params.ny));
  let g = p.pos * params.n - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);
  let density = p.mass * params.n * params.n;
  let speed = length(p.vel);
  let slot = 2u * u32(clamp(p.kind, 0.0, 1.0));
  for (var j = 0; j < 2; j++) {
    for (var i = 0; i < 2; i++) {
      let w = ((c + vec2i(i, j)) % n + n) % n;
      let weight = mix(1.0 - f.x, f.x, f32(i)) * mix(1.0 - f.y, f.y, f32(j));
      let k = 4u * u32(w.y * n.x + w.x) + slot;
      add(k, density * weight);
      add(k + 1u, density * weight * speed);
    }
  }
}

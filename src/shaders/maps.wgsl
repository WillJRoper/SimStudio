// Bin the particles onto a grid so they can be drawn as maps.
// Each cell holds, for stars then dark matter: surface density, and density
// times speed; then how deep it lies inside the nearest black hole's reach;
// then the stars' density times the time they formed, for their age.

const FINER = 2;
// Values per map cell. Must match the field shader and the renderer.
const SLOTS = 6u;

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var<storage, read> particles: array<Particle>;
@group(0) @binding(2) var<storage, read_write> maps: array<atomic<u32>>;

@compute @workgroup_size(64)
fn clear(@builtin(global_invocation_id) id: vec3u) {
  let base = SLOTS * id.x;
  if (base >= arrayLength(&maps)) { return; }
  for (var k = 0u; k < SLOTS; k++) { atomicStore(&maps[base + k], 0u); }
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

  // A black hole marks the disc it feeds from: 1 at its centre, 0 at the edge
  // of its reach. Positive floats order like their bit patterns, so the
  // nearest hole wins with a plain maximum.
  if (p.kind == 2.0) {
    let reach = f32(FINER) * params.reach;
    let r = i32(ceil(reach));
    for (var j = -r; j <= r; j++) {
      for (var i = -r; i <= r; i++) {
        var w = c + vec2i(i, j);
        if (offGrid(w, n)) { continue; }
        w = (w % n + n) % n;
        let depth = 1.0 - length(vec2f(c + vec2i(i, j)) + 0.5 - g) / reach;
        if (depth > 0.0) { atomicMax(&maps[SLOTS * u32(w.y * n.x + w.x) + 4u], bitcast<u32>(depth)); }
      }
    }
  }
  // Sinks are drawn with the stars.
  let first = select(0u, 2u, p.kind == 1.0);
  // A scene of few bodies draws each as a round mark wide enough to see, its mass spread over the mark.
  if (params.bodySize > 1.5) {
    let size = params.bodySize;
    let r = i32(ceil(size));
    for (var j = -r; j <= r; j++) {
      for (var i = -r; i <= r; i++) {
        var w = c + vec2i(i, j);
        if (offGrid(w, n)) { continue; }
        w = (w % n + n) % n;
        let q = length(vec2f(c + vec2i(i, j)) + 0.5 - g) / size;
        if (q >= 1.0) { continue; }
        // (1 - q²)² over a disc sums to a third of its area.
        let share = density * (1.0 - q * q) * (1.0 - q * q) * 3.0 / (3.14159265 * size * size);
        let k = SLOTS * u32(w.y * n.x + w.x) + first;
        add(k, share);
        add(k + 1u, share * speed);
        if (first == 0u) { add(k - first + 5u, share * p.born); }
      }
    }
    return;
  }
  for (var j = 0; j < 3; j++) {
    for (var i = 0; i < 3; i++) {
      var w = c + vec2i(i - 1, j - 1);
      if (offGrid(w, n)) { continue; }
      w = (w % n + n) % n;
      let k = SLOTS * u32(w.y * n.x + w.x) + first;
      add(k, density * wx[i] * wy[j]);
      add(k + 1u, density * wx[i] * wy[j] * speed);
      if (first == 0u) { add(SLOTS * u32(w.y * n.x + w.x) + 5u, density * wx[i] * wy[j] * p.born); }
    }
  }
}

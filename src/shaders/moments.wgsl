// Total and centre of the gravity source, for the potential far from an isolated system.

struct Moments {
  total: f32,    // sum of 4 pi G density times cell area
  centre: vec2f, // centre of mass
};

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var<storage, read> source: array<f32>;
@group(0) @binding(2) var<storage, read_write> rows: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> moments: Moments;

// One thread per grid row.
@compute @workgroup_size(64)
fn rowSums(@builtin(global_invocation_id) id: vec3u) {
  if (f32(id.x) >= params.ny) { return; }
  let nx = u32(params.nx);
  var sum = vec4f(0.0);
  for (var x = 0u; x < nx; x++) {
    let s = source[id.x * nx + x];
    sum += vec4f(s, s * (f32(x) + 0.5), s * (f32(id.x) + 0.5), 0.0);
  }
  rows[id.x] = sum;
}

@compute @workgroup_size(1)
fn total() {
  var sum = vec4f(0.0);
  for (var y = 0u; y < u32(params.ny); y++) { sum += rows[y]; }
  let h = 1.0 / params.n;
  moments.total = sum.x * h * h;
  moments.centre = 0.5 * vec2f(params.nx, params.ny) * h;
  if (abs(sum.x) > 1e-12) { moments.centre = sum.yz / sum.x * h; }
}

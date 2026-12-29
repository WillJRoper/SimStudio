// Find the fastest signal speed on the grid, for the Courant condition.

// The settings (we only need the adiabatic index here)
@group(0) @binding(0) var<storage, read> params: Params;

// The gas as it stands
@group(0) @binding(1) var src: texture_2d<f32>;

// The fastest speed found so far this step, as the bits of a float
@group(0) @binding(2) var<storage, read_write> maxSpeed: atomic<u32>;

// Offer one cell's signal speed as the fastest on the grid.
//
// `id` is the cell this thread has been given. Nothing comes back: the speed
// goes into `maxSpeed` if it beats what is there.
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  // How fast can a signal cross this cell? The faster of the two velocity
  // components plus the sound speed.
  let w = toPrim(textureLoad(src, vec2i(id.xy), 0), params.gamma);
  let speed = max(abs(w.y), abs(w.z)) + sqrt(params.gamma * w.w / w.x);

  // Positive floats order the same way as their bit patterns, so an integer max works
  atomicMax(&maxSpeed, bitcast<u32>(speed));
}

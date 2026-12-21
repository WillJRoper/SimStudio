// Find the fastest signal speed on the grid, for the Courant condition.

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> maxSpeed: atomic<u32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let w = toPrim(textureLoad(src, vec2i(id.xy), 0), params.gamma);
  let speed = max(abs(w.y), abs(w.z)) + sqrt(params.gamma * w.w / w.x);
  // Positive floats order the same way as their bit patterns, so an integer max works.
  atomicMax(&maxSpeed, bitcast<u32>(speed));
}

// Right-hand side of the Poisson equation: 4 pi G times the density above the mean.

@group(0) @binding(0) var<storage, read> params: Params;
@group(0) @binding(1) var gas: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> deposit: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> source: array<f32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let k = id.y * u32(params.nx) + id.x;
  // Take the particle density and leave the cell empty for the next deposit.
  let fromParticles = bitcast<f32>(atomicExchange(&deposit[k], 0u));
  let density = textureLoad(gas, vec2i(id.xy), 0).x + fromParticles;
  source[k] = params.gravity * (density - params.meanDensity);
}

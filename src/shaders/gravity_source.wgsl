// Right-hand side of the Poisson equation: 4 pi G times the density above the mean.

// The settings: the strength of gravity and the mean density
@group(0) @binding(0) var<storage, read> params: Params;

// The gas as it stands
@group(0) @binding(1) var gas: texture_2d<f32>;

// The density the particles spread onto the grid, as the bits of floats
@group(0) @binding(2) var<storage, read_write> deposit: array<atomic<u32>>;

// Where the source goes: the finest level of the multigrid solver
@group(0) @binding(3) var<storage, read_write> source: array<f32>;

// Work out the source in one cell from its gas and its share of the particles.
//
// `id` is the cell this thread has been given. Nothing comes back: the source
// is written to `source` and the cell's deposit is emptied.
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let k = id.y * u32(params.nx) + id.x;

  // Take the particle density and leave the cell empty for the next deposit
  let fromParticles = bitcast<f32>(atomicExchange(&deposit[k], 0u));

  // Gas and particles pull together, and only what is above the mean counts
  let density = textureLoad(gas, vec2i(id.xy), 0).x + fromParticles;
  source[k] = params.gravity * (density - params.meanDensity);
}

// Draw the visible layers (gas, dark matter, stars), each through its own colour map.

struct Layer {
  property: f32, // which quantity; negative hides the layer
  lo: f32,       // value at the bottom of the colour map
  hi: f32,       // value at the top of the colour map
  logScale: f32, // 1 when lo and hi are base-10 logarithms
};

struct Uniforms {
  centre: vec2f, // world position at the centre of the canvas
  scale: f32,    // world units per device pixel
  n: f32,        // grid cells per unit length
  size: vec2f,   // canvas size in device pixels
  gamma: f32,    // adiabatic index, needed to recover pressure
  pad: f32,
  layers: array<Layer, 3>, // gas, dark matter, stars
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var state: texture_2d<f32>;
@group(0) @binding(2) var lut: texture_2d<f32>; // one row per layer
@group(0) @binding(3) var lutSampler: sampler;
@group(0) @binding(4) var<storage, read> maps: array<f32>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  // One triangle covering the whole canvas.
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn inGrid(c: vec2i) -> vec2i {
  let dims = vec2i(textureDimensions(state));
  return ((c % dims) + dims) % dims;
}

// Gas: 0 density, 1 temperature, 2 speed.
fn gasValue(cell: vec2i, property: f32) -> f32 {
  let c = textureLoad(state, cell, 0);
  let rho = max(c.x, 1e-6);
  let v = c.yz / rho;
  if (property == 1.0) {
    // Pressure over density: temperature up to a constant.
    return (u.gamma - 1.0) * (c.w / rho - 0.5 * dot(v, v));
  }
  if (property == 2.0) { return length(v); }
  return rho;
}

// Particles: 0 surface density, 1 mean speed. Smoothed over neighbouring cells,
// since a handful of particles per cell is noisy. Returns the value, then the density.
fn particleValue(cell: vec2i, slot: i32, property: f32) -> vec2f {
  let nx = i32(textureDimensions(state).x);
  var density = 0.0;
  var momentum = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let w = inGrid(cell + vec2i(i, j));
      let weight = f32((2 - abs(i)) * (2 - abs(j))) / 16.0;
      let k = 4 * (w.y * nx + w.x) + slot;
      density += weight * maps[k];
      momentum += weight * maps[k + 1];
    }
  }
  if (property == 1.0) { return vec2f(select(0.0, momentum / density, density > 0.0), density); }
  return vec2f(density, density);
}

// Colour for a value, with how far up its range it sits in the alpha channel.
fn shade(value: f32, layer: Layer, row: f32) -> vec4f {
  var v = value;
  if (layer.logScale == 1.0) { v = log(max(v, 1e-20)) / log(10.0); }
  let t = clamp((v - layer.lo) / (layer.hi - layer.lo), 0.0, 1.0);
  let at = vec2f((t * 255.0 + 0.5) / 256.0, (row + 0.5) / 3.0);
  return vec4f(textureSampleLevel(lut, lutSampler, at, 0.0).rgb, t);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let world = u.centre + (pos.xy - 0.5 * u.size) * u.scale;
  let cell = inGrid(vec2i(floor(world * u.n)));

  // Gas fills the canvas. Particle layers go over it, covering more where
  // there is more of them and nothing where there are none.
  var colour = vec3f(0.02, 0.03, 0.04);
  for (var l = 0; l < 3; l++) {
    let layer = u.layers[l];
    if (layer.property < 0.0) { continue; }
    if (l == 0) {
      colour = shade(gasValue(cell, layer.property), layer, 0.0).rgb;
      continue;
    }
    // Dark matter is the second slot in the maps, stars the first.
    let found = particleValue(cell, 2 * (2 - l), layer.property);
    let shaded = shade(found.x, layer, f32(l));
    // A density map fades in up its own range. Other properties have a value
    // wherever there is a particle, so they fade in with the density instead.
    // ponytail: fades over a density of 0 to 1, about one particle in a few cells for typical scenes.
    let cover = select(smoothstep(0.0, 1.0, found.y), shaded.a, layer.property == 0.0);
    colour = mix(colour, shaded.rgb, cover);
  }
  return vec4f(colour, 1.0);
}

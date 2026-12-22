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
  open: f32,     // 1 for open edges, 0 for a periodic box
  layers: array<Layer, 3>, // gas, dark matter, stars
  faint: f32,    // particle density that counts as barely there
  time: f32,     // simulation time, for the age of stars
};

// Particle maps are this many times finer than the gas grid; see the map shader.
const FINER = 2;
// Values per map cell; see the map shader.
const SLOTS = 6;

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

// The cell that stands in for `c` on a grid of `dims` cells when it lies off it.
fn inGrid(c: vec2i, dims: vec2i) -> vec2i {
  if (u.open > 0.0) { return clamp(c, vec2i(0), dims - 1); }
  return ((c % dims) + dims) % dims;
}

// Gas: 0 density, 1 temperature, 2 speed.
fn gasAt(cell: vec2i, property: f32) -> f32 {
  let c = textureLoad(state, inGrid(cell, vec2i(textureDimensions(state))), 0);
  let rho = max(c.x, 1e-6);
  let v = c.yz / rho;
  if (property == 1.0) {
    // Pressure over density: temperature up to a constant.
    return (u.gamma - 1.0) * (c.w / rho - 0.5 * dot(v, v));
  }
  if (property == 2.0) { return length(v); }
  return rho;
}

// Gas at a point, blended between the four nearest cell centres so cells do not show as blocks.
fn gasValue(world: vec2f, property: f32) -> f32 {
  let g = world * u.n - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);
  return mix(
    mix(gasAt(c, property), gasAt(c + vec2i(1, 0), property), f.x),
    mix(gasAt(c + vec2i(0, 1), property), gasAt(c + vec2i(1, 1), property), f.x),
    f.y,
  );
}

// Density, density-times-speed and density-times-birth-time of one kind of particle in a map cell.
fn mapAt(cell: vec2i, slot: i32) -> vec3f {
  let dims = FINER * vec2i(textureDimensions(state));
  let w = inGrid(cell, dims);
  let k = SLOTS * (w.y * dims.x + w.x) + slot;
  return vec3f(maps[k], maps[k + 1], maps[SLOTS * (w.y * dims.x + w.x) + 5]);
}

// Particles: 0 surface density, 1 mean speed, 2 mean age (stars only), blended like the gas.
// Returns the value, then the density.
fn particleValue(world: vec2f, slot: i32, property: f32) -> vec2f {
  let g = world * u.n * f32(FINER) - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);
  let found = mix(
    mix(mapAt(c, slot), mapAt(c + vec2i(1, 0), slot), f.x),
    mix(mapAt(c + vec2i(0, 1), slot), mapAt(c + vec2i(1, 1), slot), f.x),
    f.y,
  );
  if (property == 1.0) { return vec2f(select(0.0, found.y / found.x, found.x > 0.0), found.x); }
  if (property == 2.0) { return vec2f(select(0.0, u.time - found.z / found.x, found.x > 0.0), found.x); }
  return found.xx;
}

// Colour for a value, with how far up its range it sits in the alpha channel.
fn shade(value: f32, layer: Layer, row: f32) -> vec4f {
  var v = value;
  if (layer.logScale == 1.0) { v = log(max(v, 1e-20)) / log(10.0); }
  let t = clamp((v - layer.lo) / (layer.hi - layer.lo), 0.0, 1.0);
  // Over gas, a particle layer is see-through at its low end, so its colours
  // start a third of the way up the map: the dark foot would only dirty the gas.
  let c = select(t, mix(0.35, 1.0, t), row > 0.0 && u.layers[0].property >= 0.0);
  let at = vec2f((c * 255.0 + 0.5) / 256.0, (row + 0.5) / 3.0);
  return vec4f(textureSampleLevel(lut, lutSampler, at, 0.0).rgb, t);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let world = u.centre + (pos.xy - 0.5 * u.size) * u.scale;

  // Gas fills the canvas. Particle layers go over it, covering more where
  // there is more of them and nothing where there are none.
  var colour = vec3f(0.02, 0.03, 0.04);
  for (var l = 0; l < 3; l++) {
    let layer = u.layers[l];
    if (layer.property < 0.0) { continue; }
    if (l == 0) {
      colour = shade(gasValue(world, layer.property), layer, 0.0).rgb;
      continue;
    }
    // Dark matter is the second slot in the maps, stars the first.
    let found = particleValue(world, 2 * (2 - l), layer.property);
    let shaded = shade(found.x, layer, f32(l));
    // A density map fades in up its own range. Other properties have a value
    // wherever there is a particle, so they fade in with the density instead,
    // slowly enough that a lone particle shows as a soft spot, not a hard disc.
    let cover = select(smoothstep(0.0, 10.0 * u.faint, found.y), shaded.a, layer.property == 0.0);
    colour = mix(colour, shaded.rgb, cover);
  }

  // Black holes go on top, with the stars: a ring at the edge of the hole's
  // reach, where it feeds from, and a black core half as wide.
  if (u.layers[2].property >= 0.0) {
    let g = world * u.n * f32(FINER) - 0.5;
    let c = vec2i(floor(g));
    let f = g - floor(g);
    let depth = mix(
      mix(mapAt(c, 4).x, mapAt(c + vec2i(1, 0), 4).x, f.x),
      mix(mapAt(c + vec2i(0, 1), 4).x, mapAt(c + vec2i(1, 1), 4).x, f.x),
      f.y,
    );
    colour = mix(colour, vec3f(1.0, 0.72, 0.35), smoothstep(0.02, 0.1, depth) * (1.0 - smoothstep(0.14, 0.22, depth)));
    colour = mix(colour, vec3f(0.0), smoothstep(0.5, 0.58, depth));
  }
  return vec4f(colour, 1.0);
}

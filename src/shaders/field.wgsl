// Draw the visible layers, bottom first, each one property of gas, dark matter or stars through
// its own colour map.

// One layer of the picture, as the page sends it.
struct Layer {
  property: f32,  // which quantity; negative hides the layer
  lo: f32,        // value at the bottom of the colour map
  hi: f32,        // value at the top of the colour map
  logScale: f32,  // 1 when lo and hi are base-10 logarithms
  component: f32, // 0 gas, 1 dark matter, 2 stars
  opacity: f32,   // how strongly it covers what is beneath
  blend: f32,     // 0 over, 1 add, 2 multiply, 3 brightness
  spare: f32,
};

// The most layers drawn; MOST_LAYERS in layers.ts.
const MOST = 6;

// Everything the picture needs to know about the view, the box and the layers.
struct Uniforms {
  centre: vec2f, // world position at the centre of the canvas
  scale: f32,    // world units per device pixel
  n: f32,        // grid cells per unit length
  size: vec2f,   // canvas size in device pixels
  gamma: f32,    // adiabatic index, needed to recover pressure
  edges: f32,    // what the edges do, two bits an edge as the simulation has it: left, right, top, bottom; 0 wraps
  layers: array<Layer, MOST>,
  faint: f32,    // particle density that counts as barely there
  time: f32,     // simulation time, for the age of stars
  holes: f32,    // 1 to draw black holes: they show with the stars
};

// Particle maps are this many times finer than the gas grid; see the map shader.
const FINER = 2;

// Values per map cell; see the map shader.
const SLOTS = 7;

// The view, the box and the layers
@group(0) @binding(0) var<uniform> u: Uniforms;

// The gas as it stands
@group(0) @binding(1) var state: texture_2d<f32>;

// The colour maps: one row per layer, MOST of them
@group(0) @binding(2) var lut: texture_2d<f32>;
@group(0) @binding(3) var lutSampler: sampler;

// The particle maps, SLOTS values per map cell
@group(0) @binding(4) var<storage, read> maps: array<f32>;

// Place the corners of the one triangle everything is drawn on.
//
// `i` is which corner (0, 1 or 2). We get back where it goes, in clip space.
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  // One triangle covering the whole canvas
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

// The cell that stands in for `c` on a grid of `dims` cells when it lies off it.
//
// `c` is the cell and `dims` the size of the grid. We get back a cell on the
// grid: round the back in a direction that wraps, the edge cell in one that
// does not.
fn inGrid(c: vec2i, dims: vec2i) -> vec2i {
  let edges = i32(u.edges);
  return select(clamp(c, vec2i(0), dims - 1), ((c % dims) + dims) % dims, vec2<bool>((edges & 3) == 0, ((edges >> 4u) & 3) == 0));
}

// Gas: 0 density, 1 temperature, 2 speed.
//
// `cell` is the gas cell (one off the grid goes to its stand-in) and
// `property` which of the three is wanted. We get back its value there.
fn gasAt(cell: vec2i, property: f32) -> f32 {
  // Read the cell and unpack its density and velocity
  let c = textureLoad(state, inGrid(cell, vec2i(textureDimensions(state))), 0);
  let rho = max(c.x, 1e-6);
  let v = c.yz / rho;

  // Temperature?
  if (property == 1.0) {
    // Pressure over density: temperature up to a constant
    return (u.gamma - 1.0) * (c.w / rho - 0.5 * dot(v, v));
  }

  // Speed? If not, it's density
  if (property == 2.0) { return length(v); }
  return rho;
}

// Gas at a point, blended between the four nearest cell centres so cells do not show as blocks.
//
// `world` is the point, in box coordinates, and `property` which quantity (as
// in `gasAt`). We get back its value there.
fn gasValue(world: vec2f, property: f32) -> f32 {
  // Where does the point sit among the four nearest cell centres?
  let g = world * u.n - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);
  return mix(
    mix(gasAt(c, property), gasAt(c + vec2i(1, 0), property), f.x),
    mix(gasAt(c + vec2i(0, 1), property), gasAt(c + vec2i(1, 1), property), f.x),
    f.y,
  );
}

// Density, density-times-speed, density-times-birth-time and the density those birth times belong
// to (the stars without the black holes) of one kind of particle in a map cell.
//
// `cell` is the map cell (one off the grid goes to its stand-in) and `slot`
// where that kind's values start among the cell's: 0 for stars, 2 for dark
// matter. We get back the four, in that order.
fn mapAt(cell: vec2i, slot: i32) -> vec4f {
  let dims = FINER * vec2i(textureDimensions(state));
  let w = inGrid(cell, dims);
  let k = SLOTS * (w.y * dims.x + w.x) + slot;
  let ages = SLOTS * (w.y * dims.x + w.x) + 5;
  return vec4f(maps[k], maps[k + 1], maps[ages], maps[ages + 1]);
}

// Particles: 0 surface density, 1 mean speed, 2 mean age (stars only), blended like the gas.
// Returns the value, then the density.
//
// `world` is the point, in box coordinates, `slot` picks the kind of particle
// (as in `mapAt`) and `property` which of the three is wanted.
fn particleValue(world: vec2f, slot: i32, property: f32) -> vec2f {
  // Where does the point sit among the four nearest map cell centres?
  let g = world * u.n * f32(FINER) - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);
  let found = mix(
    mix(mapAt(c, slot), mapAt(c + vec2i(1, 0), slot), f.x),
    mix(mapAt(c + vec2i(0, 1), slot), mapAt(c + vec2i(1, 1), slot), f.x),
    f.y,
  );

  // Speed or age? Divide the density back out (where there is any) to get the mean
  if (property == 1.0) { return vec2f(select(0.0, found.y / found.x, found.x > 0.0), found.x); }
  if (property == 2.0) { return vec2f(select(0.0, u.time - found.z / found.w, found.w > 0.0), found.x); }

  // If not, it's the density itself
  return found.xx;
}

// Colour for a value, with how far up its range it sits in the alpha channel.
//
// `value` is the value to colour, `layer` the layer it belongs to, `row` that
// layer's row in the colour maps and `overGas` whether a particle layer has gas
// drawn beneath it. We get back the colour and, as alpha, the place in the range.
fn shade(value: f32, layer: Layer, row: f32, overGas: bool) -> vec4f {
  // Take the logarithm if the layer's range is in logarithms
  var v = value;
  if (layer.logScale == 1.0) { v = log(max(v, 1e-20)) / log(10.0); }

  // How far up the layer's range are we?
  let t = clamp((v - layer.lo) / (layer.hi - layer.lo), 0.0, 1.0);

  // Over gas, a particle layer is see-through at its low end, so its colours
  // start a third of the way up the map: the dark foot would only dirty the gas.
  let c = select(t, mix(0.35, 1.0, t), overGas);

  // Look the colour up at the centre of its texel in the layer's row
  let at = vec2f((c * 255.0 + 0.5) / 256.0, (row + 0.5) / f32(MOST));
  return vec4f(textureSampleLevel(lut, lutSampler, at, 0.0).rgb, t);
}

// A layer's colour, and how far up its range it sits, put on what is beneath it as far as `amount`.
//
// `under` is the colour beneath, `layer` the layer's colour with its place in
// the range as alpha, `amount` how strongly to put it on (0 to 1) and `blend`
// how: 0 over, 1 add, 2 multiply, 3 brightness. We get back the new colour.
fn blended(under: vec3f, layer: vec4f, amount: f32, blend: f32) -> vec3f {
  // Add or multiply?
  if (blend == 1.0) { return under + layer.rgb * amount; }
  if (blend == 2.0) { return mix(under, under * layer.rgb, amount); }

  // Brightness: the foot of the range is dim but not lost, the top a little brighter than it was,
  // and the middle lifted so that most of the picture is not left in the dark.
  if (blend == 3.0) { return mix(under, under * mix(0.12, 1.3, pow(layer.a, 0.6)), amount); }

  // Otherwise the layer simply goes over the top
  return mix(under, layer.rgb, amount);
}

// Colour one pixel of the canvas.
//
// `pos` is the pixel, in device pixels. We get back its colour, fully opaque.
@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  // Where in the box is this pixel?
  let world = u.centre + (pos.xy - 0.5 * u.size) * u.scale;

  // A gas layer fills the canvas. Particle layers cover more where there is
  // more of them and nothing where there are none. Each goes over those before it.
  var colour = vec3f(0.02, 0.03, 0.04);
  var gasBelow = false;
  for (var l = 0; l < MOST; l++) {
    // Nothing to do if the layer is hidden
    let layer = u.layers[l];
    if (layer.property < 0.0) { continue; }

    // Is it a gas layer?
    if (layer.component == 0.0) {
      colour = blended(colour, shade(gasValue(world, layer.property), layer, f32(l), false), layer.opacity, layer.blend);
      gasBelow = true;
      continue;
    }

    // Dark matter is the second slot in the maps, stars the first
    let found = particleValue(world, select(0, 2, layer.component == 1.0), layer.property);
    let shaded = shade(found.x, layer, f32(l), gasBelow);

    // A density map fades in up its own range. Other properties have a value
    // wherever there is a particle, so they fade in with the density instead,
    // slowly enough that a lone particle shows as a soft spot, not a hard disc.
    let cover = select(smoothstep(0.0, 10.0 * u.faint, found.y), shaded.a, layer.property == 0.0);
    colour = blended(colour, shaded, cover * layer.opacity, layer.blend);
  }

  // Black holes go on top, with the stars: a ring at the edge of the hole's
  // reach, where it feeds from, and a black core half as wide.
  if (u.holes > 0.0) {
    // How deep inside a hole's reach is this pixel? Blended between map cells like the rest
    let g = world * u.n * f32(FINER) - 0.5;
    let c = vec2i(floor(g));
    let f = g - floor(g);
    let depth = mix(
      mix(mapAt(c, 4).x, mapAt(c + vec2i(1, 0), 4).x, f.x),
      mix(mapAt(c + vec2i(0, 1), 4).x, mapAt(c + vec2i(1, 1), 4).x, f.x),
      f.y,
    );

    // The ring first, then the core
    colour = mix(colour, vec3f(1.0, 0.72, 0.35), smoothstep(0.02, 0.1, depth) * (1.0 - smoothstep(0.14, 0.22, depth)));
    colour = mix(colour, vec3f(0.0), smoothstep(0.5, 0.58, depth));
  }
  return vec4f(colour, 1.0);
}

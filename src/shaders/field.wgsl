// Draw one quantity of the gas state through a colour map.

struct Uniforms {
  centre: vec2f, // world position at the centre of the canvas
  scale: f32,    // world units per device pixel
  lo: f32,       // value mapped to the bottom of the colour map
  size: vec2f,   // canvas size in device pixels
  hi: f32,       // value mapped to the top of the colour map
  n: f32,        // grid cells per unit length
  gamma: f32,    // adiabatic index, needed to recover pressure
  field: f32,    // 0 density, 1 temperature, 2 speed
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var state: texture_2d<f32>;
@group(0) @binding(2) var lut: texture_2d<f32>;
@group(0) @binding(3) var lutSampler: sampler;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  // One triangle covering the whole canvas.
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let world = u.centre + (pos.xy - 0.5 * u.size) * u.scale;

  // The box is periodic, so positions wrap. The view never spans more than one box.
  let dims = vec2i(textureDimensions(state));
  let cell = ((vec2i(floor(world * u.n)) % dims) + dims) % dims;
  let c = textureLoad(state, cell, 0);
  let rho = max(c.x, 1e-6);
  let v = c.yz / rho;

  var value = rho;
  if (u.field == 1.0) {
    // Pressure over density: temperature up to a constant.
    value = (u.gamma - 1.0) * (c.w / rho - 0.5 * dot(v, v));
  } else if (u.field == 2.0) {
    value = length(v);
  }

  let t = clamp((value - u.lo) / (u.hi - u.lo), 0.0, 1.0);
  return vec4f(textureSampleLevel(lut, lutSampler, vec2f(t, 0.5), 0.0).rgb, 1.0);
}

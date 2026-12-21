// Draw a scalar field through a colour map on a log scale.

struct Uniforms {
  centre: vec2f, // world position at the centre of the canvas
  scale: f32,    // world units per device pixel
  lo: f32,       // log10 of the value mapped to the bottom of the colour map
  size: vec2f,   // canvas size in device pixels
  hi: f32,       // log10 of the value mapped to the top of the colour map
  n: f32,        // grid cells per side
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var field: texture_2d<f32>;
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

  // The box is periodic, so the field repeats. Copies outside the box are dimmed.
  let cell = vec2i(fract(world) * u.n);
  let value = textureLoad(field, cell, 0).r;
  let t = clamp((log(max(value, 1e-30)) / log(10.0) - u.lo) / (u.hi - u.lo), 0.0, 1.0);
  let colour = textureSampleLevel(lut, lutSampler, vec2f(t, 0.5), 0.0).rgb;

  let inside = all(world >= vec2f(0.0)) && all(world < vec2f(1.0));
  return vec4f(colour * select(0.35, 1.0, inside), 1.0);
}

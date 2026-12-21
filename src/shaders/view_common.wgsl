// Shared by the drawing passes: where the canvas looks and how values map to colour.

struct Uniforms {
  centre: vec2f,  // world position at the centre of the canvas
  scale: f32,     // world units per device pixel
  lo: f32,        // value mapped to the bottom of the colour map
  size: vec2f,    // canvas size in device pixels
  hi: f32,        // value mapped to the top of the colour map
  n: f32,         // grid cells per unit length
  gamma: f32,     // adiabatic index, needed to recover pressure
  field: f32,     // 0 density, 1 temperature, 2 speed
  logScale: f32,  // 1 when lo and hi are base-10 logarithms
  radius: f32,    // particle dot radius in device pixels
  box: vec2f,     // side lengths of the periodic box
};

@group(0) @binding(0) var<uniform> u: Uniforms;

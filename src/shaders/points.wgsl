// Draw each particle as a small round dot on top of the gas.

struct Particle {
  pos: vec2f,
  vel: vec2f,
  mass: f32, // zero marks an unused slot
  kind: f32, // 0 star, 1 dark matter
  pad: vec2f,
};

@group(0) @binding(1) var<storage, read> particles: array<Particle>;

struct Dot {
  @builtin(position) pos: vec4f,
  @location(0) offset: vec2f, // position within the dot, -1 to 1
  @location(1) kind: f32,
};

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Dot {
  let p = particles[i];
  let corner = vec2f(f32(v & 1u), f32((v >> 1u) & 1u)) * 2.0 - 1.0;

  // Of the particle's periodic copies, draw the one nearest the view centre.
  // In an open box the view stays inside it, so the nearest is the particle itself.
  var d = p.pos - u.centre;
  d -= u.box * round(d / u.box);
  let pixels = d / u.scale + corner * u.radius;

  var spot: Dot;
  spot.pos = vec4f(2.0 * pixels.x / u.size.x, -2.0 * pixels.y / u.size.y, 0.0, 1.0);
  if (p.mass <= 0.0) {
    spot.pos = vec4f(2.0, 2.0, 0.0, 1.0); // off the canvas
  }
  spot.offset = corner;
  spot.kind = p.kind;
  return spot;
}

@fragment
fn fs(spot: Dot) -> @location(0) vec4f {
  if (dot(spot.offset, spot.offset) > 1.0) { discard; }
  // Stars in cream, dark matter in mint.
  if (spot.kind == 1.0) { return vec4f(0.498, 0.780, 0.714, 0.3); }
  return vec4f(0.965, 0.941, 0.894, 0.4);
}

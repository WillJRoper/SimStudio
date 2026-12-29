// Particles (stars, dark matter, sinks): move them, spread their mass onto the grid,
// and trade with the gas: feedback energy out, and for sinks, gas in.

// The settings and the clock
@group(0) @binding(0) var<storage, read> params: Params;

// The particles themselves
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;

// The potential at cell centres, row by row
@group(0) @binding(2) var<storage, read> phi: array<f32>;

// The density the particles spread onto the grid, as the bits of floats
@group(0) @binding(3) var<storage, read_write> deposit: array<atomic<u32>>;

// The fastest speed found so far this step, as the bits of a float
@group(0) @binding(4) var<storage, read_write> maxSpeed: atomic<u32>;

// Where particles and gas hand things to each other, TRADE values per cell
@group(0) @binding(5) var<storage, read_write> trade: array<atomic<u32>>;

// Where a cell sits in the grid's arrays, with the usual stand-in for one off the grid.
//
// `c` is the cell, on the grid or off it. We get back the index of the cell
// standing in for it.
fn cellIndex(c: vec2i) -> u32 {
  let n = vec2i(i32(params.nx), i32(params.ny));
  let w = foldCell(c, n);
  return u32(w.y * n.x + w.x);
}

// Gradient of the potential at a cell centre.
//
// `c` is the cell. We get back the gradient, from the cells either side of it.
fn gradAt(c: vec2i) -> vec2f {
  return 0.5 * params.n * vec2f(
    phi[cellIndex(c + vec2i(1, 0))] - phi[cellIndex(c - vec2i(1, 0))],
    phi[cellIndex(c + vec2i(0, 1))] - phi[cellIndex(c - vec2i(0, 1))],
  );
}

// Whether the particle a thread has been given is one in use.
//
// `id` counts through the particles, the painted ones first. True if there is
// a particle there and it has not been removed.
fn live(id: u32) -> bool {
  return f32(id) < params.count + params.born && particles[slot(id)].mass > 0.0;
}

// Feed the fastest particle into the Courant condition.
//
// One thread per particle: `id.x` counts through them. Nothing comes back: the
// particle's speed goes into `maxSpeed` if it beats what is there.
@compute @workgroup_size(64)
fn speed(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if there is no particle here
  if (!live(id.x)) { return; }

  // Offer the faster of its two velocity components (positive floats order like their bits)
  let v = abs(particles[slot(id.x)].vel);
  atomicMax(&maxSpeed, bitcast<u32>(max(v.x, v.y)));
}

// Leapfrog. The potential belongs to the current positions, so this kick is the
// second half of the last step and the first half of this one together.
//
// One thread per particle: `id.x` counts through them. Nothing comes back: the
// particle is kicked, drifted, seen to at the edges and written back. A sink
// first collects the gas it was given.
@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if there is no particle here
  if (!live(id.x)) { return; }
  var p = particles[slot(id.x)];

  // Is it a sink?
  if (p.kind == 2.0) {
    // A sink collects what the gas in its reach gave up this step
    let home = vec2i(floor(p.pos * params.n));
    var got = vec3f(0.0);
    for (var j = -REACH_CELLS; j <= REACH_CELLS; j++) {
      for (var i = -REACH_CELLS; i <= REACH_CELLS; i++) {
        let k = TRADE * cellIndex(home + vec2i(i, j)) + 3u;

        // Taking it empties the cell, so two sinks that overlap never both get it
        let mass = bitcast<f32>(atomicExchange(&trade[k], 0u));

        // Did the cell give anything? (A claim still standing is negative.) Take its momentum too
        if (mass > 0.0) {
          got += vec3f(mass, bitcast<f32>(atomicLoad(&trade[k + 1u])), bitcast<f32>(atomicLoad(&trade[k + 2u])));
        }
      }
    }

    // Swallow it, keeping the momentum of sink and gas together. What it swallowed has
    // feedback energy still to give out.
    p.vel = (p.mass * p.vel + got.yz) / (p.mass + got.x);
    p.mass += got.x;
    p.fresh += got.x;
  }

  // Is gravity on?
  if (params.gravity > 0.0) {
    // Interpolate between the four nearest cell centres, with the same weights as the deposit
    let g = p.pos * params.n - 0.5;
    let c = vec2i(floor(g));
    let f = g - floor(g);
    let grad = mix(
      mix(gradAt(c), gradAt(c + vec2i(1, 0)), f.x),
      mix(gradAt(c + vec2i(0, 1)), gradAt(c + vec2i(1, 1)), f.x),
      f.y,
    );

    // Kick: half of the last step and half of this one
    p.vel -= 0.5 * (params.dtPrev + params.dt) * grad;
  }

  // Drift
  p.pos += params.dt * p.vel;

  // Has it left the box? Each direction in turn
  let box = vec2f(params.nx, params.ny) / params.n;
  for (var axis = 0; axis < 2; axis++) {
    // Nothing to do if it is still inside along this direction
    let x = p.pos[axis];
    let length = box[axis];
    if (x >= 0.0 && x < length) { continue; }

    // What does the edge it crossed do?
    let kind = edgeKind(axis, select(-1, 1, x > 0.0));
    if (kind == WRAP) {
      // Round to the far side
      p.pos[axis] = x - length * floor(x / length);
    } else if (kind == WALL) {
      // Bounced back the way it came
      p.pos[axis] = clamp(select(-x, 2.0 * length - x, x > 0.0), 0.0, length * 0.999999);
      p.vel[axis] = -p.vel[axis];
    } else {
      // Gone through an open edge, or out against the wind
      p.mass = 0.0;
    }
  }
  particles[slot(id.x)] = p;
}

// Add to a cell from many particles at once. Atomics are integers, so the float is swapped in by
// bit pattern.
//
// `c` is the cell (one off the grid goes to its stand-in) and `value` what to
// add to its deposit. Nothing comes back.
fn add(c: vec2i, value: f32) {
  let k = cellIndex(c);

  // Keep trying until nobody else has changed the cell between our read and our write
  loop {
    let old = atomicLoad(&deposit[k]);
    let swapped = atomicCompareExchangeWeak(&deposit[k], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (swapped.exchanged) { break; }
  }
}

// Share each particle's mass between the four nearest cells, as a density.
//
// One thread per particle: `id.x` counts through them. Nothing comes back: the
// shares are added to `deposit`.
@compute @workgroup_size(64)
fn spread(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if there is no particle here
  if (!live(id.x)) { return; }
  let p = particles[slot(id.x)];

  // Where does it sit among the four nearest cell centres?
  let g = p.pos * params.n - 0.5;
  let c = vec2i(floor(g));
  let f = g - floor(g);

  // Its mass as a density in one cell, shared out by how near each centre is
  let density = p.mass * params.n * params.n;
  add(c, density * (1.0 - f.x) * (1.0 - f.y));
  add(c + vec2i(1, 0), density * f.x * (1.0 - f.y));
  add(c + vec2i(0, 1), density * (1.0 - f.x) * f.y);
  add(c + vec2i(1, 1), density * f.x * f.y);
}

// Add to one value of a cell's trade, as `add` does for the deposit.
//
// `k` is the place in the trade buffer and `value` what to add there. Nothing
// comes back.
fn hand(k: u32, value: f32) {
  // Nothing to do if there is nothing to hand over
  if (value == 0.0) { return; }

  // Keep trying until nobody else has changed the value between our read and our write
  loop {
    let old = atomicLoad(&trade[k]);
    let swapped = atomicCompareExchangeWeak(&trade[k], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (swapped.exchanged) { break; }
  }
}

// What particles give the gas for its next step: young stars their feedback
// energy, and sinks a claim on the cells in their reach.
//
// One thread per particle: `id.x` counts through them. Nothing comes back: the
// energy and the claims go into `trade`, and the particle keeps a note of the
// energy it has still to give.
@compute @workgroup_size(64)
fn give(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if there is no particle here
  if (!live(id.x)) { return; }
  let p = particles[slot(id.x)];
  let home = vec2i(floor(p.pos * params.n));

  // Does it have feedback energy still to give?
  if (p.fresh > 0.0) {
    // A steady share each step, and the last of it in one go
    let burnt = select(p.fresh * min(1.0, params.dt / params.burn), p.fresh, p.fresh < 1e-3 * p.mass);
    particles[slot(id.x)].fresh = p.fresh - burnt;

    // As an energy density in the cells it goes to
    let energy = burnt * select(params.feedback, params.sinkFeedback, p.kind == 2.0) * params.n * params.n;

    // Part may go as a push and the rest as heat, each source with its own split
    let pushed = select(params.kick, params.sinkKick, p.kind == 2.0) * energy;
    if (pushed > 0.0) {
      // A quarter to each neighbour, pointing away
      for (var side = 0; side < 4; side++) {
        let way = vec2i((1 - side % 2) * (1 - side), (side % 2) * (2 - side));
        let k = TRADE * cellIndex(home + way);
        hand(k, 0.25 * PUSH * pushed);
        hand(k + 1u, 0.25 * PUSH * pushed * f32(way.x));
        hand(k + 2u, 0.25 * PUSH * pushed * f32(way.y));
      }
    }

    // The heat goes into the cell the particle is in
    if (energy > pushed) { hand(TRADE * cellIndex(home), energy - pushed); }
  }

  // Is it a sink? Then it lays claim to the cells in its reach
  if (p.kind == 2.0) {
    let n = vec2i(i32(params.nx), i32(params.ny));
    for (var j = -REACH_CELLS; j <= REACH_CELLS; j++) {
      for (var i = -REACH_CELLS; i <= REACH_CELLS; i++) {
        // Skip cells beyond its reach, and those off the grid
        let c = home + vec2i(i, j);
        if (length(vec2f(c) + 0.5 - p.pos * params.n) > params.reach) { continue; }
        if (offGrid(c, n)) { continue; }

        // The claim is the sink's mass, negated
        atomicStore(&trade[TRADE * cellIndex(c) + 3u], bitcast<u32>(-p.mass));
      }
    }
  }
}

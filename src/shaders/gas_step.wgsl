// One time step of the Euler equations on a grid of square cells. Each edge
// wraps around, lets gas flow out freely, bounces it back or blows a wind in.
//
// Second order in space and time (MUSCL-Hancock): limited slopes in the
// primitive variables, a half-step predictor, then a Riemann flux at each face.
// Gravity is a kick applied to the state as it is read: the second half of the
// last step's kick and the first half of this one, both from the current potential.
//
// Each cell then settles its own account: gas lost to a sink in reach, feedback
// energy received, cooling, and gas turned into a star.

// The settings and the clock
@group(0) @binding(0) var<storage, read> params: Params;

// The gas as it stands, and where the stepped gas goes
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<rgba32float, write>;

// The potential at cell centres, row by row
@group(0) @binding(3) var<storage, read> phi: array<f32>;

// The particles (we only ever add new stars here) and the counters shared between passes
@group(0) @binding(4) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(5) var<storage, read_write> tally: Tally;

// Where particles and gas hand things to each other, TRADE values per cell
@group(0) @binding(6) var<storage, read_write> trade: array<atomic<u32>>;

// What a cell brings to the faces around it: its state at the half step and how it slopes.
struct Cell {
  w: vec4f,  // primitive state advanced half a step
  sx: vec4f, // limited difference across the cell in x
  sy: vec4f, // limited difference across the cell in y
  jump: f32, // largest fractional pressure step to a neighbour; large in a shock
};

// Pressure steps above this mark a shock.
const SHOCK = 0.5;

// Density or pressure steps above this mark a cliff.
const CLIFF = 8.0;

// The cell that stands in for `c` when it lies off the grid.
//
// `c` is any cell, on the grid or off it. We get back a cell on the grid.
fn inGrid(c: vec2i) -> vec2i {
  return foldCell(c, vec2i(textureDimensions(src)));
}

// What lies beyond an edge, given the state `u` of the cell standing in for it.
//
// `u` is that conserved state and `axis` the direction (0 for x, 1 for y).
// `side` is -1, 0 or 1: below, within or above the grid in that direction. We
// get back the conserved state to use there.
fn beyond(u: vec4f, axis: i32, side: i32) -> vec4f {
  // Nothing to do if we are on the grid, or the edge just leads round to the far side
  let kind = edgeKind(axis, side);
  if (side == 0 || kind == WRAP) { return u; }

  // Which way does this edge face?
  var along = vec2f(1.0, 0.0);
  if (axis == 1) { along = vec2f(0.0, 1.0); }

  // Is a wind blowing in here?
  if (kind == WIND) {
    // The wind: the same gas, blowing in at the same speed, for ever
    let rho = params.windDensity;
    return vec4f(rho, -f32(side) * rho * params.wind * along, params.windPressure / (params.gamma - 1.0) + 0.5 * rho * params.wind * params.wind);
  }

  // A wall is a mirror. Beyond an open edge is a copy of the edge cell, so gas leaves freely; if
  // that copy would flow back in, its motion is mirrored too: nothing enters, and gas pulled away
  // from the edge simply thins out behind it.
  if (kind == WALL || dot(u.yz, along) * f32(side) < 0.0) { return vec4f(u.x, u.yz * (1.0 - 2.0 * along), u.w); }
  return u;
}

// The potential in a cell, with the usual stand-in for one off the grid.
//
// `c` is the cell. We get back the potential at its centre.
fn phiAt(c: vec2i) -> f32 {
  let w = inGrid(c);
  return phi[w.y * i32(textureDimensions(src).x) + w.x];
}

// Conserved state of a cell with the pending gravity kick applied.
//
// `cell` is the cell, which may lie off the grid. We get back its conserved
// state (density, x momentum, y momentum, energy), with whatever the edge does
// to it if it is beyond one.
fn stateAt(cell: vec2i) -> vec4f {
  // Find the cell standing in for this one, and which side of the grid we are off (if any)
  let c = inGrid(cell);
  let n = vec2i(textureDimensions(src));
  let side = vec2i(cell >= n) - vec2i(cell < vec2i(0));

  // Read the gas, and kick it if gravity is on
  var u = textureLoad(src, c, 0);
  if (params.gravity != 0.0) { u = kicked(u, c); }

  // The edge is seen to after the kick, so a wall mirrors the gas as it will be
  return beyond(beyond(u, 0, side.x), 1, side.y);
}

// Give a cell its gravity kick: the second half of the last step's and the
// first half of this one's, both from the current potential.
//
// `u` is the cell's conserved state and `c` the cell (on the grid). We get back
// the state with its momentum kicked and its energy changed by exactly what the
// kick does to the energy of its motion.
fn kicked(u: vec4f, c: vec2i) -> vec4f {
  // The pull is minus the gradient of the potential, from the cells either side
  let pull = -0.5 * params.n * vec2f(
    phiAt(c + vec2i(1, 0)) - phiAt(c - vec2i(1, 0)),
    phiAt(c + vec2i(0, 1)) - phiAt(c - vec2i(0, 1)),
  );

  // Half of the last step and half of this one
  let tau = 0.5 * (params.dtPrev + params.dt);

  // The work done on the gas, so the heat is left just as it was
  let work = tau * dot(u.yz, pull) + 0.5 * tau * tau * u.x * dot(pull, pull);
  return vec4f(u.x, u.yz + tau * u.x * pull, u.w + work);
}

// The primitive state of a cell, kicked and with its edge seen to.
//
// `c` is the cell, which may lie off the grid. We get back (density, vx, vy, pressure).
fn load(c: vec2i) -> vec4f {
  return toPrim(stateAt(c), params.gamma);
}

// Monotonised central limiter: zero at extrema, otherwise the smallest of
// twice either one-sided difference and the centred difference.
//
// `a` and `b` are the differences to the neighbour on either side, a value
// each for the four primitive variables. We get back the limited difference
// across the cell for each.
fn limit(a: vec4f, b: vec4f) -> vec4f {
  let s = sign(a) * min(min(2.0 * abs(a), 2.0 * abs(b)), 0.5 * abs(a + b));
  return select(vec4f(0.0), s, a * b > vec4f(0.0));
}

// Hold a primitive state up to the least density and pressure allowed.
//
// `w` is (density, vx, vy, pressure). We get back the same with the floors applied.
fn floors(w: vec4f) -> vec4f {
  return vec4f(max(w.x, RHO_FLOOR), w.yz, max(w.w, P_FLOOR));
}

// Everything the faces round a cell need from it: its limited slopes, its
// state advanced half a step and how sharp a pressure step it sits on.
//
// `c` is the cell, which may lie off the grid. We get back its `Cell`.
fn cell(c: vec2i) -> Cell {
  // Load the cell and its four neighbours
  let w = load(c);
  let x0 = load(c - vec2i(1, 0));
  let x1 = load(c + vec2i(1, 0));
  let y0 = load(c - vec2i(0, 1));
  let y1 = load(c + vec2i(0, 1));

  // Limited slopes across the cell each way
  var sx = limit(w - x0, x1 - w);
  var sy = limit(w - y0, y1 - w);

  // How big is the largest pressure step to a neighbour, as a fraction of the lower pressure?
  let high = max(max(x0.w, x1.w), max(y0.w, y1.w));
  let low = min(min(x0.w, x1.w), min(y0.w, y1.w));
  let jump = max(high - w.w, w.w - low) / min(low, w.w);

  // At a cliff, where a neighbour is many times denser or at many times the
  // pressure, sloped cells can overshoot into negative density. Flat cells
  // cannot, so there the scheme drops to first order.
  let dense = max(max(x0.x, x1.x), max(y0.x, y1.x));
  let thin = min(min(x0.x, x1.x), min(y0.x, y1.x));
  if (max(jump, max(dense - w.x, w.x - thin) / min(thin, w.x)) > CLIFF) {
    sx = vec4f(0.0);
    sy = vec4f(0.0);
  }

  // Primitive-form Euler equations, with cell differences standing in for gradients
  let g = params.gamma;
  let ddt = vec4f(
    -(w.y * sx.x + w.x * sx.y) - (w.z * sy.x + w.x * sy.z),
    -(w.y * sx.y + sx.w / w.x) - w.z * sy.y,
    -w.y * sx.z - (w.z * sy.z + sy.w / w.x),
    -(w.y * sx.w + g * w.w * sx.y) - (w.z * sy.w + g * w.w * sy.z),
  );

  // Advance half a step (the predictor), keeping density and pressure off the floor
  let half = 0.5 * params.dt * params.n;
  return Cell(floors(w + half * ddt), sx, sy, jump);
}

// Primitive state to conserved.
//
// `w` is (density, vx, vy, pressure). We get back (density, x momentum, y momentum, energy).
fn conserved(w: vec4f) -> vec4f {
  return vec4f(w.x, w.x * w.y, w.x * w.z, w.w / (params.gamma - 1.0) + 0.5 * w.x * dot(w.yz, w.yz));
}

// Flux through a face whose normal is x. States are (density, normal
// velocity, transverse velocity, pressure); the flux is in the same order.
//
// Normally HLLC, which keeps contacts and shear layers sharp. Beside a shock
// (`rough`) it falls back to HLL, which smears them: a shock lying along the
// grid is unstable to ripples across it under HLLC, and that smearing damps them.
//
// `l` and `r` are the states on the low and high sides of the face and `rough`
// says whether either cell sits on a shock. We get back the flux of (density,
// normal momentum, transverse momentum, energy).
fn riemann(l: vec4f, r: vec4f, rough: bool) -> vec4f {
  // Sound speeds either side, and from them the fastest waves going each way
  let g = params.gamma;
  let cl = sqrt(g * l.w / l.x);
  let cr = sqrt(g * r.w / r.x);
  let sl = min(l.y - cl, r.y - cr);
  let sr = max(l.y + cl, r.y + cr);

  // The conserved states and their fluxes
  let ul = conserved(l);
  let ur = conserved(r);
  let fl = vec4f(ul.y, ul.y * l.y + l.w, ul.z * l.y, (ul.w + l.w) * l.y);
  let fr = vec4f(ur.y, ur.y * r.y + r.w, ur.z * r.y, (ur.w + r.w) * r.y);

  // Is everything going one way? Then the flux is just that side's
  if (sl >= 0.0) { return fl; }
  if (sr <= 0.0) { return fr; }

  // Beside a shock? Then it's HLL, one smeared state between the two waves
  if (rough) { return (sr * fl - sl * fr + sl * sr * (ur - ul)) / (sr - sl); }

  // Speed of the contact between the two star states
  let ml = l.x * (sl - l.y);
  let mr = r.x * (sr - r.y);
  let star = (r.w - l.w + ml * l.y - mr * r.y) / (ml - mr);

  // Which star state lies on the face? The left one if the contact is moving right...
  if (star >= 0.0) {
    let k = ml / (sl - star);
    let us = k * vec4f(1.0, star, l.z, ul.w / l.x + (star - l.y) * (star + l.w / ml));
    return fl + sl * (us - ul);
  }

  // ...and the right one if not
  let k = mr / (sr - star);
  let us = k * vec4f(1.0, star, r.z, ur.w / r.x + (star - r.y) * (star + r.w / mr));
  return fr + sr * (us - ur);
}

// The same flux through a face whose normal is y: swap the velocity roles in and out.
//
// `l` and `r` are the primitive states (density, vx, vy, pressure) below and
// above the face and `rough` says whether either cell sits on a shock. We get
// back the flux of (density, x momentum, y momentum, energy).
fn riemannY(l: vec4f, r: vec4f, rough: bool) -> vec4f {
  return riemann(l.xzyw, r.xzyw, rough).xzyw;
}

// A number from 0 to 1 that differs from cell to cell, step to step and `salt` to `salt`.
//
// `k` is the cell's index and `salt` tells apart the draws a cell makes in one
// step. We get back the number.
fn chance(k: u32, salt: u32) -> f32 {
  // Mix the cell, the time and the salt together, then scramble the bits
  var x = (k ^ bitcast<u32>(params.time)) * 747796405u + salt * 2891336453u + 1u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return f32((x >> 22u) ^ x) / 4294967296.0;
}

// The gas in one cell, as the processes below pass it along: density, momentum
// and heat (its energy without the energy of its motion).
struct Gas {
  rho: f32,
  mom: vec2f,
  heat: f32,
};

// Black holes feeding. A cell in a sink's reach holds the sink's mass, negated,
// as a claim. Its gas falls in on the time an orbit round the sink and the gas
// gathered there takes, more slowly the hotter it is, as in Bondi accretion.
// The cell leaves what it gave for the sink to collect.
//
// `before` is the gas in the cell and `k` the cell's index. We get back the
// gas that is left.
fn fed(before: Gas, k: u32) -> Gas {
  var gas = before;
  let g = params.gamma;
  let G = params.gravity / (4.0 * PI);
  let area = 1.0 / (params.n * params.n);

  // Nothing to do if no sink has a claim on us
  let claim = bitcast<f32>(atomicLoad(&trade[TRADE * k + 3u]));
  if (claim == 0.0) { return gas; }

  var given = vec3f(0.0);
  let reach = params.reach / params.n;

  // In two dimensions the orbital speed round a mass is the same at every distance
  let orbit = 2.0 * G * (-claim + gas.rho * PI * reach * reach);

  // Is it a sink's claim (those are negative), and are sinks hungry?
  if (claim < 0.0 && params.appetite > 0.0) {
    // Work out the share that falls in this step and take it out of the gas
    let sound = g * (g - 1.0) * gas.heat / gas.rho;
    let share = 1.0 - exp(-params.dt * params.appetite * sqrt(orbit) / reach * pow(orbit / (orbit + sound), 1.5));
    given = share * area * vec3f(gas.rho, gas.mom);
    gas.rho *= 1.0 - share;
    gas.mom *= 1.0 - share;
    gas.heat *= 1.0 - share;
  }

  // Leave the mass and momentum we gave where the claim was, for the sink to collect
  atomicStore(&trade[TRADE * k + 3u], bitcast<u32>(given.x));
  atomicStore(&trade[TRADE * k + 4u], bitcast<u32>(given.y));
  atomicStore(&trade[TRADE * k + 5u], bitcast<u32>(given.z));
  return gas;
}

// Feedback: the energy left here by young stars and feeding black holes. What
// came with a direction goes into motion that way; the rest is heat.
//
// `before` is the gas in the cell and `k` the cell's index. We get back the
// gas with the energy in it.
fn heated(before: Gas, k: u32) -> Gas {
  var gas = before;

  // Nothing to do if nothing was left for us
  let energy = bitcast<f32>(atomicExchange(&trade[TRADE * k], 0u));
  if (energy <= 0.0) { return gas; }

  // Take the push that came with it (emptying the cell's trade as we go)
  let push = vec2f(
    bitcast<f32>(atomicExchange(&trade[TRADE * k + 1u], 0u)),
    bitcast<f32>(atomicExchange(&trade[TRADE * k + 2u], 0u)),
  );

  // TODO: energy that would take thin gas past HOT is dropped, not shared with neighbours.
  let most = gas.rho * HOT / (params.gamma - 1.0);

  // The part with a direction goes into motion that way
  let along = min(min(length(push), energy), most);
  if (along > 0.0) { gas.mom += normalize(push) * sqrt(2.0 * gas.rho * along); }

  // The rest is heat, as far as HOT (gas already hotter than that stays as it is)
  gas.heat = min(gas.heat + energy - along, max(gas.heat, most));
  return gas;
}

// Cooling at a rate that goes as density squared times the square root of
// temperature, which has an exact answer over a step however long.
//
// `before` is the gas in the cell. We get back the gas, cooled.
fn cooled(before: Gas) -> Gas {
  var gas = before;
  let g = params.gamma;

  // Is cooling on, and are we above the coldest allowed?
  let temp = (g - 1.0) * gas.heat / gas.rho;
  if (params.cooling <= 0.0 || temp <= params.floorTemp) { return gas; }

  // The square root of temperature falls steadily, and stops at the floor
  let root = max(sqrt(params.floorTemp), sqrt(temp) - 0.5 * params.cooling * gas.rho * params.dt);
  gas.heat = gas.rho * root * root / (g - 1.0);
  return gas;
}

// Star formation. Gas that is dense, flowing together (`converging`) and too
// cold to hold itself up turns into stars, a share each free-fall time and one
// star at a time by chance. Too cold means its own gravity beats its pressure
// across a few cells: in a sheet, sound speed squared under G times density
// times that length.
//
// `before` is the gas in the cell, `c` the cell, `k` its index and
// `converging` whether the gas around it is flowing together. We get back the
// gas that is left.
fn formed(before: Gas, c: vec2i, k: u32, converging: bool) -> Gas {
  var gas = before;
  let g = params.gamma;
  let G = params.gravity / (4.0 * PI);
  let area = 1.0 / (params.n * params.n);

  // Can this cell make a star at all?
  let cold = g * (g - 1.0) * gas.heat / gas.rho < G * gas.rho * JEANS_CELLS / params.n;
  if (params.forming <= 0.0 || gas.rho <= params.dense || !converging || !cold) { return gas; }

  // Does it make one this step?
  let mass = min(params.starMass, 0.5 * gas.rho * area);
  if (chance(k, 0u) >= params.efficiency * params.dt * sqrt(G * gas.rho) * gas.rho * area / mass) { return gas; }

  // Ok, we have a star, but is there room for it?
  let s = atomicAdd(&tally.born, 1u);
  if (f32(s) >= params.bornLimit || params.count + f32(s) >= params.limit) {
    atomicSub(&tally.born, 1u);
    return gas;
  }

  // Make the star and take its mass out of the gas
  let at = (vec2f(c) + vec2f(chance(k, 1u), chance(k, 2u))) / params.n;
  particles[POOL - 1u - s] = Particle(at, gas.mom / gas.rho, mass, 0.0, mass, params.time);
  let kept = 1.0 - mass / (gas.rho * area);
  gas.rho *= kept;
  gas.mom *= kept;
  gas.heat *= kept;
  return gas;
}

// Step one cell: move the gas, then let each process take its turn with it.
//
// `id` is the cell this thread has been given. Nothing comes back: the new
// state is written to `dst`.
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  // Get this cell and its four neighbours, each at the half step with its slopes
  let c = vec2i(id.xy);
  let me = cell(c);
  let left = cell(c - vec2i(1, 0));
  let right = cell(c + vec2i(1, 0));
  let down = cell(c - vec2i(0, 1));
  let up = cell(c + vec2i(0, 1));

  // Each face is judged from the two cells it joins, so both compute the same flux
  let fxLo = riemann(floors(left.w + 0.5 * left.sx), floors(me.w - 0.5 * me.sx), max(left.jump, me.jump) > SHOCK);
  let fxHi = riemann(floors(me.w + 0.5 * me.sx), floors(right.w - 0.5 * right.sx), max(me.jump, right.jump) > SHOCK);
  let fyLo = riemannY(floors(down.w + 0.5 * down.sy), floors(me.w - 0.5 * me.sy), max(down.jump, me.jump) > SHOCK);
  let fyHi = riemannY(floors(me.w + 0.5 * me.sy), floors(up.w - 0.5 * up.sy), max(me.jump, up.jump) > SHOCK);

  // Take what flowed out through the four faces from the (kicked) state
  let u = stateAt(c) - params.dt * params.n * (fxHi - fxLo + fyHi - fyLo);

  // Last line of defence: no cell is left with less than the least density or
  // heat. A cell emptied that far starts again at rest, since what little
  // momentum it kept would otherwise be a huge speed and stall the clock.
  let rho = max(u.x, RHO_FLOOR);
  let mom = select(vec2f(0.0), u.yz, u.x >= RHO_FLOOR);
  var gas = Gas(rho, mom, max(u.w - 0.5 * dot(mom, mom) / rho, P_FLOOR / (params.gamma - 1.0)));

  // The gas has moved; now each process takes its turn with what is in the cell
  let k = u32(c.y) * u32(params.nx) + u32(c.x);
  let converging = right.w.y - left.w.y + up.w.z - down.w.z < 0.0;
  gas = fed(gas, k);
  gas = heated(gas, k);
  gas = cooled(gas);
  gas = formed(gas, c, k, converging);

  // Done! Put the energy of motion back with the heat and write the cell out
  textureStore(dst, c, vec4f(gas.rho, gas.mom, 0.5 * dot(gas.mom, gas.mom) / gas.rho + gas.heat));
}

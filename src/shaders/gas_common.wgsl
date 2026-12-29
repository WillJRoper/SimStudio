// Shared by every simulation pass. Gas state is conserved: (density, x momentum, y momentum, energy).

// The settings and the clock, shared by every pass. The page writes them by
// their place in the list, so the order here matters.
struct Params {
  dt: f32,          // time step chosen by the clock pass
  time: f32,        // simulation time so far
  gamma: f32,       // adiabatic index
  cfl: f32,         // Courant factor
  tEnd: f32,        // steps stop advancing once time reaches this
  n: f32,           // grid cells per unit length
  dtPrev: f32,      // the time step before this one
  gravity: f32,     // 4 pi G; zero switches gravity off
  meanDensity: f32, // mean density of gas and particles together
  count: f32,       // particles in use
  nx: f32,          // grid cells across
  ny: f32,          // grid cells down
  edges: f32,       // what each of the four edges does: see WRAP and the rest
  born: f32,        // particles the gas has made; kept up by the clock pass
  limit: f32,       // most particles there may be
  bornLimit: f32,   // most the gas may have made before the page next looks
  cooling: f32,     // cooling rate; zero switches cooling off
  floorTemp: f32,   // temperature at which cooling stops
  forming: f32,     // 1 while dense gas turns into stars
  dense: f32,       // density above which it does
  efficiency: f32,  // share of that gas turned into stars each free-fall time
  starMass: f32,    // mass of a new star
  feedback: f32,    // energy given back per unit mass of new star; zero switches it off
  kick: f32,        // share of it given as an outward push rather than as heat
  burn: f32,        // time over which a new star gives out its feedback energy
  reach: f32,       // how far a sink reaches for gas, in cells; no more than REACH_CELLS
  appetite: f32,    // how fast sinks swallow gas, as a multiple of the orbital rate; zero stops them
  sinkFeedback: f32, // energy given back per unit mass a sink swallows
  sinkKick: f32,    // share of that given as an outward push
  wind: f32,        // speed of the gas a windy edge blows in
  windDensity: f32, // its density
  windPressure: f32, // and its pressure
  bodySize: f32,    // radius of the mark each particle is drawn as, in map cells; zero for the usual fine speck
  spare0: f32,
  spare1: f32,
  spare2: f32,
};

// What an edge of the box does. `params.edges` holds one for each edge, two bits apiece: left,
// right, top, bottom. Opposite edges wrap together or not at all.

// The edge leads round to the far side.
const WRAP = 0;

// The edge lets things out.
const OPEN = 1;

// The edge bounces them back.
const WALL = 2;

// Gas blows in through the edge.
const WIND = 3;

// What the edge at one end of a direction does.
//
// `axis` is the direction (0 for x, 1 for y) and `side` picks the end: below
// zero for the low end, above for the high one. We get back one of WRAP, OPEN,
// WALL and WIND.
fn edgeKind(axis: i32, side: i32) -> i32 {
  return (i32(params.edges) >> u32(4 * axis + select(0, 2, side > 0))) & 3;
}

// Does the box wrap round along a direction?
//
// `axis` is the direction (0 for x, 1 for y). Opposite edges wrap together, so
// asking the low one is enough. True if it wraps.
fn wraps(axis: i32) -> bool {
  return edgeKind(axis, -1) == WRAP;
}

// The index standing in for `c` along a direction of `n` cells: round the back, mirrored in a
// wall, or the edge cell.
//
// `c` is the index, which may be off the grid, `n` the number of cells that way
// and `axis` the direction (0 for x, 1 for y). We get back an index on the grid.
fn fold(c: i32, n: i32, axis: i32) -> i32 {
  // Does this direction wrap? Then go round the back
  if (wraps(axis)) { return ((c % n) + n) % n; }

  // Off the low end or the high end with a wall there? Then it's the cell's mirror image
  if (c < 0 && edgeKind(axis, -1) == WALL) { return min(-1 - c, n - 1); }
  if (c >= n && edgeKind(axis, 1) == WALL) { return max(2 * n - 1 - c, 0); }

  // Otherwise the edge cell stands in for anything beyond it
  return clamp(c, 0, n - 1);
}

// The cell standing in for `c` on a grid of `n` cells, folding each direction in turn.
//
// `c` is the cell, which may be off the grid, and `n` the size of the grid. We
// get back a cell on the grid.
fn foldCell(c: vec2i, n: vec2i) -> vec2i {
  return vec2i(fold(c.x, n.x, 0), fold(c.y, n.y, 1));
}

// Whether a cell lies beyond an edge that does not wrap.
//
// `c` is the cell and `n` the size of the grid. True if the cell is off the
// grid in a direction that does not lead round to the far side.
fn offGrid(c: vec2i, n: vec2i) -> bool {
  return (!wraps(0) && (c.x < 0 || c.x >= n.x)) || (!wraps(1) && (c.y < 0 || c.y >= n.y));
}

// One particle: a star, a bit of dark matter or a sink. The page reads and
// writes these eight floats at a time.
struct Particle {
  pos: vec2f,
  vel: vec2f,
  mass: f32,  // zero marks an unused slot
  kind: f32,  // 0 star, 1 dark matter, 2 sink
  fresh: f32, // mass whose feedback energy is still to be given out
  born: f32,  // the time a star formed; 0 for anything painted
};

// Counters shared between passes.
struct Tally {
  speed: atomic<u32>, // fastest signal speed this step, as the bits of a float
  born: atomic<u32>,  // particles the gas has made
};

// Pi, as near as a float holds it.
const PI = 3.14159265;

// Half-width of the square of cells that covers a sink's reach.
const REACH_CELLS = 3;

// Values per cell in the trade buffer, where particles and gas hand things to each other:
// feedback energy and its push (x, y), then a sink's claim or the mass and momentum (x, y) it is
// given.
const TRADE = 6u;

// Share of feedback energy that ends up as motion when it is given as a push;
// the rest is taken to be radiated away at once, as it is behind a real blast wave.
const PUSH = 0.1;

// Feedback heats or pushes gas no further than this temperature, or the time step would collapse.
const HOT = 20.0;

// Gas makes stars when it cannot hold itself up across this many cells.
const JEANS_CELLS = 4.0;

// Where a particle lives in the pool. Painted particles fill the pool from the
// bottom; those the gas makes fill it from the top.
//
// `i` counts through the particles in use, the painted ones first. We get back
// the particle's slot in the pool.
fn slot(i: u32) -> u32 {
  // A painted one? Those sit where they are counted
  let painted = u32(params.count);
  if (i < painted) { return i; }

  // If not, the gas made it, so count down from the top
  return POOL - 1u - (i - painted);
}

// The least density a cell may hold.
const RHO_FLOOR = 1e-6;

// The least pressure a cell may hold.
const P_FLOOR = 1e-8;

// Conserved state to primitive (density, vx, vy, pressure).
//
// `u` is the conserved state (density, x momentum, y momentum, energy) and
// `gamma` the adiabatic index. We get back the primitive state, with density
// and pressure held up to their floors.
fn toPrim(u: vec4f, gamma: f32) -> vec4f {
  let rho = max(u.x, RHO_FLOOR);
  let v = u.yz / rho;

  // Pressure comes from what is left of the energy once the motion is taken out
  let p = max((gamma - 1.0) * (u.w - 0.5 * rho * dot(v, v)), P_FLOOR);
  return vec4f(rho, v, p);
}

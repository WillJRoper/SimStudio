// Multigrid solver for the Poisson equation, on a periodic grid or an isolated one.
//
// Each level halves the resolution. Smoothing removes the error at the scale
// of a level's cells; what remains is passed down as a coarser problem and its
// solution added back on the way up.

// One level of the solver: the size of its grid and what its edges do.
struct Level {
  nx: u32,
  ny: u32,
  h2: f32,    // cell size squared
  edges: u32, // 0 periodic; 1 isolated, finest level; 2 isolated, coarser level. Add 4 if left-right still wraps, 8 if top-bottom does
};

// The total and centre of the source, which set the potential on the edges of an isolated box.
struct Moments {
  total: f32,    // sum of the source times cell area
  centre: vec2f, // centre of mass
};

// The level we are working on
@group(0) @binding(0) var<uniform> level: Level;

// Its potential (or, on the coarser levels, its correction) and its source
@group(0) @binding(1) var<storage, read_write> phi: array<f32>;
@group(0) @binding(2) var<storage, read_write> source: array<f32>;

// The same pair for the level below, at half the resolution
@group(0) @binding(3) var<storage, read_write> coarsePhi: array<f32>;
@group(0) @binding(4) var<storage, read_write> coarseSource: array<f32>;

// What the moments pass found
@group(0) @binding(5) var<storage, read> moments: Moments;

// Where a cell of this level sits in its arrays.
//
// `x` and `y` are the cell, which must be on the grid. We get back its index.
fn at(x: i32, y: i32) -> u32 {
  return u32(y * i32(level.nx) + x);
}

// The potential in a cell, including cells just off the grid.
//
// `sx` and `sy` are the cell, on the grid or one step off it. We get back the
// potential there.
fn phiAt(sx: i32, sy: i32) -> f32 {
  let nx = i32(level.nx);
  let ny = i32(level.ny);

  // TODO: a box that wraps one way only takes the far potential of a lone mass on its other two
  // edges, ignoring the copies of itself along the wrapped direction; sum over those copies if
  // that ever shows.
  let x = select(sx, (sx + nx) % nx, level.edges == 0u || (level.edges & 4u) != 0u);
  let y = select(sy, (sy + ny) % ny, level.edges == 0u || (level.edges & 8u) != 0u);

  // Are we on the grid (perhaps after going round the back)? Then just read it
  if (x >= 0 && x < nx && y >= 0 && y < ny) { return phi[at(x, y)]; }

  // Isolated: the value on the box edge is known, and the cell outside mirrors
  // the cell inside about it. Every level then puts the edge in the same place.
  let ix = clamp(x, 0, nx - 1);
  let iy = clamp(y, 0, ny - 1);

  // Coarser levels solve for a correction, which is zero on the edge
  var edge = 0.0;

  // Is this the finest level? Then the edge takes the real potential
  if ((level.edges & 3u) == 1u) {
    // Far from everything, the potential is that of all the mass at its centre:
    // in two dimensions, a logarithm of distance.
    let h = sqrt(level.h2);
    let face = (0.5 * vec2f(f32(x + ix), f32(y + iy)) + 0.5) * h;
    edge = moments.total / 6.2831853 * log(max(length(face - moments.centre), h));
  }
  return 2.0 * edge - phi[at(ix, iy)];
}

// The sum of the potential in a cell's four neighbours.
//
// `x` and `y` are the cell, on the grid. We get back the sum.
fn neighbours(x: i32, y: i32) -> f32 {
  return phiAt(x - 1, y) + phiAt(x + 1, y) + phiAt(x, y - 1) + phiAt(x, y + 1);
}

// Red-black Gauss-Seidel: cells of one colour only read cells of the other, so a half sweep can
// run in parallel. `over` above 1 overshoots each update, which converges faster when a level has
// to be solved outright.
//
// `id` is the cell this thread has been given, `colour` the colour being swept
// (0 red, 1 black) and `over` how far to go towards the settled value. Nothing
// comes back: the cell's potential is updated in place.
fn relax(id: vec3u, colour: u32, over: f32) {
  // Nothing to do if we are off the grid or the cell is the other colour
  if (id.x >= level.nx || id.y >= level.ny || ((id.x + id.y) & 1u) != colour) { return; }
  let x = i32(id.x);
  let y = i32(id.y);

  // The value that would satisfy the equation here, given the neighbours as they are
  let settled = 0.25 * (neighbours(x, y) - level.h2 * source[at(x, y)]);
  phi[at(x, y)] = mix(phi[at(x, y)], settled, over);
}

// One smoothing half sweep over the red cells. `id` is the cell; nothing comes back.
@compute @workgroup_size(8, 8)
fn relaxRed(@builtin(global_invocation_id) id: vec3u) { relax(id, 0u, 1.0); }

// One smoothing half sweep over the black cells. `id` is the cell; nothing comes back.
@compute @workgroup_size(8, 8)
fn relaxBlack(@builtin(global_invocation_id) id: vec3u) { relax(id, 1u, 1.0); }

// The coarsest level has nothing below it, so it is solved by many over-relaxed sweeps.
// This is the red half of one. `id` is the cell; nothing comes back.
@compute @workgroup_size(8, 8)
fn solveRed(@builtin(global_invocation_id) id: vec3u) { relax(id, 0u, 1.7); }

// The black half of an over-relaxed sweep. `id` is the cell; nothing comes back.
@compute @workgroup_size(8, 8)
fn solveBlack(@builtin(global_invocation_id) id: vec3u) { relax(id, 1u, 1.7); }

// How far a cell is from satisfying the equation: the source less the Laplacian of the potential.
//
// `x` and `y` are the cell, on the grid. We get back what is left over.
fn residual(x: i32, y: i32) -> f32 {
  return source[at(x, y)] - (neighbours(x, y) - 4.0 * phi[at(x, y)]) / level.h2;
}

// Runs over the coarse grid: average what this level failed to solve into the
// coarse source, and start the coarse correction from zero.
//
// `id` is the coarse cell this thread has been given. Nothing comes back: the
// coarse source and correction are written in place.
@compute @workgroup_size(8, 8)
fn coarsen(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if we are off the coarse grid
  let cnx = level.nx / 2u;
  if (id.x >= cnx || id.y >= level.ny / 2u) { return; }

  // The corner of the four fine cells this coarse one covers
  let x = 2 * i32(id.x);
  let y = 2 * i32(id.y);
  let k = id.y * cnx + id.x;

  // Average their residuals and start the correction from nothing
  coarseSource[k] = 0.25 * (residual(x, y) + residual(x + 1, y) + residual(x, y + 1) + residual(x + 1, y + 1));
  coarsePhi[k] = 0.0;
}

// The coarse correction in a coarse cell, including cells just off the coarse grid.
//
// `sx` and `sy` are the coarse cell, on its grid or one step off it. We get
// back the correction there.
fn coarseAt(sx: i32, sy: i32) -> f32 {
  let nx = i32(level.nx / 2u);
  let ny = i32(level.ny / 2u);

  // Go round the back in any direction that wraps
  let x = select(sx, (sx + nx) % nx, level.edges == 0u || (level.edges & 4u) != 0u);
  let y = select(sy, (sy + ny) % ny, level.edges == 0u || (level.edges & 8u) != 0u);

  // On the grid? Then just read it
  if (x >= 0 && x < nx && y >= 0 && y < ny) { return coarsePhi[y * nx + x]; }

  // Mirror about the edge, where the correction is zero; a corner mirrors twice
  let ix = clamp(x, 0, nx - 1);
  let iy = clamp(y, 0, ny - 1);
  let flips = select(1.0, -1.0, ix != x) * select(1.0, -1.0, iy != y);
  return flips * coarsePhi[iy * nx + ix];
}

// Runs over this level: add the coarse correction, interpolated between coarse cell centres.
//
// `id` is the cell this thread has been given. Nothing comes back: the cell's
// potential is corrected in place.
@compute @workgroup_size(8, 8)
fn prolong(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if we are off the grid
  if (id.x >= level.nx || id.y >= level.ny) { return; }

  // Find the coarse cell we sit in (our parent)
  let x = i32(id.x);
  let y = i32(id.y);
  let px = x / 2;
  let py = y / 2;

  // The nearer coarse neighbour on each axis is on the side this cell sits in its parent
  let sx = 2 * (x & 1) - 1;
  let sy = 2 * (y & 1) - 1;

  // Blend the four nearest coarse cells, the parent counting most
  phi[at(x, y)] += (9.0 * coarseAt(px, py) + 3.0 * coarseAt(px + sx, py) + 3.0 * coarseAt(px, py + sy) + coarseAt(px + sx, py + sy)) / 16.0;
}

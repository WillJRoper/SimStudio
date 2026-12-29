// Total and centre of the gravity source, for the potential far from an isolated system.

// What we work out here, for the multigrid solver to set the potential on the edges of the box.
struct Moments {
  total: f32,    // sum of 4 pi G density times cell area
  centre: vec2f, // centre of mass
};

// The settings: the size of the grid and of its cells
@group(0) @binding(0) var<storage, read> params: Params;

// The gravity source on the gas grid, row by row
@group(0) @binding(1) var<storage, read> source: array<f32>;

// One sum per grid row: the source, then the source times x and times y (in cells)
@group(0) @binding(2) var<storage, read_write> rows: array<vec4f>;

// Where the answer goes
@group(0) @binding(3) var<storage, read_write> moments: Moments;

// Sum the source along one grid row, plain and weighted by where each cell's centre is.
//
// One thread per grid row: `id.x` is the row. Nothing comes back: the sums go into `rows`.
@compute @workgroup_size(64)
fn rowSums(@builtin(global_invocation_id) id: vec3u) {
  // Nothing to do if we are past the last row
  if (f32(id.x) >= params.ny) { return; }

  // Walk along the row, adding up the source and its first moments about the corner of the box
  let nx = u32(params.nx);
  var sum = vec4f(0.0);
  for (var x = 0u; x < nx; x++) {
    let s = source[id.x * nx + x];
    sum += vec4f(s, s * (f32(x) + 0.5), s * (f32(id.x) + 0.5), 0.0);
  }
  rows[id.x] = sum;
}

// Add the rows together into the total source and its centre.
//
// Takes no arguments (one thread does the lot) and gives nothing back: the
// answer goes into `moments`.
@compute @workgroup_size(1)
fn total() {
  // Add up every row
  var sum = vec4f(0.0);
  for (var y = 0u; y < u32(params.ny); y++) { sum += rows[y]; }

  // The total is the sum times the area of a cell
  let h = 1.0 / params.n;
  moments.total = sum.x * h * h;

  // The centre is the middle of the box, unless there is something there to have a centre
  moments.centre = 0.5 * vec2f(params.nx, params.ny) * h;
  if (abs(sum.x) > 1e-12) { moments.centre = sum.yz / sum.x * h; }
}

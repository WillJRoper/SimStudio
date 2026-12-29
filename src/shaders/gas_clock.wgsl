// Turn the fastest signal speed into a time step and advance the clock. Runs once per step.

// The settings and the clock (we write the new time step and time back into them)
@group(0) @binding(0) var<storage, read_write> params: Params;

// The counters the other passes fill in: the fastest speed and the particles the gas has made
@group(0) @binding(1) var<storage, read_write> tally: Tally;

// Choose this step's time step and move the clock on.
//
// Takes no arguments (one thread does the lot) and gives nothing back: the
// fastest speed comes out of the tally, and the time step, the one before it,
// the time and the count of particles the gas has made all go into `params`.
@compute @workgroup_size(1)
fn main() {
  // Take the fastest speed, leaving zero behind for the next step to beat
  let speed = bitcast<f32>(atomicExchange(&tally.speed, 0u));

  // The Courant step. Still, cold matter does not get an endless one: the floor on
  // the speed keeps it to a few cells' worth of slow drift.
  let courant = params.cfl / (params.n * max(speed, 1e-2));

  // Never step past tEnd; once we're there, dt is zero and the step pass changes nothing
  let dt = clamp(params.tEnd - params.time, 0.0, courant);

  // Remember the old step (the gravity kick needs both) and move the clock on
  params.dtPrev = params.dt;
  params.dt = dt;
  params.time += dt;

  // Let the page hear how many particles the gas has made
  params.born = f32(atomicLoad(&tally.born));
}

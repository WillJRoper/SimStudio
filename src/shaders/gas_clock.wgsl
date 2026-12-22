// Turn the fastest signal speed into a time step and advance the clock. Runs once per step.

@group(0) @binding(0) var<storage, read_write> params: Params;
@group(0) @binding(1) var<storage, read_write> tally: Tally;

@compute @workgroup_size(1)
fn main() {
  let speed = bitcast<f32>(atomicExchange(&tally.speed, 0u));
  // Still, cold matter does not get an endless step: the floor keeps it to a few cells' worth of slow drift.
  let courant = params.cfl / (params.n * max(speed, 1e-2));
  // Never step past tEnd; once there, dt is zero and the step pass changes nothing.
  let dt = clamp(params.tEnd - params.time, 0.0, courant);
  params.dtPrev = params.dt;
  params.dt = dt;
  params.time += dt;
  params.born = f32(atomicLoad(&tally.born));
}

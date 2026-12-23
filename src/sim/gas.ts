import type { Gpu } from "../gpu";
import clockShader from "../shaders/gas_clock.wgsl?raw";
import speedShader from "../shaders/gas_speed.wgsl?raw";
import paintShader from "../shaders/paint.wgsl?raw";
import stepShader from "../shaders/gas_step.wgsl?raw";
import { edgeCode, edgesOf, wraps, type Edges } from "../edges";
import { BORN_ROOM, common, Gravity, GRID_MULTIPLE, MAX_PARTICLES, PARTICLE_FLOATS, POOL } from "./gravity";

const WORKGROUP = 8;
// Places in `Params`, counted in floats; see the shaders.
const PARAMS_FLOATS = 36;
// Where the size of a particle's mark sits among them.
const BODY_SIZE = 32;
const DT_PREV = 6;
const GAMMA = 2;
const T_END = 4;
const GRAVITY = 7;
const COUNT = 9;
const BORN = 13;
const LIMIT = 14;
const COOLING = 16;
const WIND = 29;
const FOREVER = 1e30;

/** Which physics is switched on, and how strong. */
export interface Physics {
  gravity: boolean;
  /** The gravitational constant. */
  strength: number;
  /** Whether the gas moves. Off, it stays as it is and only its pull is felt. */
  hydro: boolean;
  /** Adiabatic index: how hard the gas pushes back when squeezed. */
  gamma: number;
  cooling: boolean;
  /** How fast gas cools: the rate goes as this times density squared times the square root of temperature. */
  rate: number;
  /** Temperature at which cooling stops. */
  floor: number;
  /** Whether dense gas that is flowing together turns into stars. */
  forming: boolean;
  /** Density above which it does. */
  dense: number;
  /** Share of that gas turned into stars each free-fall time. */
  efficiency: number;
  /** Mass of a new star. */
  starMass: number;
  /** How new stars give energy back to the gas: as heat, as an outward push, or half as each. */
  starHeat: boolean;
  starKick: boolean;
  /** The same for black holes as they swallow gas. */
  holeHeat: boolean;
  holeKick: boolean;
  /** Energy given back per unit mass of new star. */
  energy: number;
  /** Energy given back per unit mass a sink swallows. */
  sinkEnergy: number;
  /** Time over which a new star gives its energy out. */
  burn: number;
  /** Whether sinks, black holes among them, swallow gas. */
  accretion: boolean;
  /** How fast they swallow it, as a multiple of the orbital rate at their reach. */
  appetite: number;
  /** How far they reach for it, in cells; at most 3. */
  reach: number;
}

/** Gas and nothing else. */
export const PLAIN: Physics = {
  gravity: false,
  strength: 1,
  hydro: true,
  gamma: 5 / 3,
  cooling: false,
  rate: 10,
  floor: 0.01,
  forming: false,
  dense: 10,
  efficiency: 0.1,
  starMass: 5e-5,
  starHeat: false,
  starKick: false,
  holeHeat: false,
  holeKick: false,
  energy: 20,
  sinkEnergy: 20,
  burn: 0.05,
  accretion: true,
  appetite: 1,
  reach: 2.5,
};

/** One segment of a brush stroke, in box coordinates. */
export interface Brush {
  a: [number, number];
  b: [number, number];
  radius: number;
  /** What it does to gas: add, set, erase, add a cloud centred on `a`, bring to a temperature, or stir. */
  mode: "add" | "set" | "erase" | "cloud" | "warm" | "stir" | "blast";
  /** Gas density added at the centre, or set; for warm, how far to go; for stir, the speed added. */
  density: number;
  /** Pressure over density of painted gas, or the temperature warm brings gas to. */
  temperature: number;
  /** Full strength right to the edge, where a soft brush fades over its outer half. */
  hard?: boolean;
}
const BRUSH_MODES = ["add", "set", "erase", "cloud", "warm", "stir", "blast"];

/** Everything needed to start a simulation. */
export interface Start {
  /** nx × ny × 4 conserved gas values, row by row. */
  state: Float32Array<ArrayBuffer>;
  gamma: number;
  /** Gravitational constant; zero or absent switches gravity off. */
  gravity?: number;
  /** PARTICLE_FLOATS values per particle. */
  particles?: Float32Array<ArrayBuffer>;
  /** Open edges: gas and particles leave freely and gravity sees nothing outside. Periodic without it. */
  open?: boolean;
  /** What the edges do; given, it overrules `open`. */
  edges?: Edges;
}

/**
 * Gas on an nx × ny grid of square cells, with particles and gravity, advanced
 * entirely on the GPU. The box is periodic or has open edges.
 *
 * Each cell holds (density, x momentum, y momentum, energy) in one texel. A
 * step finds the fastest signal speed, turns it into a time step, updates
 * every cell, moves the particles, then solves for the new potential.
 */
export class GasSim {
  readonly gravity: Gravity;
  private textures: GPUTexture[];
  /** Shared settings and clock; see `Params` in the shaders. */
  readonly params: GPUBuffer;
  private paramsRead: GPUBuffer;
  private maxSpeed: GPUBuffer;
  private speedPipeline: GPUComputePipeline;
  private clockPipeline: GPUComputePipeline;
  private stepPipeline: GPUComputePipeline;
  private speedGroups: GPUBindGroup[];
  private stepGroups: GPUBindGroup[];
  private clockGroup: GPUBindGroup;
  private brush: GPUBuffer;
  private paintPipeline: GPUComputePipeline;
  private paintGroups: GPUBindGroup[];
  private erasePipeline: GPUComputePipeline;
  private eraseGroup: GPUBindGroup;
  private current = 0;
  private clockRead: Promise<void> | null = null;
  private cost = { steps: 0, ms: 0 };
  /** Radius of the mark each particle is drawn as, in cells of the particle map; zero for the usual fine speck. Read when a state is set. */
  bodySize = 0;
  /** When the GPU last finished a batch of steps. */
  private lastDone = 0;
  /** Counts replacements of the whole state, so a clock read begun before one is thrown away. */
  private epoch = 0;
  private physics = PLAIN;
  private most = MAX_PARTICLES;

  /** Simulation time as of the last clock read-back. */
  time = 0;
  /** The time step then in use. */
  dt = 0;

  /** `cellsPerUnit` sets the cell size: the box is nx / cellsPerUnit by ny / cellsPerUnit. */
  constructor(private gpu: Gpu, readonly nx: number, readonly ny: number, readonly cellsPerUnit: number) {
    if (nx % GRID_MULTIPLE !== 0 || ny % GRID_MULTIPLE !== 0) throw new Error(`Grid sizes must be multiples of ${GRID_MULTIPLE}.`);
    const { device } = gpu;

    this.textures = [0, 1].map(() =>
      device.createTexture({
        size: [nx, ny],
        format: "rgba32float",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.COPY_SRC,
      }),
    );
    const views = this.textures.map((t) => t.createView());
    this.params = device.createBuffer({
      size: PARAMS_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.paramsRead = device.createBuffer({ size: PARAMS_FLOATS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    // See `Tally` in the shaders: the fastest speed, then the count of particles the gas has made.
    this.maxSpeed = device.createBuffer({ size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.gravity = new Gravity(gpu, nx, ny, cellsPerUnit, this.params, this.maxSpeed, views);

    // rgba32float cannot be filtered, so layouts are spelled out rather than inferred.
    const C = GPUShaderStage.COMPUTE;
    const state: GPUTextureBindingLayout = { sampleType: "unfilterable-float" };
    const speedLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: C, texture: state },
        { binding: 2, visibility: C, buffer: { type: "storage" } },
      ],
    });
    const clockLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: { type: "storage" } },
        { binding: 1, visibility: C, buffer: { type: "storage" } },
      ],
    });
    // Reading one texture and writing the other, with one buffer of extra input.
    const gasEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
      { binding: 1, visibility: C, texture: state },
      { binding: 2, visibility: C, storageTexture: { format: "rgba32float", access: "write-only" } },
      { binding: 3, visibility: C, buffer: { type: "read-only-storage" } },
    ];
    const paintLayout = device.createBindGroupLayout({ entries: gasEntries });
    const stepLayout = device.createBindGroupLayout({
      entries: [...gasEntries, ...[4, 5, 6].map((binding) => ({ binding, visibility: C, buffer: { type: "storage" as const } }))],
    });
    const pipeline = (layout: GPUBindGroupLayout, code: string) =>
      device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module: device.createShaderModule({ code: common + code }), entryPoint: "main" },
      });
    this.speedPipeline = pipeline(speedLayout, speedShader);
    this.clockPipeline = pipeline(clockLayout, clockShader);
    this.stepPipeline = pipeline(stepLayout, stepShader);

    this.speedGroups = views.map((view) =>
      device.createBindGroup({
        layout: speedLayout,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: view },
          { binding: 2, resource: { buffer: this.maxSpeed } },
        ],
      }),
    );
    this.stepGroups = views.map((view, i) =>
      device.createBindGroup({
        layout: stepLayout,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: view },
          { binding: 2, resource: views[1 - i] },
          { binding: 3, resource: { buffer: this.gravity.phi } },
          { binding: 4, resource: { buffer: this.gravity.particles } },
          { binding: 5, resource: { buffer: this.maxSpeed } },
          { binding: 6, resource: { buffer: this.gravity.trade } },
        ],
      }),
    );
    this.clockGroup = device.createBindGroup({
      layout: clockLayout,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: this.maxSpeed } },
      ],
    });

    // Painting reads one texture and writes the other, with the brush as its extra input.
    this.brush = device.createBuffer({ size: 40, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const paint = device.createShaderModule({ code: common + paintShader });
    this.paintPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [paintLayout] }),
      compute: { module: paint, entryPoint: "gas" },
    });
    this.paintGroups = views.map((view, i) =>
      device.createBindGroup({
        layout: paintLayout,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: view },
          { binding: 2, resource: views[1 - i] },
          { binding: 3, resource: { buffer: this.brush } },
        ],
      }),
    );
    const eraseLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 4, visibility: C, buffer: { type: "storage" } },
      ],
    });
    this.erasePipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [eraseLayout] }),
      compute: { module: paint, entryPoint: "erase" },
    });
    this.eraseGroup = device.createBindGroup({
      layout: eraseLayout,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 3, resource: { buffer: this.brush } },
        { binding: 4, resource: { buffer: this.gravity.particles } },
      ],
    });
  }

  /** Free the GPU memory. The simulation cannot be used afterwards. */
  destroy() {
    this.textures.forEach((t) => t.destroy());
    this.gravity.destroy();
  }

  /** The texture holding the latest gas state. */
  get texture(): GPUTexture {
    return this.textures[this.current];
  }

  /** Replace everything and restart the clock. */
  setState({ state, gamma, gravity = 0, particles = new Float32Array(0), open = false, edges = edgesOf(open) }: Start, cfl = 0.4) {
    const { device } = this.gpu;
    const cells = this.nx * this.ny;

    // A box that wraps both ways only feels density differences from the mean; any other feels all of it.
    const round = wraps(edges).every(Boolean);
    let gasMass = 0;
    for (let k = 0; k < state.length; k += 4) gasMass += state[k];
    let particleMass = 0;
    for (let k = 4; k < particles.length; k += PARTICLE_FLOATS) particleMass += particles[k];
    const mean = !round ? 0 : (gasMass + particleMass * this.cellsPerUnit ** 2) / cells;

    device.queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
    this.gravity.reset(particles, wraps(edges));
    this.epoch++;
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(this.gravity.trade);
    device.queue.submit([encoder.finish()]);
    const params = new Float32Array(PARAMS_FLOATS);
    params.set([
      0, 0, gamma, cfl,
      FOREVER, this.cellsPerUnit, 0, 0,
      mean, this.gravity.count, this.nx, this.ny,
      edgeCode(edges),
    ]);
    params.set([edges.wind.speed, edges.wind.density, edges.wind.density * edges.wind.temperature], WIND);
    params[BODY_SIZE] = this.bodySize;
    device.queue.writeBuffer(this.params, 0, params);
    device.queue.writeBuffer(this.maxSpeed, 0, new Uint32Array(2));
    this.time = 0;
    this.dt = 0;
    this.physics = PLAIN;
    this.setPhysics({ ...PLAIN, gamma, gravity: gravity > 0, strength: gravity || 1 });
  }

  /** Change the gas a windy edge blows in. */
  setWind({ speed, density, temperature }: Edges["wind"]) {
    this.gpu.device.queue.writeBuffer(this.params, WIND * 4, new Float32Array([speed, density, density * temperature]));
  }

  /** Switch physics on and off and set its strengths. `setState` leaves only gravity on. */
  setPhysics(physics: Physics) {
    const { device } = this.gpu;
    const { strength, rate, floor, forming, dense, efficiency, starMass, energy } = physics;
    // With both ways on, half the energy goes each way.
    const split = (heat: boolean, kick: boolean) => (kick ? (heat ? 0.5 : 1) : 0);
    device.queue.writeBuffer(this.params, GAMMA * 4, new Float32Array([physics.gamma]));
    device.queue.writeBuffer(this.params, GRAVITY * 4, new Float32Array([physics.gravity ? 4 * Math.PI * strength : 0]));
    device.queue.writeBuffer(
      this.params,
      COOLING * 4,
      new Float32Array([
        physics.cooling ? rate : 0, floor, forming ? 1 : 0, dense,
        efficiency, starMass, physics.starHeat || physics.starKick ? energy : 0, split(physics.starHeat, physics.starKick),
        physics.burn, physics.reach, physics.accretion ? physics.appetite : 0, physics.holeHeat || physics.holeKick ? physics.sinkEnergy : 0,
        split(physics.holeHeat, physics.holeKick),
      ]),
    );
    this.gravity.forming = forming;
    this.writeLimits();

    if (physics.gravity && !this.physics.gravity) {
      // The first potential is solved from nothing, so it takes several cycles.
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      this.gravity.encodeSolve(pass, this.current, 10);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    this.physics = physics;
  }

  /** Most particles there may be; lower than the memory allows, to keep things quick. */
  get limit(): number {
    return this.most;
  }

  set limit(most: number) {
    this.most = Math.min(most, MAX_PARTICLES);
    this.writeLimits();
  }

  /** Tell the GPU how many particles there may be, and how many of them the gas may have made. */
  private writeLimits() {
    this.gpu.device.queue.writeBuffer(this.params, LIMIT * 4, new Float32Array([this.most, this.gravity.born + BORN_ROOM]));
  }

  /** Stop the clock at `time`: steps taken after reaching it change nothing. */
  runUntil(time: number) {
    this.gpu.device.queue.writeBuffer(this.params, T_END * 4, new Float32Array([time]));
  }

  /** Advance by `count` time steps. */
  /** Take what the steps since the last asking cost: how many there were and the real time the GPU spent on them, in ms. */
  takeCost(): { steps: number; ms: number } {
    const cost = this.cost;
    this.cost = { steps: 0, ms: 0 };
    return cost;
  }

  step(count = 1) {
    const { device } = this.gpu;
    const gx = this.nx / WORKGROUP;
    const gy = this.ny / WORKGROUP;
    const encoder = device.createCommandEncoder();
    for (let i = 0; i < count; i++) {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.speedPipeline);
      pass.setBindGroup(0, this.speedGroups[this.current]);
      pass.dispatchWorkgroups(gx, gy);
      this.gravity.encodeSpeed(pass);
      pass.setPipeline(this.clockPipeline);
      pass.setBindGroup(0, this.clockGroup);
      pass.dispatchWorkgroups(1);
      if (this.physics.hydro) {
        pass.setPipeline(this.stepPipeline);
        pass.setBindGroup(0, this.stepGroups[this.current]);
        pass.dispatchWorkgroups(gx, gy);
      }
      this.gravity.encodeMove(pass);
      if (this.physics.hydro) {
        this.current = 1 - this.current;
        // Only moving gas takes what is given, so with it still nothing is left to pile up.
        this.gravity.encodeGive(pass);
      }
      // Two cycles, starting from the last potential: with one, stars lose 5% of their energy in a collapse.
      if (this.physics.gravity) this.gravity.encodeSolve(pass, this.current, 2);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
    // Timed from when the GPU could start on these steps (it may still have been on the last batch) to when it finished them.
    const asked = performance.now();
    void device.queue.onSubmittedWorkDone().then(() => {
      const done = performance.now();
      this.cost.steps += count;
      this.cost.ms += done - Math.max(asked, this.lastDone);
      this.lastDone = done;
    });
  }

  /** Apply one segment of a brush stroke to the gas, and with `particles` remove the particles under it. */
  paint(brush: Brush, { gas = true, particles = false } = {}) {
    const { device } = this.gpu;
    device.queue.writeBuffer(
      this.brush,
      0,
      new Float32Array([...brush.a, ...brush.b, brush.radius, BRUSH_MODES.indexOf(brush.mode), brush.density, brush.temperature, brush.hard ? 1 : 0]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    if (gas) {
      pass.setPipeline(this.paintPipeline);
      pass.setBindGroup(0, this.paintGroups[this.current]);
      pass.dispatchWorkgroups(this.nx / WORKGROUP, this.ny / WORKGROUP);
      this.current = 1 - this.current;
    }
    if (particles && this.gravity.slots > 0) {
      pass.setPipeline(this.erasePipeline);
      pass.setBindGroup(0, this.eraseGroup);
      pass.dispatchWorkgroups(Math.ceil(this.gravity.slots / 64));
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /** Particles in use, painted and made by the gas, as last heard. Removed ones count until `compact`. */
  get particleCount(): number {
    return this.gravity.count + this.gravity.born;
  }

  /** Room left for new particles. Removed ones still take up room until `compact`. */
  get room(): number {
    return Math.max(0, this.limit - this.particleCount);
  }

  /** Add particles, PARTICLE_FLOATS values each; those beyond the room left are dropped. */
  addParticles(rows: Float32Array<ArrayBuffer>) {
    const { device } = this.gpu;
    const added = rows.subarray(0, Math.min(rows.length, this.room * PARTICLE_FLOATS));
    if (added.length === 0) return;
    device.queue.writeBuffer(this.gravity.particles, this.gravity.count * PARTICLE_FLOATS * 4, added);
    this.setCount(this.gravity.count + added.length / PARTICLE_FLOATS);
  }

  private setCount(count: number) {
    this.gravity.count = count;
    this.gpu.device.queue.writeBuffer(this.params, COUNT * 4, new Float32Array([count]));
  }

  /**
   * Every particle in use, PARTICLE_FLOATS values each: the painted ones, then those the gas made.
   * Nothing else may touch the simulation until this resolves.
   */
  async readParticles(): Promise<Float32Array<ArrayBuffer>> {
    // The tally, not the settings, which only hear of new particles a step late.
    // Ask for the painted ones before waiting on anything, so particles added meanwhile are not caught up.
    const asked = this.readBuffer(this.gravity.particles, this.gravity.count * PARTICLE_FLOATS);
    const born = new Uint32Array((await this.readBuffer(this.maxSpeed, 2)).buffer)[1];
    const painted = await asked;
    const made = await this.readBuffer(this.gravity.particles, born * PARTICLE_FLOATS, (POOL - born) * PARTICLE_FLOATS * 4);
    const kept = new Float32Array(painted.length + made.length);
    let n = 0;
    for (const all of [painted, made]) {
      for (let k = 0; k < all.length; k += PARTICLE_FLOATS) {
        if (all[k + 4] > 0) kept.set(all.subarray(k, k + PARTICLE_FLOATS), n++ * PARTICLE_FLOATS);
      }
    }
    return kept.subarray(0, n * PARTICLE_FLOATS);
  }

  /**
   * Close the gaps left by removed particles, making room for new ones.
   * Nothing else may touch the simulation until this resolves.
   */
  async compact() {
    this.setParticles(await this.readParticles());
  }

  /** Replace every particle with `kept`, as `readParticles` gives them. */
  setParticles(kept: Float32Array<ArrayBuffer>) {
    const { device } = this.gpu;
    this.epoch++;
    // All of them become painted particles at the bottom, and the gas starts its own again from the top.
    if (kept.length > 0) device.queue.writeBuffer(this.gravity.particles, 0, kept);
    this.setCount(kept.length / PARTICLE_FLOATS);
    this.gravity.born = 0;
    device.queue.writeBuffer(this.params, BORN * 4, new Float32Array([0]));
    device.queue.writeBuffer(this.maxSpeed, 4, new Uint32Array([0]));
    this.writeLimits();
  }

  /** Go back to a moment: its gas, its particles and its time. */
  restore(state: Float32Array<ArrayBuffer>, particles: Float32Array<ArrayBuffer>, time: number) {
    const { device } = this.gpu;
    this.writeState(state);
    this.setParticles(particles);
    // The steps taken so far belong to the state left behind: start again from none.
    device.queue.writeBuffer(this.params, 0, new Float32Array([0, time]));
    device.queue.writeBuffer(this.params, DT_PREV * 4, new Float32Array([0]));
    this.time = time;
    this.dt = 0;
    // So do the energy and gas owed between gas and particles, and the potential.
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(this.gravity.trade);
    if (this.physics.gravity) {
      const pass = encoder.beginComputePass();
      this.gravity.encodeSolve(pass, this.current, 10);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
  }

  /** Replace the gas state, leaving the clock and the particles alone. */
  writeState(state: Float32Array<ArrayBuffer>) {
    this.gpu.device.queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
  }

  /** Refresh `time` and the count of particles the gas has made from the GPU. Cheap; skips if a read is already under way. */
  readClock(): Promise<void> {
    return (this.clockRead ??= this.readClockNow().finally(() => (this.clockRead = null)));
  }

  /** The clock as it stands once everything asked of the GPU so far is done: a read under way may be from before that. */
  async freshClock() {
    await this.readClock();
    await this.readClock();
  }

  private async readClockNow() {
    const epoch = this.epoch;
    const { device } = this.gpu;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.params, 0, this.paramsRead, 0, PARAMS_FLOATS * 4);
    device.queue.submit([encoder.finish()]);
    await this.paramsRead.mapAsync(GPUMapMode.READ);
    const params = new Float32Array(this.paramsRead.getMappedRange());
    const [dt, time, born] = [params[0], params[1], params[BORN]];
    this.paramsRead.unmap();
    if (epoch !== this.epoch) return;
    this.dt = dt;
    this.time = time;
    if (born !== this.gravity.born) {
      // Having heard of these, let the gas make as many again.
      this.gravity.born = born;
      this.writeLimits();
    }
  }

  /** Copy a buffer back from the GPU. Slow; for checks and saving, not every frame. */
  async readBuffer(source: GPUBuffer, floats: number, offset = 0): Promise<Float32Array<ArrayBuffer>> {
    if (floats === 0) return new Float32Array(0);
    const { device } = this.gpu;
    const buffer = device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, offset, buffer, 0, floats * 4);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(buffer.getMappedRange().slice(0));
    buffer.destroy();
    return out;
  }

  /** Copy the whole gas state back from the GPU. Slow, like readBuffer. */
  async readState(): Promise<Float32Array<ArrayBuffer>> {
    const { device } = this.gpu;
    const bytes = this.nx * this.ny * 16;
    const buffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: this.texture }, { buffer, bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(buffer.getMappedRange().slice(0));
    buffer.destroy();
    return out;
  }
}

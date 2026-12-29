/**
 * The simulation itself: gas, particles and gravity on one grid, all on the GPU.
 *
 * `GasSim` owns the gas state and the shared settings, runs the gas passes
 * (speed, clock, step and paint) and drives `Gravity` for the particles and the
 * potential. Everything the page does to a simulation goes through here.
 */
import type { Gpu } from "../gpu";
import clockShader from "../shaders/gas_clock.wgsl?raw";
import speedShader from "../shaders/gas_speed.wgsl?raw";
import paintShader from "../shaders/paint.wgsl?raw";
import stepShader from "../shaders/gas_step.wgsl?raw";
import { edgeCode, edgesOf, wraps, type Edges } from "../edges";
import { PLAIN, tuned, type Physics } from "./physics";
import { BORN_ROOM, common, Gravity, GRID_MULTIPLE, MAX_PARTICLES, PARTICLE_FLOATS, POOL } from "./gravity";

/** Cells along each side of a workgroup in the gas passes; see the shaders. */
const WORKGROUP = 8;

// Places in `Params`, counted in floats; see the shaders.

/** How many floats `Params` holds in all. */
const PARAMS_FLOATS = 36;
/** Where the size of a particle's mark sits among them. */
const BODY_SIZE = 32;
/** Where the time step before this one sits. */
const DT_PREV = 6;
/** Where the adiabatic index sits. */
const GAMMA = 2;
/** Where the time at which the clock stops sits. */
const T_END = 4;
/** Where the strength of gravity (4 pi G) sits. */
const GRAVITY = 7;
/** Where the count of painted particles sits. */
const COUNT = 9;
/** Where the count of particles the gas has made sits. */
const BORN = 13;
/** Where the two limits on the number of particles start. */
const LIMIT = 14;
/** Where the cooling rate sits, the first of the settings `setPhysics` writes in one go. */
const COOLING = 16;
/** Where the three values describing the wind start. */
const WIND = 29;
/** A time the clock never reaches, for a simulation that is not told when to stop. */
const FOREVER = 1e30;

/** One segment of a brush stroke, in box coordinates. */
export interface Brush {
  /** Where the segment starts. */
  a: [number, number];
  /** Where it ends. */
  b: [number, number];
  /** How far from the segment the brush reaches. */
  radius: number;
  /**
   * What it does to gas: add, set, erase, add a cloud centred on `a`, bring to a temperature, stir,
   * or add lumpy gas (a blast).
   */
  mode: "add" | "set" | "erase" | "cloud" | "warm" | "stir" | "blast";
  /** Gas density added at the centre, or set; for warm, how far to go; for stir, the speed added. */
  density: number;
  /** Pressure over density of painted gas, or the temperature warm brings gas to. */
  temperature: number;
  /** Full strength right to the edge, where a soft brush fades over its outer half. */
  hard?: boolean;
}

/** The brush modes in the order the paint shader numbers them. */
const BRUSH_MODES = ["add", "set", "erase", "cloud", "warm", "stir", "blast"];

/** Everything needed to start a simulation. */
export interface Start {
  /** nx × ny × 4 conserved gas values, row by row. */
  state: Float32Array<ArrayBuffer>;
  /** Adiabatic index of the gas. */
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
 * entirely on the GPU. Each edge of the box wraps, lets things out, bounces them back or blows a wind in.
 *
 * Each cell holds (density, x momentum, y momentum, energy) in one texel. A
 * step finds the fastest signal speed, turns it into a time step, updates
 * every cell, moves the particles, then solves for the new potential.
 */
export class GasSim {
  /** The particles and the gravity solver. */
  readonly gravity: Gravity;
  /** The two gas textures: each pass reads one and writes the other. */
  private textures: GPUTexture[];
  /** Shared settings and clock; see `Params` in the shaders. */
  readonly params: GPUBuffer;
  /** Where the settings are copied to be read back by the page. */
  private paramsRead: GPUBuffer;
  /** The tally: the fastest speed this step, then the count of particles the gas has made. */
  private maxSpeed: GPUBuffer;
  private speedPipeline: GPUComputePipeline;
  private clockPipeline: GPUComputePipeline;
  private stepPipeline: GPUComputePipeline;
  /** One bind group for each texture the pass might read. */
  private speedGroups: GPUBindGroup[];
  private stepGroups: GPUBindGroup[];
  private clockGroup: GPUBindGroup;
  /** The stroke segment being painted; see `Brush` in the paint shader. */
  private brush: GPUBuffer;
  private paintPipeline: GPUComputePipeline;
  private paintGroups: GPUBindGroup[];
  private erasePipeline: GPUComputePipeline;
  private eraseGroup: GPUBindGroup;
  /** Which of the two textures holds the latest gas. */
  private current = 0;
  /** The clock read under way, if there is one. */
  private clockRead: Promise<void> | null = null;
  /** Steps taken and the GPU time they took since `takeCost` was last asked. */
  private cost = { steps: 0, ms: 0 };
  /**
   * Radius of the mark each particle is drawn as, in cells of the particle map; zero for the usual
   * fine speck. Read when a state is set.
   */
  bodySize = 0;
  /** When the GPU last finished a batch of steps. */
  private lastDone = 0;
  /** Counts replacements of the whole state, so a clock read begun before one is thrown away. */
  private epoch = 0;
  /** The physics as last set. */
  private physics = PLAIN;
  /** Most particles there may be; see `limit`. */
  private most = MAX_PARTICLES;

  /** Simulation time as of the last clock read-back. */
  time = 0;
  /** The time step then in use. */
  dt = 0;

  /**
   * Set up the textures, buffers and pipelines for a grid.
   *
   * `cellsPerUnit` sets the cell size: the box is nx / cellsPerUnit by ny / cellsPerUnit.
   *
   * @param gpu The device to run on.
   * @param nx Grid cells across; a multiple of GRID_MULTIPLE.
   * @param ny Grid cells down; a multiple of GRID_MULTIPLE.
   * @param cellsPerUnit Grid cells per unit length.
   */
  constructor(private gpu: Gpu, readonly nx: number, readonly ny: number, readonly cellsPerUnit: number) {
    // Can the multigrid solver halve this grid all the way down?
    if (nx % GRID_MULTIPLE !== 0 || ny % GRID_MULTIPLE !== 0) throw new Error(`Grid sizes must be multiples of ${GRID_MULTIPLE}.`);
    const { device } = gpu;

    // Two gas textures, so a pass can read one and write the other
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

    // The settings, and somewhere to copy them when we want to read them back
    this.params = device.createBuffer({
      size: PARAMS_FLOATS * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.paramsRead = device.createBuffer({ size: PARAMS_FLOATS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

    // See `Tally` in the shaders: the fastest speed, then the count of particles the gas has made
    this.maxSpeed = device.createBuffer({ size: 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });

    // Particles and gravity share our settings, our tally and our gas
    this.gravity = new Gravity(gpu, nx, ny, cellsPerUnit, this.params, this.maxSpeed, views);

    // rgba32float cannot be filtered, so layouts are spelled out rather than inferred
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

    // Reading one texture and writing the other, with one buffer of extra input
    const gasEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
      { binding: 1, visibility: C, texture: state },
      { binding: 2, visibility: C, storageTexture: { format: "rgba32float", access: "write-only" } },
      { binding: 3, visibility: C, buffer: { type: "read-only-storage" } },
    ];
    const paintLayout = device.createBindGroupLayout({ entries: gasEntries });

    // The step also writes to the particles, the tally and the trade
    const stepLayout = device.createBindGroupLayout({
      entries: [...gasEntries, ...[4, 5, 6].map((binding) => ({ binding, visibility: C, buffer: { type: "storage" as const } }))],
    });

    /**
     * Build a compute pipeline from a shader, with the shared code in front of it.
     *
     * @param layout The bind group layout the shader expects.
     * @param code The shader's own code.
     *
     * @returns The pipeline, entered at `main`.
     */
    const pipeline = (layout: GPUBindGroupLayout, code: string) =>
      device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module: device.createShaderModule({ code: common + code }), entryPoint: "main" },
      });
    this.speedPipeline = pipeline(speedLayout, speedShader);
    this.clockPipeline = pipeline(clockLayout, clockShader);
    this.stepPipeline = pipeline(stepLayout, stepShader);

    // The speed pass reads whichever texture is current, so it gets a group for each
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

    // So does the step, which writes to the other one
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

    // The clock only needs the settings and the tally
    this.clockGroup = device.createBindGroup({
      layout: clockLayout,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: this.maxSpeed } },
      ],
    });

    // Painting reads one texture and writes the other, with the brush as its extra input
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

    // Erasing particles needs no gas at all: just the settings, the brush and the particles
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

  /**
   * The texture holding the latest gas state.
   *
   * @returns Whichever of the two textures was written last.
   */
  get texture(): GPUTexture {
    return this.textures[this.current];
  }

  /**
   * Replace everything and restart the clock.
   *
   * Only gravity is left switched on (if the start has any); the rest of the
   * physics is for `setPhysics`.
   *
   * @param start The gas, the particles and what the box is like.
   * @param cfl The Courant factor: the share of a cell the fastest signal may cross in a step.
   */
  setState({ state, gamma, gravity = 0, particles = new Float32Array(0), open = false, edges = edgesOf(open) }: Start, cfl = 0.4) {
    const { device } = this.gpu;
    const cells = this.nx * this.ny;

    // A box that wraps both ways only feels density differences from the mean; any other feels all of it
    const round = wraps(edges).every(Boolean);

    // Add up the mass of the gas (as a sum of densities) and of the particles
    let gasMass = 0;
    for (let k = 0; k < state.length; k += 4) gasMass += state[k];
    let particleMass = 0;
    for (let k = 4; k < particles.length; k += PARTICLE_FLOATS) particleMass += particles[k];

    // The mean density of the two together (the particles' mass turned into a density first)
    const mean = !round ? 0 : (gasMass + particleMass * this.cellsPerUnit ** 2) / cells;

    // Write the gas and the particles, and let any clock read under way know it is out of date
    device.queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
    this.gravity.reset(particles, wraps(edges));
    this.epoch++;

    // Nothing is owed between gas and particles yet
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(this.gravity.trade);
    device.queue.submit([encoder.finish()]);

    // Lay out the settings afresh, in the order `Params` has them. The clock starts at zero
    // and gravity starts off (`setPhysics` switches it on below).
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

    // Zero the tally: no speed found and no particles made
    device.queue.writeBuffer(this.maxSpeed, 0, new Uint32Array(2));
    this.time = 0;
    this.dt = 0;

    // Start from plain physics, so switching gravity on counts as a change and gets its first solve
    this.physics = PLAIN;
    this.setPhysics(tuned(PLAIN, { gas: { gamma }, gravity: { on: gravity > 0, strength: gravity || 1 } }));
  }

  /**
   * Change the gas a windy edge blows in.
   *
   * @param wind The wind's speed, density and temperature.
   */
  setWind({ speed, density, temperature }: Edges["wind"]) {
    // The shaders want its pressure, which is density times temperature
    this.gpu.device.queue.writeBuffer(this.params, WIND * 4, new Float32Array([speed, density, density * temperature]));
  }

  /**
   * Switch physics on and off and set its strengths.
   *
   * `setState` leaves only gravity on.
   *
   * @param physics The settings to use from now on.
   */
  setPhysics(physics: Physics) {
    const { device } = this.gpu;
    const { gravity, gas, cooling, starFormation: stars, blackHoles: holes, feedback } = physics;

    /**
     * Work out the share of feedback energy given as a push.
     *
     * With both ways on, half the energy goes each way.
     *
     * @param heat Whether the energy may go as heat.
     * @param kick Whether it may go as a push.
     *
     * @returns The share given as a push: 0, a half or 1.
     */
    const split = (heat: boolean, kick: boolean) => (kick ? (heat ? 0.5 : 1) : 0);

    // The adiabatic index, and gravity as the shaders want it (4 pi G, or zero for off)
    device.queue.writeBuffer(this.params, GAMMA * 4, new Float32Array([gas.gamma]));
    device.queue.writeBuffer(this.params, GRAVITY * 4, new Float32Array([gravity.on ? 4 * Math.PI * gravity.strength : 0]));

    // Everything from the cooling rate to the sinks' kick, in the order `Params` has them.
    // A process that is off has its strength written as zero.
    device.queue.writeBuffer(
      this.params,
      COOLING * 4,
      new Float32Array([
        cooling.on ? cooling.rate : 0, cooling.floor, stars.on ? 1 : 0, stars.dense,
        stars.efficiency, stars.starMass, feedback.starHeat || feedback.starKick ? feedback.starEnergy : 0, split(feedback.starHeat, feedback.starKick),
        feedback.burn, holes.reach, holes.on ? holes.appetite : 0, feedback.holeHeat || feedback.holeKick ? feedback.holeEnergy : 0,
        split(feedback.holeHeat, feedback.holeKick),
      ]),
    );

    // Passes over the particles must reach any new stars, so tell gravity whether there may be some
    this.gravity.forming = stars.on;
    this.writeLimits();

    // Has gravity just been switched on?
    if (gravity.on && !this.physics.gravity.on) {
      // The first potential is solved from nothing, so it takes several cycles
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      this.gravity.encodeSolve(pass, this.current, 10);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    this.physics = physics;
  }

  /**
   * Most particles there may be; lower than the memory allows, to keep things quick.
   *
   * @returns The limit.
   */
  get limit(): number {
    return this.most;
  }

  /**
   * Change the most particles there may be.
   *
   * @param most The new limit; held to what the memory allows.
   */
  set limit(most: number) {
    this.most = Math.min(most, MAX_PARTICLES);
    this.writeLimits();
  }

  /** Tell the GPU how many particles there may be, and how many of them the gas may have made. */
  private writeLimits() {
    this.gpu.device.queue.writeBuffer(this.params, LIMIT * 4, new Float32Array([this.most, this.gravity.born + BORN_ROOM]));
  }

  /**
   * Stop the clock at `time`: steps taken after reaching it change nothing.
   *
   * @param time The simulation time to stop at.
   */
  runUntil(time: number) {
    this.gpu.device.queue.writeBuffer(this.params, T_END * 4, new Float32Array([time]));
  }

  /**
   * Take what the steps since the last asking cost: how many there were and the real time the GPU
   * spent on them, in ms.
   *
   * @returns The count of steps and the time, both then started again from zero.
   */
  takeCost(): { steps: number; ms: number } {
    const cost = this.cost;
    this.cost = { steps: 0, ms: 0 };
    return cost;
  }

  /**
   * Advance by `count` time steps.
   *
   * @param count How many steps to take.
   */
  step(count = 1) {
    const { device } = this.gpu;

    // Workgroups needed to cover the grid each way
    const gx = this.nx / WORKGROUP;
    const gy = this.ny / WORKGROUP;
    const encoder = device.createCommandEncoder();
    for (let i = 0; i < count; i++) {
      const pass = encoder.beginComputePass();

      // Find the fastest signal speed, in the gas and among the particles
      pass.setPipeline(this.speedPipeline);
      pass.setBindGroup(0, this.speedGroups[this.current]);
      pass.dispatchWorkgroups(gx, gy);
      this.gravity.encodeSpeed(pass);

      // Turn it into a time step and move the clock on
      pass.setPipeline(this.clockPipeline);
      pass.setBindGroup(0, this.clockGroup);
      pass.dispatchWorkgroups(1);

      // Is the gas moving? Then step it
      if (this.physics.gas.on) {
        pass.setPipeline(this.stepPipeline);
        pass.setBindGroup(0, this.stepGroups[this.current]);
        pass.dispatchWorkgroups(gx, gy);
      }

      // Move the particles (sinks collect what the gas gave them first)
      this.gravity.encodeMove(pass);
      if (this.physics.gas.on) {
        // The stepped gas is in the other texture now
        this.current = 1 - this.current;

        // Only moving gas takes what is given, so with it still nothing is left to pile up
        this.gravity.encodeGive(pass);
      }

      // Two cycles, starting from the last potential: with one, stars lose 5% of their energy in a collapse
      if (this.physics.gravity.on) this.gravity.encodeSolve(pass, this.current, 2);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);

    // Timed from when the GPU could start on these steps (it may still have been on the last batch)
    // to when it finished them.
    const asked = performance.now();
    void device.queue.onSubmittedWorkDone().then(() => {
      const done = performance.now();
      this.cost.steps += count;
      this.cost.ms += done - Math.max(asked, this.lastDone);
      this.lastDone = done;
    });
  }

  /**
   * Apply one segment of a brush stroke to the gas, and with `particles` remove the particles under it.
   *
   * @param brush The segment and what the brush does.
   * @param what Whether to paint the gas (`gas`, on unless told otherwise) and whether to remove
   *   particles (`particles`, off unless told otherwise).
   */
  paint(brush: Brush, { gas = true, particles = false } = {}) {
    const { device } = this.gpu;

    // Send the brush, laid out as `Brush` in the paint shader has it
    device.queue.writeBuffer(
      this.brush,
      0,
      new Float32Array([...brush.a, ...brush.b, brush.radius, BRUSH_MODES.indexOf(brush.mode), brush.density, brush.temperature, brush.hard ? 1 : 0]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();

    // Are we painting gas? The painted gas ends up in the other texture
    if (gas) {
      pass.setPipeline(this.paintPipeline);
      pass.setBindGroup(0, this.paintGroups[this.current]);
      pass.dispatchWorkgroups(this.nx / WORKGROUP, this.ny / WORKGROUP);
      this.current = 1 - this.current;
    }

    // Are we removing particles, and are there any to remove?
    if (particles && this.gravity.slots > 0) {
      pass.setPipeline(this.erasePipeline);
      pass.setBindGroup(0, this.eraseGroup);
      pass.dispatchWorkgroups(Math.ceil(this.gravity.slots / 64));
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Particles in use, painted and made by the gas, as last heard.
   *
   * Removed ones count until `compact`.
   *
   * @returns The count.
   */
  get particleCount(): number {
    return this.gravity.count + this.gravity.born;
  }

  /**
   * Room left for new particles.
   *
   * Removed ones still take up room until `compact`.
   *
   * @returns How many more particles there may be.
   */
  get room(): number {
    return Math.max(0, this.limit - this.particleCount);
  }

  /**
   * Add particles, PARTICLE_FLOATS values each; those beyond the room left are dropped.
   *
   * @param rows The particles to add.
   */
  addParticles(rows: Float32Array<ArrayBuffer>) {
    const { device } = this.gpu;

    // Keep only as many as there is room for
    const added = rows.subarray(0, Math.min(rows.length, this.room * PARTICLE_FLOATS));

    // Nothing to do if none are left
    if (added.length === 0) return;

    // Put them after the painted ones already there and count them in
    device.queue.writeBuffer(this.gravity.particles, this.gravity.count * PARTICLE_FLOATS * 4, added);
    this.setCount(this.gravity.count + added.length / PARTICLE_FLOATS);
  }

  /**
   * Set how many painted particles there are, here and on the GPU.
   *
   * @param count The new count.
   */
  private setCount(count: number) {
    this.gravity.count = count;
    this.gpu.device.queue.writeBuffer(this.params, COUNT * 4, new Float32Array([count]));
  }

  /**
   * Read back every particle in use, PARTICLE_FLOATS values each: the painted ones, then those the gas made.
   *
   * Nothing else may touch the simulation until this resolves.
   *
   * @returns The particles, with removed ones left out.
   */
  async readParticles(): Promise<Float32Array<ArrayBuffer>> {
    // The tally, not the settings, which only hear of new particles a step late.
    // Ask for the painted ones before waiting on anything, so particles added meanwhile are not caught up.
    const asked = this.readBuffer(this.gravity.particles, this.gravity.count * PARTICLE_FLOATS);
    const born = new Uint32Array((await this.readBuffer(this.maxSpeed, 2)).buffer)[1];
    const painted = await asked;

    // Those the gas made sit at the top of the pool
    const made = await this.readBuffer(this.gravity.particles, born * PARTICLE_FLOATS, (POOL - born) * PARTICLE_FLOATS * 4);

    // Keep the ones that still have mass (a removed particle has none), closing the gaps as we go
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
   *
   * Nothing else may touch the simulation until this resolves.
   */
  async compact() {
    this.setParticles(await this.readParticles());
  }

  /**
   * Replace every particle with `kept`, as `readParticles` gives them.
   *
   * @param kept The particles to have from now on.
   */
  setParticles(kept: Float32Array<ArrayBuffer>) {
    const { device } = this.gpu;

    // Any clock read under way is now out of date
    this.epoch++;

    // All of them become painted particles at the bottom, and the gas starts its own again from the top
    if (kept.length > 0) device.queue.writeBuffer(this.gravity.particles, 0, kept);
    this.setCount(kept.length / PARTICLE_FLOATS);
    this.gravity.born = 0;
    device.queue.writeBuffer(this.params, BORN * 4, new Float32Array([0]));
    device.queue.writeBuffer(this.maxSpeed, 4, new Uint32Array([0]));
    this.writeLimits();
  }

  /**
   * Go back to a moment: its gas, its particles and its time.
   *
   * @param state The gas then, as `readState` gives it.
   * @param particles The particles then, as `readParticles` gives them.
   * @param time The simulation time then.
   */
  restore(state: Float32Array<ArrayBuffer>, particles: Float32Array<ArrayBuffer>, time: number) {
    const { device } = this.gpu;
    this.writeState(state);
    this.setParticles(particles);

    // The steps taken so far belong to the state left behind: start again from none
    device.queue.writeBuffer(this.params, 0, new Float32Array([0, time]));
    device.queue.writeBuffer(this.params, DT_PREV * 4, new Float32Array([0]));
    this.time = time;
    this.dt = 0;

    // So do the energy and gas owed between gas and particles, and the potential
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(this.gravity.trade);
    if (this.physics.gravity.on) {
      const pass = encoder.beginComputePass();
      this.gravity.encodeSolve(pass, this.current, 10);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
  }

  /**
   * Replace the gas state, leaving the clock and the particles alone.
   *
   * @param state nx × ny × 4 conserved gas values, row by row.
   */
  writeState(state: Float32Array<ArrayBuffer>) {
    this.gpu.device.queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
  }

  /**
   * Refresh `time` and the count of particles the gas has made from the GPU.
   *
   * Cheap; skips if a read is already under way.
   *
   * @returns A promise that resolves once the read (ours or the one under way) is done.
   */
  readClock(): Promise<void> {
    return (this.clockRead ??= this.readClockNow().finally(() => (this.clockRead = null)));
  }

  /**
   * Bring the clock up to date with everything asked of the GPU so far.
   *
   * A read under way may be from before that, so we wait for it and then read again.
   */
  async freshClock() {
    await this.readClock();
    await this.readClock();
  }

  /** Copy the settings back from the GPU and take the clock and the count of new particles from them. */
  private async readClockNow() {
    // Remember which state we are reading the clock of
    const epoch = this.epoch;
    const { device } = this.gpu;

    // Copy the settings to where we can map them, and wait for them
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.params, 0, this.paramsRead, 0, PARAMS_FLOATS * 4);
    device.queue.submit([encoder.finish()]);
    await this.paramsRead.mapAsync(GPUMapMode.READ);
    const params = new Float32Array(this.paramsRead.getMappedRange());
    const [dt, time, born] = [params[0], params[1], params[BORN]];
    this.paramsRead.unmap();

    // Nothing to do if the whole state was replaced while we waited
    if (epoch !== this.epoch) return;
    this.dt = dt;
    this.time = time;

    // Has the gas made any more particles?
    if (born !== this.gravity.born) {
      // Having heard of these, let the gas make as many again
      this.gravity.born = born;
      this.writeLimits();
    }
  }

  /**
   * Copy a buffer back from the GPU.
   *
   * Slow; for checks and saving, not every frame.
   *
   * @param source The buffer to read.
   * @param floats How many floats to read.
   * @param offset Where to start, in bytes.
   *
   * @returns The floats.
   */
  async readBuffer(source: GPUBuffer, floats: number, offset = 0): Promise<Float32Array<ArrayBuffer>> {
    // Nothing to do if nothing was asked for
    if (floats === 0) return new Float32Array(0);
    const { device } = this.gpu;

    // Copy what we want into a buffer we can map
    const buffer = device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, offset, buffer, 0, floats * 4);
    device.queue.submit([encoder.finish()]);

    // Wait for it, take our own copy and throw the buffer away
    await buffer.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(buffer.getMappedRange().slice(0));
    buffer.destroy();
    return out;
  }

  /**
   * Copy the whole gas state back from the GPU.
   *
   * Slow, like readBuffer.
   *
   * @returns nx × ny × 4 conserved gas values, row by row.
   */
  async readState(): Promise<Float32Array<ArrayBuffer>> {
    const { device } = this.gpu;

    // Copy the current texture into a buffer we can map
    const bytes = this.nx * this.ny * 16;
    const buffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: this.texture }, { buffer, bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
    device.queue.submit([encoder.finish()]);

    // Wait for it, take our own copy and throw the buffer away
    await buffer.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(buffer.getMappedRange().slice(0));
    buffer.destroy();
    return out;
  }
}

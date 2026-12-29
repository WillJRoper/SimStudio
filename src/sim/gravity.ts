/**
 * Particles and self-gravity on the GPU.
 *
 * `Gravity` owns the particle pool, the potential and the multigrid solver that
 * finds it, and encodes the passes that move the particles and trade with the
 * gas. `GasSim` in `sim/gas.ts` decides when each one runs.
 */
import type { Gpu } from "../gpu";
import commonShader from "../shaders/gas_common.wgsl?raw";
import sourceShader from "../shaders/gravity_source.wgsl?raw";
import momentShader from "../shaders/moments.wgsl?raw";
import multigridShader from "../shaders/multigrid.wgsl?raw";
import particleShader from "../shaders/particles.wgsl?raw";

/**
 * Floats per particle: x, y, vx, vy, mass, kind (0 star, 1 dark matter, 2 sink), mass yet to give
 * feedback, and the time a star formed (see `Particle` in the shaders).
 */
export const PARTICLE_FLOATS = 8;
/** Most particles there may be. How many may be used is up to `GasSim.limit`. */
export const MAX_PARTICLES = 1048576;
/** Most particles the gas may make between two looks from the page, which then makes room for as many again. */
export const BORN_ROOM = 4096;
/**
 * Slots in the particle buffer. Painted particles fill it from the bottom and
 * those the gas makes from the top; the spare room keeps the two apart when the
 * page paints before it has heard of the newest stars.
 */
export const POOL = MAX_PARTICLES + BORN_ROOM;
/** Values per cell in the trade buffer; see `TRADE` in the shaders. */
const TRADE = 6;

/** Shader code every simulation pass starts with. */
export const common = `const POOL = ${POOL}u;\n${commonShader}`;

/** Multigrid levels; each grid side must divide by 2^(LEVELS - 1) and stay even. */
const LEVELS = 5;
/** What each grid side must be a multiple of for that to hold. */
export const GRID_MULTIPLE = 32;
/** Over-relaxed sweeps spent solving the coarsest level outright. */
const COARSE_SWEEPS = 16;

/**
 * Particles and self-gravity for gas and particles together.
 *
 * Particle mass is spread onto the gas grid, one Poisson solve gives the
 * potential of everything, and both the gas and the particles feel its gradient.
 * The box is periodic when it wraps both ways; otherwise it is isolated, with nothing outside it.
 */
export class Gravity {
  /** Potential at cell centres, row by row. */
  readonly phi: GPUBuffer;
  /** Every particle, PARTICLE_FLOATS values each, POOL of them. */
  readonly particles: GPUBuffer;
  /** Where particles and gas hand each other feedback energy and accreted gas. */
  readonly trade: GPUBuffer;
  /** Painted particles: the slots in use at the bottom of the buffer. */
  count = 0;
  /** Particles the gas has made, at the top of the buffer, as last heard from the GPU. */
  born = 0;
  /** Whether the gas may be making more. */
  forming = false;

  private device: GPUDevice;
  /** Every buffer made here, so they can all be freed together. */
  private buffers: GPUBuffer[] = [];
  private particleGroup: GPUBindGroup;
  /** One bind group for each gas texture the source might be read from. */
  private sourceGroups: GPUBindGroup[];
  /** One bind group and one block of settings for each multigrid level, finest first. */
  private levelGroups: GPUBindGroup[] = [];
  private levelUniforms: GPUBuffer[] = [];
  private momentGroup: GPUBindGroup;
  /** Whether any edge of the box fails to wrap, so the potential on it has to be set. */
  private open = false;
  /** The compute pipelines, by the name of their entry point (`source` for the source shader's). */
  private pipelines: Record<string, GPUComputePipeline> = {};

  /**
   * Set up the buffers and pipelines for the particles and the solver.
   *
   * @param gpu The device to run on.
   * @param nx Grid cells across.
   * @param ny Grid cells down.
   * @param cellsPerUnit Grid cells per unit length.
   * @param params The shared settings and clock.
   * @param maxSpeed The tally: the fastest speed, then the count of particles the gas has made.
   * @param gasViews The two gas textures.
   */
  constructor(gpu: Gpu, private nx: number, private ny: number, cellsPerUnit: number, params: GPUBuffer, maxSpeed: GPUBuffer, gasViews: GPUTextureView[]) {
    const device = (this.device = gpu.device);
    const C = GPUShaderStage.COMPUTE;

    /**
     * Make a storage buffer and remember it, so `destroy` can free it.
     *
     * @param bytes The size of the buffer.
     * @param extra Any uses beyond storage.
     *
     * @returns The buffer.
     */
    const storage = (bytes: number, extra = 0) => {
      const buffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | extra });
      this.buffers.push(buffer);
      return buffer;
    };
    const readable = GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;

    // The particle pool, the trade with the gas, and the density the particles spread on the grid
    this.particles = storage(POOL * PARTICLE_FLOATS * 4, readable);
    this.trade = storage(nx * ny * TRADE * 4, GPUBufferUsage.COPY_DST);
    const deposit = storage(nx * ny * 4);

    // One potential and one source per multigrid level
    const phis: GPUBuffer[] = [];
    const sources: GPUBuffer[] = [];
    for (let l = 0; l < LEVELS; l++) {
      const cells = (nx >> l) * (ny >> l);
      phis.push(storage(cells * 4, l === 0 ? readable : 0));
      sources.push(storage(cells * 4));
    }

    // The finest one is the potential everything else feels
    this.phi = phis[0];

    const rw: GPUBufferBindingLayout = { type: "storage" };
    const ro: GPUBufferBindingLayout = { type: "read-only-storage" };

    /**
     * Build a compute pipeline from shader code.
     *
     * @param layout The bind group layout the shader expects.
     * @param code The whole of the shader's code.
     * @param entryPoint The function to enter at.
     *
     * @returns The pipeline.
     */
    const pipeline = (layout: GPUBindGroupLayout, code: string, entryPoint: string) =>
      device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module: device.createShaderModule({ code }), entryPoint },
      });

    // The particle passes all share one layout and one group
    const particleLayout = device.createBindGroupLayout({
      entries: [ro, rw, ro, rw, rw, rw].map((buffer, binding) => ({ binding, visibility: C, buffer })),
    });
    for (const entry of ["speed", "advance", "spread", "give"]) this.pipelines[entry] = pipeline(particleLayout, common + particleShader, entry);
    this.particleGroup = device.createBindGroup({
      layout: particleLayout,
      entries: [params, this.particles, this.phi, deposit, maxSpeed, this.trade].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });

    // The source of the Poisson equation is built from the gas and the deposit. The gas may be
    // in either texture, so there is a group for each.
    const sourceLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: ro },
        { binding: 1, visibility: C, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: C, buffer: rw },
        { binding: 3, visibility: C, buffer: rw },
      ],
    });
    this.pipelines.source = pipeline(sourceLayout, common + sourceShader, "main");
    this.sourceGroups = gasViews.map((view) =>
      device.createBindGroup({
        layout: sourceLayout,
        entries: [
          { binding: 0, resource: { buffer: params } },
          { binding: 1, resource: view },
          { binding: 2, resource: { buffer: deposit } },
          { binding: 3, resource: { buffer: sources[0] } },
        ],
      }),
    );

    // An isolated box needs the total mass and its centre to set the potential at the edges
    const rows = storage(ny * 16);
    const moments = storage(16);
    const momentLayout = device.createBindGroupLayout({
      entries: [ro, ro, rw, rw].map((buffer, binding) => ({ binding, visibility: C, buffer })),
    });
    for (const entry of ["rowSums", "total"]) this.pipelines[entry] = pipeline(momentLayout, common + momentShader, entry);
    this.momentGroup = device.createBindGroup({
      layout: momentLayout,
      entries: [params, sources[0], rows, moments].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });

    // The multigrid passes: each sees its own level, the level below and the moments
    const levelLayout = device.createBindGroupLayout({
      entries: [{ type: "uniform" } as GPUBufferBindingLayout, rw, rw, rw, rw, ro].map((buffer, binding) => ({ binding, visibility: C, buffer })),
    });
    for (const entry of ["relaxRed", "relaxBlack", "solveRed", "solveBlack", "coarsen", "prolong"]) {
      this.pipelines[entry] = pipeline(levelLayout, multigridShader, entry);
    }

    // The coarsest level has nothing below it; these fill its unused slots
    const spare = [storage(4), storage(4)];
    for (let l = 0; l < LEVELS; l++) {
      const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.buffers.push(uniform);
      this.levelUniforms.push(uniform);

      // Tell the level its size and its cell size squared (`reset` fills in what its edges do)
      const data = new ArrayBuffer(16);
      new Uint32Array(data, 0, 2).set([nx >> l, ny >> l]);
      new Float32Array(data, 8, 1)[0] = (2 ** l / cellsPerUnit) ** 2;
      device.queue.writeBuffer(uniform, 0, data);

      // Tie it to its own potential and source and to those of the level below
      const below = l + 1 < LEVELS ? [phis[l + 1], sources[l + 1]] : spare;
      this.levelGroups.push(
        device.createBindGroup({
          layout: levelLayout,
          entries: [uniform, phis[l], sources[l], ...below, moments].map((buffer, binding) => ({ binding, resource: { buffer } })),
        }),
      );
    }
  }

  /** Free the GPU memory. Nothing here can be used afterwards. */
  destroy() {
    this.buffers.forEach((b) => b.destroy());
  }

  /**
   * Replace every particle, choose the kind of box and forget the old potential.
   *
   * @param data The particles, PARTICLE_FLOATS values each.
   * @param wrap Whether the box wraps left to right, and top to bottom.
   */
  reset(data: Float32Array<ArrayBuffer>, [wrapX, wrapY]: [boolean, boolean]) {
    // A box is periodic only if it wraps both ways
    const open = !(wrapX && wrapY);

    // All the particles we are given count as painted, and the gas has made none
    this.count = data.length / PARTICLE_FLOATS;
    this.born = 0;

    // Is there room for them all?
    if (this.count > MAX_PARTICLES) throw new Error(`At most ${MAX_PARTICLES} particles.`);
    this.open = open;

    // See `edges` in the multigrid shader
    this.levelUniforms.forEach((uniform, l) => this.device.queue.writeBuffer(uniform, 12, new Uint32Array([open ? (l === 0 ? 1 : 2) + (wrapX ? 4 : 0) + (wrapY ? 8 : 0) : 0])));

    // Write the particles and start the potential again from zero
    this.device.queue.writeBuffer(this.particles, 0, data);
    this.device.queue.writeBuffer(this.phi, 0, new Float32Array(this.nx * this.ny));
  }

  /**
   * Encode one compute dispatch.
   *
   * @param pass The pass to add it to.
   * @param entry Which pipeline to run, by name.
   * @param group The bind group it runs with.
   * @param x Workgroups across.
   * @param y Workgroups down.
   */
  private run(pass: GPUComputePassEncoder, entry: string, group: GPUBindGroup, x: number, y = 1) {
    pass.setPipeline(this.pipelines[entry]);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(x, y);
  }

  /**
   * Slots a pass over the particles must cover: those in use, and any the gas may have filled since.
   *
   * @returns The count of slots.
   */
  get slots(): number {
    return this.count + this.born + (this.forming ? BORN_ROOM : 0);
  }

  /**
   * Encode one pass over every particle.
   *
   * Nothing is encoded if there are no particles to pass over.
   *
   * @param pass The pass to add it to.
   * @param entry Which particle pipeline to run, by name.
   */
  private overParticles(pass: GPUComputePassEncoder, entry: string) {
    if (this.slots > 0) this.run(pass, entry, this.particleGroup, Math.ceil(this.slots / 64));
  }

  /**
   * Feed particle speeds into the time step limit.
   *
   * @param pass The pass to add it to.
   */
  encodeSpeed(pass: GPUComputePassEncoder) {
    this.overParticles(pass, "speed");
  }

  /**
   * Leave feedback energy and sinks' claims for the gas to find on its next step.
   *
   * @param pass The pass to add it to.
   */
  encodeGive(pass: GPUComputePassEncoder) {
    this.overParticles(pass, "give");
  }

  /**
   * Sinks collect what the gas gave them; then kick and drift the particles through the current potential.
   *
   * @param pass The pass to add it to.
   */
  encodeMove(pass: GPUComputePassEncoder) {
    this.overParticles(pass, "advance");
  }

  /**
   * Solve for the potential of the gas in texture `gas` plus the particles.
   *
   * Each cycle starts from the last answer, so a couple are enough between time steps.
   *
   * @param pass The pass to add it to.
   * @param gas Which of the two gas textures holds the latest gas.
   * @param cycles How many multigrid cycles to run.
   */
  encodeSolve(pass: GPUComputePassEncoder, gas: number, cycles = 1) {
    // Spread the particles onto the grid and build the source from them and the gas
    this.overParticles(pass, "spread");
    this.run(pass, "source", this.sourceGroups[gas], this.nx / 8, this.ny / 8);

    // Is any edge not wrapped? Then we need the total mass and its centre for the potential there
    if (this.open) {
      this.run(pass, "rowSums", this.momentGroup, Math.ceil(this.ny / 64));
      this.run(pass, "total", this.momentGroup, 1);
    }

    /**
     * Encode one multigrid pass over a level.
     *
     * @param entry Which pipeline to run, by name.
     * @param l The level whose buffers it works on.
     * @param shift The level whose grid it runs over (coarsening runs over the one below).
     */
    const over = (entry: string, l: number, shift = l) =>
      this.run(pass, entry, this.levelGroups[l], Math.ceil((this.nx >> shift) / 8), Math.ceil((this.ny >> shift) / 8));

    /**
     * Smooth a level with two red-black sweeps.
     *
     * @param l The level to smooth.
     */
    const smooth = (l: number) => {
      for (let sweep = 0; sweep < 2; sweep++) {
        over("relaxRed", l);
        over("relaxBlack", l);
      }
    };

    // Each cycle is a V: down to the coarsest level and back up
    for (let cycle = 0; cycle < cycles; cycle++) {
      // On the way down, smooth each level and pass what it could not solve to the one below
      for (let l = 0; l < LEVELS - 1; l++) {
        smooth(l);
        over("coarsen", l, l + 1);
      }

      // The coarsest level has nothing below it, so we solve it outright
      for (let sweep = 0; sweep < COARSE_SWEEPS; sweep++) {
        over("solveRed", LEVELS - 1);
        over("solveBlack", LEVELS - 1);
      }

      // On the way up, add each coarse correction to the level above and smooth again
      for (let l = LEVELS - 2; l >= 0; l--) {
        over("prolong", l);
        smooth(l);
      }
    }
  }
}

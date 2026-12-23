import type { Gpu } from "../gpu";
import commonShader from "../shaders/gas_common.wgsl?raw";
import sourceShader from "../shaders/gravity_source.wgsl?raw";
import momentShader from "../shaders/moments.wgsl?raw";
import multigridShader from "../shaders/multigrid.wgsl?raw";
import particleShader from "../shaders/particles.wgsl?raw";

/** Floats per particle: x, y, vx, vy, mass, kind (0 star, 1 dark matter, 2 sink), mass yet to give feedback, one unused. */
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
export const GRID_MULTIPLE = 32;
const COARSE_SWEEPS = 16;

/**
 * Particles and self-gravity for gas and particles together.
 *
 * Particle mass is spread onto the gas grid, one Poisson solve gives the
 * potential of everything, and both the gas and the particles feel its gradient.
 * The box is either periodic or isolated, with nothing outside it.
 */
export class Gravity {
  /** Potential at cell centres, row by row. */
  readonly phi: GPUBuffer;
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
  private buffers: GPUBuffer[] = [];
  private particleGroup: GPUBindGroup;
  private sourceGroups: GPUBindGroup[];
  private levelGroups: GPUBindGroup[] = [];
  private levelUniforms: GPUBuffer[] = [];
  private momentGroup: GPUBindGroup;
  private open = false;
  private pipelines: Record<string, GPUComputePipeline> = {};

  constructor(gpu: Gpu, private nx: number, private ny: number, cellsPerUnit: number, params: GPUBuffer, maxSpeed: GPUBuffer, gasViews: GPUTextureView[]) {
    const device = (this.device = gpu.device);
    const C = GPUShaderStage.COMPUTE;
    const storage = (bytes: number, extra = 0) => {
      const buffer = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | extra });
      this.buffers.push(buffer);
      return buffer;
    };
    const readable = GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;

    this.particles = storage(POOL * PARTICLE_FLOATS * 4, readable);
    this.trade = storage(nx * ny * TRADE * 4, GPUBufferUsage.COPY_DST);
    const deposit = storage(nx * ny * 4);

    // One potential and one source per multigrid level.
    const phis: GPUBuffer[] = [];
    const sources: GPUBuffer[] = [];
    for (let l = 0; l < LEVELS; l++) {
      const cells = (nx >> l) * (ny >> l);
      phis.push(storage(cells * 4, l === 0 ? readable : 0));
      sources.push(storage(cells * 4));
    }
    this.phi = phis[0];

    const rw: GPUBufferBindingLayout = { type: "storage" };
    const ro: GPUBufferBindingLayout = { type: "read-only-storage" };
    const pipeline = (layout: GPUBindGroupLayout, code: string, entryPoint: string) =>
      device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module: device.createShaderModule({ code }), entryPoint },
      });

    const particleLayout = device.createBindGroupLayout({
      entries: [ro, rw, ro, rw, rw, rw].map((buffer, binding) => ({ binding, visibility: C, buffer })),
    });
    for (const entry of ["speed", "advance", "spread", "give"]) this.pipelines[entry] = pipeline(particleLayout, common + particleShader, entry);
    this.particleGroup = device.createBindGroup({
      layout: particleLayout,
      entries: [params, this.particles, this.phi, deposit, maxSpeed, this.trade].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });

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

    // An isolated box needs the total mass and its centre to set the potential at the edges.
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

    const levelLayout = device.createBindGroupLayout({
      entries: [{ type: "uniform" } as GPUBufferBindingLayout, rw, rw, rw, rw, ro].map((buffer, binding) => ({ binding, visibility: C, buffer })),
    });
    for (const entry of ["relaxRed", "relaxBlack", "solveRed", "solveBlack", "coarsen", "prolong"]) {
      this.pipelines[entry] = pipeline(levelLayout, multigridShader, entry);
    }
    // The coarsest level has nothing below it; these fill its unused slots.
    const spare = [storage(4), storage(4)];
    for (let l = 0; l < LEVELS; l++) {
      const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.buffers.push(uniform);
      this.levelUniforms.push(uniform);
      const data = new ArrayBuffer(16);
      new Uint32Array(data, 0, 2).set([nx >> l, ny >> l]);
      new Float32Array(data, 8, 1)[0] = (2 ** l / cellsPerUnit) ** 2;
      device.queue.writeBuffer(uniform, 0, data);
      const below = l + 1 < LEVELS ? [phis[l + 1], sources[l + 1]] : spare;
      this.levelGroups.push(
        device.createBindGroup({
          layout: levelLayout,
          entries: [uniform, phis[l], sources[l], ...below, moments].map((buffer, binding) => ({ binding, resource: { buffer } })),
        }),
      );
    }
  }

  destroy() {
    this.buffers.forEach((b) => b.destroy());
  }

  /**
   * Replace every particle, choose the kind of box and forget the old potential.
   * `data` holds PARTICLE_FLOATS values each.
   */
  reset(data: Float32Array<ArrayBuffer>, [wrapX, wrapY]: [boolean, boolean]) {
    const open = !(wrapX && wrapY);
    this.count = data.length / PARTICLE_FLOATS;
    this.born = 0;
    if (this.count > MAX_PARTICLES) throw new Error(`At most ${MAX_PARTICLES} particles.`);
    this.open = open;
    // See `edges` in the multigrid shader.
    this.levelUniforms.forEach((uniform, l) => this.device.queue.writeBuffer(uniform, 12, new Uint32Array([open ? (l === 0 ? 1 : 2) + (wrapX ? 4 : 0) + (wrapY ? 8 : 0) : 0])));
    this.device.queue.writeBuffer(this.particles, 0, data);
    this.device.queue.writeBuffer(this.phi, 0, new Float32Array(this.nx * this.ny));
  }

  private run(pass: GPUComputePassEncoder, entry: string, group: GPUBindGroup, x: number, y = 1) {
    pass.setPipeline(this.pipelines[entry]);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(x, y);
  }

  /** Slots a pass over the particles must cover: those in use, and any the gas may have filled since. */
  get slots(): number {
    return this.count + this.born + (this.forming ? BORN_ROOM : 0);
  }

  private overParticles(pass: GPUComputePassEncoder, entry: string) {
    if (this.slots > 0) this.run(pass, entry, this.particleGroup, Math.ceil(this.slots / 64));
  }

  /** Feed particle speeds into the time step limit. */
  encodeSpeed(pass: GPUComputePassEncoder) {
    this.overParticles(pass, "speed");
  }

  /** Leave feedback energy and sinks' claims for the gas to find on its next step. */
  encodeGive(pass: GPUComputePassEncoder) {
    this.overParticles(pass, "give");
  }

  /** Sinks collect what the gas gave them; then kick and drift the particles through the current potential. */
  encodeMove(pass: GPUComputePassEncoder) {
    this.overParticles(pass, "advance");
  }

  /**
   * Solve for the potential of the gas in texture `gas` plus the particles.
   * Each cycle starts from the last answer, so a couple are enough between time steps.
   */
  encodeSolve(pass: GPUComputePassEncoder, gas: number, cycles = 1) {
    this.overParticles(pass, "spread");
    this.run(pass, "source", this.sourceGroups[gas], this.nx / 8, this.ny / 8);
    if (this.open) {
      this.run(pass, "rowSums", this.momentGroup, Math.ceil(this.ny / 64));
      this.run(pass, "total", this.momentGroup, 1);
    }

    const over = (entry: string, l: number, shift = l) =>
      this.run(pass, entry, this.levelGroups[l], Math.ceil((this.nx >> shift) / 8), Math.ceil((this.ny >> shift) / 8));
    const smooth = (l: number) => {
      for (let sweep = 0; sweep < 2; sweep++) {
        over("relaxRed", l);
        over("relaxBlack", l);
      }
    };
    for (let cycle = 0; cycle < cycles; cycle++) {
      for (let l = 0; l < LEVELS - 1; l++) {
        smooth(l);
        over("coarsen", l, l + 1);
      }
      for (let sweep = 0; sweep < COARSE_SWEEPS; sweep++) {
        over("solveRed", LEVELS - 1);
        over("solveBlack", LEVELS - 1);
      }
      for (let l = LEVELS - 2; l >= 0; l--) {
        over("prolong", l);
        smooth(l);
      }
    }
  }
}

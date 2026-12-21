import type { Gpu } from "../gpu";
import clockShader from "../shaders/gas_clock.wgsl?raw";
import common from "../shaders/gas_common.wgsl?raw";
import speedShader from "../shaders/gas_speed.wgsl?raw";
import paintShader from "../shaders/paint.wgsl?raw";
import stepShader from "../shaders/gas_step.wgsl?raw";
import { Gravity, GRID_MULTIPLE, MAX_PARTICLES, PARTICLE_FLOATS } from "./gravity";

const WORKGROUP = 8;
const PARAMS_FLOATS = 16;
const T_END_OFFSET = 16;
const COUNT_OFFSET = 36;
const FOREVER = 1e30;

/** One segment of a brush stroke, in box coordinates. */
export interface Brush {
  a: [number, number];
  b: [number, number];
  radius: number;
  /** What it does to gas: add, set, erase, or add a cloud centred on `a`. */
  mode: "add" | "set" | "erase" | "cloud";
  /** Gas density added at the centre, or set. */
  density: number;
  /** Pressure over density of painted gas. */
  temperature: number;
}
const BRUSH_MODES = ["add", "set", "erase", "cloud"];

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
  private clockPending = false;
  private gravityOn = false;

  /** Most particles painting may reach; lower than the memory allows, to keep things quick. */
  limit = MAX_PARTICLES;

  /** Simulation time as of the last clock read-back. */
  time = 0;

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
    this.maxSpeed = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE });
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
    const stepLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: C, texture: state },
        { binding: 2, visibility: C, storageTexture: { format: "rgba32float", access: "write-only" } },
        { binding: 3, visibility: C, buffer: { type: "read-only-storage" } },
      ],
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

    // Painting reads one texture and writes the other, as a step does, with the brush in place of the potential.
    this.brush = device.createBuffer({ size: 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const paint = device.createShaderModule({ code: common + paintShader });
    this.paintPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [stepLayout] }),
      compute: { module: paint, entryPoint: "gas" },
    });
    this.paintGroups = views.map((view, i) =>
      device.createBindGroup({
        layout: stepLayout,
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
  setState({ state, gamma, gravity = 0, particles = new Float32Array(0), open = false }: Start, cfl = 0.4) {
    const { device } = this.gpu;
    const cells = this.nx * this.ny;

    // A periodic box only feels density differences from the mean; an open one feels all of it.
    let gasMass = 0;
    for (let k = 0; k < state.length; k += 4) gasMass += state[k];
    let particleMass = 0;
    for (let k = 4; k < particles.length; k += PARTICLE_FLOATS) particleMass += particles[k];
    const mean = open ? 0 : (gasMass + particleMass * this.cellsPerUnit ** 2) / cells;

    device.queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
    this.gravity.reset(particles, open);
    device.queue.writeBuffer(
      this.params,
      0,
      new Float32Array([
        0, 0, gamma, cfl,
        FOREVER, this.cellsPerUnit, 0, 4 * Math.PI * gravity,
        mean, this.gravity.count, this.nx, this.ny,
        open ? 1 : 0, 0, 0, 0,
      ]),
    );
    this.gravityOn = gravity > 0;
    this.time = 0;

    if (this.gravityOn) {
      // The first potential is solved from nothing, so it takes several cycles.
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      this.gravity.encodeSolve(pass, this.current, 10);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
  }

  /** Stop the clock at `time`: steps taken after reaching it change nothing. */
  runUntil(time: number) {
    this.gpu.device.queue.writeBuffer(this.params, T_END_OFFSET, new Float32Array([time]));
  }

  /** Advance by `count` time steps. */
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
      pass.setPipeline(this.stepPipeline);
      pass.setBindGroup(0, this.stepGroups[this.current]);
      pass.dispatchWorkgroups(gx, gy);
      this.gravity.encodeMove(pass);
      this.current = 1 - this.current;
      // Two cycles, starting from the last potential: with one, stars lose 5% of their energy in a collapse.
      if (this.gravityOn) this.gravity.encodeSolve(pass, this.current, 2);
      pass.end();
    }
    device.queue.submit([encoder.finish()]);
  }

  /** Apply one segment of a brush stroke to the gas, and with `particles` remove the particles under it. */
  paint(brush: Brush, { gas = true, particles = false } = {}) {
    const { device } = this.gpu;
    device.queue.writeBuffer(
      this.brush,
      0,
      new Float32Array([...brush.a, ...brush.b, brush.radius, BRUSH_MODES.indexOf(brush.mode), brush.density, brush.temperature]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    if (gas) {
      pass.setPipeline(this.paintPipeline);
      pass.setBindGroup(0, this.paintGroups[this.current]);
      pass.dispatchWorkgroups(this.nx / WORKGROUP, this.ny / WORKGROUP);
      this.current = 1 - this.current;
    }
    if (particles && this.gravity.count > 0) {
      pass.setPipeline(this.erasePipeline);
      pass.setBindGroup(0, this.eraseGroup);
      pass.dispatchWorkgroups(Math.ceil(this.gravity.count / 64));
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /** Room left for new particles. Removed ones still take up room until `compact`. */
  get room(): number {
    return Math.min(this.limit, MAX_PARTICLES) - this.gravity.count;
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
    this.gpu.device.queue.writeBuffer(this.params, COUNT_OFFSET, new Float32Array([count]));
  }

  /**
   * Close the gaps left by removed particles, making room for new ones.
   * Nothing else may touch the simulation until this resolves.
   */
  async compact() {
    const all = await this.readBuffer(this.gravity.particles, this.gravity.count * PARTICLE_FLOATS);
    const kept = new Float32Array(all.length);
    let n = 0;
    for (let k = 0; k < all.length; k += PARTICLE_FLOATS) {
      if (all[k + 4] > 0) kept.set(all.subarray(k, k + PARTICLE_FLOATS), n++ * PARTICLE_FLOATS);
    }
    this.gpu.device.queue.writeBuffer(this.gravity.particles, 0, kept.subarray(0, n * PARTICLE_FLOATS));
    this.setCount(n);
  }

  /** Replace the gas state, leaving the clock and the particles alone. */
  writeState(state: Float32Array<ArrayBuffer>) {
    this.gpu.device.queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
  }

  /** Refresh `time` from the GPU. Cheap; skips if a read is already under way. */
  async readClock() {
    if (this.clockPending) return;
    this.clockPending = true;
    const { device } = this.gpu;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.params, 0, this.paramsRead, 0, PARAMS_FLOATS * 4);
    device.queue.submit([encoder.finish()]);
    await this.paramsRead.mapAsync(GPUMapMode.READ);
    this.time = new Float32Array(this.paramsRead.getMappedRange())[1];
    this.paramsRead.unmap();
    this.clockPending = false;
  }

  /** Copy a buffer back from the GPU. Slow; for checks and saving, not every frame. */
  async readBuffer(source: GPUBuffer, floats: number): Promise<Float32Array<ArrayBuffer>> {
    const { device } = this.gpu;
    const buffer = device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, buffer, 0, floats * 4);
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

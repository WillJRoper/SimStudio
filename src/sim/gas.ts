import type { Gpu } from "../gpu";
import clockShader from "../shaders/gas_clock.wgsl?raw";
import common from "../shaders/gas_common.wgsl?raw";
import speedShader from "../shaders/gas_speed.wgsl?raw";
import stepShader from "../shaders/gas_step.wgsl?raw";

const WORKGROUP = 8;
const PARAMS_BYTES = 32;
const T_END_OFFSET = 16;
const FOREVER = 1e30;

/**
 * Gas on a periodic nx × ny grid of square cells, advanced entirely on the GPU.
 *
 * Each cell holds (density, x momentum, y momentum, energy) in one texel. A
 * step is three passes: find the fastest signal speed, turn it into a time
 * step and advance the clock, then update every cell.
 */
export class GasSim {
  private textures: GPUTexture[];
  private params: GPUBuffer;
  private paramsRead: GPUBuffer;
  private speedPipeline: GPUComputePipeline;
  private clockPipeline: GPUComputePipeline;
  private stepPipeline: GPUComputePipeline;
  private speedGroups: GPUBindGroup[];
  private stepGroups: GPUBindGroup[];
  private clockGroup: GPUBindGroup;
  private current = 0;
  private clockPending = false;

  /** Simulation time as of the last clock read-back. */
  time = 0;
  gamma = 5 / 3;

  /** `cellsPerUnit` sets the cell size: the box is nx / cellsPerUnit by ny / cellsPerUnit. */
  constructor(private gpu: Gpu, readonly nx: number, readonly ny: number, readonly cellsPerUnit: number) {
    if (nx % WORKGROUP !== 0 || ny % WORKGROUP !== 0) throw new Error(`Grid sizes must be multiples of ${WORKGROUP}.`);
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
    this.params = device.createBuffer({
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.paramsRead = device.createBuffer({ size: PARAMS_BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const maxSpeed = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE });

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

    const views = this.textures.map((t) => t.createView());
    this.speedGroups = views.map((view) =>
      device.createBindGroup({
        layout: speedLayout,
        entries: [
          { binding: 0, resource: { buffer: this.params } },
          { binding: 1, resource: view },
          { binding: 2, resource: { buffer: maxSpeed } },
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
        ],
      }),
    );
    this.clockGroup = device.createBindGroup({
      layout: clockLayout,
      entries: [
        { binding: 0, resource: { buffer: this.params } },
        { binding: 1, resource: { buffer: maxSpeed } },
      ],
    });
  }

  /** The texture holding the latest state. */
  get texture(): GPUTexture {
    return this.textures[this.current];
  }

  /** Free the GPU memory. The simulation cannot be used afterwards. */
  destroy() {
    this.textures.forEach((t) => t.destroy());
  }

  /** Replace the whole state and restart the clock. `state` is nx × ny × 4 conserved values, row by row. */
  setState(state: Float32Array<ArrayBuffer>, gamma: number, cfl = 0.4) {
    const { queue } = this.gpu.device;
    queue.writeTexture({ texture: this.texture }, state, { bytesPerRow: this.nx * 16 }, [this.nx, this.ny]);
    queue.writeBuffer(this.params, 0, new Float32Array([0, 0, gamma, cfl, FOREVER, this.cellsPerUnit, 0, 0]));
    this.gamma = gamma;
    this.time = 0;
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
      pass.setPipeline(this.clockPipeline);
      pass.setBindGroup(0, this.clockGroup);
      pass.dispatchWorkgroups(1);
      pass.setPipeline(this.stepPipeline);
      pass.setBindGroup(0, this.stepGroups[this.current]);
      pass.dispatchWorkgroups(gx, gy);
      pass.end();
      this.current = 1 - this.current;
    }
    device.queue.submit([encoder.finish()]);
  }

  /** Refresh `time` from the GPU. Cheap; skips if a read is already under way. */
  async readClock() {
    if (this.clockPending) return;
    this.clockPending = true;
    const { device } = this.gpu;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.params, 0, this.paramsRead, 0, PARAMS_BYTES);
    device.queue.submit([encoder.finish()]);
    await this.paramsRead.mapAsync(GPUMapMode.READ);
    this.time = new Float32Array(this.paramsRead.getMappedRange())[1];
    this.paramsRead.unmap();
    this.clockPending = false;
  }

  /** Copy the whole state back from the GPU. Slow; for checks and saving, not every frame. */
  async readState(): Promise<Float32Array> {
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

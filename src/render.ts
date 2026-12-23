import { lut } from "./colourmaps";
import type { Gpu } from "./gpu";
import { COMPONENTS, MOST_LAYERS, PROPERTIES, type Layers, BLENDS } from "./layers";
import fieldShader from "./shaders/field.wgsl?raw";
import mapShader from "./shaders/maps.wgsl?raw";
import type { GasSim } from "./sim/gas";
import { common } from "./sim/gravity";
import type { Box, View } from "./view";

/** Must match FINER in the map and field shaders. */
const FINER = 2;

/**
 * Draws a simulation as layered colour-mapped images: gas straight from its
 * grid, stars and dark matter binned onto the same grid first.
 */
export class FieldRenderer {
  private fieldPipeline: GPURenderPipeline;
  private fieldLayout: GPUBindGroupLayout;
  private mapPipelines: Record<string, GPUComputePipeline> = {};
  private mapLayout: GPUBindGroupLayout;
  private uniforms: GPUBuffer;
  private lutTexture: GPUTexture;
  private sampler: GPUSampler;

  private sim?: GasSim;
  private maps?: GPUBuffer;
  private mapCells = 0;
  private mapGroup?: GPUBindGroup;
  private fieldGroups = new WeakMap<GPUTexture, GPUBindGroup>();

  constructor(private gpu: Gpu) {
    const { device, format } = gpu;
    const F = GPUShaderStage.FRAGMENT;
    const C = GPUShaderStage.COMPUTE;

    // The state texture cannot be filtered, so the layout is spelled out rather than inferred.
    this.fieldLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: F, buffer: {} },
        { binding: 1, visibility: F, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: F, texture: {} },
        { binding: 3, visibility: F, sampler: {} },
        { binding: 4, visibility: F, buffer: { type: "read-only-storage" } },
      ],
    });
    const field = device.createShaderModule({ code: fieldShader });
    this.fieldPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.fieldLayout] }),
      vertex: { module: field, entryPoint: "vs" },
      fragment: { module: field, entryPoint: "fs", targets: [{ format }] },
    });

    this.mapLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 1, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: C, buffer: { type: "storage" } },
      ],
    });
    const maps = device.createShaderModule({ code: common + mapShader });
    for (const entryPoint of ["clear", "bin"]) {
      this.mapPipelines[entryPoint] = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.mapLayout] }),
        compute: { module: maps, entryPoint },
      });
    }

    this.uniforms = device.createBuffer({ size: 32 + 32 * MOST_LAYERS + 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lutTexture = device.createTexture({
      size: [256, MOST_LAYERS],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeV: "clamp-to-edge" });
  }

  /** Point the renderer at a simulation. Call again whenever a new one is made. */
  setSim(sim: GasSim) {
    const { device } = this.gpu;
    this.maps?.destroy();
    this.sim = sim;
    // Five values per cell (SLOTS in the shaders), on a grid FINER times finer each way than the gas; see the map shader.
    this.mapCells = FINER * FINER * sim.nx * sim.ny;
    this.maps = device.createBuffer({ size: this.mapCells * 24, usage: GPUBufferUsage.STORAGE });
    this.mapGroup = device.createBindGroup({
      layout: this.mapLayout,
      entries: [sim.params, sim.gravity.particles, this.maps].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this.fieldGroups = new WeakMap();
  }

  private fieldGroup(state: GPUTexture): GPUBindGroup {
    let group = this.fieldGroups.get(state);
    if (!group) {
      group = this.gpu.device.createBindGroup({
        layout: this.fieldLayout,
        entries: [
          { binding: 0, resource: { buffer: this.uniforms } },
          { binding: 1, resource: state.createView() },
          { binding: 2, resource: this.lutTexture.createView() },
          { binding: 3, resource: this.sampler },
          { binding: 4, resource: { buffer: this.maps! } },
        ],
      });
      this.fieldGroups.set(state, group);
    }
    return group;
  }

  /** Draw to the canvas. `dpr` converts the view's CSS pixels to device pixels. */
  draw(layers: Layers, gamma: number, faint: number, view: View, box: Box, width: number, height: number, dpr: number) {
    const sim = this.sim;
    if (!sim) return;
    const { device, context } = this.gpu;

    const uniforms = [view.cx, view.cy, view.scale / dpr, sim.cellsPerUnit, width, height, gamma, (box.wrap?.[0] ?? true ? 0 : 1) + 16 * (box.wrap?.[1] ?? true ? 0 : 1)];
    const shown = layers.filter((layer) => layer.visible).slice(0, MOST_LAYERS);
    for (let l = 0; l < MOST_LAYERS; l++) {
      const layer = shown[l];
      if (!layer) {
        uniforms.push(-1, 0, 1, 0, 0, 0, 0, 0);
        continue;
      }
      // The lowest layer has nothing beneath to add to, darken or brighten: it is simply drawn.
      const [lo, hi] = layer.log ? layer.range.map(Math.log10) : layer.range;
      uniforms.push(PROPERTIES[layer.component].indexOf(layer.property), lo, hi, layer.log ? 1 : 0, COMPONENTS.indexOf(layer.component), layer.opacity, l === 0 ? 0 : BLENDS.indexOf(layer.blend), 0);
    }
    const particles = shown.some((layer) => layer.component !== "gas");
    uniforms.push(faint, sim.time, shown.some((layer) => layer.component === "stars") ? 1 : 0, 0);
    device.queue.writeBuffer(this.uniforms, 0, new Float32Array(uniforms));
    device.queue.writeTexture(
      { texture: this.lutTexture },
      lut(Array.from({ length: MOST_LAYERS }, (_, l) => shown[l]?.map ?? "viridis")),
      { bytesPerRow: 256 * 4 },
      [256, MOST_LAYERS],
    );

    const encoder = device.createCommandEncoder();
    if (particles) {
      const pass = encoder.beginComputePass();
      pass.setBindGroup(0, this.mapGroup!);
      pass.setPipeline(this.mapPipelines.clear);
      pass.dispatchWorkgroups(Math.ceil(this.mapCells / 64));
      if (sim.gravity.slots > 0) {
        pass.setPipeline(this.mapPipelines.bin);
        pass.dispatchWorkgroups(Math.ceil(sim.gravity.slots / 64));
      }
      pass.end();
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(this.fieldPipeline);
    pass.setBindGroup(0, this.fieldGroup(sim.texture));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
}

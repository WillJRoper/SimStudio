/**
 * Drawing a simulation to the canvas.
 *
 * The gas is drawn straight from its texture and the particles from maps binned
 * on the GPU each frame, as a stack of colour-mapped layers (see
 * `shaders/field.wgsl` and `shaders/maps.wgsl`).
 */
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
  /** The map passes, by the name of their entry point. */
  private mapPipelines: Record<string, GPUComputePipeline> = {};
  private mapLayout: GPUBindGroupLayout;
  /** The view, the box and the layers; see `Uniforms` in the field shader. */
  private uniforms: GPUBuffer;
  /** The colour maps, one row per layer. */
  private lutTexture: GPUTexture;
  private sampler: GPUSampler;

  /** The simulation being drawn, once there is one. */
  private sim?: GasSim;
  /** The particle maps, and how many cells they have. */
  private maps?: GPUBuffer;
  private mapCells = 0;
  private mapGroup?: GPUBindGroup;
  /** One bind group for each gas texture drawn so far. */
  private fieldGroups = new WeakMap<GPUTexture, GPUBindGroup>();

  /**
   * Set up the pipelines and everything that does not depend on the simulation.
   *
   * @param gpu The device and the canvas to draw to.
   */
  constructor(private gpu: Gpu) {
    const { device, format } = gpu;
    const F = GPUShaderStage.FRAGMENT;
    const C = GPUShaderStage.COMPUTE;

    // The state texture cannot be filtered, so the layout is spelled out rather than inferred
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

    // The map passes read the settings and the particles and write the maps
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

    // Room for the view (32 bytes), each layer (32 bytes) and the last few values (16 bytes)
    this.uniforms = device.createBuffer({ size: 32 + 32 * MOST_LAYERS + 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    // The colour maps: 256 colours a row, a row for each layer
    this.lutTexture = device.createTexture({
      size: [256, MOST_LAYERS],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeV: "clamp-to-edge" });
  }

  /**
   * Point the renderer at a simulation.
   *
   * Call again whenever a new one is made.
   *
   * @param sim The simulation to draw from now on.
   */
  setSim(sim: GasSim) {
    const { device } = this.gpu;

    // Throw away the maps of the last simulation (if there was one)
    this.maps?.destroy();
    this.sim = sim;

    // Seven values per cell (SLOTS in the shaders), on a grid FINER times finer each way than the gas;
    // see the map shader.
    this.mapCells = FINER * FINER * sim.nx * sim.ny;
    this.maps = device.createBuffer({ size: this.mapCells * 28, usage: GPUBufferUsage.STORAGE });
    this.mapGroup = device.createBindGroup({
      layout: this.mapLayout,
      entries: [sim.params, sim.gravity.particles, this.maps].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });

    // The old bind groups point at the old maps, so forget them
    this.fieldGroups = new WeakMap();
  }

  /**
   * Get the bind group for drawing from a gas texture, making it the first time.
   *
   * @param state The gas texture to draw from.
   *
   * @returns The bind group.
   */
  private fieldGroup(state: GPUTexture): GPUBindGroup {
    // Have we drawn from this texture before?
    let group = this.fieldGroups.get(state);
    if (!group) {
      // If not, make its group and keep it for next time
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

  /**
   * Draw to the canvas.
   *
   * @param layers The layers to draw, bottom first; hidden ones are skipped.
   * @param gamma The adiabatic index, needed to recover pressure.
   * @param faint The particle density that counts as barely there.
   * @param view Where the canvas is looking, in CSS pixels.
   * @param box The box, for which of its edges wrap.
   * @param width The canvas width in device pixels.
   * @param height The canvas height in device pixels.
   * @param dpr Converts the view's CSS pixels to device pixels.
   */
  draw(layers: Layers, gamma: number, faint: number, view: View, box: Box, width: number, height: number, dpr: number) {
    // Nothing to do if there is no simulation to draw
    const sim = this.sim;
    if (!sim) return;
    const { device, context } = this.gpu;

    // Start the uniforms with the view and the box, in the order `Uniforms` has them in the shader.
    // The edges are coded as the shader reads them: zero for a direction that wraps.
    const uniforms = [view.cx, view.cy, view.scale / dpr, sim.cellsPerUnit, width, height, gamma, (box.wrap?.[0] ?? true ? 0 : 1) + 16 * (box.wrap?.[1] ?? true ? 0 : 1)];

    // Then each layer we can show, up to the most the shader draws
    const shown = layers.filter((layer) => layer.visible).slice(0, MOST_LAYERS);
    for (let l = 0; l < MOST_LAYERS; l++) {
      // No layer here? A negative property tells the shader to skip it
      const layer = shown[l];
      if (!layer) {
        uniforms.push(-1, 0, 1, 0, 0, 0, 0, 0);
        continue;
      }

      // The lowest layer has nothing beneath to add to, darken or brighten: it is simply drawn
      const [lo, hi] = layer.log ? layer.range.map(Math.log10) : layer.range;
      uniforms.push(PROPERTIES[layer.component].indexOf(layer.property), lo, hi, layer.log ? 1 : 0, COMPONENTS.indexOf(layer.component), layer.opacity, l === 0 ? 0 : BLENDS.indexOf(layer.blend), 0);
    }

    // Are any particles shown? And black holes show with the stars
    const particles = shown.some((layer) => layer.component !== "gas");
    uniforms.push(faint, sim.time, shown.some((layer) => layer.component === "stars") ? 1 : 0, 0);
    device.queue.writeBuffer(this.uniforms, 0, new Float32Array(uniforms));

    // Send each layer's colour map (rows with no layer get one too, though nothing reads them)
    device.queue.writeTexture(
      { texture: this.lutTexture },
      lut(Array.from({ length: MOST_LAYERS }, (_, l) => shown[l]?.map ?? "viridis")),
      { bytesPerRow: 256 * 4 },
      [256, MOST_LAYERS],
    );

    const encoder = device.createCommandEncoder();

    // Bin the particles into their maps afresh, but only if a layer needs them
    if (particles) {
      const pass = encoder.beginComputePass();
      pass.setBindGroup(0, this.mapGroup!);
      pass.setPipeline(this.mapPipelines.clear);
      pass.dispatchWorkgroups(Math.ceil(this.mapCells / 64));

      // Are there any particles to bin?
      if (sim.gravity.slots > 0) {
        pass.setPipeline(this.mapPipelines.bin);
        pass.dispatchWorkgroups(Math.ceil(sim.gravity.slots / 64));
      }
      pass.end();
    }

    // Draw the one triangle that covers the canvas; the fragment shader does the rest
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

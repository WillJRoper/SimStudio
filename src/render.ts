import { lut, type MapName } from "./colourmaps";
import type { Gpu } from "./gpu";
import shader from "./shaders/field.wgsl?raw";
import type { View } from "./view";

/** What to draw: which quantity, over what range. */
export interface Shown {
  /** 0 density, 1 temperature, 2 speed. */
  field: number;
  range: [number, number];
  gamma: number;
}

/** Draws one quantity of a gas state texture through a colour map. */
export class FieldRenderer {
  private pipeline: GPURenderPipeline;
  private layout: GPUBindGroupLayout;
  private uniforms: GPUBuffer;
  private lutTexture: GPUTexture;
  private sampler: GPUSampler;
  private groups = new WeakMap<GPUTexture, GPUBindGroup>();

  constructor(private gpu: Gpu, readonly cellsPerUnit: number) {
    const { device, format } = gpu;

    // The state texture cannot be filtered, so the layout is spelled out rather than inferred.
    this.layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    const module = device.createShaderModule({ code: shader });
    this.pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format }] },
    });

    this.uniforms = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lutTexture = device.createTexture({
      size: [256, 1],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  }

  setColourMap(name: MapName) {
    this.gpu.device.queue.writeTexture({ texture: this.lutTexture }, lut(name), {}, [256, 1]);
  }

  private groupFor(state: GPUTexture): GPUBindGroup {
    let group = this.groups.get(state);
    if (!group) {
      group = this.gpu.device.createBindGroup({
        layout: this.layout,
        entries: [
          { binding: 0, resource: { buffer: this.uniforms } },
          { binding: 1, resource: state.createView() },
          { binding: 2, resource: this.lutTexture.createView() },
          { binding: 3, resource: this.sampler },
        ],
      });
      this.groups.set(state, group);
    }
    return group;
  }

  /** Draw `state` to the canvas. `dpr` converts the view's CSS pixels to device pixels. */
  draw(state: GPUTexture, shown: Shown, view: View, width: number, height: number, dpr: number) {
    const { device, context } = this.gpu;
    device.queue.writeBuffer(
      this.uniforms,
      0,
      new Float32Array([
        view.cx, view.cy, view.scale / dpr, shown.range[0],
        width, height, shown.range[1], this.cellsPerUnit,
        shown.gamma, shown.field, 0, 0,
      ]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.groupFor(state));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
}

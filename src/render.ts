import { lut, type MapName } from "./colourmaps";
import type { Gpu } from "./gpu";
import fieldShader from "./shaders/field.wgsl?raw";
import pointShader from "./shaders/points.wgsl?raw";
import common from "./shaders/view_common.wgsl?raw";
import type { Box, View } from "./view";

/** What to draw: which quantity, over what range. */
export interface Shown {
  /** 0 density, 1 temperature, 2 speed. */
  field: number;
  range: [number, number];
  /** Map the range logarithmically. */
  log: boolean;
  gamma: number;
}

/** Particles to draw on top of the gas. */
export interface Dots {
  buffer: GPUBuffer;
  count: number;
}

/** Draws one quantity of a gas state texture through a colour map, with particles on top. */
export class FieldRenderer {
  private fieldPipeline: GPURenderPipeline;
  private pointPipeline: GPURenderPipeline;
  private fieldLayout: GPUBindGroupLayout;
  private uniforms: GPUBuffer;
  private lutTexture: GPUTexture;
  private sampler: GPUSampler;
  private fieldGroups = new WeakMap<GPUTexture, GPUBindGroup>();
  private pointGroups = new WeakMap<GPUBuffer, GPUBindGroup>();

  constructor(private gpu: Gpu, readonly cellsPerUnit: number) {
    const { device, format } = gpu;

    // The state texture cannot be filtered, so the layout is spelled out rather than inferred.
    this.fieldLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    const field = device.createShaderModule({ code: common + fieldShader });
    this.fieldPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.fieldLayout] }),
      vertex: { module: field, entryPoint: "vs" },
      fragment: { module: field, entryPoint: "fs", targets: [{ format }] },
    });

    const points = device.createShaderModule({ code: common + pointShader });
    const over: GPUBlendComponent = { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" };
    this.pointPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: points, entryPoint: "vs" },
      fragment: { module: points, entryPoint: "fs", targets: [{ format, blend: { color: over, alpha: over } }] },
      primitive: { topology: "triangle-strip" },
    });

    this.uniforms = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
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
        ],
      });
      this.fieldGroups.set(state, group);
    }
    return group;
  }

  private pointGroup(buffer: GPUBuffer): GPUBindGroup {
    let group = this.pointGroups.get(buffer);
    if (!group) {
      group = this.gpu.device.createBindGroup({
        layout: this.pointPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniforms } },
          { binding: 1, resource: { buffer } },
        ],
      });
      this.pointGroups.set(buffer, group);
    }
    return group;
  }

  /** Draw to the canvas. `dpr` converts the view's CSS pixels to device pixels. */
  draw(state: GPUTexture, dots: Dots, shown: Shown, view: View, box: Box, width: number, height: number, dpr: number) {
    const { device, context } = this.gpu;
    const [lo, hi] = shown.log ? shown.range.map(Math.log10) : shown.range;
    device.queue.writeBuffer(
      this.uniforms,
      0,
      new Float32Array([
        view.cx, view.cy, view.scale / dpr, lo,
        width, height, hi, this.cellsPerUnit,
        shown.gamma, shown.field, shown.log ? 1 : 0, 1.25 * dpr,
        box.lx, box.ly, 0, 0,
      ]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(this.fieldPipeline);
    pass.setBindGroup(0, this.fieldGroup(state));
    pass.draw(3);
    if (dots.count > 0) {
      pass.setPipeline(this.pointPipeline);
      pass.setBindGroup(0, this.pointGroup(dots.buffer));
      pass.draw(4, dots.count);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
}

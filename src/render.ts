import { lut, type MapName } from "./colourmaps";
import type { Gpu } from "./gpu";
import shader from "./shaders/field.wgsl?raw";
import type { View } from "./view";

/** Draws one scalar field through a colour map. */
export class FieldRenderer {
  private pipeline: GPURenderPipeline;
  private uniforms: GPUBuffer;
  private lutTexture: GPUTexture;
  private fieldTexture: GPUTexture;
  private bindGroup: GPUBindGroup;

  /** log10 of the values at the bottom and top of the colour map. */
  range: [number, number] = [-1, 3];

  constructor(private gpu: Gpu, readonly n: number) {
    const { device, format } = gpu;

    // r32float cannot be filtered, so the layout is spelled out rather than inferred.
    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });
    const module = device.createShaderModule({ code: shader });
    this.pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format }] },
    });

    this.uniforms = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.fieldTexture = device.createTexture({
      size: [n, n],
      format: "r32float",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.lutTexture = device.createTexture({
      size: [256, 1],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniforms } },
        { binding: 1, resource: this.fieldTexture.createView() },
        { binding: 2, resource: this.lutTexture.createView() },
        { binding: 3, resource: device.createSampler({ magFilter: "linear", minFilter: "linear" }) },
      ],
    });
  }

  setColourMap(name: MapName) {
    this.gpu.device.queue.writeTexture({ texture: this.lutTexture }, lut(name), {}, [256, 1]);
  }

  /** Upload a whole n × n field, row by row from the top. */
  setField(values: Float32Array<ArrayBuffer>) {
    this.gpu.device.queue.writeTexture({ texture: this.fieldTexture }, values, { bytesPerRow: this.n * 4 }, [this.n, this.n]);
  }

  /** Draw to the canvas. `dpr` converts the view's CSS pixels to device pixels. */
  draw(view: View, width: number, height: number, dpr: number) {
    const { device, context } = this.gpu;
    device.queue.writeBuffer(
      this.uniforms,
      0,
      new Float32Array([view.cx, view.cy, view.scale / dpr, this.range[0], width, height, this.range[1], this.n]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
}

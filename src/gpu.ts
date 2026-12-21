export interface Gpu {
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
}

/** Set up WebGPU on a canvas. Throws if the browser or device cannot provide it. */
export async function initGpu(canvas: HTMLCanvasElement): Promise<Gpu> {
  if (!navigator.gpu) throw new Error("This browser does not support WebGPU.");
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("No graphics adapter is available to WebGPU on this device.");
  const device = await adapter.requestDevice();
  // WebGPU reports mistakes out of band; without this they pass silently.
  device.addEventListener("uncapturederror", (e) => console.error(`simstudio-gpu ${e.error.message}`));
  const context = canvas.getContext("webgpu");
  if (!context) throw new Error("Could not get a WebGPU canvas context.");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "opaque" });
  return { device, context, format };
}

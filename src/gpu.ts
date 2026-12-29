/**
 * Getting hold of WebGPU: the device everything runs on and the canvas it draws to.
 */

/** What the rest of the app needs of WebGPU. */
export interface Gpu {
  /** The device the solvers and the renderer run on. */
  device: GPUDevice;
  /** The canvas, as something to draw to. */
  context: GPUCanvasContext;
  /** The texture format the canvas prefers. */
  format: GPUTextureFormat;
}

/**
 * Set up WebGPU on a canvas.
 *
 * Throws if the browser or device cannot provide it.
 *
 * @param canvas The canvas to draw to.
 *
 * @returns The device, the canvas context and its format.
 */
export async function initGpu(canvas: HTMLCanvasElement): Promise<Gpu> {
  // Does this browser have WebGPU at all?
  if (!navigator.gpu) throw new Error("This browser does not support WebGPU.");

  // Is there a graphics adapter we can use?
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("No graphics adapter is available to WebGPU on this device.");
  const device = await adapter.requestDevice();

  // WebGPU reports mistakes out of band; without this they pass silently
  device.addEventListener("uncapturederror", (e) => console.error(`simstudio-gpu ${e.error.message}`));

  // Ok, we have a device. Point the canvas at it
  const context = canvas.getContext("webgpu");
  if (!context) throw new Error("Could not get a WebGPU canvas context.");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "opaque" });
  return { device, context, format };
}
